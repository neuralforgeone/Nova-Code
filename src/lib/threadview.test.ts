import { createRoot, createSignal } from "solid-js";
import { describe, expect, it } from "vitest";
import type { Item } from "./thread";
import { BLOCK, blocksOf, guess, posAt, waitingAt, wanted } from "./threadview";

const step = (id: string, more: object = {}) => ({ k: "step", id, kind: "run", target: "x", state: "ok", meta: "done", ...more }) as Item;
const text = (id: string, narration = false) => ({ k: "text", id, text: "hello", narration, open: false }) as Item;

describe("the blocks on the page", () => {
  const H = Array.from({ length: 100 }, () => 1000);

  const all = (now: { from: number; to: number }, top: number, heights: readonly number[] = H) => wanted(now, heights, top, 1000).all;
  const next = (now: { from: number; to: number }, top: number) => wanted(now, H, top, 1000).next;

  it("has the blocks in view and one view more on each side", () => {
    expect(all({ from: 0, to: 0 }, 50_000)).toEqual({ from: 49, to: 52 });
    expect(all({ from: 90, to: 100 }, 50_500)).toEqual({ from: 49, to: 53 });
  });

  it("brings what is in view at once, and the rest a block at a time", () => {
    let now = next({ from: 90, to: 100 }, 50_500);
    expect(now).toEqual({ from: 50, to: 52 });
    now = next(now, 50_500);
    expect(now).toEqual({ from: 49, to: 53 });
    expect(next(now, 50_500)).toEqual(now);
    expect(next({ from: 49, to: 53 }, 52_500)).toEqual({ from: 49, to: 54 });
  });

  it("at the ends, and past them, shows the first and the last block", () => {
    expect(all({ from: 50, to: 53 }, 0)).toEqual({ from: 0, to: 2 });
    expect(all({ from: 0, to: 2 }, 99_000)).toEqual({ from: 98, to: 100 });
    expect(next({ from: 0, to: 2 }, 1e9)).toEqual({ from: 99, to: 100 });
    expect(next({ from: 50, to: 52 }, -50)).toEqual({ from: 0, to: 1 });
    expect(all({ from: 0, to: 0 }, 0, [300])).toEqual({ from: 0, to: 1 });
  });

  it("scrolling a little keeps what is on the page, scrolling on takes the far blocks off", () => {
    let now = all({ from: 0, to: 0 }, 50_000);
    now = next(now, 51_000);
    expect(now).toEqual({ from: 49, to: 53 });
    for (let y = 51_000; y <= 60_000; y += 100) now = next(now, y);
    expect(now).toEqual({ from: 57, to: 62 });
    for (let y = 60_000; y >= 55_000; y -= 100) now = next(now, y);
    expect(now).toEqual({ from: 54, to: 59 });
  });

  it("never leaves a gap and always covers the view, whatever the heights", () => {
    let seed = 7;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const heights = Array.from({ length: 80 }, () => 20 + rnd() * 4000);
    const total = heights.reduce((a, b) => a + b, 0);
    let now = { from: 78, to: 80 };
    let y = total - 900;
    for (let i = 0; i < 3000; i++) {
      y = rnd() < 0.02 ? rnd() * total : y + (rnd() - 0.55) * 1500;
      y = Math.max(0, Math.min(total - 900, y));
      now = wanted(now, heights, y, 900).next;
      const top = heights.slice(0, now.from).reduce((a, b) => a + b, 0);
      const end = top + heights.slice(now.from, now.to).reduce((a, b) => a + b, 0);
      expect(now.from).toBeLessThan(now.to);
      expect(top).toBeLessThanOrEqual(y + 0.001);
      expect(end).toBeGreaterThanOrEqual(y + 900 - 0.001);
    }
  });
});

