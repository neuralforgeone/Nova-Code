// A connected card detects windows again on "refresh models" (its model switches stay),
// and an open session gives the engine the new window on its next turn.
import { createRoot } from "solid-js";
import { describe, expect, it } from "vitest";
import type { AgentCommand, AgentEvent, Envelope, ModelInfo } from "../../sidecar/protocol.ts";
import { DEFAULT_AGENT, type AgentSettings } from "./agentcfg";
import type { AgentApi } from "./agentapi";
import { createChat } from "./chat";
import { createProviders } from "./providers";

function harness(lists: ModelInfo[][]) {
  const sent: Envelope<AgentCommand>[] = [];
  let cb: (e: Envelope<AgentEvent>) => void = () => {};
  let n = 0;
  const api: AgentApi = {
    attach: async (f) => void (cb = f),
    send: async (c) => {
      sent.push(c);
      if (c.c === "listModels") {
        const models = lists[Math.min(n++, lists.length - 1)];
        queueMicrotask(() => cb({ sid: c.sid, t: "models", provider: c.provider.id, models }));
      }
      if (c.c === "send") queueMicrotask(() => cb({ sid: c.sid, t: "done", reason: "end" } as Envelope<AgentEvent>));
    },
    secretSet: async () => {},
    secretDelete: async () => {},
    secretHas: async () => false,
    chatLoad: async () => null,
    chatSave: async () => {},
    chatSetAside: async () => {},
    listFiles: async () => [],
  };
  let agent: AgentSettings = { ...DEFAULT_AGENT, providers: [] };
  const { providers, chat } = createRoot(() => {
    const providers = createProviders({ api, agent: () => agent, setAgent: (a) => (agent = a) });
    const chat = createChat({
      api,
      sid: "s1",
      agent: () => agent,
      setAgent: (a) => (agent = a),
      root: () => "C:/work/p",
      fileText: async () => null,
      toast: () => {},
      ui: { openModelPicker: () => {}, openApprovals: () => {}, openHelp: () => {}, openProviders: () => {} },
      now: () => 0,
    });
    return { providers, chat };
  });
  return { api, sent, providers, chat, agent: () => agent, attach: () => api.attach((e) => void (providers.onEvent(e) || chat.onEvent(e))) };
}

describe("context windows in the app", () => {
  it("refresh models detects the windows again; the model switches stay", async () => {
    const h = harness([
      [{ id: "qwen", name: "qwen" }, { id: "llama", name: "llama" }],
      [{ id: "qwen", name: "qwen", window: 40_960 }, { id: "llama", name: "llama", window: 131_072 }],
    ]);
    await h.attach();
    expect(await h.providers.addProvider("ollama", {})).toBeNull();
    const id = h.agent().providers[0].id;
    expect(h.agent().providers[0].models.map((m) => m.window)).toEqual([undefined, undefined]);
    h.providers.toggleModel(id, "qwen");
    expect(await h.providers.loadModels(id)).toBeNull();
    const ms = h.agent().providers[0].models;
    expect(ms.map((m) => [m.id, m.window, m.on])).toEqual([
      ["qwen", 40_960, false],
      ["llama", 131_072, true],
    ]);
  });

  it("an open session sends the new window before its next turn", async () => {
    const h = harness([[{ id: "m", name: "m", window: 100_000 }], [{ id: "m", name: "m", window: 500_000 }]]);
    await h.attach();
    await h.providers.addProvider("lmstudio", {});
    const id = h.agent().providers[0].id;
    h.chat.pickModel(id, "m");
    expect(await h.chat.send("one")).toBe(true);
    const start = h.sent.find((c) => c.c === "start") as Extract<AgentCommand, { c: "start" }>;
    expect(start.window).toBe(100_000);
    await new Promise((r) => setTimeout(r, 0));
    expect(await h.providers.loadModels(id)).toBeNull();
    expect(await h.chat.send("two")).toBe(true);
    const set = h.sent.filter((c) => c.c === "set").at(-1) as Extract<AgentCommand, { c: "set" }>;
    expect(set.window).toBe(500_000);
    expect(h.sent.filter((c) => c.c === "start")).toHaveLength(1);
  });
});
