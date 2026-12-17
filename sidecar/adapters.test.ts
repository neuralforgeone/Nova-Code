// The HTTP adapters read a provider's stream into the engine's chunks: tool calls whose
// name arrives in pieces or in full on every chunk.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { OpenAIModel, retryAfterMs } from "./adapters.ts";
import type { AgentEvent } from "./protocol.ts";
import { NativeEngine, type Chunk, type ModelRequest } from "./native.ts";

const sse = (objs: object[]) =>
  new Response(objs.map((o) => `data: ${JSON.stringify(o)}\n\n`).join("") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
const text = (s: string) => ({ choices: [{ index: 0, delta: { content: s } }] });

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

describe("Retry-After", () => {
  const now = Date.parse("2026-12-17T10:00:00Z");

  it("reads seconds or an HTTP date, capped at 60 s", () => {
    expect(retryAfterMs("2", now)).toBe(2_000);
    expect(retryAfterMs(" 0 ", now)).toBe(0);
    expect(retryAfterMs("3600", now)).toBe(60_000);
    expect(retryAfterMs("Thu, 17 Dec 2026 10:00:30 GMT", now)).toBe(30_000);
    expect(retryAfterMs("Thu, 17 Dec 2026 09:00:00 GMT", now)).toBe(0);
    expect(retryAfterMs("Thu, 17 Dec 2026 12:00:00 GMT", now)).toBe(60_000);
    expect(retryAfterMs("soon", now)).toBeUndefined();
    expect(retryAfterMs(null, now)).toBeUndefined();
  });

  it("a 429 with Retry-After waits that long before the next try", async () => {
    let n = 0;
    const f = (async () => (n++ === 0 ? new Response("slow down", { status: 429, headers: { "retry-after": "1" } }) : sse([text("Done.")]))) as unknown as typeof fetch;
    const root = mkdtempSync(path.join(tmpdir(), "nova-adapters-"));
    const events: AgentEvent[] = [];
    const eng = new NativeEngine(new OpenAIModel("http://x/v1", undefined, f), { model: "m", window: 100_000, effort: "high", approvals: "full auto", root, compactAt: 0.85, env: process.env, retryDelaysMs: [1, 1] }, (e) => events.push(e));
    const t0 = Date.now();
    await eng.send("go", []);
    rmSync(root, { recursive: true, force: true });
    expect(Date.now() - t0).toBeGreaterThanOrEqual(900);
    expect(n).toBe(2);
    expect(events.some((e) => e.t === "error")).toBe(false);
  });
});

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
