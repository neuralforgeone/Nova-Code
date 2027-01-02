import { describe, expect, it } from "vitest";
import path from "node:path";
import { OllamaModel, OpenAIModel, listModels, toOllama, toOpenAI, type Fetch } from "./adapters.ts";
import { diffOps, unified, firstChangedLine } from "./diff.ts";
import { errorKind, isNarration, withAttachments, Waiters, Interrupted } from "./engine.ts";
import { NativeEngine, type ChatModel, type Chunk, type Msg } from "./native.ts";
import { Policy } from "./policy.ts";
import type { AgentEvent } from "./protocol.ts";
import { SdkMapper } from "./sdkmap.ts";
import { classOf, guardPath, sdkEnv } from "./sdk.ts";
import { globToRegExp, projectPath, summarizeRun } from "./tools.ts";
import { uuidv7 } from "./muse.ts";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";

const body = (lines: string[]) =>
  new ReadableStream<Uint8Array>({
    start(c) {
      const enc = new TextEncoder();
      // Split mid-line to prove the line reader buffers.
      const all = lines.join("\n") + "\n";
      c.enqueue(enc.encode(all.slice(0, 7)));
      c.enqueue(enc.encode(all.slice(7)));
      c.close();
    },
  });

function mockFetch(routes: Record<string, (init?: RequestInit) => Response>): Fetch & { calls: { url: string; init?: RequestInit }[] } {
  const calls: { url: string; init?: RequestInit }[] = [];
  const f = (async (url: string | URL, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    const k = Object.keys(routes).find((r) => String(url).includes(r));
    if (!k) return new Response("nope", { status: 404 });
    return routes[k](init);
  }) as Fetch & { calls: typeof calls };
  f.calls = calls;
  return f;
}

async function collect(it: AsyncIterable<Chunk>) {
  const out: Chunk[] = [];
  for await (const c of it) out.push(c);
  return out;
}

const req = (messages: Msg[]) => ({ model: "m", messages, tools: [] as [], effort: "high" as const, signal: new AbortController().signal });

describe("policy", () => {
  it("ask asks for edits and commands", () => {
    const p = new Policy("ask");
    expect(p.needsApproval("read")).toBe(false);
    expect(p.needsApproval("edit")).toBe(true);
    expect(p.needsApproval("command", "cargo test")).toBe(true);
    expect(p.needsApproval("question")).toBe(false);
  });
  it("auto edits asks only for commands; full auto asks nothing", () => {
    const p = new Policy("auto edits");
    expect(p.needsApproval("edit")).toBe(false);
    expect(p.needsApproval("command", "ls")).toBe(true);
    p.mode = "full auto";
    expect(p.needsApproval("command", "rm -rf x")).toBe(false);
    expect(p.needsApproval("other")).toBe(false);
  });
  it("always for this session remembers the exact command, until reset", () => {
    const p = new Policy("ask");
    p.remember("always", "command", "cargo  test");
    expect(p.needsApproval("command", "cargo test")).toBe(false);
    expect(p.needsApproval("command", "cargo test --release")).toBe(true);
    p.remember("once", "edit");
    expect(p.needsApproval("edit")).toBe(true);
    p.remember("always", "edit");
    expect(p.needsApproval("edit")).toBe(false);
    p.reset();
    expect(p.needsApproval("edit")).toBe(true);
    expect(p.needsApproval("command", "cargo test")).toBe(true);
  });
});

