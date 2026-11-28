// Streams that break in the ways real servers do: calls without an index, repeated
// ids, cut replies, stalls. Every server here is a local one on 127.0.0.1.

import http from "node:http";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { NativeEngine, type Msg } from "./native.ts";
import { OllamaModel, OpenAIModel } from "./adapters.ts";
import type { AgentEvent } from "./protocol.ts";

type Handler = (req: { body: any; n: number }, res: http.ServerResponse) => void;

let cleanup: (() => void)[] = [];
afterEach(() => {
  for (const f of cleanup.splice(0)) f();
});

async function serve(h: Handler) {
  const bodies: any[] = [];
  let n = 0;
  const srv = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const body = JSON.parse(raw || "null");
      bodies.push(body);
      h({ body, n: n++ }, res);
    });
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
  cleanup.push(() => {
    srv.closeAllConnections();
    srv.close();
  });
  const port = (srv.address() as { port: number }).port;
  return { url: `http://127.0.0.1:${port}/v1`, base: `http://127.0.0.1:${port}`, bodies };
}

const sse = (res: http.ServerResponse, objs: (object | string)[]) => {
  res.writeHead(200, { "content-type": "text/event-stream" });
  for (const o of objs) res.write(`data: ${typeof o === "string" ? o : JSON.stringify(o)}\n\n`);
  res.end();
};
const text = (s: string) => ({ choices: [{ index: 0, delta: { content: s } }] });
const call = (index: number | undefined, id: string | undefined, name: string | undefined, args: string) => ({
  choices: [{ index: 0, delta: { tool_calls: [{ ...(index === undefined ? {} : { index }), ...(id ? { id } : {}), type: "function", function: { ...(name ? { name } : {}), arguments: args } }] } }],
});
const ndjson = (res: http.ServerResponse, objs: object[]) => {
  res.writeHead(200, { "content-type": "application/x-ndjson" });
  res.end(objs.map((o) => JSON.stringify(o) + "\n").join(""));
};

function engine(model: unknown, files: Record<string, string> = {}) {
  const root = mkdtempSync(path.join(tmpdir(), "nova-stream-"));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  for (const [k, v] of Object.entries(files)) writeFileSync(path.join(root, k), v);
  const events: AgentEvent[] = [];
  const eng = new NativeEngine(model as never, { model: "m", window: 100_000, effort: "high", approvals: "full auto", root, compactAt: 0.85, env: process.env }, (e) => events.push(e));
  return { eng, events };
}

const toolCalls = (h: readonly Msg[]) => h.flatMap((m) => (m.role === "assistant" ? (m.toolCalls ?? []) : []));
const toolResults = (h: readonly Msg[]) => h.flatMap((m) => (m.role === "tool" ? [m] : []));

/** Every tool call has a result before the next assistant message, as providers require. */
function paired(h: readonly Msg[]) {
  const missing: string[] = [];
  h.forEach((m, i) => {
    if (m.role !== "assistant") return;
    for (const c of m.toolCalls ?? []) {
      let ok = false;
      for (let j = i + 1; j < h.length && h[j].role === "tool"; j++) if ((h[j] as { toolCallId: string }).toolCallId === c.id) ok = true;
      if (!ok) missing.push(c.id);
    }
  });
  return missing;
}

