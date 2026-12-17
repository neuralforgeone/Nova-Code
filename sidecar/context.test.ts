// Keeping the context inside the window: the meter without a usage chunk, Ollama's
// num_ctx, and recovery from a context-length error. Servers are local (127.0.0.1).

import http from "node:http";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { NativeEngine } from "./native.ts";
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
const read = (p: string) => ({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: `c${Math.random()}`, type: "function", function: { name: "read_file", arguments: JSON.stringify({ path: p }) } }] } }] });
const isSummary = (body: any) => String(body.messages[0]?.content).startsWith("You summarize");

function engine(model: unknown, o: { window: number; compactAt: number; files?: Record<string, string> }) {
  const root = mkdtempSync(path.join(tmpdir(), "nova-ctx-"));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  for (const [k, v] of Object.entries(o.files ?? {})) writeFileSync(path.join(root, k), v);
  const events: AgentEvent[] = [];
  const eng = new NativeEngine(model as never, { model: "m", window: o.window, effort: "high", approvals: "full auto", root, compactAt: o.compactAt, env: process.env }, (e) => events.push(e));
  return { eng, events };
}

const big = Array.from({ length: 400 }, (_, i) => `line ${i} ` + "x".repeat(60)).join("\n");

describe("context without a usage chunk", () => {
  it("the meter follows the history and auto-compact fires", async () => {
    // Never sends usage, as a server that ignores stream_options does.
    const s = await serve(({ body }, res) => {
      if (isSummary(body)) return sse(res, [text("SUMMARY"), "[DONE]"]);
      const last = body.messages.at(-1);
      sse(res, last.role === "user" ? [read("big.txt"), "[DONE]"] : [text("read it"), "[DONE]"]);
    });
    const { eng, events } = engine(new OpenAIModel(s.url), { window: 20_000, compactAt: 0.5, files: { "big.txt": big } });
    await eng.send("turn 1", []);
    const first = events.filter((e) => e.t === "usage").at(-1) as Extract<AgentEvent, { t: "usage" }>;
    expect(first.usage.context).toBeGreaterThan(7_000);
    await eng.send("turn 2", []);
    expect(events.some((e) => e.t === "compacted" && e.auto)).toBe(true);
    expect(eng.messages.length).toBe(3);
  });
});

describe("auto-compact during a run", () => {
  it("compacts between steps of one turn once the context passes compactAt, and the turn goes on", async () => {
    let reads = 0;
    const s = await serve(({ body }, res) => {
      if (isSummary(body)) return sse(res, [text("SUMMARY: read big.txt twice so far"), "[DONE]"]);
      // Three reads in one turn, then the answer.
      if (reads < 3) {
        reads++;
        return sse(res, [read("big.txt"), "[DONE]"]);
      }
      sse(res, [text("done reading"), "[DONE]"]);
    });
    const { eng, events } = engine(new OpenAIModel(s.url), { window: 20_000, compactAt: 0.5, files: { "big.txt": big } });
    await eng.send("read big.txt three times", []);
    const compactedAt = events.findIndex((e) => e.t === "compacted" && e.auto);
    const doneAt = events.findIndex((e) => e.t === "done");
    expect(compactedAt).toBeGreaterThan(-1);
    // Inside the turn, not after it.
    expect(compactedAt).toBeLessThan(doneAt);
    expect(events.slice(0, compactedAt).filter((e) => e.t === "step" && e.kind === "read")).toHaveLength(3);
    expect(events.slice(compactedAt).some((e) => e.t === "text")).toBe(true);
    expect(events.at(-1)).toEqual({ t: "done", reason: "end" });
    // The call after the compaction starts from the summary and is told to go on.
    const after = s.bodies.filter((b) => !isSummary(b)).at(-1);
    expect(JSON.stringify(after.messages)).toContain("SUMMARY: read big.txt twice so far");
    expect(JSON.stringify(after.messages)).toContain("compacted during this task");
  });
});

