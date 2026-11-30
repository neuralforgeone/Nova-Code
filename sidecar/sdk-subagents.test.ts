// Background subagents on the SDK path: the turn stays open while they work, and
// stop ends them too.

import { describe, expect, it } from "vitest";
import type { AgentEvent } from "./protocol.ts";
import { SdkEngine } from "./sdk.ts";

const launch = [
  { type: "assistant", parent_tool_use_id: null, message: { content: [{ type: "tool_use", id: "ag", name: "Agent", input: { description: "find callers" } }] } },
  { type: "system", subtype: "task_started", task_id: "k1", tool_use_id: "ag", description: "find callers", is_backgrounded: true },
  { type: "user", parent_tool_use_id: null, message: { content: [{ type: "tool_result", tool_use_id: "ag", content: "launched" }] } },
  { type: "result", subtype: "success", is_error: false, result: "", modelUsage: {} },
];
const notify = { type: "system", subtype: "task_notification", task_id: "k1", tool_use_id: "ag", status: "completed", output_file: "", summary: "3 callers" };
const result = { type: "result", subtype: "success", is_error: false, result: "", modelUsage: {} };

/** An engine fed by a message queue the test pushes to; `ended` counts finished turns. */
function engine() {
  const events: AgentEvent[] = [];
  const eng = new SdkEngine({ provider: { id: "a", kind: "anthropic" }, model: "m", window: 1000, effort: "high", approvals: "ask", root: ".", compactAt: 0.85 } as never, (e) => events.push(e));
  const queue: unknown[] = [];
  let wake: (() => void) | null = null;
  let closed = false;
  const stopped: string[] = [];
  const q = Object.assign(
    (async function* () {
      for (;;) {
        while (queue.length) yield queue.shift();
        if (closed) return;
        await new Promise<void>((r) => (wake = r));
      }
    })(),
    { interrupt: async () => {}, stopTask: async (id: string) => void stopped.push(id) },
  );
  let ended = 0;
  const e = eng as unknown as { turn: unknown; q: unknown; pump(q: unknown): Promise<void> };
  e.turn = { done: () => void ended++, ctl: new AbortController() };
  e.q = q;
  const pumped = e.pump(q);
  const tick = () => new Promise((r) => setTimeout(r, 0));
  return {
    events,
    stopped,
    ended: () => ended,
    eng,
    async push(...ms: unknown[]) {
      queue.push(...ms);
      wake?.();
      await tick();
    },
    async close() {
      closed = true;
      wake?.();
      await pumped;
    },
  };
}

describe("background subagents (SDK path)", () => {
  it("keeps the turn going until the subagent is done and the engine answers", async () => {
    const h = engine();
    await h.push(...launch);
    expect(h.ended()).toBe(0);
    expect(h.events).toContainEqual({ t: "status", kind: "agent", target: "find callers" });
    await h.push(notify);
    expect(h.events).toContainEqual(expect.objectContaining({ t: "step_end", id: "ag", ok: true }));
    expect(h.ended()).toBe(0);
    await h.push(result);
    expect(h.ended()).toBe(1);
    await h.close();
  });

  it("ends a held turn when the engine says it is idle", async () => {
    const h = engine();
    await h.push(...launch, notify, { type: "system", subtype: "session_state_changed", state: "idle" });
    expect(h.ended()).toBe(1);
    await h.close();
  });

  it("stop ends the held turn and stops the subagents", async () => {
    const h = engine();
    await h.push(...launch);
    h.eng.interrupt();
    expect(h.stopped).toEqual(["k1"]);
    expect(h.ended()).toBe(1);
    await h.close();
  });

  it("ends a turn with no background work at its result", async () => {
    const h = engine();
    await h.push(result);
    expect(h.ended()).toBe(1);
    await h.close();
  });
});
