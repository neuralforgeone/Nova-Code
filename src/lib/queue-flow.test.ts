// Queued follow-ups go out one at a time, in the order typed, only once the turn before has
// ended; a stop, an error or a restart holds the queue until the user picks it up again.
import { createRoot } from "solid-js";
import { describe, expect, it } from "vitest";
import type { AgentCommand, AgentEvent, Envelope, ModelInfo } from "../../sidecar/protocol.ts";
import { DEFAULT_AGENT, type AgentSettings } from "./agentcfg";
import type { AgentApi } from "./agentapi";
import { createChat } from "./chat";
import { createProviders } from "./providers";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function harness(o: { saved?: string; sids?: string[] } = {}) {
  const sent: Envelope<AgentCommand>[] = [];
  let cb: (e: Envelope<AgentEvent>) => void = () => {};
  const models: ModelInfo[] = [{ id: "m", name: "m", window: 100_000 }];
  let root: string | null = "C:/work/p";
  const toasts: string[] = [];
  const fx = { failSends: 0, startDelay: 0, fileDelay: 0 };
  const api: AgentApi = {
    attach: async (f) => void (cb = f),
    send: async (c) => {
      if (c.c === "send" && fx.failSends > 0) {
        fx.failSends--;
        throw new Error("the agent process is not running");
      }
      if (c.c === "start" && fx.startDelay) await wait(fx.startDelay);
      sent.push(c);
      if (c.c === "listModels") queueMicrotask(() => cb({ sid: c.sid, t: "models", provider: c.provider.id, models }));
    },
    secretSet: async () => {},
    secretDelete: async () => {},
    secretHas: async () => false,
    chatLoad: async (key) => (key === "session:s1" ? (o.saved ?? null) : null),
    chatSave: async () => {}, chatSetAside: async () => {},
    listFiles: async () => [],
  };
  let agent: AgentSettings = { ...DEFAULT_AGENT, providers: [] };
  const sids = o.sids ?? ["s1"];
  const { providers, chats } = createRoot(() => {
    const providers = createProviders({ api, agent: () => agent, setAgent: (a) => (agent = a) });
    const chats = sids.map((sid) =>
      createChat({ api, sid, agent: () => agent, setAgent: (a) => (agent = a), root: () => root, fileText: async () => (fx.fileDelay ? (await wait(fx.fileDelay), "x") : null), toast: (s) => toasts.push(s), ui: { openModelPicker: () => {}, openApprovals: () => {}, openHelp: () => {}, openProviders: () => {} }, now: () => 0 }),
    );
    return { providers, chats };
  });
  await api.attach((e) => void (providers.onEvent(e) || chats.forEach((c) => c.onEvent(e))));
  await providers.addProvider("lmstudio", {});
  for (const c of chats) {
    c.pickModel(agent.providers[0].id, "m");
    await c.load();
  }
  const event = (e: AgentEvent, sid = "s1") => cb({ sid, ...e } as Envelope<AgentEvent>);
  const turns = (sid = "s1") => sent.filter((c) => c.c === "send" && c.sid === sid).map((c) => (c as Extract<AgentCommand, { c: "send" }>).text);
  return { sent, chat: chats[0], chats, event, turns, toasts, fx, cb: (e: Envelope<AgentEvent>) => cb(e), setRoot: (r: string | null) => (root = r) };
}

/** Alt+Enter in the composer. */
const altEnter = { later: true, behind: true };