describe("tools", () => {
  it("keeps paths inside the project", () => {
    expect(projectPath("/p", "src/a.rs").rel).toBe("src/a.rs");
    expect(projectPath("/p", "..cache/x.ts").rel).toBe("..cache/x.ts");
    expect(() => projectPath("/p", "../etc/passwd")).toThrow(/outside/);
    expect(() => projectPath("/p", "src/../../x")).toThrow(/outside/);
    // An absolute path outside the project, in this OS's own form.
    const outside = process.platform === "win32" ? "C:/Windows/win.ini" : "/etc/passwd";
    expect(() => projectPath(process.cwd(), outside)).toThrow(/outside/);
    expect(() => projectPath(process.cwd(), path.resolve(process.cwd(), "..", "elsewhere", "x.txt"))).toThrow(/outside/);
  });
  it("globs like other tools", () => {
    expect(globToRegExp("*.rs").test("src/login.rs")).toBe(true);
    expect(globToRegExp("src/**/*.rs").test("src/auth/login.rs")).toBe(true);
    expect(globToRegExp("src/**/*.rs").test("src/login.rs")).toBe(true);
    expect(globToRegExp("src/*.rs").test("src/auth/login.rs")).toBe(false);
    expect(globToRegExp("*.{ts,tsx}").test("a/b.tsx")).toBe(true);
  });
  it("summarizes test runs", () => {
    expect(summarizeRun("test result: ok. 3 passed; 0 failed\ntest result: ok. 4 passed; 0 failed")).toBe("7 passed");
    expect(summarizeRun("test result: FAILED. 3 passed; 1 failed")).toBe("1 failed");
    expect(summarizeRun("built")).toBe("done");
  });
});

describe("diff", () => {
  it("makes hunks with line numbers", () => {
    const d = unified("a\nb\nc\nd\ne\nf\ng\nh\n", "a\nb\nc\nD\ne\nf\ng\nh\nI\n", 1);
    expect(d.added).toBe(2);
    expect(d.removed).toBe(1);
    expect(d.lines[0]).toEqual(["@", null, null, "@@ -3,3 +3,3 @@"]);
    expect(d.lines).toContainEqual(["-", 4, null, "d"]);
    expect(d.lines).toContainEqual(["+", null, 4, "D"]);
    expect(d.lines).toContainEqual(["+", null, 9, "I"]);
    expect(firstChangedLine(d.lines)).toBe(4);
  });
  it("handles new files and CRLF", () => {
    const d = unified("", "x\r\ny\r\n");
    expect(d.added).toBe(2);
    expect(d.lines.filter((l) => l[0] === "+").map((l) => l[3])).toEqual(["x", "y"]);
    expect(unified("same\n", "same\n").lines).toEqual([]);
  });
  it("stays quick and exact on long files", () => {
    const old = Array.from({ length: 20_000 }, (_, i) => `line ${i}`);
    const next = old.flatMap((l, i) => (i % 4 === 0 ? [`changed ${i}`] : i % 9 === 0 ? [] : [l]));
    const removed = old.filter((_, i) => i % 4 === 0 || i % 9 === 0).length;
    const t = performance.now();
    expect(unified(old.join("\n"), next.join("\n"))).toMatchObject({ added: 5000, removed });
    expect(unified("", old.join("\n").repeat(10))).toMatchObject({ added: 199_991, removed: 0 });
    expect(unified(old.join("\n"), old.map((l) => `new ${l}`).join("\n"))).toMatchObject({ added: 20_000, removed: 20_000 });
    expect(performance.now() - t).toBeLessThan(3000);
  });
  it("gives back both sides, whatever changed", () => {
    for (let seed = 1; seed < 40; seed++) {
      let x = seed;
      const rnd = (n: number) => (x = (x * 48271) % 2147483647) % n;
      const a = Array.from({ length: 3000 }, () => `w${rnd(seed % 2 ? 9000 : 300)}`);
      const b = a.flatMap((l) => (rnd(2) ? [l] : [`n${rnd(900)}`, l].slice(rnd(2))));
      const ops = diffOps(a, b);
      expect(ops.filter((o) => o[0] !== "+").map((o) => o[1])).toEqual(a);
      expect(ops.filter((o) => o[0] !== "-").map((o) => o[1])).toEqual(b);
    }
  });
});

