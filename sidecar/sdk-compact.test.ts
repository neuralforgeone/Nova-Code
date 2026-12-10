// The SDK path keeps the context inside the window: the engine's own auto-compact runs
// between steps at NovaCode's compactAt, and a "prompt is too long" turn is compacted
// and goes on once by itself.

import { describe, expect, it, vi } from "vitest";
import type { AgentEvent } from "./protocol.ts";

type Msg = { type: string; message?: { content: unknown } };
const state: { options?: Record<string, any>; prompts: string[]; reply: (text: string, n: number) => unknown[] } = { prompts: [], reply: () => [] };

vi.mock("@anthropic-ai/claude-agent-sdk", () => ({
  tool: (...a: unknown[]) => a,
  createSdkMcpServer: (o: unknown) => o,
  query: ({ prompt, options }: { prompt: AsyncIterable<Msg>; options: Record<string, unknown> }) => {
    state.options = options;
    // Replies go through a queue, so Stop can end a turn that is still waiting.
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

const ok = { type: "result", subtype: "success", is_error: false, result: "", modelUsage: {} };
const say = (t: string) => ({ type: "assistant", parent_tool_use_id: null, message: { content: [{ type: "text", text: t }] } });
const tooLong = { type: "result", subtype: "success", is_error: true, result: "Prompt is too long: 212000 tokens > 200000 maximum", modelUsage: {} };
const boundary = { type: "system", subtype: "compact_boundary", compact_metadata: { trigger: "manual", pre_tokens: 199000, post_tokens: 20000 } };

function engine() {
  const events: AgentEvent[] = [];
  const eng = new SdkEngine({ provider: { id: "a", kind: "anthropic", key: "k" }, model: "m", window: 200_000, effort: "high", approvals: "full auto", root: ".", compactAt: 0.7 } as never, (e) => events.push(e));
  return { eng, events };
}

describe("SDK compaction", () => {
  it("turns the engine's own auto-compact on at compactAt, so it compacts between steps", async () => {
    state.prompts = [];
    state.reply = () => [say("hi"), ok];
    const { eng } = engine();
    await eng.send("hello", []);
    expect(state.options?.settings).toMatchObject({ autoCompactEnabled: true });
    expect(state.options?.env.CLAUDE_AUTOCOMPACT_PCT_OVERRIDE).toBe("70");
  });

  it("a turn the provider refuses as too long is compacted and goes on once, with no error shown", async () => {
    state.prompts = [];
    state.reply = (text) => (text === "/compact" ? [boundary, ok] : text.startsWith("The conversation was compacted") ? [say("Picked up from the summary."), ok] : [tooLong]);
    const { eng, events } = engine();
    await eng.send("keep going", []);
    expect(state.prompts).toEqual(["keep going", "/compact", expect.stringMatching(/^The conversation was compacted/)]);
    expect(events.filter((e) => e.t === "error")).toEqual([]);
    expect(events.some((e) => e.t === "compacted")).toBe(true);
    expect(events.at(-1)).toEqual({ t: "done", reason: "end" });
  });

  it("Stop during the compaction after an overflow stops the run; nothing more is sent", async () => {
    state.prompts = [];
    // The /compact never finishes by itself.
    state.reply = (text) => (text === "/compact" ? [] : [tooLong]);
    const { eng, events } = engine();
    const p = eng.send("keep going", []);
    await new Promise((r) => setTimeout(r, 30));
    eng.interrupt();
    await p;
    expect(state.prompts).toEqual(["keep going", "/compact"]);
    expect(events.at(-1)).toEqual({ t: "done", reason: "interrupted" });
  });

  it("a /compact that overflows too says so once", async () => {
    state.prompts = [];
    state.reply = () => [tooLong];
    const { eng, events } = engine();
    await eng.send("go", []);
    expect(state.prompts).toEqual(["go", "/compact"]);
    expect(events.filter((e) => e.t === "error")).toEqual([expect.objectContaining({ message: expect.stringMatching(/compacting it failed/) })]);
    expect(events.at(-1)).toEqual({ t: "done", reason: "error" });
  });

  it("a turn the engine started by itself that overflows is compacted and goes on once too", async () => {
    state.prompts = [];
    state.reply = (text) => (text === "/compact" ? [boundary, ok] : [say("Picked up."), ok]);
    const { eng, events } = engine();
    await eng.send("start", []);
    const e = eng as unknown as { wake(): void; pump: unknown; turn: { done(): void } | null; emit(x: AgentEvent): void; overflowed: string | null };
    // The engine answers on its own, and that answer no longer fits.
    e.wake();
    e.overflowed = "Prompt is too long: 212000 tokens > 200000 maximum";
    e.turn!.done();
    await new Promise((r) => setTimeout(r, 50));
    expect(state.prompts.slice(1)).toEqual(["/compact", expect.stringMatching(/^The conversation was compacted/)]);
    expect(events.filter((x) => x.t === "error")).toEqual([]);
    expect(events.at(-1)).toEqual({ t: "done", reason: "end" });
  });

  it("a second refusal after compacting shows the error and ends the turn", async () => {
    state.prompts = [];
    state.reply = (text) => (text === "/compact" ? [boundary, ok] : [tooLong]);
    const { eng, events } = engine();
    await eng.send("keep going", []);
    expect(state.prompts).toHaveLength(3);
    expect(events.filter((e) => e.t === "error")).toEqual([expect.objectContaining({ message: expect.stringMatching(/Prompt is too long/) })]);
    expect(events.at(-1)).toEqual({ t: "done", reason: "error" });
  });
});
