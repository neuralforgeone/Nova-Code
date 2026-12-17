import { createRoot } from "solid-js";
import { describe, expect, it } from "vitest";
import type { AgentCommand, AgentEvent, Envelope } from "../../sidecar/protocol.ts";
import { DEFAULT_AGENT, type AgentSettings } from "./agentcfg";
import type { AgentApi } from "./agentapi";
import { createChat } from "./chat";
import { canResume, carryOver, emptyThread, reduce, userSends } from "./thread";

describe("provider switch keeps the context", () => {
  it("builds a short text version of the thread", () => {
    let s = userSends(emptyThread(), "add rate limiting", ["src/login.rs"], 0);
    s = reduce(s, { t: "text", id: "a", delta: "Reading first." }, 0);
    s = reduce(s, { t: "text_end", id: "a", narration: true }, 0);
    s = reduce(s, { t: "step", id: "s", kind: "run", target: "cargo test" }, 0);
    s = reduce(s, { t: "step_end", id: "s", ok: true, meta: "8 passed", detail: { kind: "run", command: "cargo test", output: "LOTS OF OUTPUT", code: 0 } }, 0);
    s = reduce(s, { t: "question", id: "q", question: "How many?", options: [] }, 0);
    s = reduce(s, { t: "question_end", id: "q", answer: "5" }, 0);
    const c = carryOver(s.items);
    expect(c).toBe('User: add rate limiting (attached: src/login.rs)\nNovaCode (step): Reading first.\n  [run cargo test: 8 passed]\n  [asked "How many?" → 5]');
    expect(c).not.toContain("LOTS OF OUTPUT");
    expect(canResume({ native: [1] }, "ollama")).toBe(true);
    expect(canResume({ native: [1] }, "anthropic")).toBe(false);
    expect(canResume({ sdk: "id" }, "anthropic")).toBe(true);
    expect(canResume({ sdk: null }, "anthropic")).toBe(false);
  });

  it("sends the thread to another engine and resumes within the same engine family", async () => {
    const sent: Envelope<AgentCommand>[] = [];
    let cb: (e: Envelope<AgentEvent>) => void = () => {};
    const api: AgentApi = {
      attach: async (f) => void (cb = f),
      send: async (c) => void sent.push(c),
      secretSet: async () => {},
      secretDelete: async () => {},
      secretHas: async () => true,
      chatLoad: async () => null,
      chatSave: async () => {}, chatSetAside: async () => {},
      listFiles: async () => [],
    };
    const emit = (e: AgentEvent, sid: string) => cb({ sid, ...e } as Envelope<AgentEvent>);
    let agent: AgentSettings = {
      ...DEFAULT_AGENT,
      providers: [
        { id: "ollama", preset: "ollama", kind: "ollama", name: "Ollama", hasKey: false, models: [{ id: "qwen", name: "qwen", on: true }] },
        { id: "lmstudio", preset: "lmstudio", kind: "openai", name: "LM Studio", baseUrl: "http://localhost:1234/v1", hasKey: false, models: [{ id: "gemma", name: "gemma", on: true }] },
        { id: "anthropic", preset: "anthropic", kind: "anthropic", name: "Anthropic", hasKey: true, models: [{ id: "claude-opus-5-5", name: "Opus 5.5", on: true }] },
      ],
      model: { provider: "ollama", id: "qwen" },
    };
    const chat = createRoot(() =>
      createChat({
        api,
        sid: "s-test",
        agent: () => agent,
        setAgent: (a) => (agent = a),
        root: () => "C:/work/nova-api",
        fileText: async () => null,
        toast: () => {},
        ui: { openModelPicker: () => {}, openApprovals: () => {}, openHelp: () => {}, openProviders: () => {} },
        now: () => 0,
      }),
    );
    await chat.listen();
    await chat.load();
    const lastStart = () => sent.filter((c) => c.c === "start").at(-1) as Extract<AgentCommand, { c: "start" }>;

    await chat.send("add rate limiting");
    expect(lastStart().carry).toBeUndefined(); // nothing to carry yet
    emit({ t: "text", id: "t", delta: "Added it." }, chat.sid);
    emit({ t: "text_end", id: "t", narration: false }, chat.sid);
    emit({ t: "checkpoint", state: { native: [{ role: "system", content: "s" }, { role: "user", content: "add rate limiting" }] } }, chat.sid);
    emit({ t: "done", reason: "end" }, chat.sid);

    // Another native provider picks the native history up directly.
    chat.pickModel("lmstudio", "gemma");
    await chat.send("and tests");
    expect(lastStart()).toMatchObject({ provider: { id: "lmstudio" }, resume: { native: expect.any(Array) } });
    expect(lastStart().carry).toBeUndefined();
    emit({ t: "done", reason: "end" }, chat.sid);

    // Anthropic cannot read native history: it gets the thread as text.
    chat.pickModel("anthropic", "claude-opus-5-5");
    await chat.send("now explain it");
    expect(lastStart().resume).toBeUndefined();
    expect(lastStart().carry).toContain("User: add rate limiting");
    expect(lastStart().carry).toContain("NovaCode: Added it.");
    expect(lastStart().carry).toContain("User: and tests");
  });

  it("carries the turns before the message being sent, even when setup steps come after it", async () => {
    const sent: Envelope<AgentCommand>[] = [];
    let cb: (e: Envelope<AgentEvent>) => void = () => {};
    const api: AgentApi = { attach: async (f) => void (cb = f), send: async (c) => void sent.push(c), secretSet: async () => {}, secretDelete: async () => {}, secretHas: async () => true, chatLoad: async () => null, chatSave: async () => {}, chatSetAside: async () => {}, listFiles: async () => [] };
    const emit = (e: AgentEvent) => cb({ sid: "s-wt", ...e } as Envelope<AgentEvent>);
    let agent: AgentSettings = {
      ...DEFAULT_AGENT,
      providers: [
        { id: "ollama", preset: "ollama", kind: "ollama", name: "Ollama", hasKey: false, models: [{ id: "qwen", name: "qwen", on: true }] },
        { id: "anthropic", preset: "anthropic", kind: "anthropic", name: "Anthropic", hasKey: true, models: [{ id: "claude-opus-5-5", name: "Opus 5.5", on: true }] },
      ],
      model: { provider: "ollama", id: "qwen" },
    };
    let n = 0;
    const chat = createRoot(() =>
      createChat({
        api, sid: "s-wt", agent: () => agent, setAgent: (a) => (agent = a), root: () => "C:/work/nova-api", fileText: async () => null, toast: () => {},
        ui: { openModelPicker: () => {}, openApprovals: () => {}, openHelp: () => {}, openProviders: () => {} },
        now: () => 0,
        // Like a worktree being made: setup steps land in the thread after the message.
        hooks: {
          beforeSend: async (_t, c) => {
            c.inject({ t: "step", id: `wt${++n}`, kind: "setup", target: "worktree nova/x from main" });
            c.inject({ t: "step_end", id: `wt${n}`, ok: true, meta: "0.4 s" });
            return true;
          },
        },
      }),
    );
    await chat.listen();
    await chat.load();
    const lastStart = () => sent.filter((c) => c.c === "start").at(-1) as Extract<AgentCommand, { c: "start" }>;
    await chat.send("fix the login bug");
    expect(lastStart().carry).toBeUndefined();
    emit({ t: "text", id: "t", delta: "Fixed it." });
    emit({ t: "text_end", id: "t", narration: false });
    emit({ t: "done", reason: "end" });

    chat.pickModel("anthropic", "claude-opus-5-5");
    await chat.send("now add a test");
    const carry = lastStart().carry ?? "";
    expect(carry).toContain("User: fix the login bug");
    expect(carry).toContain("NovaCode: Fixed it.");
    expect(carry).not.toContain("now add a test");
    expect(sent.filter((c) => c.c === "send").at(-1)).toMatchObject({ text: "now add a test" });
  });

  it("a model from the same provider is switched in place: the next send does not start the engine again", async () => {
    const sent: Envelope<AgentCommand>[] = [];
    let cb: (e: Envelope<AgentEvent>) => void = () => {};
    const api: AgentApi = { attach: async (f) => void (cb = f), send: async (c) => void sent.push(c), secretSet: async () => {}, secretDelete: async () => {}, secretHas: async () => true, chatLoad: async () => null, chatSave: async () => {}, chatSetAside: async () => {}, listFiles: async () => [] };
    let agent: AgentSettings = {
      ...DEFAULT_AGENT,
      providers: [{ id: "ollama", preset: "ollama", kind: "ollama", name: "Ollama", hasKey: false, models: [{ id: "qwen", name: "qwen", on: true }, { id: "llama", name: "llama", on: true }] }],
      model: { provider: "ollama", id: "qwen" },
    };
    const chat = createRoot(() =>
      createChat({
        api, sid: "s-pick", agent: () => agent, setAgent: (a) => (agent = a), root: () => "C:/work/nova-api", fileText: async () => null, toast: () => {},
        ui: { openModelPicker: () => {}, openApprovals: () => {}, openHelp: () => {}, openProviders: () => {} },
        now: () => 0,
      }),
    );
    await chat.listen();
    await chat.load();
    await chat.send("run the tests");
    cb({ sid: "s-pick", t: "done", reason: "end" } as Envelope<AgentEvent>);
    chat.pickModel("ollama", "llama");
    await chat.send("and again");
    expect(sent.filter((c) => c.c === "start")).toHaveLength(1);
    expect(sent.filter((c) => c.c === "set").at(-1)).toMatchObject({ model: "llama" });
  });
});
