import { createRoot } from "solid-js";
import { describe, expect, it } from "vitest";
import type { AgentCommand, AgentEvent, Envelope } from "../../sidecar/protocol.ts";
import { DEFAULT_AGENT, newProviderId, resolveModel, sanitizeAgent, type AgentSettings } from "./agentcfg";
import type { AgentApi } from "./agentapi";
import { createChat } from "./chat";
import { createProviders } from "./providers";
import { renderMarkdown } from "./markdown";
import { chipText, editQueued, enqueue, removeQueued, restoreQueued, takeNext } from "./queue";
import { sanitizeSettings } from "./settings";
import { fuzzyFiles, fuzzyScore, mentionAt, mentionedFiles, parseSlash, slashMatches, slashQuery } from "./slash";
import { SUB_LOG, contextPct, emptyThread, persistHead, persistItem, reduce, restore, titleOf, userSends, type ThreadState } from "./thread";

/** The thread as its file holds it. */
const persistable = (s: ThreadState) => ({ ...persistHead(s), items: s.items.filter((i) => i.k !== "approval").map(persistItem) });

describe("thread reducer", () => {
  const run = (events: AgentEvent[]) => events.reduce((s, e) => reduce(s, e, 1000), userSends(emptyThread(), "add rate limiting", [], 0));

  it("streams text, ends narration, and keeps the status since the run started", () => {
    const s = run([
      { t: "status", kind: "reply" },
      { t: "text", id: "a", delta: "Reading " },
      { t: "text", id: "a", delta: "first." },
      { t: "text_end", id: "a", narration: true },
      { t: "status", kind: "read", target: "src/login.rs" },
    ]);
    expect(s.items[1]).toEqual({ k: "text", id: "a", text: "Reading first.", narration: true, open: false });
    expect(s.status).toEqual({ kind: "read", target: "src/login.rs", since: 0 });
  });
  it("tracks steps, approvals and questions", () => {
    let s = run([
      { t: "step", id: "s1", kind: "edit", target: "src/a.rs" },
      { t: "approval", id: "p1", tool: "edit", title: "edit a" },
      { t: "question", id: "q1", question: "How many?", options: [{ label: "5" }] },
    ]);
    expect(s.items.map((i) => i.k)).toEqual(["user", "step", "approval", "question"]);
    s = reduce(s, { t: "approval_end", id: "p1", decision: "once" }, 0);
    s = reduce(s, { t: "question_end", id: "q1", answer: "5" }, 0);
    s = reduce(s, { t: "step_end", id: "s1", ok: true, meta: "+3", detail: { kind: "text", text: "x" } }, 0);
    expect(s.items.map((i) => i.k)).toEqual(["user", "step", "question"]);
    expect(s.items[1]).toMatchObject({ state: "ok", meta: "+3" });
    expect(s.items[2]).toMatchObject({ done: true, answer: "5" });
  });
  it("collects a subagent's lines on its agent step while it keeps running", () => {
    let s = run([
      { t: "step", id: "ag", kind: "agent", target: "find callers" },
      { t: "sub", parent: "ag", line: { id: "x1", k: "text", text: "Searching." } },
      { t: "sub", parent: "ag", line: { id: "g", k: "step", kind: "grep", target: "login", state: "run", meta: "" } },
      { t: "sub", parent: "ag", line: { id: "g", k: "step", kind: "grep", target: "login", state: "ok", meta: "2 matches" } },
      { t: "sub", parent: "nope", line: { id: "x2", k: "text", text: "lost" } },
    ]);
    expect(s.items[1]).toMatchObject({ state: "run", log: [{ id: "x1", k: "text", text: "Searching." }, { id: "g", state: "ok", meta: "2 matches" }] });
    for (let i = 0; i < SUB_LOG + 5; i++) s = reduce(s, { t: "sub", parent: "ag", line: { id: `n${i}`, k: "text", text: String(i) } }, 0);
    const log = (s.items[1] as { log: { id: string }[] }).log;
    expect(log).toHaveLength(SUB_LOG);
    expect(log[log.length - 1].id).toBe(`n${SUB_LOG + 4}`);
    expect(persistable(s).items[1]).toMatchObject({ log: expect.any(Array) });
  });
  it("keeps an agent step's prompt, and survives a save and restore", () => {
    const s = run([{ t: "step", id: "ag", kind: "agent", target: "find callers", prompt: "Find every call to login." }, { t: "step", id: "r", kind: "run", target: "ls" }]);
    expect(s.items[1]).toMatchObject({ k: "step", prompt: "Find every call to login." });
    expect(s.items[2]).not.toHaveProperty("prompt");
    expect(restore(persistable(s)).items[1]).toMatchObject({ prompt: "Find every call to login." });
  });
  it("interrupt closes open steps and says what happened", () => {
    const s = run([{ t: "step", id: "s1", kind: "run", target: "cargo test" }, { t: "approval", id: "p", tool: "command", title: "x" }, { t: "done", reason: "interrupted" }]);
    expect(s.running).toBe(false);
    expect(s.status).toBeNull();
    expect(s.items.find((i) => i.k === "step")).toMatchObject({ state: "fail", meta: "stopped" });
    expect(s.items.some((i) => i.k === "approval")).toBe(false);
    expect(s.items.at(-1)).toMatchObject({ k: "note" });
  });
  it("a usage event without the cache count keeps the last one", () => {
    const s = run([{ t: "usage", usage: { context: 40000, window: 200000, output: 5, cached: 30000 } }, { t: "usage", usage: { context: 42000, window: 200000, output: 9 } }]);
    expect(s.usage).toEqual({ context: 42000, window: 200000, output: 9, cached: 30000 });
    const z = run([{ t: "usage", usage: { context: 40000, window: 200000, output: 5, cached: 30000 } }, { t: "usage", usage: { context: 0, window: 200000, output: 9 } }]);
    expect(z.usage).toEqual({ context: 40000, window: 200000, output: 9, cached: 30000 });
  });
  it("usage keeps the last real context and compaction adds a divider", () => {
    let s = run([{ t: "usage", usage: { context: 40000, window: 200000, output: 5 } }, { t: "usage", usage: { context: 0, window: 200000, output: 9 } }]);
    expect(s.usage).toEqual({ context: 40000, window: 200000, output: 9 });
    expect(contextPct(s.usage)).toBe(20);
    s = reduce(s, { t: "compacted", before: 40000, after: 4000, auto: false }, 0);
    expect(s.items.at(-1)).toMatchObject({ k: "divider", before: 40000, after: 4000 });
    expect(contextPct(s.usage)).toBe(2);
  });
  it("persists settled items and restores them", () => {
    const s = run([{ t: "step", id: "s1", kind: "read", target: "a" }, { t: "approval", id: "p", tool: "edit", title: "x" }, { t: "checkpoint", state: { native: [1] } }]);
    const p = JSON.parse(JSON.stringify(persistable(s)));
    expect(p.items.some((i: { k: string }) => i.k === "approval")).toBe(false);
    const r = restore(p);
    expect(r.items[1]).toMatchObject({ k: "step", state: "fail" });
    expect(r.resume).toEqual({ native: [1] });
    expect(r.running).toBe(false);
    expect(titleOf(r.items)).toBe("add rate limiting");
    expect(restore("garbage").items).toEqual([]);
  });
});

