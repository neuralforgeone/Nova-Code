// Browser screenshots for the model: the capture is scaled down to a size a model reads well,
// and a screenshot chip in the composer goes out as a picture, not only as its file name.
import { createRoot } from "solid-js";
import { describe, expect, it } from "vitest";
import type { AgentCommand, AgentEvent, Envelope, ModelInfo } from "../../sidecar/protocol.ts";
import { DEFAULT_AGENT, type AgentSettings } from "./agentcfg";
import type { AgentApi } from "./agentapi";
import { elementClip, shotClip } from "./browser";
import { createChat } from "./chat";
import { createProviders } from "./providers";

describe("the screenshot the model gets", () => {
  it("is scaled to at most 1280 device pixels wide, at any display scale", () => {
    const at = (w: number, dpr: number) => shotClip({ cssVisualViewport: { pageX: 0, pageY: 300, clientWidth: w, clientHeight: 800 }, visualViewport: { clientWidth: w * dpr } });
    expect(at(1000, 1)).toEqual({ x: 0, y: 300, width: 1000, height: 800, scale: 1 });
    for (const [w, dpr] of [[1600, 1], [1000, 2], [1280, 1.5]]) {
      const c = at(w, dpr)!;
      expect(c.width * c.scale * dpr, `${w}@${dpr}`).toBeCloseTo(Math.min(1280, w * dpr));
    }
  });

  it("a picked element is captured where it is in the document, even scrolled down", () => {
    const c = elementClip({ x: 100, y: 50, width: 200, height: 40 }, { cssVisualViewport: { pageX: 0, pageY: 300, clientWidth: 1000, clientHeight: 800 }, visualViewport: { clientWidth: 2000 } });
    expect(c).toEqual({ x: 94, y: 344, width: 212, height: 52, scale: 1 });
    const wide = elementClip({ x: 0, y: 0, width: 1500, height: 900 }, { cssVisualViewport: { pageX: 0, pageY: 0, clientWidth: 1600, clientHeight: 900 }, visualViewport: { clientWidth: 3200 } });
    expect(wide.width * wide.scale * 2).toBeCloseTo(1280);
  });

  it("captures as it is when the page did not say its size", () => {
    expect(shotClip(null)).toBeNull();
    expect(shotClip({ cssVisualViewport: { pageX: 0, pageY: 0, clientWidth: 0, clientHeight: 0 } })).toBeNull();
  });
});

describe("a screenshot chip in the composer", () => {
  async function chat() {
    const sent: Envelope<AgentCommand>[] = [];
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
    const { providers, c } = createRoot(() => ({
      providers: createProviders({ api, agent: () => agent, setAgent: (a) => (agent = a) }),
      c: createChat({ api, sid: "s1", agent: () => agent, setAgent: (a) => (agent = a), root: () => "C:/p", fileText: async () => null, toast: () => {}, ui: { openModelPicker: () => {}, openApprovals: () => {}, openHelp: () => {}, openProviders: () => {} }, now: () => 0 }),
    }));
    await api.attach((e) => void (providers.onEvent(e) || c.onEvent(e)));
    await providers.addProvider("lmstudio", {});
    c.pickModel(agent.providers[0].id, "m");
    return { c, sent };
  }

  it("goes out as an image attachment from the screenshots folder", async () => {
    const h = await chat();
    h.c.addExtra({ id: "pick-1", label: "button.save", text: "An element the user picked…", image: "s1/1700000000001.png" });
    await h.c.send("why is this button grey?");
    const out = h.sent.find((c) => c.c === "send") as Extract<AgentCommand, { c: "send" }>;
    expect(out.attachments.map((a) => a.image ?? null)).toEqual([null, { file: "s1/1700000000001.png", mime: "image/png", name: "1700000000001.png", dir: "shots" }]);
  });
});
