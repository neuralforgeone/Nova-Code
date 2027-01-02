// The Muse engine when things go wrong: Muse exiting in the middle of a turn, and Stop
// pressed while Muse is still starting.

import { describe, expect, it, vi } from "vitest";
import { MspClient, MuseEngine } from "./muse.ts";
import type { AgentEvent } from "./protocol.ts";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

function muse() {
  const events: AgentEvent[] = [];
  const calls: string[] = [];
  const eng = new MuseEngine({ provider: { id: "muse", kind: "muse" }, model: "meta/muse-spark-1.3", window: 100_000, effort: "high", approvals: "full auto", root: ".", compactAt: 0.85, resume: { muse: "s1" } } as never, (e) => events.push(e));
  const fake = { request: async (m: string) => (calls.push(m), { turnId: "t1" }), reply: () => {}, notify: () => {}, kill: () => {} };
  (eng as unknown as { c: unknown }).c = fake;
  return { eng, events, calls, fake };
}

describe("Muse faults", () => {
  it("a request pending when Muse exits fails with the exit code and the end of its stderr", async () => {
    const c = new MspClient(process.execPath, ["-e", "console.error('loading model'); console.error('panic: no GPU'); setTimeout(() => process.exit(4), 200)"], ".");
    await expect(c.request("initialize", {})).rejects.toThrow(/stopped unexpectedly \(exit code 4\): loading model panic: no GPU/);
    // A request sent after the exit fails at once with the same reason, not after its timeout.
    const t0 = Date.now();
    await expect(c.request("session/start", {}, 5000)).rejects.toThrow(/exit code 4/);
    expect(Date.now() - t0).toBeLessThan(500);
  });

  it("Stop before Muse acknowledges the turn sends one interrupt, with the id Muse gave", async () => {
    const { eng, calls } = muse();
    const sent: unknown[] = [];
    const inner = eng as unknown as { c: { request: (m: string, p?: unknown) => Promise<unknown> }; turnDone: (() => void) | null };
    inner.c.request = async (m: string, p?: unknown) => {
      calls.push(m);
      if (m === "turn/start") return (await wait(40), { turnId: "muse-t9" });
      if (m === "turn/interrupt") (sent.push(p), setTimeout(() => inner.turnDone?.(), 5));
      return {};
    };
    const p = eng.send("go", []);
    await wait(10);
    eng.interrupt();
    await p;
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ turnId: "muse-t9" });
  });

  it("Stop while Muse never answers turn/start stops Muse after 5 s and ends as stopped", async () => {
    vi.useFakeTimers();
    try {
      const { eng, events } = muse();
      const inner = eng as unknown as { c: { request: (m: string) => Promise<unknown>; kill: () => void } };
      let fail: (e: Error) => void = () => {};
      let killed = false;
      inner.c.request = (m: string) => (m === "turn/start" ? new Promise((_, rej) => (fail = rej)) : Promise.resolve({}));
      inner.c.kill = () => ((killed = true), fail(new Error("The Muse engine stopped unexpectedly (exit code 1).")));
      const p = eng.send("go", []);
      await vi.advanceTimersByTimeAsync(10);
      eng.interrupt();
      await vi.advanceTimersByTimeAsync(4900);
      expect(killed).toBe(false);
      await vi.advanceTimersByTimeAsync(200);
      expect(killed).toBe(true);
      await p;
      expect(events.filter((e) => e.t === "error")).toEqual([]);
      expect(events.at(-1)).toEqual({ t: "done", reason: "interrupted" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("Muse exiting while it compacts after an overflow fails the turn with why, and sends no follow-up", async () => {
    const { eng, events, calls } = muse();
    const inner = eng as unknown as { c: { request: (m: string, p?: unknown) => Promise<unknown> } | null; turnDone: (() => void) | null; overflow: boolean; turnError: string | null; exited(why: string): void };
    const fake = inner.c!;
    fake.request = async (m: string) => {
      calls.push(m);
      if (m === "turn/start") {
        setTimeout(() => ((inner.overflow = true), (inner.turnError = "prompt is too long"), inner.turnDone?.()), 5);
        return { turnId: "t1" };
      }
      if (m === "session/compact") {
        inner.exited("The Muse engine stopped unexpectedly (exit code 9).");
        throw new Error("The Muse engine stopped unexpectedly (exit code 9).");
      }
      return {};
    };
    await eng.send("go", []);
    expect(calls.filter((m) => m === "turn/start")).toHaveLength(1);
    expect(events.find((e) => e.t === "error")).toMatchObject({ message: expect.stringContaining("exit code 9") });
    expect(events.at(-1)).toEqual({ t: "done", reason: "error" });
  });

  it("Muse exiting during a turn ends it as an error that says why", async () => {
    const { eng, events } = muse();
    const p = eng.send("go", []);
    await wait(20);
    (eng as unknown as { exited(why: string): void }).exited("The Muse engine stopped unexpectedly (exit code 3): panic: out of memory");
    await p;
    expect(events.find((e) => e.t === "error")).toMatchObject({ message: expect.stringMatching(/stopped unexpectedly \(exit code 3\): .*panic: out of memory/) });
    expect(events.at(-1)).toEqual({ t: "done", reason: "error" });
  });

  it("Stop while Muse is starting sends nothing and ends as stopped", async () => {
    const { eng, events, calls, fake } = muse();
    (eng as unknown as { ensure(): Promise<unknown> }).ensure = async () => (await wait(60), fake);
    const p = eng.send("delete the build folder", []);
    await wait(10);
    eng.interrupt();
    await p;
    expect(calls).not.toContain("turn/start");
    expect(events.filter((e) => e.t === "error")).toEqual([]);
    expect(events.at(-1)).toEqual({ t: "done", reason: "interrupted" });
  });
});

describe("Muse model switch", () => {
  it("a model Muse would not switch to in place starts Muse again on the next send, on that model", async () => {
    const { eng, calls } = muse();
    const inner = eng as unknown as { c: { request: (m: string) => Promise<unknown>; kill: () => void } | null; turnDone: (() => void) | null; ensure(): Promise<unknown>; o: { model: string } };
    const old = inner.c!;
    let killed = 0;
    old.kill = () => void killed++;
    old.request = async (m: string) => {
      calls.push(m);
      if (m === "session/setModel") throw new Error("unknown model");
      return {};
    };
    eng.set({ model: "meta/muse-ember-1.0" });
    await wait(10);
    const fresh = { request: async (m: string) => (calls.push(`new ${m}`), m === "turn/start" ? (setTimeout(() => inner.turnDone?.(), 5), { turnId: "t2" }) : {}), kill: () => {} };
    let started = 0;
    inner.ensure = async () => (started++, (inner.c = fresh));
    await eng.send("go", []);
    expect(killed).toBe(1);
    expect(started).toBe(1);
    expect(inner.o.model).toBe("meta/muse-ember-1.0");
    expect(calls).toContain("new turn/start");
  });
});

describe("Muse exit with cards open", () => {
  it("Muse exiting while an approval or a question waits ends both cards", async () => {
    const events: AgentEvent[] = [];
    const eng = new MuseEngine({ provider: { id: "muse", kind: "muse" }, model: "meta/muse-spark-1.3", window: 100_000, effort: "high", approvals: "ask", root: ".", compactAt: 0.85, resume: { muse: "s1" } } as never, (e) => events.push(e));
    const inner = eng as unknown as { c: unknown; ctl: AbortController | null; onMessage(m: string, p: Record<string, unknown>, id?: number): void; exited(why: string): void };
    inner.c = { request: async () => ({}), reply: () => {}, notify: () => {}, kill: () => {} };
    inner.ctl = new AbortController();
    inner.onMessage("approval/request", { approvalId: "a1", currentRequirementId: { approvalId: "a1", sourceIndex: 0 }, subject: { kind: "shell", command: "make deploy" }, toolName: "bash", rawArgs: "{}", availableChoices: [{ choiceId: "y", decision: "approved", scope: "once" }, { choiceId: "n", decision: "denied", scope: "once" }] }, 7);
    inner.onMessage("userInput/request", { userInputId: "q1", questions: [{ id: "t", question: "Which target?", options: [], selection: { mode: "single" } }] }, 8);
    expect(events.filter((e) => e.t === "approval")).toHaveLength(1);
    expect(events.filter((e) => e.t === "question")).toHaveLength(1);
    inner.exited("The Muse engine stopped unexpectedly (exit code 2).");
    await wait(10);
    expect(events.find((e) => e.t === "approval_end")).toMatchObject({ decision: "deny" });
    expect(events.find((e) => e.t === "question_end")).toMatchObject({ answer: null });
  });
});

describe("Muse turns that outlive their start", () => {
  it("a turn/start that is not answered marks Muse to be started again on the next send", async () => {
    const { eng, events } = muse();
    const inner = eng as unknown as { c: { request: (m: string) => Promise<unknown> } };
    inner.c.request = async (m: string) => {
      if (m === "turn/start") throw new Error("Muse did not answer turn/start");
      return {};
    };
    await eng.send("go", []);
    expect(events.find((e) => e.t === "error")).toMatchObject({ message: "Muse did not answer turn/start" });
    expect((eng as unknown as { reopen: boolean }).reopen).toBe(true);
  });

  it("a late turn/completed for another turn does not end the running one", async () => {
    const { eng } = muse();
    const inner = eng as unknown as { turnId: string | null; ackedTurnId: string | null; turnDone: (() => void) | null; onMessage(m: string, p: Record<string, unknown>): void };
    let ended = 0;
    inner.turnId = "t2";
    inner.ackedTurnId = "t2";
    inner.turnDone = () => ended++;
    inner.onMessage("turn/completed", { turnId: "t1" });
    expect(ended).toBe(0);
    inner.onMessage("turn/completed", { turnId: "t2" });
    expect(ended).toBe(1);
  });
});