describe("parallel tool calls", () => {
  it("calls sent without an index stay separate", async () => {
    const s = await serve(({ n }, res) =>
      n === 0 ? sse(res, [call(undefined, "call_a", "read_file", '{"path":"a.txt"}'), call(undefined, "call_b", "read_file", '{"path":"b.txt"}'), "[DONE]"]) : sse(res, [text("Done."), "[DONE]"]),
    );
    const { eng } = engine(new OpenAIModel(s.url), { "a.txt": "ay\n", "b.txt": "bee\n" });
    await eng.send("read both", []);
    expect(toolCalls(eng.messages).map((c) => [c.name, c.args.path])).toEqual([
      ["read_file", "a.txt"],
      ["read_file", "b.txt"],
    ]);
    const out = toolResults(eng.messages).map((m) => m.content);
    expect(out[0]).toContain("ay");
    expect(out[1]).toContain("bee");
  });

  it("a new id at a reused index starts a new call; split arguments still join", async () => {
    const s = await serve(({ n }, res) =>
      n === 0
        ? sse(res, [call(0, "x1", "read_file", '{"pa'), call(0, undefined, undefined, 'th":"a.txt"}'), call(0, "x2", "read_file", '{"path":"b.txt"}'), "[DONE]"])
        : sse(res, [text("Done."), "[DONE]"]),
    );
    const { eng } = engine(new OpenAIModel(s.url), { "a.txt": "ay\n", "b.txt": "bee\n" });
    await eng.send("read both", []);
    expect(toolCalls(eng.messages).map((c) => [c.id, c.args.path])).toEqual([
      ["x1", "a.txt"],
      ["x2", "b.txt"],
    ]);
  });

  it("Ollama ids are unique across steps, so Stop answers the open call", async () => {
    const s = await serve(({ n }, res) => {
      const calls = n === 0 ? [{ function: { name: "read_file", arguments: { path: "a.txt" } } }] : [{ function: { name: "ask_user", arguments: { question: "Which one?" } } }];
      ndjson(res, [{ message: { role: "assistant", content: "", tool_calls: calls }, done: true, done_reason: "stop", prompt_eval_count: 100, eval_count: 5 }]);
    });
    const { eng, events } = engine(new OllamaModel(s.base, 32_768), { "a.txt": "ay\n" });
    const p = eng.send("look", []);
    await new Promise<void>((r) => {
      const t = setInterval(() => events.some((e) => e.t === "question") && (clearInterval(t), r()), 5);
    });
    eng.interrupt();
    await p;
    const ids = toolCalls(eng.messages).map((c) => c.id);
    expect(new Set(ids).size).toBe(2);
    expect(paired(eng.messages)).toEqual([]);
    expect(events.filter((e) => e.t === "done")).toEqual([{ t: "done", reason: "interrupted" }]);
  });

  it("a saved history with repeated ids still gets its open call answered on Stop", async () => {
    // ask_user blocks until Stop; the provider reuses call_1 from the saved history.
    const s = await serve(({ n }, res) =>
      ndjson(res, [{ message: { role: "assistant", content: "", tool_calls: n === 0 ? [{ function: { name: "ask_user", arguments: { question: "?" } } }] : [] }, done: true, prompt_eval_count: 1, eval_count: 1 }]),
    );
    const history: Msg[] = [
      { role: "system", content: "x" },
      { role: "user", content: "earlier" },
      { role: "assistant", content: "", toolCalls: [{ id: "call_1", name: "read_file", args: { path: "a.txt" } }] },
      { role: "tool", toolCallId: "call_1", name: "read_file", content: "ay" },
      { role: "assistant", content: "ok" },
    ];
    const root = mkdtempSync(path.join(tmpdir(), "nova-stream-"));
    cleanup.push(() => rmSync(root, { recursive: true, force: true }));
    const events: AgentEvent[] = [];
    const eng = new NativeEngine(new OllamaModel(s.base, 8192) as never, { model: "m", window: 100_000, effort: "high", approvals: "full auto", root, compactAt: 0.85, env: process.env, history }, (e) => events.push(e));
    const p = eng.send("again", []);
    await new Promise<void>((r) => {
      const t = setInterval(() => events.some((e) => e.t === "question") && (clearInterval(t), r()), 5);
    });
    eng.interrupt();
    await p;
    expect(paired(eng.messages)).toEqual([]);
  });
});