describe("engine helpers", () => {
  it("narration is a short line before a tool", () => {
    expect(isNarration("Reading the handler.", true)).toBe(true);
    expect(isNarration("Reading the handler.", false)).toBe(false);
    expect(isNarration("a\n\nb", true)).toBe(false);
  });
  it("puts attachments before the text", () => {
    expect(withAttachments("fix it", [{ path: "a.rs", text: "fn a(){}" }])).toBe('<file path="a.rs">\nfn a(){}\n</file>\n\nfix it');
  });
  it("waiters reject on interrupt", async () => {
    const w = new Waiters<string>();
    const ctl = new AbortController();
    const p = w.wait("x", ctl.signal);
    ctl.abort();
    await expect(p).rejects.toBeInstanceOf(Interrupted);
    expect(w.resolve("x", "late")).toBe(false);
  });
  it("muse command ids are UUID v7", () => {
    expect(uuidv7(0x0190_0000_0000)).toMatch(/^01900000-0000-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});

describe("OpenAI-compatible adapter (mock HTTP)", () => {
  it("streams text, assembles tool call fragments, and reports usage", async () => {
    const f = mockFetch({
      "/chat/completions": () =>
        new Response(
          body([
            'data: {"choices":[{"delta":{"content":"Reading "}}]}',
            'data: {"choices":[{"delta":{"content":"first."}}]}',
            'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","function":{"name":"read_file","arguments":"{\\"pa"}}]}}]}',
            'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"th\\":\\"a.rs\\"}"}}]}}]}',
            'data: {"choices":[],"usage":{"prompt_tokens":900,"completion_tokens":12}}',
            "data: [DONE]",
          ]),
        ),
    });
    const m = new OpenAIModel("http://x/v1/", "k-123", f);
    const out = await collect(m.stream({ ...req([{ role: "user", content: "hi" }]), tools: [] }));
    expect(out).toEqual([
      { type: "text", delta: "Reading " },
      { type: "text", delta: "first." },
      { type: "usage", input: 900, output: 12 },
      { type: "tool_call", call: { id: "c1", name: "read_file", args: { path: "a.rs" } } },
    ]);
    expect(f.calls[0].url).toBe("http://x/v1/chat/completions");
    expect((f.calls[0].init!.headers as Record<string, string>).authorization).toBe("Bearer k-123");
  });
  it("maps history to the wire format", () => {
    const w = toOpenAI([
      { role: "assistant", content: "", toolCalls: [{ id: "c1", name: "glob", args: { pattern: "*" } }] },
      { role: "tool", toolCallId: "c1", name: "glob", content: "a.rs" },
    ]);
    expect(w[0]).toEqual({ role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "glob", arguments: '{"pattern":"*"}' } }] });
    expect(w[1]).toEqual({ role: "tool", tool_call_id: "c1", content: "a.rs" });
  });
  it("lists models and surfaces HTTP errors", async () => {
    const ok = mockFetch({ "/models": () => Response.json({ data: [{ id: "qwen", context_length: 32768 }, { id: "llama" }] }) });
    expect(await listModels({ id: "lm", kind: "openai", baseUrl: "http://localhost:1234/v1" }, ok)).toEqual([
      { id: "qwen", name: "qwen", window: 32768 },
      { id: "llama", name: "llama", window: undefined },
    ]);
    const bad = mockFetch({ "/models": () => new Response('{"error":"bad key"}', { status: 401 }) });
    await expect(listModels({ id: "o", kind: "openai", baseUrl: "http://x/v1", key: "k" }, bad)).rejects.toThrow(/401/);
  });
});

describe("Ollama adapter (mock HTTP)", () => {
  it("streams NDJSON with tool calls and counts", async () => {
    const f = mockFetch({
      "/api/chat": () =>
        new Response(
          body([
            '{"message":{"role":"assistant","content":"Looking."}}',
            '{"message":{"role":"assistant","content":"","tool_calls":[{"function":{"name":"glob","arguments":{"pattern":"**/*.rs"}}}]}}',
            '{"done":true,"prompt_eval_count":321,"eval_count":9}',
          ]),
        ),
    });
    const out = await collect(new OllamaModel("http://localhost:11434", 8192, f).stream(req([{ role: "user", content: "x" }])));
    expect(out).toEqual([
      { type: "text", delta: "Looking." },
      { type: "tool_call", call: { id: "call_1", name: "glob", args: { pattern: "**/*.rs" } } },
      { type: "usage", input: 321, output: 9 },
    ]);
    expect(JSON.parse(String(f.calls[0].init!.body)).options.num_ctx).toBe(8192);
    expect(toOllama([{ role: "tool", toolCallId: "1", name: "glob", content: "x" }])).toEqual([{ role: "tool", content: "x", tool_name: "glob" }]);
  });
  it("lists models with their context windows", async () => {
    const f = mockFetch({
      "/api/tags": () => Response.json({ models: [{ name: "qwen3:8b" }] }),
      "/api/show": () => Response.json({ model_info: { "qwen3.context_length": 40960 } }),
    });
    expect(await listModels({ id: "ollama", kind: "ollama" }, f)).toEqual([{ id: "qwen3:8b", name: "qwen3:8b", window: 40960 }]);
  });
});

