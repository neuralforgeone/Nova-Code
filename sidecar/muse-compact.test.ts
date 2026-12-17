// The Muse path keeps the context inside the window: past compactAt during a turn NovaCode
// asks Muse to compact (session/compact), and a "prompt is too long" turn is compacted and
// goes on once by itself.

import { describe, expect, it } from "vitest";
import { MuseEngine } from "./muse.ts";
import type { AgentEvent } from "./protocol.ts";

type Call = { method: string; params: Record<string, unknown> };

/** A Muse engine wired to a fake MSP client; `script` answers each request. */
function muse(script: (call: Call, push: (method: string, p: Record<string, unknown>) => void, n: number) => unknown) {
  const events: AgentEvent[] = [];
  const calls: Call[] = [];
  const eng = new MuseEngine({ provider: { id: "muse", kind: "muse" }, model: "meta/muse-spark-1.3", window: 100_000, effort: "high", approvals: "full auto", root: ".", compactAt: 0.8, resume: { muse: "s1" } } as never, (e) => events.push(e));
  const push = (method: string, p: Record<string, unknown>) => setTimeout(() => (eng as unknown as { onMessage(m: string, p: Record<string, unknown>): void }).onMessage(method, p), 0);
  const fake = {
    request: async (method: string, params: Record<string, unknown>) => {
      const call = { method, params };
      calls.push(call);
      return script(call, push, calls.filter((c) => c.method === method).length);
    },
    reply: () => {},
    notify: () => {},
    kill: () => {},
  };
  (eng as unknown as { c: unknown }).c = fake;
  return { eng, events, calls };
}

const compaction = (trigger: string) => ({ item: { itemId: "c1", kind: "compaction", outcome: "compacted", tokensBefore: 90_000, tokensAfter: 12_000, trigger } });

