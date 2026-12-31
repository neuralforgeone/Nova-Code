// Tests what agents can show in the chat. The Claude SDK is a fake.

import { expect, it, vi } from "vitest";
import type { AgentEvent, QuestionOption, StartOptions } from "./protocol.ts";

const sdk: { options?: { toolConfig?: unknown; systemPrompt?: { append: string } } } = {};
vi.mock("@anthropic-ai/claude-agent-sdk", () => ({
  tool: (...a: unknown[]) => a,
  createSdkMcpServer: (o: unknown) => o,
  query: ({ prompt, options }: { prompt: AsyncIterable<never>; options: never }) => {
    sdk.options = options;
    const gen = (async function* () {
      for await (const m of prompt) {
        void m;
        yield { type: "result", subtype: "success", is_error: false, result: "", modelUsage: {} };
        yield { type: "system", subtype: "session_state_changed", state: "idle" };
      }
    })();
    return Object.assign(gen, { interrupt: async () => {}, setModel: async () => {}, close: () => {}, stopTask: async () => {}, getContextUsage: async () => ({}), mcpServerStatus: async () => [] });
  },
}));

const { SHOW_PROMPT } = await import("./instructions.ts");
const { MuseEngine } = await import("./muse.ts");
const { NativeEngine } = await import("./native.ts");
const { SdkEngine } = await import("./sdk.ts");
type ChatModel = import("./native.ts").ChatModel;

const start = { provider: { id: "a", kind: "anthropic", key: "k" }, model: "m", window: 100_000, effort: "high", approvals: "ask", root: ".", compactAt: 0.85 } as StartOptions;
const DRAWN = "+------+\n| Save |\n+------+";

/** NovaCode's own engine with a model that asks once. */
async function native(options: unknown[]) {
  let system = "";
  let asked = false;
  const model: ChatModel = {
    async *stream(r) {
      system = r.messages[0].content;
      if (asked) return void (yield { type: "text", delta: "Done." });
      asked = true;
      yield { type: "tool_call", call: { id: "c1", name: "ask_user", args: { question: "Which one?", options } } };
    },
  };
  let q: Extract<AgentEvent, { t: "question" }> | undefined;
  const eng = new NativeEngine(model, { model: "m", window: 100_000, effort: "high", approvals: "ask", root: ".", compactAt: 0.85, env: {} }, (e) => {
    if (e.t !== "question") return;
    q = e;
    queueMicrotask(() => eng.answer(e.id, "A"));
  });
  await eng.send("go", []);
  eng.close();
  return { system, q: q! };
}

/** The same question through Claude. */
async function claude(options: unknown[]): Promise<QuestionOption[]> {
  let got: QuestionOption[] = [];
  const eng = new SdkEngine(start, (e) => {
    if (e.t !== "question") return;
    got = e.options;
    queueMicrotask(() => eng.answer(e.id, "A"));
  });
  const ask = (eng as unknown as { canUseTool: (tool: string, input: unknown, o: unknown) => Promise<unknown> }).canUseTool;
  await ask("AskUserQuestion", { questions: [{ question: "Which one?", options }] }, { signal: new AbortController().signal, toolUseID: "t1" });
  return got;
}

it("tells every engine what the chat shows", async () => {
  expect(SHOW_PROMPT).toMatch(/!\[/);
  await new SdkEngine(start, () => {}).send("go", []);
  expect(sdk.options!.systemPrompt!.append).toContain(SHOW_PROMPT);
  expect((await native([{ label: "A" }])).system).toContain(SHOW_PROMPT);
  const muse = new MuseEngine({ ...start, provider: { id: "muse", kind: "muse" } } as StartOptions, () => {});
  expect((muse as unknown as { instructions: string }).instructions).toContain(SHOW_PROMPT);
});

it("asks Claude for previews in Markdown: its SDK offers none by itself", async () => {
  await new SdkEngine(start, () => {}).send("go", []);
  expect(sdk.options!.toolConfig).toEqual({ askUserQuestion: { previewFormat: "markdown" } });
});

it("hands on what an option looks like, in both engines", async () => {
  const options = [{ label: "A", description: "wide", preview: DRAWN }, { label: "B", preview: "  \n" }, { label: "C", preview: "x".repeat(50_000) }];
  for (const got of [await claude(options), (await native(options)).q.options]) {
    expect(got[0]).toMatchObject({ label: "A", description: "wide", preview: DRAWN });
    expect(got[1].preview).toBeUndefined();
    expect(got[2].preview!.length).toBeLessThan(20_100);
  }
});
