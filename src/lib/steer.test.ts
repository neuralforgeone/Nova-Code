// Steering from the chat: Enter while a run is going sends the message to the running agent
// (a chip until the agent reads it), Alt+Enter still queues for after the turn, and a message
// the agent never read becomes the next turn exactly once (or a queued follow-up after a stop).
import { createRoot } from "solid-js";
import { describe, expect, it } from "vitest";
import type { AgentCommand, AgentEvent, Envelope, ModelInfo } from "../../sidecar/protocol.ts";
import { DEFAULT_AGENT, type AgentSettings } from "./agentcfg";
import type { AgentApi } from "./agentapi";
import { createChat } from "./chat";
import { createProviders } from "./providers";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function running(preset = "lmstudio", options: Record<string, string> = {}) {
  const sent: Envelope<AgentCommand>[] = [];
  const toasts: string[] = [];
  let cb: (e: Envelope<AgentEvent>) => void = () => {};
  const models: ModelInfo[] = [{ id: "m", name: "m", window: 100_000 }];
  const api: AgentApi = {
    attach: async (f) => void (cb = f),
    send: async (c) => {
      sent.push(c);
      if (c.c === "listModels") queueMicrotask(() => cb({ sid: c.sid, t: "models", provider: c.provider.id, models }));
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
    const chat = createChat({ api, sid: "s1", agent: () => agent, setAgent: (a) => (agent = a), root: () => "C:/work/p", fileText: async () => null, toast: (m: string) => toasts.push(m), ui: { openModelPicker: () => {}, openApprovals: () => {}, openHelp: () => {}, openProviders: () => {} }, now: () => 0 });
    return { providers, chat };
  });
  await api.attach((e) => void (providers.onEvent(e) || chat.onEvent(e)));
  await providers.addProvider(preset, options);
  chat.pickModel(agent.providers[0].id, "m");
  expect(await chat.send("add rate limiting")).toBe(true);
  const event = (e: AgentEvent) => cb({ sid: "s1", ...e } as Envelope<AgentEvent>);
  const turns = () => sent.filter((c) => c.c === "send").map((c) => (c as Extract<AgentCommand, { c: "send" }>).text);
  return { sent, chat, event, turns, toasts };
}

describe("steering from the chat", () => {
  it("sends to the running agent without a new turn; read, it shows where the agent got it", async () => {
    const h = await running();
    expect(await h.chat.send("use 3 attempts")).toBe(true);
    const steer = h.sent.find((c) => c.c === "steer") as Extract<AgentCommand, { c: "steer" }>;
    expect(steer.text).toBe("use 3 attempts");
    expect(h.chat.steers().map((s) => s.text)).toEqual(["use 3 attempts"]);
    expect(h.turns()).toEqual(["add rate limiting"]);
    h.event({ t: "steered", id: steer.id, text: steer.text });
    expect(h.chat.steers()).toEqual([]);
    expect(h.chat.thread().items.at(-1)).toMatchObject({ k: "user", text: "use 3 attempts", steered: true });
    h.event({ t: "done", reason: "end" });
    await wait(450);
    expect(h.turns()).toEqual(["add rate limiting"]);
  });

  it("a message the agent never read starts the next turn, once", async () => {
    const h = await running();
    await h.chat.send("also add a test");
    h.event({ t: "done", reason: "end" });
    await wait(450);
    expect(h.turns()).toEqual(["add rate limiting", "also add a test"]);
    expect(h.chat.steers()).toEqual([]);
    h.event({ t: "done", reason: "end" });
    await wait(450);
    expect(h.turns().filter((t) => t === "also add a test")).toHaveLength(1);
  });

  it("a steer the engine refused moves to the front of the queue", async () => {
    const h = await running();
    await h.chat.send("after this", { later: true });
    await h.chat.send("too late");
    const id = h.chat.steers()[0].id;
    h.event({ t: "unsteered", id });
    expect(h.chat.steers()).toEqual([]);
    expect(h.chat.queue().map((q) => q.text)).toEqual(["too late", "after this"]);
  });

  it("taking it back tells the engine and nothing is sent later", async () => {
    const h = await running();
    await h.chat.send("never mind");
    const id = h.chat.steers()[0].id;
    h.chat.cancelSteer(id);
    expect(h.sent.some((c) => c.c === "unsteer" && c.id === id)).toBe(true);
    h.event({ t: "done", reason: "end" });
    await wait(450);
    expect(h.turns()).toEqual(["add rate limiting"]);
  });

  it("alt+enter still queues for after the turn; after a stop, unread steer messages wait as queued follow-ups", async () => {
    const h = await running();
    await h.chat.send("after this", { later: true });
    expect(h.sent.some((c) => c.c === "steer")).toBe(false);
    expect(h.chat.queue().map((q) => q.text)).toEqual(["after this"]);
    await h.chat.send("steer me");
    h.event({ t: "done", reason: "interrupted" });
    await wait(450);
    expect(h.turns()).toEqual(["add rate limiting"]);
    expect(h.chat.queue().map((q) => q.text)).toEqual(["steer me", "after this"]);
  });
});

