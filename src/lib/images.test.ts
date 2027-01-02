// Images in the composer and the chat store: the note for models without
// vision, what goes to the sidecar (a reference, never bytes), and what the
// chat file keeps.

import { createRoot } from "solid-js";
import { describe, expect, it } from "vitest";
import type { AgentCommand, AgentEvent, Envelope } from "../../sidecar/protocol.ts";
import { DEFAULT_AGENT, type AgentSettings } from "./agentcfg";
import type { AgentApi } from "./agentapi";
import { createChat } from "./chat";
import { imageAttachment, imageBlock, imageProblem, imageRoom, type PendingImage } from "./images";
import { createProviders } from "./providers";
import { carryOver, persistHead, persistItem, restore } from "./thread";

const BYTES = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const IMG: PendingImage = { file: "s-test/1700000000000.png", name: "shot.png", mime: "image/png", size: 68, url: `data:image/png;base64,${BYTES}` };

describe("image checks before sending", () => {
  it("a model without vision blocks the send with a note; nothing is dropped quietly", () => {
    expect(imageBlock(0, { kind: "openai", id: "deepseek-coder" }, false)).toBeNull();
    expect(imageBlock(1, { kind: "openai", id: "deepseek-coder" }, false)).toBe("model");
    expect(imageBlock(1, { kind: "scripted", id: "scripted-strict" }, false)).toBe("model");
    expect(imageBlock(1, { kind: "scripted", id: "scripted-demo" }, false)).toBeNull();
    expect(imageBlock(2, { kind: "anthropic", id: "claude-opus-5-5" }, false)).toBeNull();
    expect(imageBlock(1, { kind: "anthropic", id: "claude-opus-5-5" }, true)).toBe("runs");
  });
  it("checks type, size and the per-message limit", () => {
    expect(imageProblem("image/png", 1000)).toBeNull();
    expect(imageProblem("image/svg+xml", 10)).toMatch(/Only PNG/);
    expect(imageProblem("image/jpeg", 6 * 1024 * 1024)).toMatch(/larger than 5 MB/);
    expect(imageRoom(0)).toBe(10);
    expect(imageRoom(12)).toBe(0);
  });
  it("the sidecar gets a reference without the thumbnail or bytes", () => {
    const a = imageAttachment(IMG);
    expect(a).toEqual({ path: "shot.png", text: "", image: { file: IMG.file, mime: "image/png", name: "shot.png" } });
    expect(JSON.stringify(a)).not.toContain(BYTES);
  });
});

function makeChat() {
  const sent: Envelope<AgentCommand>[] = [];
  const saved: string[] = [];
  let cb: (e: Envelope<AgentEvent>) => void = () => {};
  const api: AgentApi = {
    attach: async (f) => void (cb = f),
    send: async (c) => {
      sent.push(c);
      if (c.c === "listModels") queueMicrotask(() => cb({ sid: c.sid, t: "models", provider: c.provider.id, models: [{ id: "claude-opus-5-5", name: "Opus 5.5" }] }));
    },
    secretSet: async () => {},
    secretDelete: async () => {},
    secretHas: async () => true,
    chatLoad: async () => null,
    chatSave: async (_r, d) => void saved.push(d), chatSetAside: async () => {},
    listFiles: async () => [],
  };
  let agent: AgentSettings = { ...DEFAULT_AGENT, providers: [] };
  const { chat, providers } = createRoot(() => {
    const providers = createProviders({ api, agent: () => agent, setAgent: (a) => (agent = a) });
    const chat = createChat({
      api,
      sid: "s-test",
      agent: () => agent,
      setAgent: (a) => (agent = a),
      root: () => "C:/work/nova-api",
      fileText: async () => null,
      toast: () => {},
      ui: { openModelPicker: () => {}, openApprovals: () => {}, openHelp: () => {}, openProviders: () => {} },
      now: () => 0,
    });
    return { chat, providers };
  });
  return { chat, providers, sent, saved, listen: () => api.attach((e) => void (providers.onEvent(e) || chat.onEvent(e))).then(() => chat.load()) };
}

describe("chat store with images", () => {
  it("sends pending images by reference, clears them, and the thread item names them", async () => {
    const { chat, providers, sent, saved, listen } = makeChat();
    await listen();
    await providers.addProvider("anthropic", { key: "k-123456789" });
    chat.addImage(IMG);
    chat.addImage(IMG); // the same file once
    expect(chat.images()).toHaveLength(1);
    expect(await chat.send("what is on this screen?")).toBe(true);
    const s = sent.find((c) => c.c === "send") as Extract<AgentCommand, { c: "send" }>;
    expect(s.attachments).toEqual([{ path: "shot.png", text: "", image: { file: IMG.file, mime: "image/png", name: "shot.png" } }]);
    expect(chat.images()).toEqual([]);
    const user = chat.thread().items.find((i) => i.k === "user")!;
    expect(user).toMatchObject({ text: "what is on this screen?", atts: [], imgs: [{ file: IMG.file, name: "shot.png" }] });
    // The chat file (rewritten on every save) never holds the image bytes.
    expect(saved.length).toBeGreaterThan(0);
    for (const d of saved) expect(d).not.toContain(BYTES);
    const back = restore(JSON.parse(JSON.stringify({ ...persistHead(chat.thread()), items: chat.thread().items.map(persistItem) })));
    expect(back.items.find((i) => i.k === "user")).toMatchObject({ imgs: [{ file: IMG.file, name: "shot.png" }] });
    expect(carryOver(back.items)).toContain("(images: shot.png)");
  });
  it("an image taken off before sending is not sent", async () => {
    const { chat, providers, sent, listen } = makeChat();
    await listen();
    await providers.addProvider("anthropic", { key: "k-123456789" });
    chat.addImage(IMG);
    chat.removeImage(IMG.file);
    await chat.send("hello");
    const s = sent.find((c) => c.c === "send") as Extract<AgentCommand, { c: "send" }>;
    expect(s.attachments).toEqual([]);
  });
});