describe("finish reasons", () => {
  it("a call cut by the token limit is not run, and the model is told why", async () => {
    const s = await serve(({ n }, res) =>
      n === 0
        ? sse(res, [
            text("Writing the module."),
            call(0, "c1", "write_file", '{"path":"rate.ts","content":"export const LIMIT = 5;'),
            { choices: [{ index: 0, delta: {}, finish_reason: "length" }] },
            "[DONE]",
          ])
        : sse(res, [text("Done."), { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }, "[DONE]"]),
    );
    const { eng, events } = engine(new OpenAIModel(s.url));
    await eng.send("write the module", []);
    const [result] = toolResults(eng.messages);
    expect(result.content).toMatch(/output token limit/);
    expect(events.some((e) => e.t === "step_end" && e.meta === "cut off by the token limit")).toBe(true);
    // The replayed call has valid, empty arguments.
    expect(s.bodies[1].messages.find((m: any) => m.tool_calls).tool_calls[0].function.arguments).toBe("{}");
    expect(events.filter((e) => e.t === "done")).toEqual([{ t: "done", reason: "end" }]);
  });

  it("a call cut right after its name is not run with empty arguments", async () => {
    const s = await serve(({ n }, res) =>
      n === 0
        ? sse(res, [call(0, "c1", "read_file", "{\"path\":\"a.txt\"}"), call(1, "c2", "write_file", ""), { choices: [{ index: 0, delta: {}, finish_reason: "length" }] }, "[DONE]"])
        : sse(res, [text("ok"), "[DONE]"]),
    );
    const { eng } = engine(new OpenAIModel(s.url), { "a.txt": "ay\n" });
    await eng.send("go", []);
    const [first, second] = toolResults(eng.messages);
    expect(first.content).toContain("ay");
    expect(second.content).toMatch(/output token limit/);
  });

  it("arguments that are not JSON are refused without a token limit", async () => {
    const s = await serve(({ n }, res) => (n === 0 ? sse(res, [call(0, "c1", "read_file", "{path: a.txt}"), "[DONE]"]) : sse(res, [text("ok"), "[DONE]"])));
    const { eng } = engine(new OpenAIModel(s.url), { "a.txt": "ay\n" });
    await eng.send("read", []);
    expect(toolResults(eng.messages)[0].content).toMatch(/not valid JSON/);
  });

  it("an OpenAI stream that closes without [DONE] or a finish reason is an error", async () => {
    const s = await serve((_r, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(`data: ${JSON.stringify(text("The bug is in auth.ts line 4"))}\n\n`);
      res.end();
    });
    const { eng, events } = engine(new OpenAIModel(s.url));
    await eng.send("where is the bug", []);
    expect(events.find((e) => e.t === "error")).toMatchObject({ message: expect.stringMatching(/closed before the reply finished/) });
    expect(events.filter((e) => e.t === "done")).toEqual([{ t: "done", reason: "error" }]);
    expect(eng.messages.at(-1)?.role).toBe("user");
  });

  it("a finish reason without [DONE] is a complete reply", async () => {
    const s = await serve((_r, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: "ok" }, finish_reason: "stop" }] })}\n\n`);
    });
    const { eng, events } = engine(new OpenAIModel(s.url));
    await eng.send("hi", []);
    expect(events.filter((e) => e.t === "done")).toEqual([{ t: "done", reason: "end" }]);
  });

  it("an Ollama stream without its done line is an error; done_reason length marks a string call cut", async () => {
    const s = await serve(({ n }, res) => {
      if (n === 0) return ndjson(res, [{ message: { role: "assistant", content: "Half an ans" }, done: false }]);
      ndjson(res, [
        { message: { role: "assistant", content: "", tool_calls: [{ function: { name: "write_file", arguments: '{"path":"x.ts","content":"ab' } }] }, done: false },
        { message: { role: "assistant", content: "" }, done: true, done_reason: "length", prompt_eval_count: 10, eval_count: 10 },
      ]);
    });
    const { eng, events } = engine(new OllamaModel(s.base, 8192));
    await eng.send("hi", []);
    expect(events.find((e) => e.t === "error")).toMatchObject({ message: expect.stringMatching(/closed before the reply finished/) });
    await eng.send("again", []);
    expect(toolResults(eng.messages)[0]?.content).toMatch(/output token limit/);
  });
});

describe("stalled streams", () => {
  /** One chunk of text, then only keepalive comments every 20 ms. */
  const keepalive = () =>
    serve((_r, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(`data: ${JSON.stringify(text("Let me look"))}\n\n`);
      const t = setInterval(() => res.write(": PROCESSING\n\n"), 20);
      res.on("close", () => clearInterval(t));
    });

  it("keepalive comments do not keep a stalled OpenAI stream open", async () => {
    const s = await keepalive();
    const { eng, events } = engine(new OpenAIModel(s.url, undefined, fetch, { idleMs: 150 }));
    await eng.send("hi", []);
    expect(events.find((e) => e.t === "error")).toMatchObject({ kind: "provider", message: expect.stringMatching(/sent no data for 0.15 s/) });
    expect(events.filter((e) => e.t === "done")).toEqual([{ t: "done", reason: "error" }]);
  });

  it("steady data is not a stall", async () => {
    const s = await serve((_r, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      let i = 0;
      const t = setInterval(() => {
        if (++i < 6) return res.write(`data: ${JSON.stringify(text(`part ${i} `))}\n\n`);
        clearInterval(t);
        res.end("data: [DONE]\n\n");
      }, 30);
    });
    // Five gaps of 30 ms, together longer than the idle limit, each well under it.
    const { eng, events } = engine(new OpenAIModel(s.url, undefined, fetch, { idleMs: 120 }));
    await eng.send("hi", []);
    expect(events.filter((e) => e.t === "done")).toEqual([{ t: "done", reason: "end" }]);
    expect(eng.messages.at(-1)?.content).toContain("part 5");
  });

  it("a silent Ollama stream times out too", async () => {
    const s = await serve((_r, res) => {
      res.writeHead(200, { "content-type": "application/x-ndjson" });
      res.write(JSON.stringify({ message: { content: "Thinking" }, done: false }) + "\n");
    });
    const { eng, events } = engine(new OllamaModel(s.base, 8192, fetch, { idleMs: 150 }));
    await eng.send("hi", []);
    expect(events.find((e) => e.t === "error")).toMatchObject({ message: expect.stringMatching(/sent no data/) });
  });

  it("Stop during a stall ends the turn as interrupted, not as an error", async () => {
    const s = await keepalive();
    const { eng, events } = engine(new OpenAIModel(s.url, undefined, fetch, { idleMs: 60_000 }));
    const p = eng.send("hi", []);
    await new Promise<void>((r) => {
      const t = setInterval(() => events.some((e) => e.t === "text") && (clearInterval(t), r()), 5);
    });
    eng.interrupt();
    await p;
    expect(events.some((e) => e.t === "error")).toBe(false);
    expect(events.filter((e) => e.t === "done")).toEqual([{ t: "done", reason: "interrupted" }]);
  });
});