describe("attachments on a message sent during a run", () => {
  const shot = (file: string) => ({ file, mime: "image/png", name: `${file}.png`, size: 10, url: "data:image/png;base64,AA" });
  const lastSend = (h: Awaited<ReturnType<typeof running>>) => h.sent.filter((c) => c.c === "send").at(-1) as Extract<AgentCommand, { c: "send" }>;

  it("a queued message takes its image with it, and the composer empties", async () => {
    const h = await running();
    h.chat.addImage(shot("s1/1"));
    await h.chat.send("look at this", { later: true });
    expect(h.chat.images()).toEqual([]);
    expect(h.chat.queue()).toEqual([{ id: expect.any(String), text: "look at this", carry: { files: [], extras: [], images: [{ file: "s1/1", mime: "image/png", name: "s1/1.png" }] } }]);
    // A new image in the box while it waits stays there and does not go with the queued message.
    h.chat.addImage(shot("s1/2"));
    h.event({ t: "done", reason: "end" });
    await wait(450);
    const out = lastSend(h);
    expect(out.text).toBe("look at this");
    expect(out.attachments.map((a) => a.image?.file)).toEqual(["s1/1"]);
    expect(h.chat.images().map((i) => i.file)).toEqual(["s1/2"]);
    expect(h.chat.thread().items.filter((i) => i.k === "user").at(-1)).toMatchObject({ imgs: [{ file: "s1/1", name: "s1/1.png" }] });
  });

  it("enter with an image on a provider whose engine cannot steer images queues it, and says so", async () => {
    const h = await running();
    h.chat.addImage(shot("s1/1"));
    await h.chat.send("what about this?");
    expect(h.sent.some((c) => c.c === "steer")).toBe(false);
    expect(h.chat.steers()).toEqual([]);
    expect(h.chat.queue()[0]).toMatchObject({ text: "what about this?", carry: { images: [{ file: "s1/1" }] } });
    expect(h.chat.images()).toEqual([]);
    expect(h.toasts).toEqual(["Queued. Images and files do not steer, so it sends after this turn"]);
  });

  it("enter with an image on the Claude engine steers with the image, and the image leaves the composer", async () => {
    const h = await running("anthropic", { key: "sk-ant-test" });
    h.chat.addImage(shot("s1/1"));
    await h.chat.send("what about this?");
    const steer = h.sent.find((c) => c.c === "steer") as Extract<AgentCommand, { c: "steer" }>;
    expect(steer).toMatchObject({ text: "what about this?", images: [{ file: "s1/1", mime: "image/png", name: "s1/1.png" }] });
    expect(h.chat.steers()).toMatchObject([{ text: "what about this?", carry: { images: [{ file: "s1/1" }] } }]);
    expect(h.chat.queue()).toEqual([]);
    expect(h.chat.images()).toEqual([]);
    h.event({ t: "steered", id: steer.id, text: steer.text });
    expect(h.chat.steers()).toEqual([]);
  });

  it("a steer with an image shows its thumbnail in the thread once the agent reads it", async () => {
    const h = await running("anthropic", { key: "sk-ant-test" });
    h.chat.addImage(shot("s1/1"));
    await h.chat.send("what about this?");
    const steer = h.sent.find((c) => c.c === "steer") as Extract<AgentCommand, { c: "steer" }>;
    h.event({ t: "steered", id: steer.id, text: steer.text });
    expect(h.chat.thread().items.at(-1)).toMatchObject({ k: "user", text: "what about this?", steered: true, imgs: [{ file: "s1/1", name: "s1/1.png" }] });
  });

  it("a steer with an image the engine refused moves to the queue with its image", async () => {
    const h = await running("anthropic", { key: "sk-ant-test" });
    h.chat.addImage(shot("s1/1"));
    await h.chat.send("too late for this");
    const id = h.chat.steers()[0].id;
    h.event({ t: "unsteered", id });
    expect(h.chat.steers()).toEqual([]);
    expect(h.chat.queue()).toMatchObject([{ text: "too late for this", carry: { images: [{ file: "s1/1" }] } }]);
  });

  it("a steer with an image the agent never read becomes a queued follow-up with its image after a stop", async () => {
    const h = await running("anthropic", { key: "sk-ant-test" });
    h.chat.addImage(shot("s1/1"));
    await h.chat.send("look at this");
    h.event({ t: "done", reason: "interrupted" });
    await wait(450);
    expect(h.chat.queue()).toMatchObject([{ text: "look at this", carry: { images: [{ file: "s1/1" }] } }]);
  });

  it("a queued message without attachments does not pick up what is in the box", async () => {
    const h = await running();
    await h.chat.send("plain follow-up", { later: true });
    h.chat.addImage(shot("s1/3"));
    h.event({ t: "done", reason: "end" });
    await wait(450);
    expect(lastSend(h)).toMatchObject({ text: "plain follow-up", attachments: [] });
    expect(h.chat.images().map((i) => i.file)).toEqual(["s1/3"]);
  });
});