describe("nothing typed gets lost or doubled", () => {
  it("text after a command that takes none runs nothing and stays in the box", async () => {
    const h = await harness();
    await h.chat.send("first");
    h.event({ t: "done", reason: "end" });
    for (const t of ["/clear the old logs are stale, rerun the build", "/model is too slow", "/compact\nand go on"]) expect(await h.chat.send(t)).toBe(false);
    expect(h.chat.thread().items.some((i) => i.k === "user")).toBe(true);
    expect(h.sent.some((c) => c.c === "clear" || c.c === "compact")).toBe(false);
    expect(h.toasts.at(-1)).toBe("/compact takes no text after it, so nothing ran. Your text is still in the box.");
    expect(await h.chat.send("/goal all tests pass\nand lint is clean")).toBe(true);
    expect(h.chat.goal()?.text).toBe("all tests pass\nand lint is clean");
  });

  it("a message from the box that could not start goes back to the box with its files", async () => {
    const h = await harness();
    h.chat.attach("src/a.ts");
    h.fx.failSends = 1;
    expect(await h.chat.send("do it", { box: true })).toBe(false);
    expect(h.chat.thread().items.filter((i) => i.k === "user")).toEqual([]);
    expect(h.chat.attached()).toEqual(["src/a.ts"]);
    expect(await h.chat.send("do it", { box: true })).toBe(true);
    expect(h.chat.thread().items.filter((i) => i.k === "user")).toHaveLength(1);
    // A button's message has no box to go back to: it stays in the thread.
    h.event({ t: "done", reason: "end" });
    h.fx.failSends = 1;
    expect(await h.chat.send("from a button", { later: true })).toBe(false);
    expect(h.chat.thread().items.filter((i) => i.k === "user")).toHaveLength(2);
  });

  it("clear during a run waits for its last word, so nothing of it lands in the new conversation", async () => {
    const h = await harness();
    await h.chat.send("first");
    const cleared = h.chat.clear();
    await wait(60);
    expect(h.sent.at(-1)!.c).toBe("interrupt");
    h.event({ t: "text", id: "t1", delta: "late words" });
    h.event({ t: "checkpoint", state: { native: ["old history"] } });
    h.event({ t: "done", reason: "interrupted" });
    await cleared;
    expect(h.sent.at(-1)!.c).toBe("clear");
    expect(h.chat.thread().items).toEqual([]);
    expect(h.chat.thread().resume).toBeUndefined();
  });
});

describe("the queue after a finished turn", () => {
  it("sends queued messages one at a time, in the order typed, each after the turn before ends", async () => {
    const h = await harness();
    await h.chat.send("first");
    await h.chat.send("second", { later: true });
    await h.chat.send("third", { later: true });
    h.event({ t: "done", reason: "end" });
    await wait(450);
    expect(h.turns()).toEqual(["first", "second"]);
    expect(h.chat.queue().map((q) => q.text)).toEqual(["third"]);
    // Nothing more goes out while "second" runs.
    await wait(450);
    expect(h.turns()).toEqual(["first", "second"]);
    h.event({ t: "done", reason: "end" });
    await wait(450);
    expect(h.turns()).toEqual(["first", "second", "third"]);
    expect(h.chat.queue()).toEqual([]);
    expect(h.sent.some((c) => c.c === "steer")).toBe(false);
  });

  it("a message typed while the next queued one waits to go out lines up behind it", async () => {
    const h = await harness();
    await h.chat.send("first");
    await h.chat.send("queued", { later: true });
    h.event({ t: "done", reason: "end" });
    // Enter in the moment between the end and the queued send.
    await h.chat.send("typed now");
    await wait(450);
    expect(h.turns()).toEqual(["first", "queued"]);
    expect(h.sent.some((c) => c.c === "steer")).toBe(false);
    h.event({ t: "done", reason: "end" });
    await wait(450);
    expect(h.turns()).toEqual(["first", "queued", "typed now"]);
  });

  it("never steers a queued message into a turn the engine started by itself", async () => {
    const h = await harness();
    await h.chat.send("first");
    await h.chat.send("queued", { later: true });
    h.event({ t: "done", reason: "end" });
    h.event({ t: "woke" });
    await wait(450);
    expect(h.sent.some((c) => c.c === "steer")).toBe(false);
    expect(h.turns()).toEqual(["first"]);
    expect(h.chat.queue().map((q) => q.text)).toEqual(["queued"]);
    h.event({ t: "done", reason: "end" });
    await wait(450);
    expect(h.turns()).toEqual(["first", "queued"]);
  });

  it("unread steer messages go first, as one turn, then the queue (they were sent to the running agent when typed)", async () => {
    const h = await harness();
    await h.chat.send("first");
    await h.chat.send("later one", { later: true });
    await h.chat.send("steer a");
    await h.chat.send("steer b");
    h.event({ t: "done", reason: "end" });
    await wait(450);
    expect(h.turns()).toEqual(["first", "steer a\n\nsteer b"]);
    h.event({ t: "done", reason: "end" });
    await wait(450);
    expect(h.turns()).toEqual(["first", "steer a\n\nsteer b", "later one"]);
  });
});