describe("auto-compact during a run: failures and the turn's request", () => {
  it("a failed compaction is tried once per turn and shown", async () => {
    let reads = 0;
    const s = await serve(({ body }, res) => {
      if (isSummary(body)) return sse(res, [text(" "), "[DONE]"]);
      if (reads < 6) {
        reads++;
        return sse(res, [read("big.txt"), "[DONE]"]);
      }
      sse(res, [text("done"), "[DONE]"]);
    });
    const { eng, events } = engine(new OpenAIModel(s.url), { window: 100_000, compactAt: 0.1, files: { "big.txt": big } });
    await eng.send("read it six times", []);
    expect(s.bodies.filter(isSummary)).toHaveLength(1);
    expect(events.filter((e) => e.t === "error")).toEqual([expect.objectContaining({ message: expect.stringMatching(/Could not compact the conversation during the run/) })]);
    expect(events.at(-1)).toEqual({ t: "done", reason: "end" });
  });

  it("stops compacting for the turn when a compaction cannot bring the context under compactAt", async () => {
    let calls = 0;
    const s = await serve(({ body }, res) => {
      if (isSummary(body)) return sse(res, [text("SUMMARY"), "[DONE]"]);
      if (calls++ < 7) return sse(res, [read("big.txt"), "[DONE]"]);
      sse(res, [text("done"), "[DONE]"]);
    });
    // A request of about 4.9k tokens in a 20k window, compacting at 26%: the request alone keeps it over.
    const { eng, events } = engine(new OpenAIModel(s.url), { window: 20_000, compactAt: 0.26, files: { "big.txt": "line\n".repeat(50) } });
    await eng.send("x".repeat(19_600), []);
    expect(s.bodies.filter(isSummary).length).toBeLessThanOrEqual(1);
    expect(events.at(-1)).toEqual({ t: "done", reason: "end" });
  });

  it("the turn's own request goes on after the summary", async () => {
    let reads = 0;
    const s = await serve(({ body }, res) => {
      if (isSummary(body)) return sse(res, [text("SUMMARY"), "[DONE]"]);
      if (reads < 3) {
        reads++;
        return sse(res, [read("big.txt"), "[DONE]"]);
      }
      sse(res, [text("done"), "[DONE]"]);
    });
    const { eng } = engine(new OpenAIModel(s.url), { window: 20_000, compactAt: 0.5, files: { "big.txt": big } });
    await eng.send("count the lines of big.txt", []);
    const after = s.bodies.filter((b) => !isSummary(b)).at(-1);
    const last = after.messages.filter((m: { role: string }) => m.role === "user").at(-1);
    expect(JSON.stringify(last.content)).toContain("The request this turn started with:");
    expect(JSON.stringify(last.content)).toContain("count the lines of big.txt");
  });
});

