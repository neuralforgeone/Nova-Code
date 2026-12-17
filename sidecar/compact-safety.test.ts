// Compaction never throws the history away: an empty summary keeps it, and
// Stop during the compaction before a turn stops the turn too.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Interrupted } from "./engine.ts";
import { NativeEngine, type Chunk, type ModelRequest } from "./native.ts";
import type { AgentEvent } from "./protocol.ts";

let dirs: string[] = [];
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
});

const untilAborted = (signal: AbortSignal) =>
  new Promise((_, rej) => {
    if (signal.aborted) return rej(new Error("aborted"));
    signal.addEventListener("abort", () => rej(new Error("aborted")), { once: true });
  });
const isSummary = (r: ModelRequest) => String(r.messages[0]?.content).startsWith("You summarize");

/** Answers turns with text and a large usage; compaction requests get `summary`. */
function fake(summary: (r: ModelRequest) => AsyncGenerator<Chunk>) {
  let turns = 0;
  const model = {
    async *stream(r: ModelRequest): AsyncGenerator<Chunk> {
      if (isSummary(r)) return yield* summary(r);
      turns++;
      yield { type: "text", delta: "Done: rate limit is 5 attempts." };
      yield { type: "usage", input: 9_400, output: 10 };
    },
  };
  return { model, turns: () => turns };
}

function engine(model: unknown, o: { window?: number; compactAt?: number } = {}) {
  const root = mkdtempSync(path.join(tmpdir(), "nova-compact-"));
  dirs.push(root);
  const events: AgentEvent[] = [];
  const eng = new NativeEngine(model as never, { model: "m", window: o.window ?? 100_000, effort: "high", approvals: "full auto", root, compactAt: o.compactAt ?? 0.85, env: process.env }, (e) => events.push(e));
  return { eng, events };
}

describe("compaction", () => {
  it("an empty or reasoning-only summary keeps the history and fails", async () => {
    for (const reply of [[], [{ type: "thinking", delta: "Let me summarize" }], [{ type: "text", delta: "   " }]] as Chunk[][]) {
      const { model } = fake(async function* () {
        yield* reply;
        yield { type: "usage", input: 900, output: 0 };
      });
      const { eng, events } = engine(model);
      await eng.send("add rate limiting", []);
      await eng.send("now log failed attempts", []);
      const before = eng.messages.map((m) => m.content);
      await expect(eng.compact(false)).rejects.toThrow(/empty summary/);
      expect(eng.messages.map((m) => m.content)).toEqual(before);
      expect(events.some((e) => e.t === "compacted")).toBe(false);
    }
  });

  it("Stop while compacting before a turn stops the turn", async () => {
    let started!: () => void;
    const compacting = new Promise<void>((r) => (started = r));
    const { model, turns } = fake(async function* (r) {
      started();
      yield { type: "text", delta: "The user asked" };
      await untilAborted(r.signal);
    });
    // The turn ends at 94% of the window: past the threshold set after it, so the next turn compacts first.
    const { eng, events } = engine(model, { window: 10_000, compactAt: 0.95 });
    await eng.send("add rate limiting", []);
    eng.set({ compactAt: 0.9 });
    const before = eng.messages.length;
    const k = events.length;
    const send = eng.send("now add a test", []);
    await compacting;
    eng.interrupt();
    await send;
    expect(turns()).toBe(1);
    expect(eng.messages.length).toBe(before);
    expect(events.slice(k).filter((e) => e.t === "done")).toEqual([{ t: "done", reason: "interrupted" }]);
  });

  it("Stop during the auto-compact after a turn is not logged as a failed compaction", async () => {
    let started!: () => void;
    const compacting = new Promise<void>((r) => (started = r));
    const { model } = fake(async function* (r) {
      started();
      await untilAborted(r.signal);
    });
    const { eng, events } = engine(model, { window: 10_000, compactAt: 0.5 });
    const send = eng.send("add rate limiting", []);
    await compacting;
    eng.interrupt();
    await send;
    expect(events.some((e) => e.t === "log" && /auto-compact failed/.test(e.message))).toBe(false);
  });

  it("Stop cuts a stop hook that is still running", async () => {
    const { model } = fake(async function* () {});
    const events: AgentEvent[] = [];
    const hooks = [{ id: "slow", event: "stop" as const, matcher: "", command: `node -e "setTimeout(() => {}, 20000)"`, timeout: 30, source: "project" as const }];
    const eng = new NativeEngine(model as never, { model: "m", window: 100_000, effort: "high", approvals: "full auto", root: process.cwd(), compactAt: 0.85, env: process.env, hooks }, (e) => {
      events.push(e);
      if (e.t === "step" && e.kind === "hook") eng.interrupt();
    });
    const t0 = Date.now();
    await eng.send("add rate limiting", []);
    expect(Date.now() - t0).toBeLessThan(10_000);
    expect(events.at(-1)).toEqual({ t: "done", reason: "end" });
  });

  it("a stopped manual compaction rejects with Interrupted", async () => {
    let started!: () => void;
    const compacting = new Promise<void>((r) => (started = r));
    const { model } = fake(async function* (r) {
      started();
      await untilAborted(r.signal);
    });
    const { eng } = engine(model);
    await eng.send("add rate limiting", []);
    await eng.send("again", []);
    const p = eng.compact(false);
    await compacting;
    eng.interrupt();
    await expect(p).rejects.toBeInstanceOf(Interrupted);
  });
});