describe("the queue after a stop, an error or a restart", () => {
  for (const reason of ["interrupted", "error"] as const) {
    it(`holds after ${reason}; Alt+Enter adds to the back, Send next sends in order`, async () => {
      const h = await harness();
      await h.chat.send("first");
      await h.chat.send("A", { later: true });
      h.event({ t: "done", reason });
      await wait(450);
      expect(h.turns()).toEqual(["first"]);
      expect(h.chat.queuePaused()).toBe(true);
      // Alt+Enter on a held queue waits behind "A"; it does not go out first.
      await h.chat.send("B", altEnter);
      expect(h.turns()).toEqual(["first"]);
      expect(h.chat.queue().map((q) => q.text)).toEqual(["A", "B"]);
      h.chat.sendQueued();
      await wait(20);
      expect(h.turns()).toEqual(["first", "A"]);
      h.event({ t: "done", reason: "end" });
      await wait(450);
      expect(h.turns()).toEqual(["first", "A", "B"]);
      expect(h.chat.queue()).toEqual([]);
    });
  }

  it("Enter on a held queue sends now; the queue follows once that turn ends", async () => {
    const h = await harness();
    await h.chat.send("first");
    await h.chat.send("A", { later: true });
    h.event({ t: "done", reason: "interrupted" });
    await h.chat.send("do this instead");
    expect(h.turns()).toEqual(["first", "do this instead"]);
    h.event({ t: "done", reason: "end" });
    await wait(450);
    expect(h.turns()).toEqual(["first", "do this instead", "A"]);
  });

  it("a stopped follow-up turn holds the rest again", async () => {
    const h = await harness();
    await h.chat.send("first");
    await h.chat.send("A", { later: true });
    await h.chat.send("B", { later: true });
    h.event({ t: "done", reason: "end" });
    await wait(450);
    h.event({ t: "done", reason: "interrupted" });
    await wait(450);
    expect(h.turns()).toEqual(["first", "A"]);
    expect(h.chat.queue().map((q) => q.text)).toEqual(["B"]);
    expect(h.chat.queuePaused()).toBe(true);
  });

  it("after a restart the saved queue waits, then goes out in order", async () => {
    const saved = JSON.stringify({ v: 2, sid: "s1", items: [], usage: null, wasRunning: true, draft: "", queue: [{ id: "q1", text: "A" }, { id: "q2", text: "B" }] });
    const h = await harness({ saved });
    await wait(450);
    expect(h.turns()).toEqual([]);
    expect(h.chat.queuePaused()).toBe(true);
    h.chat.sendQueued();
    await wait(20);
    expect(h.turns()).toEqual(["A"]);
    h.event({ t: "done", reason: "end" });
    await wait(450);
    expect(h.turns()).toEqual(["A", "B"]);
  });

  it("messages queued after a restart never share an id with the saved ones", async () => {
    const saved = JSON.stringify({ v: 2, sid: "s1", items: [], usage: null, queue: [{ id: "q1", text: "A" }, { id: "q2", text: "B" }] });
    const h = await harness({ saved });
    await h.chat.send("C", altEnter);
    expect(new Set(h.chat.queue().map((q) => q.id)).size).toBe(3);
    h.chat.sendQueued();
    await wait(20);
    h.event({ t: "done", reason: "end" });
    await wait(450);
    h.event({ t: "done", reason: "end" });
    await wait(450);
    expect(h.turns()).toEqual(["A", "B", "C"]);
  });

  it("a queued message that cannot go out stays first in the queue", async () => {
    const h = await harness();
    await h.chat.send("first");
    await h.chat.send("A", { later: true });
    await h.chat.send("B", { later: true });
    h.setRoot(null);
    h.event({ t: "done", reason: "end" });
    await wait(450);
    expect(h.turns()).toEqual(["first"]);
    expect(h.chat.queue().map((q) => q.text)).toEqual(["A", "B"]);
    expect(h.chat.queuePaused()).toBe(true);
    h.setRoot("C:/work/p");
    h.chat.sendQueued();
    await wait(20);
    expect(h.turns()).toEqual(["first", "A"]);
  });
});