describe("slash commands and @ mentions", () => {
  it("offers commands while typing one", () => {
    expect(slashQuery("/co")).toBe("/co");
    expect(slashQuery("/compact now")).toBeNull();
    expect(slashQuery("a /co")).toBeNull();
    expect(slashMatches("/c").map((c) => c.name)).toEqual(["/compact", "/clear"]);
    expect(parseSlash("/effort max")).toEqual({ name: "/effort", arg: "max" });
    expect(parseSlash("/compact")).toEqual({ name: "/compact", arg: "" });
    expect(parseSlash("/nope")).toBeNull();
    expect(parseSlash("fix /compact")).toBeNull();
  });
  it("finds the mention under the caret", () => {
    expect(mentionAt("look at @src/lo", 15)).toEqual({ start: 8, query: "src/lo" });
    expect(mentionAt("email a@b.c", 11)).toBeNull();
    expect(mentionAt("@", 1)).toEqual({ start: 0, query: "" });
  });
  it("ranks files fuzzily, file names first", () => {
    const files = ["src/auth/login.rs", "src/logger.rs", "tests/login_test.rs", "docs/LOGIN.md", "Cargo.toml"];
    expect(fuzzyScore("xyz", "src/login.rs")).toBe(-1);
    expect(fuzzyFiles("login.rs", files)[0]).toBe("src/auth/login.rs");
    expect(fuzzyFiles("lgn", files)).toContain("tests/login_test.rs");
    expect(fuzzyFiles("", files, 2)).toHaveLength(2);
    // Letters in a row score higher than scattered ones.
    const many = ["src/lib/tabs.test.ts", "sidecar/tools-hardening.test.ts", "src-tauri/src/tree.rs", "src/lib/browser-state.test.ts", "src/state.ts", "src/lib/statebar.ts"];
    expect(fuzzyFiles("state", many).slice(0, 3)).toEqual(["src/state.ts", "src/lib/statebar.ts", "src/lib/browser-state.test.ts"]);
    expect(fuzzyFiles("lib/st", many)[0]).toBe("src/lib/statebar.ts");
  });
  it("collects mentioned files that exist", () => {
    const set = new Set(["src/login.rs", "Cargo.toml"]);
    expect(mentionedFiles("see @src/login.rs, and @Cargo.toml. not @nope.rs", set)).toEqual(["src/login.rs", "Cargo.toml"]);
  });
});

