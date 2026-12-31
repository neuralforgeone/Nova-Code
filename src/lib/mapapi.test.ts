import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentCommand, Envelope, MapData } from "../../sidecar/protocol.ts";
import { createMapApi } from "./mapapi";

const DATA: MapData = { files: [], notes: [], cut: false };
let sent: Envelope<AgentCommand>[] = [];
const send = async (c: Envelope<AgentCommand>) => {
  sent.push(c);
};
/** Id of the nth command. */
const idOf = (n = 0) => (sent[n] as { id: string }).id;

beforeEach(() => {
  sent = [];
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("the project map's answers", () => {
  it("asks in the map session and resolves with the data of the answer", async () => {
    const api = createMapApi(send);
    const got = api.load("/p", "/p/src");
    expect(sent).toEqual([{ sid: "map", c: "map", id: expect.any(String), project: "/p", root: "/p/src" }]);
    expect(api.onEvent({ sid: "map", t: "map", id: idOf(), data: DATA })).toBe(true);
    await expect(got).resolves.toEqual(DATA);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("rejects with the message of an answer that failed", async () => {
    const api = createMapApi(send);
    const got = api.load("/p", "/p");
    api.onEvent({ sid: "map", t: "map", id: idOf(), error: "disk on fire" });
    await expect(got).rejects.toThrow("disk on fire");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("rejects when no answer comes within 30 s, and a late answer does nothing", async () => {
    const api = createMapApi(send);
    const got = api.load("/p", "/p");
    const failed = expect(got).rejects.toThrow("The project map did not answer within 30 s.");
    await vi.advanceTimersByTimeAsync(30_000);
    await failed;
    expect(vi.getTimerCount()).toBe(0);
    expect(api.onEvent({ sid: "map", t: "map", id: idOf(), data: DATA })).toBe(true);
  });

  it("gives each of two loads at once its own answer", async () => {
    const api = createMapApi(send);
    const a = api.load("/a", "/a");
    const b = api.load("/b", "/b");
    expect(idOf(0)).not.toBe(idOf(1));
    api.onEvent({ sid: "map", t: "map", id: idOf(1), data: { ...DATA, cut: true } });
    api.onEvent({ sid: "map", t: "map", id: idOf(0), data: DATA });
    await expect(a).resolves.toEqual(DATA);
    await expect(b).resolves.toEqual({ ...DATA, cut: true });
  });

  it("rejects with an Error of what send threw, and keeps nothing", async () => {
    const thrown = await createMapApi(async () => {
      throw new Error("pipe closed");
    })
      .load("/p", "/p")
      .catch((e: unknown) => e);
    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).message).toBe("pipe closed");
    const text = await createMapApi(() => Promise.reject("gone"))
      .load("/p", "/p")
      .catch((e: unknown) => e);
    expect(text).toBeInstanceOf(Error);
    expect((text as Error).message).toBe("gone");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("takes only the answers of its own session", () => {
    const api = createMapApi(send);
    expect(api.onEvent({ sid: "power", t: "mcp_status", id: "x", ok: true, tools: [] })).toBe(false);
    expect(api.onEvent({ sid: "s1", t: "text", id: "t", delta: "hi" })).toBe(false);
  });
});

describe("what the project map would bring with a message", () => {
  const ASK = { text: "fix the basket", attached: [], project: "/p", root: "/p/src" };
  const PICK = { files: ["src/basket.ts"], more: 2, notes: 1, tokens: 40 };

  it("asks in the session itself and resolves with the numbers only", async () => {
    const api = createMapApi(send);
    const got = api.pick("s1", ASK);
    expect(sent).toEqual([{ sid: "s1", c: "map_pick", id: expect.any(String), ...ASK }]);
    expect(api.onEvent({ sid: "s1", t: "map_pick", id: idOf(), ...PICK })).toBe(true);
    await expect(got).resolves.toEqual(PICK);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("rejects with an Error of what send threw, and keeps nothing", async () => {
    const thrown = await createMapApi(async () => {
      throw new Error("pipe closed");
    })
      .pick("s1", ASK)
      .catch((e: unknown) => e);
    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).message).toBe("pipe closed");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("rejects when no answer comes within 30 s, and a late answer does nothing", async () => {
    const api = createMapApi(send);
    const got = api.pick("s1", ASK);
    const failed = expect(got).rejects.toThrow("The project map did not answer within 30 s.");
    await vi.advanceTimersByTimeAsync(30_000);
    await failed;
    expect(vi.getTimerCount()).toBe(0);
    expect(api.onEvent({ sid: "s1", t: "map_pick", id: idOf(), ...PICK })).toBe(true);
  });

  it("gives each of two asks at once its own answer", async () => {
    const api = createMapApi(send);
    const a = api.pick("s1", ASK);
    const b = api.pick("s2", { ...ASK, text: "other words" });
    expect(idOf(0)).not.toBe(idOf(1));
    api.onEvent({ sid: "s2", t: "map_pick", id: idOf(1), ...PICK, more: 0 });
    api.onEvent({ sid: "s1", t: "map_pick", id: idOf(0), ...PICK });
    await expect(a).resolves.toEqual(PICK);
    await expect(b).resolves.toEqual({ ...PICK, more: 0 });
  });

  it("takes the answer whatever its session, and ignores one that no ask waits for", async () => {
    const api = createMapApi(send);
    const got = api.pick("s1", ASK);
    expect(api.onEvent({ sid: "s2", t: "map_pick", id: idOf(), ...PICK })).toBe(true);
    await expect(got).resolves.toEqual(PICK);
    expect(api.onEvent({ sid: "s1", t: "map_pick", id: "nobody", ...PICK })).toBe(true);
  });

  it("does not mix a pick with a load", async () => {
    const api = createMapApi(send);
    const got = api.pick("s1", ASK);
    const loaded = api.load("/p", "/p");
    expect(api.onEvent({ sid: "map", t: "map", id: idOf(1), data: DATA })).toBe(true);
    api.onEvent({ sid: "s1", t: "map_pick", id: idOf(0), ...PICK });
    await expect(loaded).resolves.toEqual(DATA);
    await expect(got).resolves.toEqual(PICK);
  });
});
