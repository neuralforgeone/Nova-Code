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
      chatSave: async () => {},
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
    await chat.openProject("C:/work/nova-api");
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
});