describe("follow-up queue", () => {
  it("adds, edits, removes and drains in order", () => {
    let q = enqueue([], "first");
    q = enqueue(q, "  ");
    q = enqueue(q, "second");
    expect(q.map((x) => x.text)).toEqual(["first", "second"]);
    q = editQueued(q, q[0].id, "first, changed");
    expect(q[0].text).toBe("first, changed");
    q = editQueued(q, q[1].id, "");
    expect(q).toHaveLength(1);
    const [next, rest] = takeNext(enqueue(q, "third"));
    expect(next?.text).toBe("first, changed");
    expect(rest.map((x) => x.text)).toEqual(["third"]);
    expect(removeQueued(rest, rest[0].id)).toEqual([]);
    expect(chipText("x".repeat(60))).toHaveLength(39);
  });
  it("reads queued entries back from the chat file with image references only", () => {
    const img = { file: "s/1", mime: "image/png", name: "a.png" };
    expect(restoreQueued({ id: "q1", text: "hi" })).toEqual({ id: "q1", text: "hi" });
    expect(restoreQueued({ id: "q1", text: "hi", carry: { files: ["a.ts", 3], extras: [], images: [{ ...img, url: "data:x" }, { file: 1 }] } })).toEqual({ id: "q1", text: "hi", carry: { files: ["a.ts"], extras: [], images: [img] } });
    expect(restoreQueued({ id: "q1", text: "hi", carry: { files: [], extras: [], images: [] } })).toEqual({ id: "q1", text: "hi" });
    expect(restoreQueued({ text: "no id" })).toBeNull();
  });
});

