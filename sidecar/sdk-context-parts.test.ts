// After each turn the SDK path reports what fills the context, by part: the engine's own
// breakdown, the parts that take up the window, largest first.

import { describe, expect, it, vi } from "vitest";
import type { AgentEvent } from "./protocol.ts";

type Msg = { type: string; message?: { content: unknown } };
const state: { options?: Record<string, any>; prompts: string[]; reply: (text: string, n: number) => unknown[]; usage: () => Promise<unknown> } = {
  prompts: [],
  reply: () => [],
  usage: async () => ({}),
};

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
    return Object.assign(gen, { interrupt: async () => void put(aborted), setModel: async () => {}, close: () => {}, stopTask: async () => {}, getContextUsage: () => state.usage() });
  },
}));

const { SdkEngine } = await import("./sdk.ts");

const say = (t: string) => ({ type: "assistant", parent_tool_use_id: null, message: { content: [{ type: "text", text: t }] } });
const ok = { type: "result", subtype: "success", is_error: false, result: "", modelUsage: {} };
const cat = (name: string, tokens: number, kind: "used" | "free" | "buffer" | "deferred") => ({ name, tokens, color: "", kind });

function engine() {
  const events: AgentEvent[] = [];
  const eng = new SdkEngine({ provider: { id: "a", kind: "anthropic", key: "k" }, model: "m", window: 200_000, effort: "high", approvals: "full auto", root: ".", compactAt: 0.7 } as never, (e) => events.push(e));
  return { eng, events };
}

const partsOf = (events: AgentEvent[]) => events.flatMap((e) => (e.t === "context_parts" ? [e.parts] : []));

describe("context parts", () => {
  it("reports the parts that fill the context, largest first, without free space or zero parts", async () => {
    state.prompts = [];
    state.reply = () => [say("hi"), ok];
    state.usage = async () => ({
      categories: [cat("Messages", 900, "used"), cat("Free space", 150_000, "free"), cat("System prompt", 1200, "used"), cat("Skills", 0, "used"), cat("Autocompact buffer", 13_000, "buffer")],
      totalTokens: 2100,
      maxTokens: 200_000,
      rawMaxTokens: 200_000,
      percentage: 1,
    });
    const { eng, events } = engine();
    await eng.send("hello", []);
    expect(partsOf(events)).toEqual([
      [
        { name: "System prompt", tokens: 1200 },
        { name: "Messages", tokens: 900 },
      ],
    ]);
  });

  it("reports nothing and raises no error when the engine cannot say", async () => {
    state.reply = () => [say("hi"), ok];
    state.usage = async () => {
      throw new Error("no usage");
    };
    const { eng, events } = engine();
    await eng.send("hello", []);
    expect(partsOf(events)).toEqual([]);
    expect(events.some((e) => e.t === "error")).toBe(false);
  });
});
