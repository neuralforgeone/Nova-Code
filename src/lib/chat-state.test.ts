// A session's chat file: what is read, what is written, and in which order.
import { createRoot } from "solid-js";
import { describe, expect, it } from "vitest";
import type { AgentCommand, Envelope } from "../../sidecar/protocol.ts";
import { DEFAULT_AGENT, type AgentSettings, type ProviderConfig } from "./agentcfg";
import type { AgentApi } from "./agentapi";
import { createChat } from "./chat";

function harness(chatLoad: (key: string) => Promise<string | null>, chatSave: (key: string, data: string) => Promise<void> = async () => {}) {
  const sent: Envelope<AgentCommand>[] = [];
  const toasts: string[] = [];
  const api: AgentApi = {
    attach: async () => {},
    send: async (c) => void sent.push(c),
    secretSet: async () => {},
    secretDelete: async () => {},
    secretHas: async () => false,
    chatLoad,
    chatSave,
    listFiles: async () => [],
  };
  const provider = { id: "p", preset: "lmstudio", kind: "lmstudio", name: "LM Studio", hasKey: false, models: [{ id: "m", name: "m", window: 100_000 }] } as unknown as ProviderConfig;
  let agent: AgentSettings = { ...DEFAULT_AGENT, providers: [provider], model: { provider: "p", id: "m" } };
  const chat = createRoot(() =>
    createChat({ api, sid: "s1", agent: () => agent, setAgent: (a) => (agent = a), root: () => "C:/work/p", fileText: async () => null, toast: (s) => void toasts.push(s), ui: { openModelPicker: () => {}, openApprovals: () => {}, openHelp: () => {}, openProviders: () => {} }, now: () => 0 }),
  );
  return { chat, sent, toasts };
}

describe("reading the chat file", () => {
  it("does not save over a chat file it could not read, and reads it again", async () => {
    const saved: string[] = [];
    let reads = 0;
    const h = harness(
      async () => {
        reads++;
        if (reads === 1) throw new Error("disk busy");
        return JSON.stringify({ v: 2, sid: "s1", items: [], draft: "kept draft", queue: [] });
      },
      async (_k, data) => void saved.push(data),
    );
    await h.chat.load();
    await h.chat.save();
    expect(saved).toEqual([]);
    await h.chat.load();
    expect(h.chat.draft()).toBe("kept draft");
    await h.chat.save();
    expect(saved).toHaveLength(1);
  });

  it("does not save a chat file that does not parse", async () => {
    const saved: string[] = [];
    const h = harness(async () => "{ not json", async (_k, data) => void saved.push(data));
    await h.chat.load();
    await h.chat.save();
    expect(saved).toEqual([]);
  });

  it("refuses to send until the chat file reads", async () => {
    const h = harness(async () => {
      throw new Error("disk busy");
    });
    expect(await h.chat.send("hello")).toBe(false);
    expect(h.sent.filter((c) => c.c === "send")).toEqual([]);
    expect(h.toasts).toHaveLength(1);
  });
});