describe("Muse compaction", () => {
  it("asks Muse to compact during a turn once the context passes compactAt", async () => {
    const { eng, events, calls } = muse((c, push) => {
      if (c.method === "turn/start") {
        push("session/contextUsage", { usedTokens: 85_000, windowTokens: 100_000 });
        setTimeout(() => push("turn/completed", {}), 30);
        return { turnId: "t1" };
      }
      if (c.method === "session/compact") {
        push("item/completed", compaction("manual"));
        return { status: "accepted" };
      }
    });
    await eng.send("long task", []);
    const order = calls.map((c) => c.method);
    expect(order).toEqual(["turn/start", "session/compact"]);
    const compactedAt = events.findIndex((e) => e.t === "compacted");
    expect(compactedAt).toBeGreaterThan(-1);
    expect(compactedAt).toBeLessThan(events.findIndex((e) => e.t === "done"));
    expect(events.find((e) => e.t === "usage")).toEqual({ t: "usage", usage: { context: 85_000, window: 100_000, output: 0 } });
    expect(events.at(-1)).toEqual({ t: "done", reason: "end" });
  });

  it("a turn Muse ends with 'prompt is too long' is compacted and goes on once, with no error shown", async () => {
    const { eng, events, calls } = muse((c, push, n) => {
      if (c.method === "turn/start") {
        push("turn/completed", n === 1 ? { error: { message: "The prompt is too long for this model's context window" } } : {});
        return { turnId: `t${n}` };
      }
      if (c.method === "session/compact") {
        push("item/completed", compaction("manual"));
        return { status: "accepted" };
      }
    });
    await eng.send("keep going", []);
    expect(calls.map((c) => c.method)).toEqual(["turn/start", "session/compact", "turn/start"]);
    expect(JSON.stringify(calls[2].params.input)).toContain("The conversation was compacted");
    expect(events.filter((e) => e.t === "error")).toEqual([]);
    expect(events.at(-1)).toEqual({ t: "done", reason: "end" });
  });

  it("a second refusal shows the error", async () => {
    const { eng, events } = muse((c, push) => {
      if (c.method === "turn/start") {
        push("turn/completed", { error: { message: "prompt is too long" } });
        return { turnId: "t" };
      }
      if (c.method === "session/compact") {
        push("item/completed", compaction("manual"));
        return { status: "accepted" };
      }
    });
    await eng.send("keep going", []);
    expect(events.filter((e) => e.t === "error")).toEqual([{ t: "error", kind: "provider", message: "prompt is too long" }]);
    expect(events.at(-1)).toEqual({ t: "done", reason: "error" });
  });

  it("labels a compaction NovaCode asked for mid-run as automatic", async () => {
    const { eng, events } = muse((c, push) => {
      if (c.method === "turn/start") {
        push("session/contextUsage", { usedTokens: 85_000, windowTokens: 100_000 });
        setTimeout(() => push("turn/completed", {}), 30);
        return { turnId: "t1" };
      }
      if (c.method === "session/compact") {
        push("item/completed", compaction("manual"));
        return { status: "accepted" };
      }
    });
    await eng.send("long task", []);
    expect(events.find((e) => e.t === "compacted")).toMatchObject({ auto: true });
  });

  it("a failed mid-run compaction is asked for once per turn and said", async () => {
    const { eng, events, calls } = muse((c, push) => {
      if (c.method === "turn/start") {
        for (const used of [85_000, 88_000, 91_000]) push("session/contextUsage", { usedTokens: used, windowTokens: 100_000 });
        setTimeout(() => push("turn/completed", {}), 40);
        return { turnId: "t1" };
      }
      if (c.method === "session/compact") {
        push("item/completed", { item: { itemId: "c1", kind: "compaction", outcome: "failed", reason: "summarizer_failed" } });
        return { status: "accepted" };
      }
    });
    await eng.send("long task", []);
    expect(calls.filter((c) => c.method === "session/compact")).toHaveLength(1);
    expect(events.find((e) => e.t === "error")).toMatchObject({ message: expect.stringMatching(/could not compact.*summarizer_failed/) });
  });

  it("never asks for a second compaction while Muse's own runs", async () => {
    const { eng, calls } = muse((c, push) => {
      if (c.method === "turn/start") {
        push("item/started", { item: { itemId: "c1", kind: "compaction", trigger: "auto" } });
        push("session/contextUsage", { usedTokens: 90_000, windowTokens: 100_000 });
        setTimeout(() => push("item/completed", compaction("auto")), 10);
        setTimeout(() => push("turn/completed", {}), 30);
        return { turnId: "t1" };
      }
      return { status: "accepted" };
    });
    await eng.send("long task", []);
    expect(calls.map((c) => c.method)).toEqual(["turn/start"]);
  });

  it("knows an overflow by its kind, whatever the wording", async () => {
    const { eng, calls, events } = muse((c, push, n) => {
      if (c.method === "turn/start") {
        push("turn/completed", n === 1 ? { error: { kind: "contextOverflow", message: "Das ist zu viel." } } : {});
        return { turnId: `t${n}` };
      }
      if (c.method === "session/compact") {
        push("item/completed", compaction("manual"));
        return { status: "accepted" };
      }
    });
    await eng.send("go", []);
    expect(calls.map((c) => c.method)).toEqual(["turn/start", "session/compact", "turn/start"]);
    expect(events.at(-1)).toEqual({ t: "done", reason: "end" });
  });

  it("an overflow while a mid-run compaction runs waits for it, and asks only once", async () => {
    const log: string[] = [];
    const { eng, calls } = muse((c, push, n) => {
      log.push(`req ${c.method}`);
      if (c.method === "turn/start") {
        if (n === 1) {
          push("session/contextUsage", { usedTokens: 85_000, windowTokens: 100_000 });
          setTimeout(() => push("turn/completed", { error: { kind: "contextOverflow", message: "too long" } }), 10);
        } else push("turn/completed", {});
        return { turnId: `t${n}` };
      }
      if (c.method === "session/compact") {
        setTimeout(() => (log.push("compacted"), push("item/completed", compaction("manual"))), 60);
        return { status: "accepted" };
      }
    });
    await eng.send("go", []);
    expect(calls.filter((c) => c.method === "session/compact")).toHaveLength(1);
    expect(log).toEqual(["req turn/start", "req session/compact", "compacted", "req turn/start"]);
  });

  it("Muse exiting in the middle of a compaction does not block the next one", async () => {
    let exit: () => void = () => {};
    const { eng, calls } = muse((c, push, n) => {
      if (c.method === "turn/start") {
        if (n === 1) {
          push("session/contextUsage", { usedTokens: 85_000, windowTokens: 100_000 });
          // Muse dies before the compaction item comes (its exit ends the turn).
          setTimeout(() => exit(), 20);
        } else if (n === 2) push("turn/completed", { error: { kind: "contextOverflow", message: "too long" } });
        else push("turn/completed", {});
        return { turnId: `t${n}` };
      }
      if (c.method === "session/compact") {
        if (calls.filter((x) => x.method === "session/compact").length > 1) push("item/completed", compaction("manual"));
        return { status: "accepted" };
      }
    });
    const e = eng as unknown as { c: unknown; exited(): void };
    const fake = e.c;
    // The process exits; the next turn gets a new one (the same fake here).
    exit = () => {
      e.exited();
      e.c = fake;
    };
    await eng.send("one", []);
    await eng.send("two", []);
    expect(calls.filter((c) => c.method === "session/compact")).toHaveLength(2);
  });

  it("Stop while it waits for a compaction ends the turn", async () => {
    const { eng, events } = muse((c, push) => {
      if (c.method === "turn/start") {
        push("turn/completed", { error: { kind: "contextOverflow", message: "too long" } });
        return { turnId: "t" };
      }
      // Accepted, but no compaction item ever comes.
      return { status: "accepted" };
    });
    const p = eng.send("go", []);
    setTimeout(() => eng.interrupt(), 50);
    await p;
    expect(events.at(-1)).toEqual({ t: "done", reason: "interrupted" });
  });

  it("/compact on a Muse session asks Muse and shows the divider", async () => {
    const { eng, events, calls } = muse((c, push) => {
      if (c.method === "session/compact") {
        push("item/completed", compaction("manual"));
        return { status: "accepted" };
      }
    });
    await eng.compact();
    expect(calls.map((c) => c.method)).toEqual(["session/compact"]);
    expect(events).toContainEqual({ t: "compacted", before: 90_000, after: 12_000, auto: false });
  });

  it("Stop while waiting for a compaction ends the wait and stops counting it as running", async () => {
    const { eng } = muse(() => ({}));
    const inner = eng as unknown as { compacting: boolean; ctl: AbortController | null; untilCompacted(): Promise<void> };
    inner.compacting = true;
    inner.ctl = new AbortController();
    const waited = inner.untilCompacted();
    inner.ctl.abort();
    await waited;
    expect(inner.compacting).toBe(false);
  });
});
