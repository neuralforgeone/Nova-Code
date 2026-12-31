// Tests what the map sends while a message is typed.
import { createRoot } from "solid-js";
import { describe, expect, it } from "vitest";
import type { AgentCommand, AgentEvent, Envelope, MapAsk, MapPick, ModelInfo } from "../../sidecar/protocol.ts";
import { DEFAULT_AGENT, type AgentSettings } from "./agentcfg";
import type { AgentApi } from "./agentapi";
import { createChat } from "./chat";
import { enqueue, restoreQueued } from "./queue";
import { createProviders } from "./providers";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
type Ask = Pick<MapAsk, "text" | "attached" | "edit">;
const PICK: MapPick = { files: ["src/a.ts"], more: 0, notes: 0, tokens: 40 };

function deferred<T>() {
  let resolve!: (v: T) => void;
  const p = new Promise<T>((r) => (resolve = r));
  return { p, resolve };
}

async function harness(o: { preset?: string; files?: string[]; noModel?: boolean; answer?: (ask: Ask) => Promise<MapPick | null> } = {}) {
  const sent: Envelope<AgentCommand>[] = [];
  let cb: (e: Envelope<AgentEvent>) => void = () => {};
  const models: ModelInfo[] = [{ id: "m", name: "m", window: 100_000 }];
  let root: string | null = "C:/work/p";
  const toasts: string[] = [];
  const asks: Ask[] = [];
  const answer = o.answer ?? (async () => PICK);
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
    listFiles: async () => o.files ?? [],
  };
  let agent: AgentSettings = { ...DEFAULT_AGENT, providers: [] };
  const { providers, chat } = createRoot(() => {
    const providers = createProviders({ api, agent: () => agent, setAgent: (a) => (agent = a) });
    const chat = createChat({
      api,
      sid: "s1",
      agent: () => agent,
      setAgent: (a) => (agent = a),
      root: () => root,
      fileText: async () => null,
      toast: (s) => toasts.push(s),
      ui: { openModelPicker: () => {}, openApprovals: () => {}, openHelp: () => {}, openProviders: () => {} },
      hooks: { mapPick: async (ask) => (asks.push(ask), answer(ask)) },
      now: () => 0,
    });
    return { providers, chat };
  });
  await api.attach((e) => void (providers.onEvent(e) || chat.onEvent(e)));
  if (!o.noModel) {
    await providers.addProvider(o.preset ?? "lmstudio", {});
    chat.pickModel(agent.providers[0].id, "m");
  }
  await chat.load();
  await chat.refreshFiles();
  const event = (e: AgentEvent) => cb({ sid: "s1", ...e } as Envelope<AgentEvent>);
  const sends = () => sent.filter((c) => c.c === "send").map((c) => c as Extract<AgentCommand, { c: "send" }>);
  return { sent, sends, chat, asks, event, toasts, setRoot: (r: string | null) => (root = r) };
}

