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

/** The edit script from `a` to `b` (Myers, linear-space trace). */
export function diffOps(a: string[], b: string[]): Op[] {
  const n = a.length;
  const m = b.length;
  const max = n + m;
  const off = max;
  const v = new Int32Array(2 * max + 2);
  const trace: Int32Array[] = [];
  outer: for (let d = 0; d <= max; d++) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[off + k - 1] < v[off + k + 1]) ? v[off + k + 1] : v[off + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      v[off + k] = x;
      if (x >= n && y >= m) break outer;
    }
  }
  // Walk the trace back from the end.
  const ops: Op[] = [];
  let x = n;
  let y = m;
  for (let d = trace.length - 1; d >= 0; d--) {
    const tv = trace[d];
    const k = x - y;
    const prevK = k === -d || (k !== d && tv[off + k - 1] < tv[off + k + 1]) ? k + 1 : k - 1;
    const px = tv[off + prevK];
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
    lines.push(...hunk);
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
