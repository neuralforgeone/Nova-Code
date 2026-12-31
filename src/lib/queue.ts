// Follow-ups typed while the agent runs wait here, shown as chips above the
// composer. They can be edited or removed; the first one is sent when the run ends.

import type { ImageRef, MapEdit } from "../../sidecar/protocol.ts";

/** What goes with a message: files, chips, images and the map change. */
export interface Carried {
  files: string[];
  /** `image`: a browser screenshot of the chip (app data shots/), sent as a picture. */
  extras: { label: string; text: string; image?: string }[];
  images: ImageRef[];
  /** The user's changes to the map's files. */
  map?: MapEdit;
}

export interface Queued {
  id: string;
  text: string;
  /** Taken out of the composer when the message was queued, so they go out with it. */
  carry?: Carried;
}

export const NOTHING: Carried = { files: [], extras: [], images: [] };

export const carries = (c: Carried | undefined): c is Carried => !!c && (c.files.length > 0 || c.extras.length > 0 || c.images.length > 0);

/** Whether there is anything to keep. */
const keeps = (c: Carried | undefined): c is Carried => !!c?.map || carries(c);

let n = 0;

// The launch time keeps ids apart from those of a queue saved before a restart.
const launch = Date.now().toString(36);

export const enqueue = (q: readonly Queued[], text: string, carry?: Carried): Queued[] =>
  text.trim() ? [...q, { id: `q${launch}-${++n}`, text: text.trim(), ...(keeps(carry) ? { carry } : {}) }] : [...q];

const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");

/** Reads the map change from a file. Drops broken ones. */
function restoreMap(v: unknown): MapEdit | undefined {
  if (!v || typeof v !== "object") return undefined;
  const m = v as { off?: unknown; without?: unknown; with?: unknown };
  if (m.off !== undefined && m.off !== true) return undefined;
  if (!strings(m.without) || !strings(m.with)) return undefined;
  return { ...(m.off ? { off: true } : {}), without: m.without, with: m.with };
}

/** A queued entry from the chat file, or null when it is not one. Only image references are kept, never image data. */
export function restoreQueued(raw: unknown): Queued | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as { id?: unknown; text?: unknown; carry?: { files?: unknown; extras?: unknown; images?: unknown; map?: unknown } };
  if (typeof r.id !== "string" || typeof r.text !== "string") return null;
  const list = <T>(v: unknown, ok: (x: Record<string, unknown>) => boolean, pick: (x: Record<string, unknown>) => T): T[] =>
    Array.isArray(v) ? v.filter((x) => x && typeof x === "object" && ok(x as Record<string, unknown>)).map((x) => pick(x as Record<string, unknown>)) : [];
  const map = restoreMap(r.carry?.map);
  const carry: Carried = {
    files: Array.isArray(r.carry?.files) ? r.carry.files.filter((f): f is string => typeof f === "string") : [],
    extras: list(r.carry?.extras, (x) => typeof x.label === "string" && typeof x.text === "string", (x) => ({ label: String(x.label), text: String(x.text), ...(typeof x.image === "string" ? { image: x.image } : {}) })),
    images: list(r.carry?.images, (x) => typeof x.file === "string" && typeof x.mime === "string" && typeof x.name === "string", (x) => ({ file: String(x.file), mime: String(x.mime), name: String(x.name) })),
    ...(map ? { map } : {}),
  };
  return { id: r.id, text: r.text, ...(keeps(carry) ? { carry } : {}) };
}

export const removeQueued = (q: readonly Queued[], id: string): Queued[] => q.filter((x) => x.id !== id);

/** Editing to empty text removes the entry. */
export const editQueued = (q: readonly Queued[], id: string, text: string): Queued[] =>
  text.trim() ? q.map((x) => (x.id === id ? { ...x, text: text.trim() } : x)) : removeQueued(q, id);

/** The next message to send, and what stays queued. */
export const takeNext = (q: readonly Queued[]): [Queued | null, Queued[]] => (q.length ? [q[0], q.slice(1)] : [null, []]);

/** Chip label: the start of the message. */
export const chipText = (t: string) => (t.length > 40 ? t.slice(0, 38) + "…" : t);