describe("the queue when a turn cannot start, or is still starting", () => {
  it("a queued message whose turn fails to start goes back to the front, out of the thread", async () => {
    const h = await harness();
    await h.chat.send("first");
    await h.chat.send("A", { later: true });
    await h.chat.send("B", { later: true });
    h.fx.failSends = 1;
    h.event({ t: "done", reason: "end" });
    await wait(450);
    expect(h.chat.queue().map((q) => q.text)).toEqual(["A", "B"]);
    expect(h.chat.queuePaused()).toBe(true);
    expect(h.chat.thread().items.filter((i) => i.k === "user").map((i) => (i as { text: string }).text)).toEqual(["first"]);
    expect(h.chat.thread().items.at(-1)).toMatchObject({ k: "error" });
    h.chat.sendQueued();
    await wait(20);
    expect(h.turns()).toEqual(["first", "A"]);
  });

  it("a message typed while the turn is still starting waits for that turn, never steers it", async () => {
    const h = await harness();
    h.fx.startDelay = 100;
    const first = h.chat.send("first");
    await wait(10);
    expect(await h.chat.send("typed during start")).toBe(true);
    await first;
    expect(h.sent.some((c) => c.c === "steer")).toBe(false);
    expect(h.turns()).toEqual(["first"]);
    h.event({ t: "done", reason: "end" });
    await wait(450);
    expect(h.turns()).toEqual(["first", "typed during start"]);
  });

  it("a chip edited while its message is being prepared goes out with the new text", async () => {
    const h = await harness();
    await h.chat.send("first");
    await h.chat.send("A", { later: true, carry: { files: ["a.ts"], extras: [], images: [] } });
    h.fx.fileDelay = 100;
    h.event({ t: "done", reason: "end" });
    await wait(380);
    h.chat.editQueued(h.chat.queue()[0].id, "A edited");
    await wait(700);
    expect(h.turns()).toEqual(["first", "A edited"]);
    expect(h.chat.queue()).toEqual([]);
  });

  it("a chip removed while its message is being prepared is not sent", async () => {
    const h = await harness();
    await h.chat.send("first");
    await h.chat.send("A", { later: true, carry: { files: ["a.ts"], extras: [], images: [] } });
    await h.chat.send("B", { later: true });
    h.fx.fileDelay = 100;
    h.event({ t: "done", reason: "end" });
    await wait(380);
    h.chat.removeQueued(h.chat.queue()[0].id);
    await wait(700);
    expect(h.turns()).toEqual(["first", "B"]);
  });

  it("an engine crash holds the queue like an error", async () => {
    const h = await harness();
    await h.chat.send("first");
    await h.chat.send("A", { later: true });
    h.cb({ sid: "*", t: "error", kind: "internal", message: "the agent process exited" } as Envelope<AgentEvent>);
    h.cb({ sid: "*", t: "done", reason: "error" } as Envelope<AgentEvent>);
    await wait(450);
    expect(h.turns()).toEqual(["first"]);
    expect(h.chat.queuePaused()).toBe(true);
  });
});