describe("context-length errors", () => {
  const tooLong = (res: http.ServerResponse) => {
    res.writeHead(400, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: { message: "This model's maximum context length is 4096 tokens. However, your messages resulted in 5100 tokens.", code: "context_length_exceeded" } }));
  };
  // Many short lines: read_file cuts a single line at 2,000 characters.
  const file = { "dist.min.js": Array.from({ length: 300 }, (_, i) => `var a${i} = ${"1 + ".repeat(8)}1;`).join("\n") };
  /** Refuses any request over 10k chars; the first turn reads a 12k file. */
  const server = (o: { summary?: string; after?: (res: http.ServerResponse) => void } = {}) =>
    serve(({ body }, res) => {
      if (JSON.stringify(body).length > 10_000) return tooLong(res);
      if (isSummary(body)) return sse(res, [text(o.summary ?? "The user asked why the bundle is slow; it was read."), "[DONE]"]);
      const last = body.messages.at(-1);
      if (last.role === "user" && body.messages.length <= 2) return sse(res, [read("dist.min.js"), "[DONE]"]);
      if (o.after) return o.after(res);
      sse(res, [text("It is one long line."), "[DONE]"]);
    });

  it("compacts and retries the call once, and the session keeps working", async () => {
    const s = await server();
    const { eng, events } = engine(new OpenAIModel(s.url), { window: 4_096, compactAt: 0.85, files: file });
    await eng.send("why is the bundle slow?", []);
    expect(events.some((e) => e.t === "error")).toBe(false);
    expect(events.some((e) => e.t === "compacted" && e.auto)).toBe(true);
    expect(events.filter((e) => e.t === "done")).toEqual([{ t: "done", reason: "end" }]);
    expect(eng.messages.at(-1)).toMatchObject({ role: "assistant", content: "It is one long line." });
    // The retried call ends on a user message, never on the summary's acknowledgement.
    const retry = [...s.bodies].reverse().find((b) => !isSummary(b));
    expect(retry.messages.at(-1).role).toBe("user");
    const k = events.length;
    await eng.send("and now?", []);
    expect(events.slice(k).filter((e) => e.t === "done")).toEqual([{ t: "done", reason: "end" }]);
  });

  it("the summary request itself fits the window, however long the history got", async () => {
    // Window 4,096 tokens (about 16k chars). Each reply is 6k chars, so the fourth turn overflows it.
    const s = await serve(({ body }, res) => {
      if (JSON.stringify(body).length > 16_000) return tooLong(res);
      if (isSummary(body)) return sse(res, [text("SUMMARY"), "[DONE]"]);
      sse(res, [text("y".repeat(6_000)), "[DONE]"]);
    });
    const { eng, events } = engine(new OpenAIModel(s.url), { window: 4_096, compactAt: 0.99, files: {} });
    for (const t of ["one", "two", "three", "four"]) await eng.send(t, []);
    expect(events.some((e) => e.t === "error")).toBe(false);
    expect(events.some((e) => e.t === "compacted" && e.auto)).toBe(true);
    const sum = s.bodies.find(isSummary);
    expect(JSON.stringify(sum).length).toBeLessThanOrEqual(16_000);
    // The task stays in what gets summarized.
    expect(JSON.stringify(sum)).toContain("[user] one");
  });

  it("a second refusal after compacting is a clear error", async () => {
    const s = await server({ after: tooLong });
    const { eng, events } = engine(new OpenAIModel(s.url), { window: 4_096, compactAt: 0.85, files: file });
    await eng.send("why is the bundle slow?", []);
    expect(events.find((e) => e.t === "error")).toMatchObject({ message: expect.stringMatching(/does not fit this model's context window, even after compacting it/) });
    expect(events.filter((e) => e.t === "done")).toEqual([{ t: "done", reason: "error" }]);
    expect(s.bodies.filter(isSummary)).toHaveLength(1);
  });

  it("a failed compaction keeps the history and says so", async () => {
    const s = await server({ summary: " " });
    const { eng, events } = engine(new OpenAIModel(s.url), { window: 4_096, compactAt: 0.85, files: file });
    await eng.send("why is the bundle slow?", []);
    expect(events.find((e) => e.t === "error")).toMatchObject({ message: expect.stringMatching(/compacting it failed \(the model sent an empty summary/) });
    expect(eng.messages.some((m) => m.role === "tool" && m.content.includes("var a299 = 1 + "))).toBe(true);
  });

  it("Stop still works after the retry", async () => {
    const s = await server({
      after: (res) => {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(`data: ${JSON.stringify(text("Looking"))}\n\n`);
      },
    });
    const { eng, events } = engine(new OpenAIModel(s.url), { window: 4_096, compactAt: 0.85, files: file });
    const p = eng.send("why is the bundle slow?", []);
    await new Promise<void>((r) => {
      const t = setInterval(() => events.some((e) => e.t === "text") && (clearInterval(t), r()), 5);
    });
    eng.interrupt();
    await p;
    expect(events.filter((e) => e.t === "done")).toEqual([{ t: "done", reason: "interrupted" }]);
  });

  it("a rate limit worded as too many tokens is not compacted", async () => {
    const s = await serve((_r, res) => {
      res.writeHead(429, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "Too many tokens, please wait before trying again." } }));
    });
    const { eng, events } = engine(new OpenAIModel(s.url), { window: 4_096, compactAt: 0.85 });
    await eng.send("hi", []);
    await eng.send("hi", []);
    expect(s.bodies.filter(isSummary)).toHaveLength(0);
    expect(events.filter((e) => e.t === "error").map((e) => (e as { kind: string }).kind)).toEqual(["rate", "rate"]);
  });

  it("other errors are not retried", async () => {
    const s = await serve((_r, res) => {
      res.writeHead(500, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "internal error" } }));
    });
    const { eng, events } = engine(new OpenAIModel(s.url), { window: 4_096, compactAt: 0.85 });
    await eng.send("hi", []);
    await eng.send("hi", []);
    expect(s.bodies.filter(isSummary)).toHaveLength(0);
    expect(events.filter((e) => e.t === "error")).toHaveLength(2);
  });
});

describe("Ollama num_ctx", () => {
  it("is the window up to a 32k cap, and follows a window change", async () => {
    const s = await serve((_r, res) => {
      res.writeHead(200, { "content-type": "application/x-ndjson" });
      res.end(JSON.stringify({ message: { content: "ok" }, done: true, prompt_eval_count: 50, eval_count: 2 }) + "\n");
    });
    const { eng } = engine(new OllamaModel(s.base, 131_072), { window: 131_072, compactAt: 0.85 });
    await eng.send("hi", []);
    expect(s.bodies[0].options.num_ctx).toBe(32_768);
    eng.set({ window: 16_384 });
    await eng.send("again", []);
    expect(s.bodies[1].options.num_ctx).toBe(16_384);
  });
});