describe("agent settings", () => {
  it("never keeps a key and sanitizes the rest", () => {
    const a = sanitizeAgent({
      providers: [
        { id: "anthropic", kind: "anthropic", name: "Anthropic", hasKey: true, key: "sk-ant-secret", apiKey: "x", models: [{ id: "claude-opus-5-5", name: "Opus 5.5" }] },
        { id: "bad id!", kind: "openai" },
        { id: "o", kind: "evil" },
      ],
      effort: "max",
      approvals: "nope",
      compactAt: 2,
    });
    expect(JSON.stringify(a)).not.toContain("secret");
    // Full auto reaches files outside the project unless the user switched it off; a broken value is off.
    expect(a.outsideFolder).toBe(true);
    expect(sanitizeAgent({ outsideFolder: false }).outsideFolder).toBe(false);
    expect(sanitizeAgent({ outsideFolder: "yes" }).outsideFolder).toBe(false);
    expect(sanitizeAgent({ outsideFolder: true }).outsideFolder).toBe(true);
    // On by default. Broken values count as off.
    expect(a.projectMap).toBe(true);
    expect(sanitizeAgent({ projectMap: false }).projectMap).toBe(false);
    expect(sanitizeAgent({ projectMap: "yes" }).projectMap).toBe(false);
    expect(sanitizeAgent({ projectMap: true }).projectMap).toBe(true);
    expect(a.providers).toHaveLength(1);
    expect(a.providers[0].models[0]).toEqual({ id: "claude-opus-5-5", name: "Opus 5.5", window: undefined, on: true });
    expect(a.effort).toBe("max");
    expect(a.approvals).toBe("ask");
    expect(a.compactAt).toBe(0.98);
    expect(sanitizeSettings({}).agent).toEqual({ ...DEFAULT_AGENT, providers: [] });
  });
  it("defaults to Opus 5.5 with high effort", () => {
    const a: AgentSettings = {
      ...DEFAULT_AGENT,
      providers: [
        { id: "ollama", preset: "ollama", kind: "ollama", name: "Ollama", hasKey: false, models: [{ id: "qwen", name: "qwen", on: true }] },
        { id: "anthropic", preset: "anthropic", kind: "anthropic", name: "Anthropic", hasKey: true, models: [{ id: "claude-haiku-5-5", name: "Haiku", on: true }, { id: "claude-opus-5-5", name: "Opus 5.5", on: true }] },
      ],
    };
    expect(DEFAULT_AGENT.effort).toBe("high");
    expect(resolveModel(a)?.model.id).toBe("claude-opus-5-5");
    expect(resolveModel({ ...a, model: { provider: "ollama", id: "qwen" } })?.model.id).toBe("qwen");
    expect(newProviderId("custom", a.providers)).toBe("custom-2");
    expect(newProviderId("ollama", a.providers)).toBe("ollama-2");
  });
});

describe("markdown", () => {
  it("escapes HTML and renders the basics", () => {
    const h = renderMarkdown("Hi <b>x</b> **bold** `src/login.rs`\n\n- one\n- two\n\n```rust\nfn a() {}\n```");
    expect(h).not.toContain("<b>x</b>");
    expect(h).toContain("&lt;b&gt;x&lt;/b&gt;");
    expect(h).toContain("<b>bold</b>");
    expect(h).toContain('data-path="src/login.rs"');
    expect(h).toContain("<ul><li>one</li><li>two</li></ul>");
    expect(h).toMatch(/<span class="lang">rust<\/span><button [^>]*class="cpy"[^>]*>copy<\/button><pre><code>fn a\(\) \{\}<\/code><\/pre>/);
    expect(renderMarkdown('[x](javascript:alert(1))')).not.toContain("<a");
  });
});

function fakeApi() {
  const sent: Envelope<AgentCommand>[] = [];
  let cb: (e: Envelope<AgentEvent>) => void = () => {};
  const secrets = new Map<string, string>();
  const saved: string[] = [];
  const api: AgentApi = {
    attach: async (f) => void (cb = f),
    send: async (c) => {
      sent.push(c);
      if (c.c === "listModels") queueMicrotask(() => cb({ sid: c.sid, t: "models", provider: c.provider.id, models: [{ id: "claude-opus-5-5", name: "Opus 5.5" }] }));
    },
    secretSet: async (p, k) => void secrets.set(p, k),
    secretDelete: async (p) => void secrets.delete(p),
    secretHas: async (p) => secrets.has(p),
    chatLoad: async () => null,
    chatSave: async (_r, d) => void saved.push(d), chatSetAside: async () => {},
    listFiles: async () => ["src/login.rs"],
  };
  return { api, sent, secrets, saved, emit: (e: AgentEvent, sid: string) => cb({ sid, ...e } as Envelope<AgentEvent>) };
}

