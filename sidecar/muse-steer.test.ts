// A message sent while a Muse turn runs goes to the turn as turn/steer, pinned to that turn.

import { describe, expect, it } from "vitest";
import { MuseEngine } from "./muse.ts";
import type { AgentEvent } from "./protocol.ts";

type Call = { method: string; params: Record<string, unknown> };

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A Muse engine wired to a fake MSP client; `script` answers each request. */
function muse(script: (call: Call, push: (method: string, p: Record<string, unknown>) => void) => unknown) {
  const events: AgentEvent[] = [];
  const calls: Call[] = [];
  const eng = new MuseEngine({ provider: { id: "muse", kind: "muse" }, model: "meta/muse-spark-1.3", window: 100_000, effort: "high", approvals: "full auto", root: ".", compactAt: 0.8, resume: { muse: "s1" } } as never, (e) => events.push(e));
  const push = (method: string, p: Record<string, unknown>) => setTimeout(() => (eng as unknown as { onMessage(m: string, p: Record<string, unknown>): void }).onMessage(method, p), 0);
  (eng as unknown as { c: unknown }).c = {
    request: async (method: string, params: Record<string, unknown>) => {
      const call = { method, params };
      calls.push(call);
      return script(call, push);
    },
    reply: () => {},
    notify: () => {},
    kill: () => {},
  };
  return { eng, events, calls };
}

/** A turn that runs until its turn/completed, which the test pushes later. */
const running = (c: Call, push: (method: string, p: Record<string, unknown>) => void, steer: unknown = { status: "accepted" }) => {
  if (c.method === "turn/start") {
    setTimeout(() => push("turn/completed", {}), 60);
    return { turnId: "t1" };
  }
  if (c.method === "turn/steer") return steer;
};

describe("Muse steer", () => {
  it("sends the message to the running turn and reports it steered", async () => {
    const { eng, events, calls } = muse((c, push) => running(c, push));
    const p = eng.send("long task", []);
    await wait(10);
    expect(eng.steer("s1", "use the other API")).toBe(true);
    await p;
    const steer = calls.find((c) => c.method === "turn/steer")!;
    expect(steer.params).toMatchObject({ sessionId: "s1", expectedTurnId: "t1" });
    expect(JSON.stringify(steer.params.input)).toContain("use the other API");
    expect(events.filter((e) => e.t === "steered")).toEqual([{ t: "steered", id: "s1", text: "use the other API" }]);
    expect(events.some((e) => e.t === "unsteered")).toBe(false);
  });

  it("hands the message back as unsteered when Muse rejects it", async () => {
    const { eng, events } = muse((c, push) => running(c, push, { status: "rejected" }));
    const p = eng.send("long task", []);
    await wait(10);
    expect(eng.steer("s2", "one more thing")).toBe(true);
    await p;
    expect(events.filter((e) => e.t === "unsteered")).toEqual([{ t: "unsteered", id: "s2" }]);
    expect(events.some((e) => e.t === "steered")).toBe(false);
  });

  it("hands the message back as unsteered when the turn/steer request fails", async () => {
    const { eng, events } = muse((c, push) => {
      if (c.method === "turn/steer") throw new Error("no running turn");
      return running(c, push);
    });
    const p = eng.send("long task", []);
    await wait(10);
    eng.steer("s3", "and keep the tests");
    await p;
    expect(events).toContainEqual({ t: "unsteered", id: "s3" });
  });

  it("takes nothing between turns", () => {
    const { eng, calls } = muse(() => ({}));
    expect(eng.steer("s4", "too early")).toBe(false);
    expect(calls.some((c) => c.method === "turn/steer")).toBe(false);
  });
});
