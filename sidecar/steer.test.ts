// Steering a running native turn: a message typed while the agent works joins the conversation
// at the next safe point (after the tool results), can be taken back until then, and a message
// still waiting when the turn ends is dropped by the engine (the UI sends it as the next turn).
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { NativeEngine, type ChatModel, type Chunk, type ModelRequest } from "./native.ts";
import type { AgentEvent } from "./protocol.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});
const root = () => {
  const d = mkdtempSync(path.join(tmpdir(), "nova-steer-"));
  writeFileSync(path.join(d, "a.txt"), "hello\n");
  dirs.push(d);
  return d;
};

/** Replies turn by turn; `during(i)` runs while reply i streams (the engine is mid-turn then). */
function model(turns: Chunk[][], during: (i: number) => void = () => {}): ChatModel & { reqs: ModelRequest[] } {
  const reqs: ModelRequest[] = [];
  let i = 0;
  return {
    reqs,
    async *stream(r) {
      reqs.push({ ...r, messages: r.messages.map((m) => ({ ...m })) });
      const k = i++;
      during(k);
      for (const c of turns[Math.min(k, turns.length - 1)]) yield c;
    },
  };
}
const read = (id: string): Chunk[] => [{ type: "tool_call", call: { id, name: "read_file", args: { path: "a.txt" } } }];
const say = (s: string): Chunk[] => [{ type: "text", delta: s }];
const engine = (m: ChatModel, events: AgentEvent[]) => new NativeEngine(m, { model: "m", window: 100_000, effort: "high", approvals: "full auto", root: root(), compactAt: 0.85, env: {} }, (e) => events.push(e));

describe("steering a running turn", () => {
  it("lands as a user message after the tool results, before the next model call, without stopping the run", async () => {
    const events: AgentEvent[] = [];
    let e!: NativeEngine;
    const m = model([read("c1"), read("c2"), say("Done, with 3 attempts.")], (i) => i === 0 && e.steer("s1", "use 3 attempts, not 5"));
    e = engine(m, events);
    await e.send("add rate limiting", []);
    const roles = m.reqs[1].messages.map((x) => x.role + (x.role === "user" ? ":" + String(x.content).slice(0, 24) : ""));
    expect(roles.slice(-3)).toEqual(["assistant", "tool", "user:use 3 attempts, not 5"]);
    expect(m.reqs).toHaveLength(3);
    const order = events.filter((x) => x.t === "steered" || x.t === "step_end" || x.t === "done").map((x) => x.t);
    expect(order).toEqual(["step_end", "steered", "step_end", "done"]);
    expect(events.find((x) => x.t === "done")).toMatchObject({ reason: "end" });
  });

  it("is refused between turns, when there is nothing to steer", () => {
    const e = engine(model([say("hi")]), []);
    expect(e.steer("s1", "too early")).toBe(false);
  });

  it("can be taken back until it reaches the agent", async () => {
    const events: AgentEvent[] = [];
    let e!: NativeEngine;
    let back: boolean | null = null;
    const m = model([read("c1"), say("ok")], (i) => {
      if (i === 0) {
        e.steer("s1", "never mind");
        back = e.unsteer("s1");
      }
    });
    e = engine(m, events);
    await e.send("go", []);
    expect(back).toBe(true);
    expect(m.reqs[1].messages.some((x) => x.role === "user" && x.content === "never mind")).toBe(false);
    expect(events.some((x) => x.t === "steered")).toBe(false);
    expect(e.unsteer("s1")).toBe(false);
  });

  it("a message still waiting when the turn ends is dropped, never delivered later", async () => {
    const events: AgentEvent[] = [];
    let e!: NativeEngine;
    const m = model([say("All done."), say("Second turn.")], (i) => i === 0 && e.steer("s1", "one more thing"));
    e = engine(m, events);
    await e.send("go", []);
    expect(events.some((x) => x.t === "steered")).toBe(false);
    // Between turns the engine takes no steer messages, and the next turn does not carry the old one.
    e.steer("s2", "too late");
    await e.send("next", []);
    expect(m.reqs[1].messages.filter((x) => x.role === "user").map((x) => x.content)).toEqual(["go", "next"]);
    expect(events.some((x) => x.t === "steered")).toBe(false);
  });
});