/** A chat and the providers store over one fake API, events routed as the session store does. */
function makeChat(o: { fileText?: (p: string) => Promise<string | null> } = {}) {
  const f = fakeApi();
  let agent: AgentSettings = { ...DEFAULT_AGENT, providers: [] };
  const toasts: string[] = [];
  const { chat, providers } = createRoot(() => {
    const providers = createProviders({ api: f.api, agent: () => agent, setAgent: (a) => (agent = a) });
    const chat = createChat({
      api: f.api,
      sid: "s-test",
      agent: () => agent,
      setAgent: (a) => (agent = a),
      root: () => "C:/work/nova-api",
      fileText: o.fileText ?? (async () => null),
      toast: (t) => toasts.push(t),
      ui: { openModelPicker: () => toasts.push("picker"), openApprovals: () => {}, openHelp: () => {}, openProviders: () => toasts.push("providers") },
      now: () => 0,
    });
    return { chat, providers };
  });
  const listen = async () => {
    await f.api.attach((e) => {
      if (!providers.onEvent(e)) chat.onEvent(e);
    });
    await chat.load();
  };
  return { f, chat, providers, toasts, agent: () => agent, listen };
}

describe("chat store", () => {
  it("adds a provider: key to the keychain, models loaded, nothing secret in settings", async () => {
    const { f, providers, agent, listen } = makeChat();
    await listen();
    expect(await providers.addProvider("anthropic", { key: "sk-ant-sentinel" })).toBeNull();
    expect(f.secrets.get("anthropic")).toBe("sk-ant-sentinel");
    expect(JSON.stringify(agent())).not.toContain("sentinel");
    expect(agent().providers[0]).toMatchObject({ id: "anthropic", hasKey: true, models: [{ id: "claude-opus-5-5", on: true }] });
    expect(f.sent.find((c) => c.c === "listModels")).toEqual({ sid: "settings", c: "listModels", provider: { id: "anthropic", kind: "anthropic", baseUrl: undefined } });
    expect(await providers.addProvider("openai", {})).toBe("Paste a key first.");
  });

  it("starts the session with effort high and Opus, sends @ files as context, and queues follow-ups", async () => {
    const { f, chat, providers, listen } = makeChat({ fileText: async (p) => (p === "src/login.rs" ? "fn login() {}" : null) });
    await listen();
    await chat.refreshFiles();
    await providers.addProvider("anthropic", { key: "k-123456789" });
    expect(await chat.send("look at @src/login.rs")).toBe(true);
    const start = f.sent.find((c) => c.c === "start") as Extract<AgentCommand, { c: "start" }>;
    expect(start).toMatchObject({ sid: "s-test", model: "claude-opus-5-5", effort: "high", approvals: "ask", root: "C:/work/nova-api", compactAt: 0.85, provider: { id: "anthropic", kind: "anthropic" } });
    expect(JSON.stringify(start)).not.toContain("k-123456789");
    expect(f.sent.find((c) => c.c === "send")).toMatchObject({ text: "look at @src/login.rs", attachments: [{ path: "src/login.rs", text: "fn login() {}" }] });
    expect(chat.thread().running).toBe(true);

    expect(await chat.send("and add tests", { later: true })).toBe(true);
    expect(chat.queue().map((q) => q.text)).toEqual(["and add tests"]);
    f.emit({ t: "done", reason: "end" }, chat.sid);
    expect(chat.thread().running).toBe(false);
    await new Promise((r) => setTimeout(r, 400));
    expect(f.sent.filter((c) => c.c === "send").map((c) => (c as { text: string }).text)).toEqual(["look at @src/login.rs", "and add tests"]);
    expect(chat.queue()).toEqual([]);
  });

  it("routes slash commands and ignores other sessions' events", async () => {
    const { f, chat, toasts, listen } = makeChat();
    await listen();
    await chat.send("/model");
    expect(toasts).toContain("picker");
    await chat.send("/effort xhigh");
    await chat.send("/rewind");
    // A chat outside a session store has nothing to rewind with; it says so.
    expect(toasts).toContain("Open a session to rewind it");
    f.emit({ t: "text", id: "x", delta: "not mine" }, "other-session");
    expect(chat.thread().items).toEqual([]);
    expect(f.sent.some((c) => c.c === "send")).toBe(false);
  });

  it("interrupt and approvals go to the sidecar", async () => {
    const { f, chat, providers, listen } = makeChat();
    await listen();
    await providers.addProvider("anthropic", { key: "k-123456789" });
    await chat.send("go");
    chat.approve("ap1", "always");
    chat.answer("q1", null);
    chat.approve("ap2", "project");
    await chat.interrupt();
    expect(f.sent.slice(-4)).toEqual([
      { sid: chat.sid, c: "approve", id: "ap1", decision: "always" },
      { sid: chat.sid, c: "answer", id: "q1", answer: null },
      { sid: chat.sid, c: "approve", id: "ap2", decision: "project" },
      { sid: chat.sid, c: "interrupt" },
    ]);
  });
});

