// A narration line is drawn in its final style from its first delta: it never changes size or
// place while it streams or when it ends. A long reply is promoted to prose once.
import { describe, expect, it } from "vitest";
import { isNarration as engineNarration } from "../../sidecar/engine.ts";
import { isNarration, narrationShape } from "../../sidecar/narration.ts";
import type { AgentEvent } from "../../sidecar/protocol.ts";
import { emptyThread, reduce, type Item, type ThreadState } from "./thread";

const run = (events: AgentEvent[], s: ThreadState = emptyThread()) => events.reduce((st, e) => reduce(st, e, 0), s);
const text = (s: ThreadState, id = "t1") => s.items.find((i) => i.id === id) as Extract<Item, { k: "text" }>;
const deltas = (id: string, ...parts: string[]): AgentEvent[] => parts.map((delta) => ({ t: "text", id, delta }) as AgentEvent);

describe("narration while streaming", () => {
  it("the engines and the thread use the one shape check", () => {
    expect(engineNarration).toBe(isNarration);
    expect(narrationShape("I'll check the workspace status.")).toBe(true);
    expect(narrationShape("x".repeat(241))).toBe(false);
    expect(narrationShape("one\n\ntwo")).toBe(false);
    expect(narrationShape("see ```code```")).toBe(false);
  });

  it("a short line followed by a step is narration at every delta and after it ends", () => {
    let s = emptyThread();
    const seen: boolean[] = [];
    for (const e of deltas("t1", "I'll check ", "the workspace ", "status…")) {
      s = run([e], s);
      seen.push(text(s).narration);
    }
    s = run([{ t: "text_end", id: "t1", narration: true }, { t: "step", id: "s1", kind: "run", target: "git status" } as AgentEvent], s);
    expect(seen).toEqual([true, true, true]);
    expect(text(s)).toMatchObject({ narration: true, open: false });
    expect(text(s).settled).toBeUndefined();
  });

  it("a long reply is promoted to prose once and never goes back", () => {
    let s = emptyThread();
    const seen: boolean[] = [];
    for (const e of deltas("t1", "Here is the plan.", "\n\nFirst, ", "the limiter. ", "Then the tests.")) {
      s = run([e], s);
      seen.push(text(s).narration);
    }
    s = run([{ t: "text_end", id: "t1", narration: true }], s);
    expect(seen).toEqual([true, false, false, false]);
    expect(text(s).narration).toBe(false);
    expect(text(s).settled).toBeUndefined();
  });

  it("a short final answer becomes prose once, when it ends", () => {
    const s = run([...deltas("t1", "All tests pass."), { t: "text_end", id: "t1", narration: false }]);
    expect(text(s)).toMatchObject({ narration: false, open: false, settled: true });
  });
});