describe("rows", () => {
  it("counts blocks", () => {
    expect([0, 1, BLOCK, BLOCK + 1].map(blocksOf)).toEqual([0, 1, 1, 2]);
  });

  it("knows a row's place in its block of steps", () => {
    const items = [text("a"), step("1"), text("n", true), step("2"), text("m", true), text("b"), step("3")];
    expect(items.map((_, i) => posAt(items, i))).toEqual([
      { trace: false, lastStep: false, end: false },
      { trace: true, lastStep: false, end: false },
      { trace: true, lastStep: false, end: false },
      { trace: true, lastStep: true, end: false },
      { trace: true, lastStep: false, end: true },
      { trace: false, lastStep: false, end: false },
      { trace: true, lastStep: true, end: true },
    ]);
  });

  it("finds the newest card that waits", () => {
    const ask = (done: boolean) => ({ k: "question", id: "q", question: "?", options: [], done }) as unknown as Item;
    expect(waitingAt([text("a"), ask(true), step("1")])).toBe(-1);
    expect(waitingAt([ask(false), text("a"), step("1")])).toBe(0);
    expect(waitingAt([ask(false), { k: "approval", id: "p", tool: "command", title: "" }, step("1")])).toBe(1);
    expect(waitingAt([{ k: "site", id: "s", origin: "x", expired: true }])).toBe(-1);
    const user = (steered: boolean) => ({ k: "user", id: "u", text: "go", atts: [], steered }) as Item;
    expect(waitingAt([ask(false), user(true), step("1")])).toBe(0);
    expect(waitingAt([ask(false), user(false), step("1")])).toBe(-1);
  });

  it("guesses more for what is higher", () => {
    const long = { ...text("t"), text: "word ".repeat(400) } as Item;
    expect(guess(long, false)).toBeGreaterThan(guess(text("t"), false) * 4);
    const diff = step("d", { detail: { kind: "diff", path: "a", added: 3, removed: 0, lines: Array(8).fill({ t: "+", s: "x" }) } });
    expect(guess(diff, true)).toBeGreaterThan(guess(diff, false) * 4);
  });
});

describe("the view of a chat", () => {
  const thread = (n: number) => Array.from({ length: n }, (_, i) => step(`s${i}`));
  async function open(n: number) {
    const { createThreadView } = await import("../components/chat/view");
    return createRoot((dispose) => {
      const [items, setItems] = createSignal<Item[]>(thread(n));
      return { view: createThreadView({ items, open: () => false, el: () => null }), setItems, items, dispose };
    });
  }

  it("opens a long chat at its end, a short one whole", async () => {
    const long = await open(6000);
    const rows = long.view.rows();
    expect(rows.at(-1)).toBe(5999);
    expect(rows.length).toBeLessThan(250);
    expect(long.view.above()).toBeGreaterThan(50_000);
    expect(long.view.below()).toBe(0);
    expect((await open(30)).view.rows()).toHaveLength(30);
  });

  it("new items show at once, a chat that loads late opens at its end", async () => {
    const o = await open(0);
    expect(o.view.rows()).toEqual([]);
    o.setItems(thread(6000));
    expect(o.view.rows().length).toBeLessThan(250);
    const first = o.view.rows()[0];
    for (let n = 6001; n < 6100; n++) {
      o.setItems(thread(n));
      expect(o.view.rows().at(-1)).toBe(n - 1);
    }
    expect(o.view.rows()[0]).toBeGreaterThanOrEqual(first);
  });

  it("many new items at once leave the rows where they are", async () => {
    const { createThreadView } = await import("../components/chat/view");
    createRoot((dispose) => {
      const [items, setItems] = createSignal<Item[]>(thread(6000));
      const view = createThreadView({ items, open: () => false, el: () => null });
      view.reach(1234);
      const rows = view.rows();
      setItems(thread(6300));
      expect(view.rows()).toEqual(rows);
      dispose();
    });
  });

  it("a rewind never leaves the page empty", async () => {
    const o = await open(6000);
    o.view.rows();
    o.setItems(thread(100));
    expect(o.view.rows().at(-1)).toBe(99);
    expect(o.view.rows().length).toBeGreaterThan(BLOCK);
    o.setItems([]);
    expect(o.view.rows()).toEqual([]);
  });

  it("goes to any item, and back to the newest", async () => {
    const o = await open(6000);
    o.view.reach(1234);
    expect(o.view.rows()).toContain(1234);
    expect(o.view.rows().length).toBeLessThan(250);
    expect(o.view.above()).toBeGreaterThan(0);
    expect(o.view.below()).toBeGreaterThan(0);
    o.view.reach(0);
    expect(o.view.rows()[0]).toBe(0);
    expect(o.view.above()).toBe(0);
    o.view.reach(5999);
    o.setItems(thread(6060));
    expect(o.view.rows().at(-1)).toBe(6059);
    o.view.all();
    expect(o.view.rows()).toHaveLength(6060);
  });
});
