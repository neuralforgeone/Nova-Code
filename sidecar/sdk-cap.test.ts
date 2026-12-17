// The spend cap on the SDK path: once the session has spent its cap, the engine asks before
// the next tool step or turn. Keep going raises the cap by one more cap amount; Stop ends the turn.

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

function engine(o: { spendCap?: number; spentUsd?: number } = {}) {
  const events: AgentEvent[] = [];
  const eng = new SdkEngine({ provider: { id: "a", kind: "anthropic", key: "k" }, model: "m", window: 200_000, effort: "high", approvals: "full auto", root: ".", compactAt: 0.7, ...o } as never, (e) => events.push(e));
  return { eng, events };
}

type Question = Extract<AgentEvent, { t: "question" }>;
const asked = async (events: AgentEvent[]): Promise<Question> => {
  await vi.waitFor(() => expect(events.some((e) => e.t === "question")).toBe(true));
  return events.filter((e): e is Question => e.t === "question").at(-1)!;
};
const doneReason = (events: AgentEvent[]) => events.flatMap((e) => (e.t === "done" ? [e.reason] : [])).at(-1);
const bash = { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "ls" }, tool_use_id: "t1" };
const signal = () => ({ signal: new AbortController().signal }) as never;
const spend = (eng: unknown, usd: number) => (eng as { noteCost(total: number): void }).noteCost(usd);

describe("spend cap before a turn", () => {
  it("asks once the session has spent its cap, with the amounts and the two answers", async () => {
    state.prompts = [];
    state.reply = () => [say("hi"), result()];
    const { eng, events } = engine({ spendCap: 1 });
    spend(eng, 1.5);
    const sent = eng.send("hello", []);
    const q = await asked(events);
    expect(q.question).toBe("This session has spent $1.50 of its $1.00 cap. Keep going?");
    expect(q.options.map((o) => o.label)).toEqual(["Keep going", "Stop"]);
    eng.answer(q.id, "Stop");
    await sent;
    expect(state.prompts).toEqual([]);
    expect(doneReason(events)).toBe("interrupted");
    expect(events.some((e) => e.t === "error")).toBe(false);
  });

  it("Keep going runs the turn and raises the cap by one more cap amount", async () => {
    state.prompts = [];
    state.reply = () => [say("hi"), result()];
    const { eng, events } = engine({ spendCap: 1 });
    spend(eng, 1.5);
    const first = eng.send("hello", []);
    eng.answer((await asked(events)).id, "Keep going");
    await first;
    expect(state.prompts).toEqual(["hello"]);
    expect(doneReason(events)).toBe("end");

    events.length = 0;
    const second = eng.send("again", []);
    await second;
    expect(events.some((e) => e.t === "question")).toBe(false);
    expect(state.prompts).toEqual(["hello", "again"]);
  });

  it("asks nothing while the session is under its cap", async () => {
    state.prompts = [];
    state.reply = () => [say("hi"), result()];
    const { eng, events } = engine({ spendCap: 1, spentUsd: 0.5 });
    await eng.send("hello", []);
    expect(events.some((e) => e.t === "question")).toBe(false);
    expect(state.prompts).toEqual(["hello"]);
  });

  it("asks nothing without a cap", async () => {
    state.prompts = [];
    state.reply = () => [say("hi"), result()];
    const { eng, events } = engine({ spentUsd: 100 });
    await eng.send("hello", []);
    expect(events.some((e) => e.t === "question")).toBe(false);
  });

  it("adds each turn's cost to the session total before the next check", async () => {
    state.prompts = [];
    state.reply = () => [say("hi"), result(1.2)];
    const { eng, events } = engine({ spendCap: 1 });
    await eng.send("one", []);
    expect(events.some((e) => e.t === "question")).toBe(false);
    const second = eng.send("two", []);
    eng.answer((await asked(events)).id, "Stop");
    await second;
    expect(state.prompts).toEqual(["one"]);
  });

  it("set changes the cap at any time", async () => {
    state.prompts = [];
    state.reply = () => [say("hi"), result()];
    const { eng, events } = engine({ spendCap: 1, spentUsd: 1.5 });
    eng.set({ spendCap: 5 });
    await eng.send("hello", []);
    expect(events.some((e) => e.t === "question")).toBe(false);
    expect(state.prompts).toEqual(["hello"]);
  });
});

describe("spend cap before a tool step", () => {
  it("Stop refuses the step and ends the turn", async () => {
    const { eng, events } = engine({ spendCap: 1 });
    spend(eng, 1.5);
    const step = eng.preToolUse(bash as never, "t1", signal());
    eng.answer((await asked(events)).id, "Stop");
    expect(await step).toMatchObject({ hookSpecificOutput: { permissionDecision: "deny", permissionDecisionReason: "Stopped by the user." } });
  });

  it("Keep going lets the step run", async () => {
    const { eng, events } = engine({ spendCap: 1 });
    spend(eng, 1.5);
    const step = eng.preToolUse(bash as never, "t1", signal());
    eng.answer((await asked(events)).id, "Keep going");
    expect(await step).toMatchObject({ hookSpecificOutput: { permissionDecision: "allow" } });
  });

  it("after a restart the cap is the next multiple of the cap above what was spent", async () => {
    const { eng, events } = engine({ spendCap: 1, spentUsd: 2.5 });
    await eng.preToolUse(bash as never, "t1", signal());
    expect(events.some((e) => e.t === "question")).toBe(false);
    spend(eng, 0.5);
    const step = eng.preToolUse(bash as never, "t1", signal());
    const q = await asked(events);
    expect(q.question).toBe("This session has spent $3.00 of its $3.00 cap. Keep going?");
    eng.answer(q.id, "Stop");
    expect(await step).toMatchObject({ hookSpecificOutput: { permissionDecision: "deny" } });
  });

  it("after a restart at exactly the cap, the next multiple above it applies", async () => {
    const { eng, events } = engine({ spendCap: 1, spentUsd: 2 });
    await eng.preToolUse(bash as never, "t1", signal());
    expect(events.some((e) => e.t === "question")).toBe(false);
  });

  it("asks nothing under the cap", async () => {
    const { eng, events } = engine({ spendCap: 1, spentUsd: 0.2 });
    await eng.preToolUse(bash as never, "t1", signal());
    expect(events.some((e) => e.t === "question")).toBe(false);
  });
});
