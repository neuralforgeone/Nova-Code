// Line-level change model between two texts (HEAD and the editor), built on
// @codemirror/merge's diff. Used for the gutter change bars and counts.
// Both sides are normalized to "\n" first, so a CRLF file whose HEAD blob is
// LF does not show every line as changed.

import { Chunk } from "@codemirror/merge";
import { Text } from "@codemirror/state";

/** A Text from any string, splitting on \r\n, \r or \n like CodeMirror does. */
export const textOf = (s: string): Text => Text.of(s.split(/\r\n?|\n/));

export interface LineMarks {
  /** 1-based lines in the new text that were added or changed. */
  added: Set<number>;
  /** 1-based lines in the new text that follow removed lines (or the last line when removed at the end). */
  removed: Set<number>;
}

/** First and last 1-based line a chunk side covers, or null when it covers none. */
function lineSpan(doc: Text, from: number, to: number): [number, number] | null {
  if (to <= from) return null;
  const first = doc.lineAt(Math.min(from, doc.length)).number;
  const last = doc.lineAt(Math.min(Math.max(from, to - 1), doc.length)).number;
  return [first, last];
}

export function chunks(a: Text, b: Text): readonly Chunk[] {
  return Chunk.build(a, b, { scanLimit: 5000, timeout: 200 });
}

export function lineMarks(a: Text, b: Text): LineMarks {
  const added = new Set<number>();
  const removed = new Set<number>();
  for (const c of chunks(a, b)) {
    const nb = lineSpan(b, c.fromB, c.toB);
    if (nb) {
      for (let l = nb[0]; l <= nb[1]; l++) added.add(l);
    } else if (lineSpan(a, c.fromA, c.toA)) {
      // Pure deletion: mark the line that now sits where the removed lines were.
      removed.add(Math.min(b.lineAt(Math.min(c.fromB, b.length)).number, b.lines));
    }
  }
  return { added, removed };
}

export interface OldNumbers {
  /** Old (A) line number for each new (B) line, by B line number; null for added or changed lines. */
  byLine: (number | null)[];
  /** Old line numbers of removed lines, keyed by the B position their block sits at (chunk.fromB). */
  deleted: Map<number, number[]>;
}

/**
 * Old line numbers for a unified diff, where the new text is shown with the
 * removed lines as blocks above the place they were taken from.
 */
export function oldLineNumbers(a: Text, b: Text, cs: readonly Chunk[]): OldNumbers {
  const byLine: (number | null)[] = new Array(b.lines + 1).fill(null);
  const deleted = new Map<number, number[]>();
  let line = 1;
  let delta = 0;
  for (const c of cs) {
    const sa = lineSpan(a, c.fromA, c.toA);
    const sb = lineSpan(b, c.fromB, c.toB);
    const bStart = sb ? sb[0] : b.lineAt(Math.min(c.fromB, b.length)).number;
    for (; line < bStart && line <= b.lines; line++) byLine[line] = line + delta;
    if (sb) line = sb[1] + 1;
    const aNext = sa ? sa[1] + 1 : a.lineAt(Math.min(c.fromA, a.length)).number;
    delta = aNext - line;
    if (sa) {
      const nums: number[] = [];
      for (let n = sa[0]; n <= sa[1]; n++) nums.push(n);
      deleted.set(Math.min(c.fromB, b.length), nums);
    }
  }
  for (; line <= b.lines; line++) byLine[line] = line + delta <= a.lines ? line + delta : null;
  return { byLine, deleted };
}

export interface LineCounts {
  added: number;
  removed: number;
}

/** Lines added and removed, like `git diff --numstat` (a changed line counts as both). */
export function lineCounts(a: Text, b: Text): LineCounts {
  let added = 0;
  let removed = 0;
  for (const c of chunks(a, b)) {
    const na = lineSpan(a, c.fromA, c.toA);
    const nb = lineSpan(b, c.fromB, c.toB);
    if (na) removed += na[1] - na[0] + 1;
    if (nb) added += nb[1] - nb[0] + 1;
  }
  return { added, removed };
}