describe("Anthropic model list (mock HTTP)", () => {
  it("pages through /v1/models with the key header", async () => {
    let page = 0;
    const f = mockFetch({
      "/v1/models": () =>
        Response.json(page++ === 0 ? { data: [{ id: "claude-opus-5-5", display_name: "Opus 5.5" }], has_more: true, last_id: "claude-opus-5-5" } : { data: [{ id: "claude-haiku-5-5", display_name: "Haiku 5.5", max_input_tokens: 400000 }], has_more: false }),
    });
    const ms = await listModels({ id: "anthropic", kind: "anthropic", key: "sk-ant-x" }, f);
    expect(ms).toEqual([
      { id: "claude-opus-5-5", name: "Opus 5.5", window: 1_000_000 },
      { id: "claude-haiku-5-5", name: "Haiku 5.5", window: 400000 },
    ]);
    expect((f.calls[0].init!.headers as Record<string, string>)["x-api-key"]).toBe("sk-ant-x");
    expect(f.calls[1].url).toContain("after_id=claude-opus-5-5");
    await expect(listModels({ id: "anthropic", kind: "anthropic" }, f)).rejects.toThrow(/No API key/);
  });

  it("knows the window of an id with one version number (claude-opus-5) when the list leaves it out", async () => {
    const f = mockFetch({
      "/v1/models": () =>
        Response.json({ data: ["claude-opus-5", "claude-sonnet-4-6", "claude-haiku-4-5-20251001", "claude-sonnet-4-5", "claude-3-5-sonnet-20241022", "claude-3-7-sonnet-20250219", "claude-sonnet-4-20250514"].map((id) => ({ id, display_name: id })), has_more: false }),
    });
    const ms = await listModels({ id: "anthropic", kind: "anthropic", key: "sk-ant-x" }, f);
    // The date is never read as a version.
    expect(ms.map((m) => m.window)).toEqual([1_000_000, 1_000_000, 200_000, 200_000, 200_000, 200_000, 200_000]);
  });
});

