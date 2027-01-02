// Line diffs for edit and write steps: Myers' O(ND) algorithm, then unified
// hunks with a few lines of context, in the DiffLine shape the chat draws.

import type { DiffLine } from "./protocol.ts";

type Op = [" " | "-" | "+", string];

/** Splits text into lines; a trailing newline does not make an empty last line. */
export function splitLines(text: string): string[] {
  if (text === "") return [];
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
}

/** Myers gives up on a stretch with more edits than this: its work and memory grow with their square. */
const MAX_EDITS = 1500;

/** The edit script from `a` to `b`. */
export function diffOps(a: string[], b: string[], depth = 0): Op[] {
  if (!a.length || !b.length) return replaced(a, b);
  return myers(a, b) ?? (depth < 4 ? split(a, b, depth) : replaced(a, b));
}

const replaced = (a: string[], b: string[]): Op[] => [...a.map((l): Op => ["-", l]), ...b.map((l): Op => ["+", l])];

/** The shortest script, or null past MAX_EDITS. */
function myers(a: string[], b: string[]): Op[] | null {
  const n = a.length;
  const m = b.length;
  const max = Math.min(n + m, MAX_EDITS);
  const off = max + 1;
  const v = new Int32Array(2 * max + 3);
  // For each d the part of `v` in use: diagonals -d-1 to d+1.
  const trace: Int32Array[] = [];
  let found = false;
  for (let d = 0; d <= max && !found; d++) {
    trace.push(v.slice(off - d - 1, off + d + 2));
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[off + k - 1] < v[off + k + 1]) ? v[off + k + 1] : v[off + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      v[off + k] = x;
      if (x >= n && y >= m) {
        found = true;
        break;
      }
    }
  }
  if (!found) return null;
  // Walk the trace back from the end.
  const ops: Op[] = [];
  let x = n;
  let y = m;
  for (let d = trace.length - 1; d >= 0; d--) {
    const tv = trace[d];
    const mid = d + 1;
    const k = x - y;
    const prevK = k === -d || (k !== d && tv[mid + k - 1] < tv[mid + k + 1]) ? k + 1 : k - 1;
    const px = tv[mid + prevK];
    const py = px - prevK;
    while (x > px && y > py) {
      ops.push([" ", a[x - 1]]);
      x--;
      y--;
    }
    if (d === 0) break;
    if (x === px) ops.push(["+", b[y - 1]]);
    else ops.push(["-", a[x - 1]]);
    x = px;
    y = py;
  }
  return ops.reverse();
}

/** Cuts both sides at lines each has exactly once, in the same order, and compares the stretches between them. */
function split(a: string[], b: string[], depth: number): Op[] {
  const once = (lines: string[]) => {
    const at = new Map<string, number>();
    lines.forEach((l, i) => at.set(l, at.has(l) ? -1 : i));
    return at;
  };
  const inA = once(a);
  const inB = once(b);
  // The longest run of such lines that goes up on both sides (patience sorting).
  const ends: number[] = [];
  const from: number[] = [];
  const at: number[] = [];
  a.forEach((l, i) => {
    const j = inB.get(l) ?? -1;
    at[i] = j;
    if (j < 0 || inA.get(l) !== i) return;
    let lo = 0;
    let hi = ends.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (at[ends[mid]] < j) lo = mid + 1;
      else hi = mid;
    }
    from[i] = lo ? ends[lo - 1] : -1;
    ends[lo] = i;
  });
  const cuts: number[] = [];
  for (let i = ends.length ? ends[ends.length - 1] : -1; i >= 0; i = from[i]) cuts.push(i);
  if (!cuts.length) return replaced(a, b);
  const out: Op[] = [];
  let i0 = 0;
  let j0 = 0;
  const stretch = (i: number, j: number) => {
    for (const op of diffOps(a.slice(i0, i), b.slice(j0, j), depth + 1)) out.push(op);
  };
  for (const i of cuts.reverse()) {
    stretch(i, at[i]);
    out.push([" ", a[i]]);
    i0 = i + 1;
    j0 = at[i] + 1;
  }
  stretch(a.length, b.length);
  return out;
}

/** Unified diff lines with `context` lines around each change, plus counts. */
export function unified(before: string, after: string, context = 3): { lines: DiffLine[]; added: number; removed: number } {
  const ops = diffOps(splitLines(before), splitLines(after));
  // Line numbers for every op.
  const rows: DiffLine[] = [];
  let o = 1;
  let nn = 1;
  let added = 0;
  let removed = 0;
  for (const [s, t] of ops) {
    if (s === " ") rows.push([" ", o++, nn++, t]);
    else if (s === "-") {
      rows.push(["-", o++, null, t]);
      removed++;
    } else {
      rows.push(["+", null, nn++, t]);
      added++;
    }
  }
  // Keep changed rows and their context; join groups into hunks.
  const keep = new Array<boolean>(rows.length).fill(false);
  rows.forEach((r, i) => {
    if (r[0] === " ") return;
    for (let j = Math.max(0, i - context); j <= Math.min(rows.length - 1, i + context); j++) keep[j] = true;
  });
  const lines: DiffLine[] = [];
  let i = 0;
  while (i < rows.length) {
    if (!keep[i]) {
      i++;
      continue;
    }
    let j = i;
    while (j < rows.length && keep[j]) j++;
    const hunk = rows.slice(i, j);
    const oldStart = hunk.find((r) => r[1] !== null)?.[1] ?? Math.max(0, (rows[i - 1]?.[1] as number) ?? 0);
    const newStart = hunk.find((r) => r[2] !== null)?.[2] ?? Math.max(0, (rows[i - 1]?.[2] as number) ?? 0);
    const oldLen = hunk.filter((r) => r[0] !== "+").length;
    const newLen = hunk.filter((r) => r[0] !== "-").length;
    lines.push(["@", null, null, `@@ -${oldStart},${oldLen} +${newStart},${newLen} @@`]);
    for (const r of hunk) lines.push(r);
    i = j;
  }
  return { lines, added, removed };
}

/** The first new-file line a diff changes, for jump-to-code. */
export function firstChangedLine(lines: DiffLine[]): number {
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (l[0] === "+") return l[2] ?? 1;
    if (l[0] === "-") {
      const next = lines.slice(i + 1).find((x) => x[2] !== null);
      return next?.[2] ?? 1;
    }
  }
  return 1;
}
