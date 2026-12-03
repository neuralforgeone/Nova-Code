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
function engine(o: { idle?: boolean } = {}) {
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
  const e = eng as unknown as { turn: unknown; q: unknown; pump(q: unknown): Promise<void>; turnOn: boolean };
  if (!o.idle) e.turn = { done: () => void ended++, ctl: new AbortController() };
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

  it("waits for the engine to go idle when the last subagent finishes while it is still answering", async () => {
    const h = engine();
    const running = { type: "system", subtype: "session_state_changed", state: "running" };
    const idle = { type: "system", subtype: "session_state_changed", state: "idle" };
    const two = [
      running,
      { type: "assistant", parent_tool_use_id: null, message: { content: [{ type: "tool_use", id: "a1", name: "Agent", input: { description: "first", run_in_background: true } }, { type: "tool_use", id: "a2", name: "Agent", input: { description: "second", run_in_background: true } }] } },
      { type: "user", parent_tool_use_id: null, message: { content: [{ type: "tool_result", tool_use_id: "a1", content: "launched" }, { type: "tool_result", tool_use_id: "a2", content: "launched" }] } },
      result,
    ];
    const done = (id: string) => ({ type: "system", subtype: "task_notification", task_id: id, tool_use_id: id, status: "completed", output_file: "", summary: "ok" });
    const reply = (id: string) => [
      { type: "stream_event", parent_tool_use_id: null, event: { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } } },
      { type: "stream_event", parent_tool_use_id: null, event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: `about ${id}` } } },
      { type: "stream_event", parent_tool_use_id: null, event: { type: "content_block_stop", index: 0 } },
    ];
    await h.push(...two, done("a1"), ...reply("a1"), done("a2"), result);
    // The engine still has the second subagent's answer to write.
    expect(h.ended()).toBe(0);
    await h.push(...reply("a2"), result, idle);
    expect(h.ended()).toBe(1);
    await h.close();
  });

  it("opens a turn when the engine answers on its own after the turn ended, and ends it with done", async () => {
    const h = engine({ idle: true });
    // A background task's notice alone is not a run.
    await h.push({ type: "system", subtype: "task_notification", task_id: "b1", status: "completed", output_file: "", summary: "build finished" });
    expect(h.events.filter((e) => e.t === "woke")).toEqual([]);
    await h.push(
      { type: "stream_event", parent_tool_use_id: null, event: { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } } },
      { type: "stream_event", parent_tool_use_id: null, event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "The build passed." } } },
      { type: "stream_event", parent_tool_use_id: null, event: { type: "content_block_stop", index: 0 } },
    );
    expect(h.events.filter((e) => e.t === "woke")).toHaveLength(1);
    expect(h.events).toContainEqual(expect.objectContaining({ t: "text", delta: "The build passed." }));
    await h.push(result);
    expect(h.events.at(-1)).toEqual({ t: "done", reason: "end" });
    // The next self-started answer opens a new turn.
    await h.push({ type: "assistant", parent_tool_use_id: null, message: { content: [{ type: "text", text: "Also done." }] } }, result);
    expect(h.events.filter((e) => e.t === "woke")).toHaveLength(2);
    expect(h.events.filter((e) => e.t === "done")).toHaveLength(2);
    await h.close();
  });

  it("does not open a second turn while one is going", async () => {
    const h = engine();
    await h.push({ type: "stream_event", parent_tool_use_id: null, event: { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } } }, result);
    expect(h.events.filter((e) => e.t === "woke")).toEqual([]);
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
