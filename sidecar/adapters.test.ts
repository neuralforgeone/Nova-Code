// The HTTP adapters read a provider's stream into the engine's chunks: tool calls whose
// name arrives in pieces or in full on every chunk.

import { describe, expect, it } from "vitest";
import { OpenAIModel } from "./adapters.ts";
import type { Chunk, ModelRequest } from "./native.ts";

const sse = (objs: object[]) =>
  new Response(objs.map((o) => `data: ${JSON.stringify(o)}\n\n`).join("") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });

const req = (): ModelRequest => ({ model: "m", messages: [{ role: "user", content: "hi" }], tools: [], effort: "high", window: 100_000, signal: new AbortController().signal });

async function collect(body: object[]): Promise<Chunk[]> {
  const f = (async () => sse(body)) as unknown as typeof fetch;
  const out: Chunk[] = [];
  for await (const c of new OpenAIModel("http://x/v1", undefined, f).stream(req())) out.push(c);
  return out;
}

const chunk = (tc: object) => ({ choices: [{ index: 0, delta: { tool_calls: [tc] } }] });
const start = (index: number, id: string, name: string) => chunk({ index, id, type: "function", function: { name, arguments: "" } });
const more = (index: number, name: string, args: string) => chunk({ index, function: { name, arguments: args } });
const done = { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] };

describe("OpenAI-compatible tool names", () => {
  it("a name sent cumulatively replaces the earlier piece", async () => {
    const out = await collect([start(0, "c1", "edit"), more(0, "edit_file", '{"path":"a"}'), done]);
    expect(out.filter((c) => c.type === "tool_call")).toEqual([{ type: "tool_call", call: { id: "c1", name: "edit_file", args: { path: "a" } } }]);
  });

  it("a name sent in pieces is joined", async () => {
    const out = await collect([start(0, "c1", "edit"), more(0, "_file", '{"path":"a"}'), done]);
    expect(out.filter((c) => c.type === "tool_call")).toEqual([{ type: "tool_call", call: { id: "c1", name: "edit_file", args: { path: "a" } } }]);
  });
});