describe("chat store: stops, errors and restarts", () => {
  it("keeps queued follow-ups after a stop instead of sending them", async () => {
    const { f, chat, providers, listen } = makeChat();
    await listen();
    await providers.addProvider("anthropic", { key: "k-123456789" });
    await chat.send("go");
    await chat.send("then this");
    f.emit({ t: "done", reason: "interrupted" }, chat.sid);
    await new Promise((r) => setTimeout(r, 400));
    expect(f.sent.filter((c) => c.c === "send")).toHaveLength(1);
    expect(chat.queue().map((q) => q.text)).toEqual(["then this"]);
  });

  it("shows a run the engine started by itself, and ends it with its done", async () => {
    const { f, chat, providers, listen } = makeChat();
    await listen();
    await providers.addProvider("anthropic", { key: "k-123456789" });
    await chat.send("go");
    f.emit({ t: "done", reason: "end" }, chat.sid);
    expect(chat.thread().running).toBe(false);
    f.emit({ t: "woke" }, chat.sid);
    expect(chat.thread().running).toBe(true);
    f.emit({ t: "status", kind: "reply" }, chat.sid);
    f.emit({ t: "text", id: "w1", delta: "The build passed." }, chat.sid);
    expect(chat.thread().status?.kind).toBe("reply");
    f.emit({ t: "done", reason: "end" }, chat.sid);
    expect(chat.thread().running).toBe(false);
    expect(chat.thread().status).toBeNull();
    expect(chat.thread().items.at(-1)).toMatchObject({ k: "text", text: "The build passed.", open: false });
  });

  it("a status that comes after the run ended does not stay on screen", async () => {
    const { f, chat, providers, listen } = makeChat();
    await listen();
    await providers.addProvider("anthropic", { key: "k-123456789" });
    await chat.send("go");
    f.emit({ t: "status", kind: "reply" }, chat.sid);
    expect(chat.thread().status?.kind).toBe("reply");
    f.emit({ t: "done", reason: "end" }, chat.sid);
    f.emit({ t: "status", kind: "reply" }, chat.sid);
    expect(chat.thread().status).toBeNull();
  });

  it("starts the session again after the sidecar died while idle", async () => {
    const { f, chat, providers, listen } = makeChat();
    await listen();
    await providers.addProvider("anthropic", { key: "k-123456789" });
    await chat.send("first");
    f.emit({ t: "done", reason: "end" }, chat.sid);
    // The process ends while nothing runs.
    f.emit({ t: "error", kind: "internal", message: "The agent process stopped." }, "*");
    f.emit({ t: "done", reason: "error" }, "*");
    expect(chat.thread().items.some((i) => i.k === "error")).toBe(false);
    await chat.send("second");
    expect(f.sent.filter((c) => c.c === "start")).toHaveLength(2);
  });
});