describe("SDK path", () => {
  it("never passes inherited credentials to the SDK process", () => {
    const env = sdkEnv({ PATH: "/bin", ANTHROPIC_API_KEY: "old", ANTHROPIC_AUTH_TOKEN: "t", CLAUDE_CODE_OAUTH_TOKEN: "o", GITHUB_TOKEN: "g", AWS_SECRET_ACCESS_KEY: "a" }, "sk-new", "/data/claude");
    expect(env).toEqual({ PATH: "/bin", ANTHROPIC_API_KEY: "sk-new", CLAUDE_CONFIG_DIR: "/data/claude", CLAUDE_AGENT_SDK_CLIENT_APP: "novacode/0.1.0" });
  });
  it("guards file tools to the project folder", () => {
    const root = process.cwd();
    expect(guardPath(root, "Read", { file_path: "src/a.ts" })).toBeNull();
    expect(guardPath(root, "Edit", { file_path: "../outside.txt" })).toMatch(/outside/);
    expect(guardPath(root, "Grep", { pattern: "x" })).toBeNull();
    expect(guardPath(root, "Bash", { command: "cat ../x" })).toBeNull(); // commands go through approvals instead
    expect(classOf("Write")).toBe("edit");
    expect(classOf("PowerShell")).toBe("command");
    expect(classOf("AskUserQuestion")).toBe("question");
  });
  it("maps SDK messages to NovaCode events", () => {
    const files: Record<string, string> = { "src/a.rs": "fn a() {}\n" };
    const m = new SdkMapper({ root: "C:/p", window: 1_000_000, readNow: (r) => files[r] ?? "" });
    const ev = (x: unknown) => m.map(x as SDKMessage);
    const out: AgentEvent[] = [];
    out.push(...ev({ type: "system", subtype: "init", session_id: "s-1" }));
    out.push(...ev({ type: "stream_event", parent_tool_use_id: null, event: { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } } }));
    out.push(...ev({ type: "stream_event", parent_tool_use_id: null, event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Editing a." } } }));
    out.push(...ev({ type: "stream_event", parent_tool_use_id: null, event: { type: "content_block_stop", index: 0 } }));
    out.push(...ev({ type: "stream_event", parent_tool_use_id: null, event: { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "t1", name: "Edit", input: {} } } }));
    m.noteBefore("t1", "C:/p/src/a.rs");
    out.push(...ev({ type: "assistant", parent_tool_use_id: null, message: { content: [{ type: "tool_use", id: "t1", name: "Edit", input: { file_path: "C:/p/src/a.rs", old_string: "a", new_string: "b" } }], usage: { input_tokens: 10, cache_read_input_tokens: 5000 } } }));
    files["src/a.rs"] = "fn b() {}\n";
    out.push(...ev({ type: "user", parent_tool_use_id: null, message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }] } }));
    out.push(...ev({ type: "system", subtype: "compact_boundary", compact_metadata: { trigger: "auto", pre_tokens: 900000, post_tokens: 40000 } }));
    out.push(...ev({ type: "result", subtype: "success", modelUsage: {} }));
    expect(out[0]).toEqual({ t: "checkpoint", state: { sdk: "s-1" } });
    expect(out).toContainEqual({ t: "text", id: expect.any(String), delta: "Editing a." });
    expect(out).toContainEqual({ t: "text_end", id: expect.any(String), narration: true });
    expect(out).toContainEqual({ t: "step", id: "t1", kind: "edit", target: "src/a.rs" });
    expect(out).toContainEqual({ t: "usage", usage: { context: 5010, cached: 5000, window: 1_000_000, output: expect.any(Number) } });
    const end = out.find((e) => e.t === "step_end") as Extract<AgentEvent, { t: "step_end" }>;
    expect(end.meta).toBe("+1 −1");
    expect(end.detail).toMatchObject({ kind: "diff", path: "src/a.rs", added: 1, removed: 1 });
    expect(out).toContainEqual({ t: "compacted", before: 900000, after: 40000, auto: true });
  });
  it("gives a restarted engine's text new ids, so a reply never joins an old one", () => {
    const start = { type: "stream_event", parent_tool_use_id: null, event: { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } } } as unknown as SDKMessage;
    const id = (m: SdkMapper) => (m.map(start).find((e) => e.t === "status") ? (m as unknown as { textId: string }).textId : "");
    const a = id(new SdkMapper({ root: "/p", window: 1000, readNow: () => "" }));
    const b = id(new SdkMapper({ root: "/p", window: 1000, readNow: () => "" }));
    expect(a).toMatch(/^tx/);
    expect(a).not.toBe(b);
  });
  it("maps subagent and command results", () => {
    const m = new SdkMapper({ root: "/p", window: 200000, readNow: () => "" });
    const ev = (x: unknown) => m.map(x as SDKMessage);
    const a = ev({ type: "assistant", parent_tool_use_id: null, message: { content: [{ type: "tool_use", id: "ag", name: "Agent", input: { description: "find callers" } }, { type: "tool_use", id: "b", name: "Bash", input: { command: "cargo test" } }] } });
    expect(a).toContainEqual({ t: "status", kind: "agent", target: "find callers" });
    expect(ev({ type: "assistant", parent_tool_use_id: "ag", message: { content: [{ type: "tool_use", id: "x", name: "Read", input: { file_path: "/p/a" } }] } })).toEqual([
      { t: "status", kind: "agent", target: "find callers" },
      { t: "sub", parent: "ag", line: { id: "x", k: "step", kind: "read", target: "a", state: "run", meta: "" } },
    ]);
    const r = ev({ type: "user", parent_tool_use_id: null, message: { content: [{ type: "tool_result", tool_use_id: "ag", content: [{ type: "text", text: "3 callers" }] }, { type: "tool_result", tool_use_id: "b", content: "test result: ok. 6 passed; 0 failed" }] } });
    expect(r).toContainEqual({ t: "status", kind: "agentread", target: "find callers" });
    expect(r).toContainEqual(expect.objectContaining({ t: "step_end", id: "ag", ok: true }));
    expect(r).toContainEqual(expect.objectContaining({ t: "step_end", id: "b", ok: true, meta: "6 passed" }));
  });
  it("gives an agent step the prompt the subagent was given, and no other step one", () => {
    const m = new SdkMapper({ root: "/p", window: 200000, readNow: () => "" });
    const ev = (x: unknown) => m.map(x as SDKMessage);
    const out = ev({ type: "assistant", parent_tool_use_id: null, message: { content: [{ type: "tool_use", id: "ag", name: "Agent", input: { description: "find callers", prompt: "  Find every call to login.  " } }, { type: "tool_use", id: "b", name: "Bash", input: { command: "ls", prompt: "x" } }] } });
    expect(out).toContainEqual({ t: "step", id: "ag", kind: "agent", target: "find callers", prompt: "Find every call to login." });
    expect(out).toContainEqual({ t: "step", id: "b", kind: "run", target: "ls" });
    const long = ev({ type: "assistant", parent_tool_use_id: null, message: { content: [{ type: "tool_use", id: "ag2", name: "Agent", input: { description: "d", prompt: "x".repeat(9000) } }] } });
    expect((long.find((e) => e.t === "step") as { prompt: string }).prompt).toHaveLength(8001);
  });
  it("keeps a background subagent's step open until its task_notification", () => {
    const m = new SdkMapper({ root: "/p", window: 200000, readNow: () => "" });
    const ev = (x: unknown) => m.map(x as SDKMessage);
    ev({ type: "assistant", parent_tool_use_id: null, message: { content: [{ type: "tool_use", id: "ag", name: "Agent", input: { description: "find callers", prompt: "…" } }] } });
    ev({ type: "system", subtype: "task_started", task_id: "k1", tool_use_id: "ag", description: "find callers", is_backgrounded: true });
    // The launch returns at once: not the end of the step.
    const launch = ev({ type: "user", parent_tool_use_id: null, message: { content: [{ type: "tool_result", tool_use_id: "ag", content: "Agent launched in the background." }] } });
    expect(launch.filter((e) => e.t === "step_end")).toEqual([]);
    expect(m.background()).toEqual([{ id: "ag", name: "find callers", task: "k1" }]);
    // Its own text and steps go to its log.
    const said = ev({ type: "assistant", parent_tool_use_id: "ag", message: { content: [{ type: "text", text: "Searching now." }, { type: "tool_use", id: "g", name: "Grep", input: { pattern: "login" } }] } });
    expect(said).toContainEqual({ t: "sub", parent: "ag", line: { id: expect.any(String), k: "text", text: "Searching now." } });
    expect(said).toContainEqual({ t: "sub", parent: "ag", line: { id: "g", k: "step", kind: "grep", target: "login", state: "run", meta: "" } });
    const found = ev({ type: "user", parent_tool_use_id: "ag", message: { content: [{ type: "tool_result", tool_use_id: "g", content: "a.ts\nb.ts" }] } });
    expect(found).toContainEqual({ t: "sub", parent: "ag", line: { id: "g", k: "step", kind: "grep", target: "login", state: "ok", meta: "2 matches" } });
    expect(found.filter((e) => e.t === "step_end")).toEqual([]);
    // The notification ends it.
    const end = ev({ type: "system", subtype: "task_notification", task_id: "k1", tool_use_id: "ag", status: "completed", output_file: "", summary: "3 callers" });
    expect(end).toContainEqual({ t: "step_end", id: "ag", ok: true, meta: "done", detail: { kind: "text", text: "3 callers" } });
    expect(m.background()).toEqual([]);
  });
  it("ends a stopped background subagent as failed, and ignores a launch result that comes after", () => {
    const m = new SdkMapper({ root: "/p", window: 200000, readNow: () => "" });
    const ev = (x: unknown) => m.map(x as SDKMessage);
    ev({ type: "assistant", parent_tool_use_id: null, message: { content: [{ type: "tool_use", id: "ag", name: "Agent", input: { description: "d", run_in_background: true } }] } });
    expect(ev({ type: "system", subtype: "task_notification", task_id: "k1", tool_use_id: "ag", status: "stopped", output_file: "", summary: "" })).toContainEqual(
      expect.objectContaining({ t: "step_end", id: "ag", ok: false, meta: "stopped" }),
    );
    expect(ev({ type: "user", parent_tool_use_id: null, message: { content: [{ type: "tool_result", tool_use_id: "ag", content: "launched" }] } })).toEqual([]);
  });
  it("ends a foreground subagent with its result, not its notification", () => {
    const m = new SdkMapper({ root: "/p", window: 200000, readNow: () => "" });
    const ev = (x: unknown) => m.map(x as SDKMessage);
    ev({ type: "assistant", parent_tool_use_id: null, message: { content: [{ type: "tool_use", id: "ag", name: "Agent", input: { description: "d", run_in_background: false } }] } });
    ev({ type: "system", subtype: "task_started", task_id: "k1", tool_use_id: "ag", description: "d", is_backgrounded: false });
    expect(ev({ type: "system", subtype: "task_notification", task_id: "k1", tool_use_id: "ag", status: "completed", output_file: "", summary: "s" })).toEqual([]);
    expect(ev({ type: "user", parent_tool_use_id: null, message: { content: [{ type: "tool_result", tool_use_id: "ag", content: "the answer" }] } })).toContainEqual(
      expect.objectContaining({ t: "step_end", id: "ag", ok: true, detail: { kind: "text", text: "the answer" } }),
    );
  });
  it("treats a subagent moved to the background later as a background one", () => {
    const m = new SdkMapper({ root: "/p", window: 200000, readNow: () => "" });
    const ev = (x: unknown) => m.map(x as SDKMessage);
    ev({ type: "assistant", parent_tool_use_id: null, message: { content: [{ type: "tool_use", id: "ag", name: "Agent", input: { description: "d" } }] } });
    ev({ type: "system", subtype: "task_started", task_id: "k1", tool_use_id: "ag", description: "d", is_backgrounded: false });
    ev({ type: "system", subtype: "task_updated", task_id: "k1", patch: { is_backgrounded: true } });
    expect(ev({ type: "user", parent_tool_use_id: null, message: { content: [{ type: "tool_result", tool_use_id: "ag", content: "running in the background" }] } }).filter((e) => e.t === "step_end")).toEqual([]);
    expect(m.background()).toEqual([{ id: "ag", name: "d", task: "k1" }]);
  });
});