describe("when the project map is asked", () => {
  it("asks with the words in the box, the attached files and the files named with @", async () => {
    const h = await harness({ files: ["src/b.ts"] });
    h.chat.attach("src/a.ts");
    h.chat.setDraft("fix @src/b.ts");
    await h.chat.askMap();
    expect(h.asks).toHaveLength(1);
    expect(h.asks[0]).toMatchObject({ text: "fix @src/b.ts", attached: ["src/a.ts", "src/b.ts"] });
    expect(h.chat.mapPick()).toEqual(PICK);
  });

  it("asks nothing for an empty box, a slash command, a running turn or a model that is not there", async () => {
    const h = await harness();
    h.chat.setDraft("   ");
    await h.chat.askMap();
    h.chat.setDraft("/clear");
    await h.chat.askMap();
    expect(h.chat.mapPick()).toBeNull();
    await h.chat.send("first");
    h.chat.setDraft("second");
    await h.chat.askMap();
    expect(h.asks).toHaveLength(0);
    expect(h.chat.mapPick()).toBeNull();

    const none = await harness({ noModel: true });
    none.chat.setDraft("second");
    await none.chat.askMap();
    expect(none.asks).toHaveLength(0);
    expect(none.chat.mapPick()).toBeNull();
  });

  it("asks nothing with the scripted model", async () => {
    const h = await harness({ preset: "scripted" });
    h.chat.setDraft("second");
    await h.chat.askMap();
    expect(h.asks).toHaveLength(0);
    expect(h.chat.mapPick()).toBeNull();
  });

  it("a failed ask gives null", async () => {
    const h = await harness({ answer: async () => Promise.reject(new Error("no map")) });
    h.chat.setDraft("hello");
    await h.chat.askMap();
    expect(h.chat.mapPick()).toBeNull();
  });

  it("an older answer that comes late changes nothing", async () => {
    const first = deferred<MapPick | null>();
    const second = deferred<MapPick | null>();
    const waiting = [first, second];
    const h = await harness({ answer: () => waiting.shift()!.p });
    h.chat.setDraft("a");
    const old = h.chat.askMap();
    h.chat.setDraft("ab");
    const late = h.chat.askMap();
    second.resolve({ files: ["src/new.ts"], more: 0, notes: 0, tokens: 9 });
    await late;
    first.resolve({ files: ["src/old.ts"], more: 0, notes: 0, tokens: 9 });
    await old;
    expect(h.chat.mapPick()?.files).toEqual(["src/new.ts"]);
  });

  it("while an ask is on its way the last answer stays", async () => {
    const pending = deferred<MapPick | null>();
    const answers: Promise<MapPick | null>[] = [Promise.resolve(PICK), pending.p];
    const h = await harness({ answer: () => answers.shift()! });
    h.chat.setDraft("a");
    await h.chat.askMap();
    h.chat.setDraft("ab");
    const ask = h.chat.askMap();
    expect(h.chat.mapPick()).toEqual(PICK);
    pending.resolve(null);
    await ask;
  });

  it("an answer that comes after the message went out changes nothing", async () => {
    const pending = deferred<MapPick | null>();
    const h = await harness({ answer: () => pending.p });
    h.chat.setDraft("go");
    const ask = h.chat.askMap();
    await h.chat.send("go");
    pending.resolve(PICK);
    await ask;
    expect(h.chat.mapPick()).toBeNull();
  });

  it("the words are the goal's too while the message goes toward it", async () => {
    const h = await harness();
    h.chat.startGoal("ship it");
    h.chat.setDraft("fix it");
    await h.chat.askMap();
    expect(h.asks[0].text).toBe("fix it\nship it");
  });
});

describe("the files that go along", () => {
  it("the words are the goal's too when the goal was stopped: this message picks it up again", async () => {
    const h = await harness();
    h.chat.startGoal("all tests pass");
    h.chat.stopGoal();
    h.chat.setDraft("go on");
    await h.chat.askMap();
    expect(h.asks.at(-1)?.text).toBe("go on\nall tests pass");
  });

  it("a file left out is back when it is toggled again", async () => {
    const h = await harness({ answer: async () => ({ files: ["src/a.ts", "src/b.ts"], more: 0, notes: 0, tokens: 1 }) });
    h.chat.setDraft("x");
    await h.chat.askMap();
    h.chat.toggleMapFile("src/a.ts");
    expect(h.chat.mapFiles()).toEqual(["src/b.ts"]);
    expect(h.chat.mapEdit().without).toEqual(["src/a.ts"]);
    // Added by hand, so it always goes.
    h.chat.toggleMapFile("src/a.ts");
    expect(h.chat.mapFiles()).toEqual(["src/a.ts", "src/b.ts"]);
    expect(h.chat.mapEdit()).toEqual({ without: [], with: ["src/a.ts"] });
  });

  it("an added file that is left out again stays out, also once the answer holds it", async () => {
    const h = await harness({ answer: async (ask) => ({ files: ["src/a.ts", ...(ask.edit?.with ?? [])].filter((p) => !ask.edit?.without.includes(p)), more: 0, notes: 0, tokens: 1 }) });
    h.chat.setDraft("x");
    await h.chat.askMap();
    h.chat.toggleMapFile("src/c.ts");
    await h.chat.askMap();
    expect(h.chat.mapFiles()).toEqual(["src/a.ts", "src/c.ts"]);
    h.chat.toggleMapFile("src/c.ts");
    expect(h.chat.mapFiles()).toEqual(["src/a.ts"]);
    h.chat.toggleMapFile("src/c.ts");
    await h.chat.askMap();
    expect(h.chat.mapFiles()).toEqual(["src/a.ts", "src/c.ts"]);
  });


  it("a file added goes along at once, and toggled again it is taken off", async () => {
    const h = await harness();
    h.chat.setDraft("x");
    await h.chat.askMap();
    h.chat.toggleMapFile("src/c.ts");
    expect(h.chat.mapFiles()).toEqual(["src/a.ts", "src/c.ts"]);
    h.chat.toggleMapFile("src/c.ts");
    expect(h.chat.mapFiles()).toEqual(["src/a.ts"]);
    expect(h.chat.mapEdit().with).toEqual([]);
  });

  it("the map being off sends no files", async () => {
    const h = await harness();
    h.chat.setDraft("x");
    await h.chat.askMap();
    h.chat.setMapOff(true);
    expect(h.chat.mapFiles()).toEqual([]);
  });
});

