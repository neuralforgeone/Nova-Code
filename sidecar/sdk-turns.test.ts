// Turn ends on the SDK path: a query that is closed late (a restart or clear) must not end
// the turn that runs on the query opened after it, and a turn held for several steers ends
// only after the engine answers every one of them.

import { describe, expect, it, vi } from "vitest";
import type { AgentEvent } from "./protocol.ts";

const state: { prompted?: () => void; put?: (...m: unknown[]) => void; reply: (text: string) => unknown[] } = { reply: () => [] };

vi.mock("@anthropic-ai/claude-agent-sdk", () => ({
  tool: (...a: unknown[]) => a,
  createSdkMcpServer: (o: unknown) => o,
  query: ({ prompt }: { prompt: AsyncIterable<{ message?: { content: unknown } }> }) => {
    const out: unknown[] = [];
    let wake: (() => void) | null = null;
    let closed = false;
    state.put = (...ms) => (out.push(...ms), wake?.());
    void (async () => {
      for await (const m of prompt) {
        const c = m.message?.content;
        const text = typeof c === "string" ? c : Array.isArray(c) ? c.map((p: { text?: string }) => p.text ?? "").join("") : "";
        for (const x of state.reply(text)) state.put!(x);
        state.prompted?.();
      }
    })();
    // A closed query finishes 100 ms later, as the CLI does.
    const gen = (async function* () {
      for (;;) {
        while (out.length) yield out.shift();
        if (closed) return;
        await new Promise<void>((r) => (wake = r));
      }
    })();
    const aborted = { type: "result", subtype: "error_during_execution", is_error: true, errors: ["Request was aborted."], modelUsage: {} };
    return Object.assign(gen, {
      interrupt: async () => void state.put!(aborted),
      setModel: async () => {},
      close: () => void setTimeout(() => ((closed = true), wake?.()), 100),
      stopTask: async () => {},
      getContextUsage: async () => ({}),
    });
  },
}));

const { SdkEngine } = await import("./sdk.ts");

const ok = { type: "result", subtype: "success", is_error: false, result: "", modelUsage: {} };
const say = (t: string) => ({ type: "assistant", parent_tool_use_id: null, message: { content: [{ type: "text", text: t }] } });
const idle = { type: "system", subtype: "session_state_changed", state: "idle" };
const toolUse = (id: string, name: string, input: Record<string, unknown> = {}) => ({ type: "assistant", message: { content: [{ type: "tool_use", id, name, input }] }, parent_tool_use_id: null });
const toolResult = (id: string) => ({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content: "launched" }] }, parent_tool_use_id: null });
const notified = (tool: string) => ({ type: "system", subtype: "task_notification", task_id: "task-1", tool_use_id: tool, status: "completed", summary: "done", output_file: "" });
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

function engine(o: Record<string, unknown> = {}) {
  const events: AgentEvent[] = [];
  const eng = new SdkEngine({ provider: { id: "a", kind: "anthropic", key: "k" }, model: "m", window: 200_000, effort: "high", approvals: "full auto", root: ".", compactAt: 0.85, ...o } as never, (e) => events.push(e));
  return { eng, events };
}

describe("turn ends on the SDK path", () => {
  it("a query closed by a restart does not end the turn that runs on the next query", async () => {
    state.reply = (text) => (text === "second" ? [] : [say("hi"), ok]);
    const { eng } = engine();
    await eng.send("first", []);
    eng.set({ compactAt: 0.5 });
    let finished = false;
    const second = eng.send("second", []).then(() => (finished = true));
    await wait(300);
    expect(finished).toBe(false);
    state.put!(ok);
    await second;
    expect(finished).toBe(true);
  });

  it("clear during a turn ends the turn as interrupted", async () => {
    state.reply = () => [];
    const { eng, events } = engine();
    const p = eng.send("first", []);
    await wait(30);
    eng.clear();
    await p;
    expect(events.at(-1)).toEqual({ t: "done", reason: "interrupted" });
  });

  it("an idle before the answers to two held steers does not end the turn", async () => {
    state.reply = () => [];
    const { eng, events } = engine();
    const prompted = new Promise<void>((r) => (state.prompted = r));
    const turn = eng.send("do the tasks", []);
    await prompted;
    let finished = false;
    void turn.then(() => (finished = true));
    state.put!(toolUse("ag1", "Agent", { description: "research", prompt: "look", run_in_background: true }), toolResult("ag1"), ok);
    await wait(20);

    eng.steer("s1", "first note");
    eng.steer("s2", "second note");
    await wait(20);
    expect(events.filter((e) => e.t === "steered")).toHaveLength(2);

    state.put!(ok);
    await wait(20);
    state.put!(idle);
    await wait(20);
    expect(finished).toBe(false);

    state.put!(ok, notified("ag1"), idle);
    await turn;
  });
});