class FakeModel implements ChatModel {
  input: number;
  constructor(input: number) {
    this.input = input;
  }
  async *stream(r: { tools: readonly unknown[] }): AsyncIterable<Chunk> {
    yield { type: "text", delta: r.tools.length ? "done" : "summary of it all" };
    yield { type: "usage", input: this.input, output: 3 };
  }
}

describe("compaction trigger", () => {
  const run = async (input: number, compactAt: number) => {
    const events: AgentEvent[] = [];
    const e = new NativeEngine(new FakeModel(input), { model: "m", window: 1000, effort: "high", approvals: "ask", root: process.cwd(), compactAt, env: {} }, (x) => events.push(x));
    await e.send("hello", []);
    return { events, e };
  };
  it("compacts after a turn that ends past the threshold", async () => {
    const { events, e } = await run(900, 0.85);
    const c = events.find((x) => x.t === "compacted") as Extract<AgentEvent, { t: "compacted" }>;
    expect(c).toMatchObject({ before: 900, auto: true });
    expect(e.messages[1].content).toContain("summary of it all");
    // The divider comes before done, so the thread shows it inside the run.
    expect(events.findIndex((x) => x.t === "compacted")).toBeLessThan(events.findIndex((x) => x.t === "done"));
  });
  it("leaves the history alone below it", async () => {
    const { events } = await run(500, 0.85);
    expect(events.some((x) => x.t === "compacted")).toBe(false);
  });
});

