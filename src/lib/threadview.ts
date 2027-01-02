// Which part of a long chat is on the page. Thousands of rows made every word, key and scroll
// slow, so only the rows near the view exist and the rest is empty space of about their height.

import type { Item } from "./thread";

/** Rows come and go in blocks of this many items. */
export const BLOCK = 10;
export const blocksOf = (items: number) => Math.ceil(items / BLOCK);

/** Blocks on the page: the first, and the one after the last. */
export interface Span {
  from: number;
  to: number;
}

/** Put a block on the page when it is this many views away, take it off when it is further than FAR. */
const NEAR = 1;
const FAR = 3;

/**
 * The blocks to have on the page while `top` to `top + view` is visible. `heights`: of every block.
 * `all` is what it should come to; `next` is the step to take now: what is in view at once, and of
 * the rest one block on each side, so no frame takes long.
 */
export function wanted(now: Span, heights: readonly number[], top: number, view: number): { next: Span; all: Span } {
  const total = heights.reduce((a, h) => a + h, 0);
  const at = Math.max(0, Math.min(top, total - view));
  const within = (views: number): Span => {
    let y = 0;
    let from = -1;
    let to = 0;
    for (let k = 0; k < heights.length; k++) {
      const end = y + heights[k];
      if (end > at - view * views && y < at + view * (1 + views)) {
        if (from < 0) from = k;
        to = k + 1;
      }
      y = end;
    }
    return { from: Math.max(0, from), to };
  };
  const near = within(NEAR);
  const seen = within(0);
  // Somewhere else in the chat: nothing on the page is close to it.
  if (now.to < seen.from || now.from > seen.to) return { next: seen, all: near };
  const keep = within(FAR);
  const all = { from: Math.min(near.from, Math.max(now.from, keep.from)), to: Math.max(near.to, Math.min(now.to, keep.to)) };
  return { next: { from: Math.max(all.from, Math.min(seen.from, now.from - 1)), to: Math.min(all.to, Math.max(seen.to, now.to + 1)) }, all };
}

const lines = (s: string, width: number) => {
  let n = Math.ceil(s.length / width);
  for (let i = s.indexOf("\n"); i >= 0; i = s.indexOf("\n", i + 1)) n++;
  return n;
};

/** About how high an item is in px, before it was ever on the page. */
export function guess(it: Item, open: boolean): number {
  switch (it.k) {
    case "step": {
      const d = it.detail;
      if (!open || !d) return 24;
      const rows = d.kind === "diff" ? d.lines.length : d.kind === "read" ? d.lines.length : 12;
      return 24 + 44 + Math.min(228, rows * 20) + (rows > 12 ? 28 : 0);
    }
    case "text":
      return it.narration ? 11 + lines(it.text, 95) * 21 : 42 + lines(it.text, 90) * 25;
    case "user":
      return 36 + lines(it.text, 70) * 22 + (it.imgs?.length ? 120 : 0);
    case "think":
      return 26;
    case "shot":
      return 340;
    case "approval":
    case "question":
    case "propose":
      return 200;
    default:
      return 44;
  }
}

/** Where an item sits: steps and narration lines form a trace block. */
export interface Pos {
  trace: boolean;
  /** Last step of its block (draws └ instead of ├). */
  lastStep: boolean;
  /** Last item of its block (adds the block's bottom margin). */
  end: boolean;
}

// A narration line sits in the trace block from its first delta, so it never moves when it ends.
const inTrace = (it: Item | undefined) => !!it && (it.k === "step" || (it.k === "text" && it.narration));

export function posAt(items: readonly Item[], i: number): Pos {
  const it = items[i];
  if (!inTrace(it)) return { trace: false, lastStep: false, end: false };
  let j = i + 1;
  while (inTrace(items[j]) && items[j].k !== "step") j++;
  return { trace: true, lastStep: it.k === "step" && items[j]?.k !== "step", end: !inTrace(items[i + 1]) };
}
export const samePos = (a: Pos, b: Pos) => a.trace === b.trace && a.lastStep === b.lastStep && a.end === b.end;

/** The newest item that waits for an answer, or -1. One from before the last message no longer counts. */
export function waitingAt(items: readonly Item[]): number {
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    if (it.k === "user" && !it.steered) return -1;
    if (it.k === "approval" || (it.k === "question" && !it.done) || (it.k === "site" && !it.decision && !it.expired) || (it.k === "propose" && it.state === "open")) return i;
  }
  return -1;
}
