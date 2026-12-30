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