describe("model list errors", () => {
  it("says the server is not running instead of fetch failed", async () => {
    const down = (async () => {
      throw new TypeError("fetch failed");
    }) as unknown as Fetch;
    await expect(listModels({ id: "ollama", kind: "ollama" }, down)).rejects.toThrow("Could not reach http://localhost:11434. Is it running");
  });
});

describe("provider error kinds", () => {
  it("tells a missing model apart from a rejected key", () => {
    const meta = new Error("chat request failed: HTTP 404 The requested model was not found. It may not exist, or this API key may not have access to it. Check the model name; GET /v1/models lists the models this API key can use.");
    expect(errorKind(meta)).toBe("model");
    expect(errorKind(new Error("chat request failed: HTTP 401 Invalid API key"))).toBe("auth");
    expect(errorKind(new Error("chat request failed: HTTP 429 Too Many Requests"))).toBe("rate");
  });
});

describe("SDK errors", () => {
  it("turns a rejected key into one auth error card", () => {
    const m = new SdkMapper({ root: "/p", window: 200000, readNow: () => "" });
    const ev = (x: unknown) => m.map(x as SDKMessage);
    // Recorded from a real run with a fake key (apiKeySource was ANTHROPIC_API_KEY).
    const a = ev({ type: "assistant", parent_tool_use_id: null, error: "authentication_failed", message: { content: [{ type: "text", text: "Invalid API key · Fix external API key" }] } });
    const r = ev({ type: "result", subtype: "success", is_error: true, result: "Invalid API key · Fix external API key", modelUsage: {} });
    expect(a).toEqual([{ t: "error", kind: "auth", message: "Invalid API key · Fix external API key" }]);
    expect(r.filter((e) => e.t === "error")).toEqual([]);
    expect(ev({ type: "result", subtype: "success", is_error: true, result: "API Error: 429 rate limited", modelUsage: {} })).toContainEqual({ t: "error", kind: "rate", message: "API Error: 429 rate limited" });
  });
});

