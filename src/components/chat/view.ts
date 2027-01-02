// The rows of a chat that are on the page (src/lib/threadview.ts says which).

import { createMemo, createSignal, untrack } from "solid-js";
import type { Item } from "../../lib/thread";
import { BLOCK, blocksOf, guess, wanted, type Span } from "../../lib/threadview";

/** Entry animations are off for rows that come back while scrolling (`.still`). */
const STILL_MS = 600;

interface Shown extends Span {
  /** Items there were when this was worked out. */
  n: number;
  /** Height of what is not on the page, px. */
  above: number;
  below: number;
}

export type ThreadView = ReturnType<typeof createThreadView>;

export function createThreadView(d: { items: () => readonly Item[]; open: (id: string, def: boolean) => boolean; el: () => HTMLElement | null }) {
  /** Heights of blocks as they were on the page or guessed, with their number of items then. */
  const known = new Map<number, { n: number; h: number }>();
  const sizeOf = (k: number, n: number) => Math.min(BLOCK, n - k * BLOCK);
  const height = (k: number, n: number) => {
    const size = sizeOf(k, n);
    const was = known.get(k);
    if (was?.n === size) return was.h;
    let h = 0;
    const items = d.items();
    for (let i = k * BLOCK; i < k * BLOCK + size; i++) {
      const it = items[i];
      h += guess(it, it.k === "step" && d.open(it.id, it.kind === "edit" || it.kind === "write"));
    }
    known.set(k, { n: size, h });
    return h;
  };
  const sum = (from: number, to: number, n: number) => {
    let h = 0;
    for (let k = from; k < to; k++) h += height(k, n);
    return h;
  };
  /** `to` is Infinity at the end of the chat, so new items show at once. */
  const shown = (from: number, to: number, n: number): Shown =>
    untrack(() => ({ from, to: to >= blocksOf(n) ? Infinity : to, n, above: sum(0, from, n), below: sum(to, blocksOf(n), n) }));
  const newest = (n: number): Shown => {
    const enough = globalThis.innerHeight || 1000;
    let from = blocksOf(n);
    for (let h = 0; from > 0 && h < enough; ) h += untrack(() => height(--from, n));
    return shown(from, Infinity, n);
  };

  const [state, setState] = createSignal<Shown>({ from: 0, to: Infinity, n: 0, above: 0, below: 0 });
  const view = createMemo<Shown>(() => {
    const n = d.items().length;
    const s = state();
    // The chat was just loaded, or rewound to before the first row.
    return !s.n || s.from >= Math.max(1, blocksOf(n)) ? newest(n) : s;
  });
  const rows = createMemo<number[]>(
    () => {
      const v = view();
      const from = v.from * BLOCK;
      return Array.from({ length: Math.max(0, Math.min(d.items().length, v.to * BLOCK) - from) }, (_, i) => from + i);
    },
    [],
    { equals: (a, b) => a.length === b.length && a[0] === b[0] },
  );

  const row = (i: number) => d.el()?.querySelector<HTMLElement>(`:scope > [data-i="${i}"]`) ?? null;
  const gaps = () => d.el()?.querySelectorAll<HTMLElement>(":scope > .tgap");

  /** Remembers the real heights of the blocks on the page. Gives where the first item would begin, px. */
  function measure(now: Span, n: number): number {
    const [above, below] = gaps() ?? [];
    if (!above || !below) return 0;
    let y = above.offsetTop + above.offsetHeight;
    for (let k = now.from; k < now.to; k++) {
      const end = k + 1 < now.to ? (row((k + 1) * BLOCK)?.offsetTop ?? y) : below.offsetTop;
      known.set(k, { n: sizeOf(k, n), h: end - y });
      y = end;
    }
    return above.offsetTop;
  }

  /** One side at a time: with rows added above and below at once, Solid would take the old ones off and put them back. */
  function put(next: Shown) {
    const v = view();
    const apart = next.to <= v.from || next.from >= v.to;
    if (!apart && v.from !== next.from && v.to !== next.to) setState({ ...next, from: v.from, above: v.above });
    setState(next);
  }

  let still: ReturnType<typeof setTimeout> | undefined;
  /** Rows come or go away from the view: no animation, and what the user looks at stays where it is. */
  function change(t: HTMLElement | null, next: Shown) {
    if (!t) return put(next);
    t.classList.add("still");
    clearTimeout(still);
    still = setTimeout(() => t.classList.remove("still"), STILL_MS);
    // Chromium keeps the place by itself and without stopping a smooth scroll; WebKit does not.
    if (globalThis.CSS?.supports?.("overflow-anchor", "auto")) return put(next);
    const seen = [...t.querySelectorAll<HTMLElement>(":scope > [data-i]")].find((r) => r.offsetTop + r.offsetHeight > t.scrollTop);
    const y = (seen?.offsetTop ?? 0) - t.scrollTop;
    put(next);
    if (seen?.isConnected) t.scrollTop = seen.offsetTop - y;
  }

  /** Text in the thread is selected: taking its rows off the page would drop the selection. */
  const selecting = (t: HTMLElement) => {
    const s = globalThis.getSelection?.();
    return !!s && !s.isCollapsed && s.containsNode(t, true);
  };
  /** A field inside the thread has the caret. */
  const typing = (t: HTMLElement) => /^(INPUT|TEXTAREA)$/.test(document.activeElement?.tagName ?? "") && t.contains(document.activeElement);

  let more = false;
  /** Fits the rows to what is in view now, a step at a time (`more()`: not done yet). "jump": all rows are new. */
  function settle(): "" | "step" | "jump" {
    more = false;
    const t = d.el();
    const n = d.items().length;
    const high = t?.clientHeight ?? 0;
    if (!t || !high || !n) return "";
    const v = view();
    const count = blocksOf(n);
    const now = { from: v.from, to: Math.min(v.to, count) };
    const origin = measure(now, n);
    const heights = Array.from({ length: count }, (_, k) => untrack(() => height(k, n)));
    const want = wanted(now, heights, t.scrollTop - origin, high);
    let next = want.next;
    const apart = next.to < now.from || next.from > now.to;
    if (!apart && (selecting(t) || typing(t))) next = { from: Math.min(now.from, next.from), to: Math.max(now.to, next.to) };
    more = next.from > want.all.from || next.to < want.all.to;
    if (next.from === now.from && next.to === now.to && v.n === n) return "";
    change(t, shown(next.from, next.to, n));
    return apart ? "jump" : next.from !== now.from || next.to !== now.to ? "step" : "";
  }

  /** Puts item `i` on the page, if it is not, and gives its row. */
  function reach(i: number): HTMLElement | null {
    const n = d.items().length;
    const k = Math.floor(i / BLOCK);
    const v = view();
    if (i >= 0 && i < n && (k < v.from || k >= v.to)) {
      if (d.el()) measure({ from: v.from, to: Math.min(v.to, blocksOf(n)) }, n);
      change(d.el(), shown(Math.max(0, k - 1), Math.min(blocksOf(n), k + 2), n));
    }
    return row(i);
  }

  return {
    rows,
    above: () => view().above,
    below: () => view().below,
    settle,
    more: () => more,
    reach,
    row,
    /** The newest row, when it is on the page. */
    last: () => row(d.items().length - 1),
    /** Puts every row on the page, for "select all". */
    all: () => change(d.el(), { from: 0, to: Infinity, n: d.items().length, above: 0, below: 0 }),
  };
}
