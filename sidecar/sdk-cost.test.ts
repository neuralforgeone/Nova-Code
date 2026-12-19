// What a turn costs on the SDK path: the SDK reports the query's running total at each result,
// so a turn costs the change since the last result.

import { describe, expect, it, vi } from "vitest";
import type { AgentEvent } from "./protocol.ts";

type Msg = { type: string; message?: { content: unknown } };
const state: { options?: Record<string, any>; prompts: string[]; reply: (text: string, n: number) => unknown[] } = { prompts: [], reply: () => [] };

vi.mock("@anthropic-ai/claude-agent-sdk", () => ({
  tool: (...a: unknown[]) => a,
  createSdkMcpServer: (o: unknown) => o,
  query: ({ prompt, options }: { prompt: AsyncIterable<Msg>; options: Record<string, unknown> }) => {
    state.options = options;
    const out: unknown[] = [];
    let wake: (() => void) | null = null;
    const put = (...ms: unknown[]) => (out.push(...ms), wake?.());
    void (async () => {
      for await (const m of prompt) {
        const c = m.message?.content;
        const text = typeof c === "string" ? c : Array.isArray(c) ? c.map((p: { text?: string }) => p.text ?? "").join("") : "";
        state.prompts.push(text);
        put(...state.reply(text, state.prompts.length));
      }
    })();
    const gen = (async function* () {
      for (;;) {
        while (out.length) yield out.shift();
        await new Promise<void>((r) => (wake = r));
      }
    })();
    const aborted = { type: "result", subtype: "error_during_execution", is_error: true, errors: ["Request was aborted."], modelUsage: {} };
    return Object.assign(gen, { interrupt: async () => void put(aborted), setModel: async () => {}, close: () => {}, stopTask: async () => {}, getContextUsage: async () => ({}) });
  },
}));

const { SdkEngine } = await import("./sdk.ts");

const say = (t: string) => ({ type: "assistant", parent_tool_use_id: null, message: { content: [{ type: "text", text: t }] } });
const result = (total_cost_usd?: number) => ({ type: "result", subtype: "success", is_error: false, result: "", modelUsage: {}, ...(total_cost_usd === undefined ? {} : { total_cost_usd }) });

function engine(o: { spendCap?: number } = {}) {
  const events: AgentEvent[] = [];
  const eng = new SdkEngine({ provider: { id: "a", kind: "anthropic", key: "k" }, model: "m", window: 200_000, effort: "high", approvals: "full auto", root: ".", compactAt: 0.7, ...o } as never, (e) => events.push(e));
  return { eng, events };
}

const costs = (events: AgentEvent[]) => events.flatMap((e) => (e.t === "cost" ? [e.usd] : []));

describe("turn cost", () => {
  it("emits what each turn cost: the change in the running total", async () => {
    state.prompts = [];
    let total = 0.02;
    state.reply = () => [say("hi"), result(total)];
    const { eng, events } = engine();
    await eng.send("one", []);
    total = 0.05;
    await eng.send("two", []);
    expect(costs(events)).toHaveLength(2);
    expect(costs(events)[0]).toBeCloseTo(0.02);
    expect(costs(events)[1]).toBeCloseTo(0.03);
  });

  it("emits nothing for a turn that reports no cost", async () => {
    state.reply = () => [say("hi"), result()];
    const { eng, events } = engine();
    await eng.send("hello", []);
    expect(costs(events)).toEqual([]);
  });

  it("emits nothing when the running total did not grow", async () => {
    state.reply = () => [say("hi"), result(0)];
    const { eng, events } = engine();
    await eng.send("hello", []);
    expect(costs(events)).toEqual([]);
  });
});

const call = (id: string, usage: Record<string, number>, model = "claude-opus-4-7") => ({ type: "assistant", parent_tool_use_id: null, message: { id, model, content: [{ type: "text", text: "working" }], usage } });
const bash = { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "ls" }, tool_use_id: "t1" };
const signal = () => ({ signal: new AbortController().signal }) as never;
const total = (events: AgentEvent[]) => costs(events).reduce((a, b) => a + b, 0);

describe("estimated turn cost", () => {
  it("counts each call's estimate during the turn, then the SDK's total replaces it", async () => {
    state.reply = () => [call("m1", { input_tokens: 100_000 }), result(0.3)];
    const { eng, events } = engine();
    await eng.send("hello", []);
    expect(costs(events)).toHaveLength(2);
    expect(costs(events)[0]).toBeCloseTo(0.5);
    expect(costs(events)[1]).toBeCloseTo(-0.2);
    expect(total(events)).toBeCloseTo(0.3);
  });

  it("counts a call once when it arrives as several assistant messages", async () => {
    state.reply = () => [call("m1", { input_tokens: 100_000 }), call("m1", { input_tokens: 100_000 }), result(0.5)];
    const { eng, events } = engine();
    await eng.send("hello", []);
    expect(total(events)).toBeCloseTo(0.5);
  });

  it("pauses the next tool step once the turn's estimate passes the cap", async () => {
    state.reply = () => [call("m1", { input_tokens: 200_000, output_tokens: 20_000 })];
    const { eng, events } = engine({ spendCap: 1 });
    const sent = eng.send("hello", []);
    await vi.waitFor(() => expect(costs(events)).toHaveLength(1));
    const step = eng.preToolUse(bash as never, "t1", signal());
    await vi.waitFor(() => expect(events.some((e) => e.t === "question")).toBe(true));
    const q = events.filter((e): e is Extract<AgentEvent, { t: "question" }> => e.t === "question").at(-1)!;
    expect(q.question).toBe("This session has spent $1.50 of its $1.00 cap. Keep going?");
    eng.answer(q.id, "Stop");
    expect(await step).toMatchObject({ hookSpecificOutput: { permissionDecision: "deny" } });
    await sent;
    expect(events.flatMap((e) => (e.t === "done" ? [e.reason] : [])).at(-1)).toBe("interrupted");
  });
});