describe("command tool", () => {
  it("runs in the project folder and stops the whole process tree on interrupt", async () => {
    const { runTool } = await import("./tools.ts");
    const ok = await runTool(process.cwd(), { command: "echo nova-ok" }, new AbortController().signal, process.env);
    expect(ok.ok).toBe(true);
    expect(ok.detail).toMatchObject({ kind: "run", command: "echo nova-ok", code: 0 });
    expect((ok.detail as { output: string }).output).toContain("nova-ok");

    const ctl = new AbortController();
    const t0 = Date.now();
    const slow = process.platform === "win32" ? "Start-Sleep -Seconds 30" : "sleep 30";
    const p = runTool(process.cwd(), { command: slow }, ctl.signal, process.env);
    setTimeout(() => ctl.abort(), 300);
    const r = await p;
    expect(r.ok).toBe(false);
    expect(r.meta).toBe("stopped");
    expect(Date.now() - t0).toBeLessThan(10_000);
  }, 20_000);
});

describe("session", () => {
  it("answers /compact with done even when there is no engine", async () => {
    const { Session } = await import("./session.ts");
    const out: AgentEvent[] = [];
    const s = new Session("s", (_sid, e) => out.push(e));
    await s.handle({ c: "compact" });
    expect(out.at(-1)).toEqual({ t: "done", reason: "end" });
  });
  it("never shows the SDK engine's product name", async () => {
    const { unbrand } = await import("./sdk.ts");
    expect(unbrand("Claude Code returned an error result: x")).toBe("the agent engine returned an error result: x");
  });
});