describe("what goes with the message", () => {
  it("send carries the change once, and the next message none", async () => {
    const h = await harness();
    h.chat.setDraft("x");
    await h.chat.askMap();
    h.chat.setMapOff(true);
    await h.chat.send("first");
    expect(h.sends()[0].map).toEqual({ off: true, without: [], with: [] });
    expect(h.chat.mapEdit()).toEqual({ without: [], with: [] });
    h.event({ t: "done", reason: "end" });
    await h.chat.send("second");
    expect("map" in h.sends()[1]).toBe(false);
  });

  it("a queued message keeps its own change, and the next message has none", async () => {
    const h = await harness();
    await h.chat.send("first");
    h.chat.setMapOff(true);
    await h.chat.send("later one", { later: true });
    expect(h.chat.queue()[0].carry?.map).toEqual({ off: true, without: [], with: [] });
    h.event({ t: "done", reason: "end" });
    await wait(450);
    expect(h.sends()[1].map).toEqual({ off: true, without: [], with: [] });
    h.event({ t: "done", reason: "end" });
    await h.chat.send("third");
    expect("map" in h.sends()[2]).toBe(false);
  });

  it("a refused send keeps the change", async () => {
    const h = await harness();
    h.setRoot(null);
    h.chat.setMapOff(true);
    expect(await h.chat.send("x")).toBe(false);
    expect(h.chat.mapEdit().off).toBe(true);
    h.setRoot("C:/work/p");
    await h.chat.send("x");
    expect(h.sends()[0].map).toEqual({ off: true, without: [], with: [] });
  });

  it("a plain steer message has no change, and clears it", async () => {
    const h = await harness();
    await h.chat.send("first");
    h.chat.setMapOff(true);
    await h.chat.send("steer me");
    expect(h.sent.some((c) => c.c === "steer" && "map" in c)).toBe(false);
    expect(h.chat.mapEdit()).toEqual({ without: [], with: [] });
    h.event({ t: "done", reason: "end" });
    await wait(450);
    await h.chat.send("after");
    expect("map" in h.sends().at(-1)!).toBe(false);
  });
});

describe("the queue's saved carry", () => {
  it("keeps a carry that holds only a map", () => {
    const carry = { files: [], extras: [], images: [], map: { off: true, without: ["a.ts"], with: [] } };
    const q = enqueue([], "text", carry);
    expect(q[0].carry?.map).toEqual(carry.map);
    expect(restoreQueued({ id: "q1", text: "text", carry })?.carry?.map).toEqual(carry.map);
  });

  it("restores a good map with its files and drops a broken one", () => {
    expect(restoreQueued({ id: "q1", text: "t", carry: { files: ["x.ts"], map: { without: [], with: ["y.ts"] } } })?.carry).toEqual({ files: ["x.ts"], extras: [], images: [], map: { without: [], with: ["y.ts"] } });
    expect(restoreQueued({ id: "q1", text: "t", carry: { files: ["x.ts"], map: { off: "yes", without: [], with: [] } } })?.carry).toEqual({ files: ["x.ts"], extras: [], images: [] });
    expect(restoreQueued({ id: "q1", text: "t", carry: { map: { without: "a.ts", with: [] } } })).toEqual({ id: "q1", text: "t" });
    expect(restoreQueued({ id: "q1", text: "t", carry: { map: { without: [1], with: [] } } })).toEqual({ id: "q1", text: "t" });
  });
});
