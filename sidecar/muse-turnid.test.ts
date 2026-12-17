import { describe, expect, it } from "vitest";
import { MuseEngine } from "./muse.ts";
import type { AgentEvent } from "./protocol.ts";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

function muse() {
  const events: AgentEvent[] = [];
  const eng = new MuseEngine({ provider: { id: "muse", kind: "muse" }, model: "meta/muse-spark-1.3", window: 100_000, effort: "high", approvals: "full auto", root: ".", compactAt: 0.85, resume: { muse: "s1" } } as never, (e) => events.push(e));
  return { eng, events };
}

describe("Muse turn completion", () => {
  it("a turn/start reply without turnId still ends on the turn/completed that follows", async () => {
    const { eng, events } = muse();
    const inner = eng as unknown as { c: unknown; onMessage(m: string, p: Record<string, unknown>): void };
    inner.c = { request: async () => ({}), reply: () => {}, notify: () => {}, kill: () => {} };
    const p = eng.send("go", []);
    await wait(10);
    inner.onMessage("turn/completed", { turnId: "muse-real-7" });
    await p;
    expect(events.at(-1)).toEqual({ t: "done", reason: "end" });
  });
});