describe("held queue and other senders", () => {
  it("a steer typed during a run the engine started by itself goes out, then the held queue follows", async () => {
    const h = await harness();
    await h.chat.send("first");
    await h.chat.send("A", { later: true });
    h.event({ t: "done", reason: "interrupted" });
    h.event({ t: "woke" });
    await h.chat.send("steer me");
    h.event({ t: "done", reason: "end" });
    await wait(450);
    expect(h.turns()).toEqual(["first", "steer me"]);
    h.event({ t: "done", reason: "end" });
    await wait(450);
    expect(h.turns()).toEqual(["first", "steer me", "A"]);
  });

  it("a follow-up from a button (later, not Alt+Enter) on a held queue goes now", async () => {
    const h = await harness();
    await h.chat.send("first");
    await h.chat.send("A", { later: true });
    h.event({ t: "done", reason: "interrupted" });
    await h.chat.send("CI check failed", { later: true });
    expect(h.turns()).toEqual(["first", "CI check failed"]);
    h.event({ t: "done", reason: "end" });
    await wait(450);
    expect(h.turns()).toEqual(["first", "CI check failed", "A"]);
  });

  it("a follow-up from a button during a run the engine started by itself goes out after it, before the held queue", async () => {
    const h = await harness();
    await h.chat.send("first");
    await h.chat.send("A", { later: true });
    h.event({ t: "done", reason: "interrupted" });
    h.event({ t: "woke" });
    await h.chat.send("CI check failed", { later: true });
    h.event({ t: "done", reason: "end" });
    await wait(450);
    expect(h.turns()).toEqual(["first", "CI check failed"]);
    h.event({ t: "done", reason: "end" });
    await wait(450);
    expect(h.turns()).toEqual(["first", "CI check failed", "A"]);
  });

  it("an Enter refused on a held queue (no folder) keeps the queue held, with its button", async () => {
    const h = await harness();
    await h.chat.send("first");
    await h.chat.send("A", { later: true });
    h.event({ t: "done", reason: "interrupted" });
    h.setRoot(null);
    expect(await h.chat.send("X")).toBe(false);
    expect(h.chat.queuePaused()).toBe(true);
    expect(h.chat.queue().map((q) => q.text)).toEqual(["A"]);
  });

  it("a saved queue keeps each message's images through a restart", async () => {
    const img = { file: "s1/1", mime: "image/png", name: "s1/1.png" };
    const saved = JSON.stringify({ v: 2, sid: "s1", items: [], usage: null, queue: [{ id: "q1", text: "look", carry: { files: [], extras: [], images: [img] } }] });
    const h = await harness({ saved });
    h.chat.sendQueued();
    await wait(20);
    const out = h.sent.filter((c) => c.c === "send").at(-1) as Extract<AgentCommand, { c: "send" }>;
    expect(out.text).toBe("look");
    expect(out.attachments.map((a) => a.image)).toEqual([img]);
  });
});

describe("the queue across sessions", () => {
  it("each session drains its own queue; another session's events never send it", async () => {
    const h = await harness({ sids: ["s1", "s2"] });
    const [a, b] = h.chats;
    await a.send("a1");
    await a.send("a2", { later: true });
    await b.send("b1");
    await b.send("b2", { later: true });
    h.event({ t: "done", reason: "end" }, "s2");
    await wait(450);
    expect(h.turns("s1")).toEqual(["a1"]);
    expect(h.turns("s2")).toEqual(["b1", "b2"]);
    h.event({ t: "done", reason: "end" }, "s1");
    await wait(450);
    expect(h.turns("s1")).toEqual(["a1", "a2"]);
    expect(a.queue()).toEqual([]);
  });
});
