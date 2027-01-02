// Brings a change made on disk into a file that has unsaved edits.

import { Chunk, diff } from "@codemirror/merge";
import { ChangeSet, type Text } from "@codemirror/state";

const changesOf = (a: Text, b: Text) => ChangeSet.of(diff(a.toString(), b.toString(), { scanLimit: 500 }).map((c) => ({ from: c.fromA, to: c.toA, insert: b.slice(c.fromB, c.toB) })), a.length);

/** The changes from `base` to `theirs`, to be applied to `mine`. Null when both changed the same lines or lines next to each other. */
export function bringIn(base: Text, mine: Text, theirs: Text): ChangeSet | null {
  const ours = Chunk.build(base, mine, { scanLimit: 500 });
  if (Chunk.build(base, theirs, { scanLimit: 500 }).some((t) => ours.some((m) => m.fromA <= t.toA && t.fromA <= m.toA))) return null;
  return changesOf(base, theirs).map(changesOf(base, mine));
}
