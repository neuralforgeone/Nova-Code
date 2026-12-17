// A session's chat file: what is read, what is written, and in which order.
import { createRoot } from "solid-js";
import { describe, expect, it } from "vitest";
import type { AgentCommand, AgentEvent, Envelope } from "../../sidecar/protocol.ts";
import { DEFAULT_AGENT, type AgentSettings, type ProviderConfig } from "./agentcfg";
import type { AgentApi } from "./agentapi";
import { createChat } from "./chat";

function harness(chatLoad: (key: string) => Promise<string | null>, chatSave: (key: string, data: string) => Promise<void> = async () => {}, chatSetAside: (key: string) => Promise<void> = async () => {}) {
  const sent: Envelope<AgentCommand>[] = [];
  const toasts: string[] = [];
  let cb: (e: Envelope<AgentEvent>) => void = () => {};
  const api: AgentApi = {
    attach: async (f) => void (cb = f),
    send: async (c) => void sent.push(c),
    secretSet: async () => {},
    secretDelete: async () => {},
    secretHas: async () => false,
    chatLoad,
    chatSave,
    chatSetAside,
    listFiles: async () => [],
  };
  const provider = { id: "p", preset: "lmstudio", kind: "lmstudio", name: "LM Studio", hasKey: false, models: [{ id: "m", name: "m", window: 100_000 }] } as unknown as ProviderConfig;
  let agent: AgentSettings = { ...DEFAULT_AGENT, providers: [provider], model: { provider: "p", id: "m" } };
  const chat = createRoot(() =>
    createChat({ api, sid: "s1", agent: () => agent, setAgent: (a) => (agent = a), root: () => "C:/work/p", fileText: async () => null, toast: (s) => void toasts.push(s), ui: { openModelPicker: () => {}, openApprovals: () => {}, openHelp: () => {}, openProviders: () => {} }, now: () => 0 }),
  );
  const event = (e: AgentEvent) => cb({ sid: "s1", ...e } as Envelope<AgentEvent>);
  return { chat, sent, toasts, event };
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

  it("keeps a chat file that does not parse aside, then starts an empty chat that sends and saves", async () => {
    const saved: [string, string][] = [];
    const aside: string[] = [];
    const h = harness(
      async () => "{ not json",
      async (k, data) => void saved.push([k, data]),
      async (k) => void aside.push(k),
    );
    expect(await h.chat.load()).toBe(true);
    expect(aside).toEqual(["session:s1"]);
    expect(saved).toEqual([]);
    expect(h.toasts).toHaveLength(1);
    expect(h.toasts[0]).toMatch(/could not be read/);
    expect(await h.chat.send("hello")).toBe(true);
    await h.chat.save();
    expect(saved.at(-1)?.[0]).toBe("session:s1");
    expect(h.toasts).toHaveLength(1);
  });

  it("does not replace a chat file that could not be set aside", async () => {
    const saved: string[] = [];
    const h = harness(
      async () => "{ not json",
      async (k) => void saved.push(k),
      async () => {
        throw new Error("disk busy");
      },
    );
    expect(await h.chat.load()).toBe(false);
    await h.chat.save();
    expect(saved).toEqual([]);
    expect(h.toasts).toEqual([]);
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

describe("writing the chat file", () => {
  it("lands the newest save last, even when an older write finishes later", async () => {
    const landed: string[] = [];
    let writes = 0;
    const h = harness(async () => null, async (_k, data) => {
      const n = writes++;
      await new Promise((r) => setTimeout(r, n === 0 ? 60 : 0));
      landed.push(JSON.parse(data).draft);
    });
    await h.chat.load();
    h.chat.setDraft("older");
    const first = h.chat.save();
    h.chat.setDraft("newest");
    const second = h.chat.save();
    await Promise.all([first, second]);
    expect(landed.at(-1)).toBe("newest");
  });
});

describe("saving a chat too large to store", () => {
  it("warns once when a save is refused for size", async () => {
    const h = harness(async () => null, async () => {
      throw "the chat is too large to save";
    });
    await h.chat.load();
    await h.chat.save();
    await h.chat.save();
    expect(h.toasts.filter((s) => /too large/.test(s))).toHaveLength(1);
  });
});

describe("clearing a chat during a run", () => {
  it("drops the steers the agent never read, so they are not queued after the interrupted run", async () => {
    const h = harness(async () => null);
    await h.chat.send("add rate limiting");
    await h.chat.send("use 3 attempts");
    expect(h.chat.steers()).toHaveLength(1);
    await h.chat.clear();
    expect(h.chat.steers()).toEqual([]);
    h.event({ t: "done", reason: "interrupted" });
    expect(h.chat.queue()).toEqual([]);
  });
});
