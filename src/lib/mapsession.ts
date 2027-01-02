// What the agent did with the files: told, opened and changed.

import type { StepDetail } from "../../sidecar/protocol.ts";
import type { Item } from "./thread";
import { isMac } from "./os";

export interface SessionFiles {
  told: Set<string>;
  opened: Set<string>;
  /** Lines added and removed in the session. */
  changed: Map<string, [added: number, removed: number]>;
  /** File of the last read, edit or write. */
  last: string | null;
}

/** Notes start after this line (see sidecar/mapnotes.ts). */
const NOTES = "Notes about these files, saved by the user or in earlier sessions:";
const MORE = "More files that may fit, best first: ";
/** A file line: path, line count and summary (see sidecar/mappick.ts). */
const TOLD = /^(\S.*?) \(\d+ lines?\)(?::.*)?$/;

/** Files named in a map step's text. */
export function toldIn(text: string): string[] {
  const out: string[] = [];
  for (const line of text.split("\n")) {
    if (line === NOTES) break;
    if (line.startsWith(MORE)) continue;
    const m = TOLD.exec(line);
    if (m) out.push(m[1]);
  }
  return out;
}

/** Turns any path into a project path, or null. Answers are kept: a long chat asks for the same paths over and over. */
const askers = new Map<string, (p: string) => string | null>();
export function relative(root: string): (p: string) => string | null {
  let ask = askers.get(root);
  if (!ask) {
    const known = new Map<string, string | null>();
    const find = pathIn(root);
    ask = (p) => {
      let x = known.get(p);
      if (x === undefined) known.set(p, (x = find(p)));
      return x;
    };
    askers.set(root, ask);
  }
  return ask;
}

function pathIn(root: string): (p: string) => string | null {
  const fold = /^[A-Za-z]:/.test(root) || isMac();
  const low = (s: string) => (fold ? s.toLowerCase() : s);
  const r = root.replace(/\\/g, "/").replace(/\/+$/, "");
  return (p) => {
    let x = p.trim().replace(/\\/g, "/");
    if (x.startsWith("/") || /^[A-Za-z]:\//.test(x)) {
      if (!low(x).startsWith(`${low(r)}/`)) return null;
      x = x.slice(r.length + 1);
    }
    const parts: string[] = [];
    for (const part of x.split("/")) {
      if (part === "..") {
        if (!parts.length) return null;
        parts.pop();
      } else if (part && part !== ".") parts.push(part);
    }
    return parts.join("/");
  };
}

/** Added and removed lines of a step, from its diff or its meta. */
export function linesOf(detail: StepDetail | undefined, meta: string): [number, number] {
  if (detail?.kind === "diff") return [detail.added, detail.removed];
  const added = /\+(\d+)/.exec(meta);
  const removed = /−(\d+)/.exec(meta);
  return [added ? Number(added[1]) : 0, removed ? Number(removed[1]) : 0];
}

/** Items about files. Streaming text is left out to save work. */
export const aboutFiles = (items: readonly Item[]): Item[] => items.filter((i) => i.k === "step" || i.k === "user" || i.k === "goalturn");
export const sameItems = (a: readonly Item[], b: readonly Item[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/** One file in one item. `lines`: it was changed. */
interface Touch {
  path: string;
  how: "told" | "opened" | "tried";
  lines?: [added: number, removed: number];
}

function touchesOf(it: Extract<Item, { k: "user" | "step" }>, rel: (p: string) => string | null): Touch[] {
  if (it.k === "user") return it.atts.flatMap((a) => rel(a) ?? []).map((path) => ({ path, how: "told" }));
  const out: Touch[] = [];
  // A step of the agent or a subagent.
  const add = (s: { kind: string; target: string; state: string; meta: string; detail?: StepDetail }) => {
    if (s.kind === "map") {
      if (s.detail?.kind === "text") for (const path of toldIn(s.detail.text)) out.push({ path, how: "told" });
      return;
    }
    if (s.kind !== "read" && s.kind !== "edit" && s.kind !== "write") return;
    const path = rel(s.target);
    if (path !== null) out.push({ path, how: s.state === "ok" ? "opened" : "tried", lines: s.state === "ok" && s.kind !== "read" ? linesOf(s.detail, s.meta) : undefined });
  };
  add(it);
  for (const l of it.log ?? []) if (l.k === "step") add(l);
  return out;
}

/** What each item did, by project folder: a long chat is asked again at every step. */
const touches = new Map<string, WeakMap<Item, Touch[]>>();

/** What the agent did with the files. */
export function sessionFiles(items: readonly Item[], root: string): SessionFiles {
  const told = new Set<string>();
  const opened = new Set<string>();
  const changed = new Map<string, [number, number]>();
  let last: string | null = null;
  const known = touches.get(root) ?? new WeakMap<Item, Touch[]>();
  touches.set(root, known);
  for (const it of items) {
    if (it.k !== "user" && it.k !== "step") continue;
    let list = known.get(it);
    if (!list) known.set(it, (list = touchesOf(it, relative(root))));
    for (const { path, how, lines } of list) {
      if (how === "told") {
        told.add(path);
        continue;
      }
      last = path;
      if (how === "opened") opened.add(path);
      if (!lines) continue;
      const [a, r] = changed.get(path) ?? [0, 0];
      changed.set(path, [a + lines[0], r + lines[1]]);
    }
  }
  return { told, opened, changed, last };
}
