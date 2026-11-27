// Follow-ups typed while the agent runs wait here, shown as chips above the
// composer. They can be edited or removed; the first one is sent when the run ends.

export interface Queued {
  id: string;
  text: string;
}

let n = 0;

export const enqueue = (q: readonly Queued[], text: string): Queued[] => (text.trim() ? [...q, { id: `q${++n}`, text: text.trim() }] : [...q]);

export const removeQueued = (q: readonly Queued[], id: string): Queued[] => q.filter((x) => x.id !== id);

/** Editing to empty text removes the entry. */
export const editQueued = (q: readonly Queued[], id: string, text: string): Queued[] =>
  text.trim() ? q.map((x) => (x.id === id ? { ...x, text: text.trim() } : x)) : removeQueued(q, id);

/** The next message to send, and what stays queued. */
export const takeNext = (q: readonly Queued[]): [Queued | null, Queued[]] => (q.length ? [q[0], q.slice(1)] : [null, []]);

/** Chip label: the start of the message. */
export const chipText = (t: string) => (t.length > 40 ? t.slice(0, 38) + "…" : t);
