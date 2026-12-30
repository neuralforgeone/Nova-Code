// Notes about project files: which ones fit a file, what moved or changed, and their text.

import { aboutText, type Memory } from "./memfmt.ts";
import type { MapView } from "./map.ts";
import { clean } from "./mappick.ts";

/** Most characters of notes sent at once. */
export const NOTE_CHARS = 3000;
/** Most characters of a note's body and name. */
const BODY_CHARS = 600;
const NAME_CHARS = 80;
/** The id of an empty file. Many files can share it. */
const EMPTY = "e69de29bb2d1";
const HEAD = "Notes about these files, saved by the user or in earlier sessions:";
/** On Windows and macOS names ignore case. */
const FOLD = process.platform === "win32" || process.platform === "darwin";

const hasStars = (p: string) => /[*?]/.test(p);
/** Ids are compared by their first 12 characters. */
const key = (id: string) => id.slice(0, 12);

/** Matches one name. `*` and `?` stay inside it. Uses two pointers, so it is never slow. */
function nameFits(pat: string, name: string): boolean {
  let p = 0;
  let s = 0;
  let star = -1;
  let mark = 0;
  while (s < name.length) {
    if (p < pat.length && pat[p] === "*") {
      star = p++;
      mark = s;
    } else if (p < pat.length && (pat[p] === "?" || pat[p] === name[s])) {
      p++;
      s++;
    } else if (star >= 0) {
      p = star + 1;
      s = ++mark;
    } else return false;
  }
  while (p < pat.length && pat[p] === "*") p++;
  return p === pat.length;
}

/** Matches a whole path. `**` takes any number of folders. */
function namesFit(pat: string[], path: string[]): boolean {
  let p = 0;
  let s = 0;
  let star = -1;
  let mark = 0;
  while (s < path.length) {
    if (p < pat.length && pat[p] === "**") {
      star = p++;
      mark = s;
    } else if (p < pat.length && nameFits(pat[p], path[s])) {
      p++;
      s++;
    } else if (star >= 0) {
      p = star + 1;
      s = ++mark;
    } else return false;
  }
  while (p < pat.length && pat[p] === "**") p++;
  return p === pat.length;
}

/** Whether a note's path or pattern fits this file. */
export function covers(pattern: string, path: string, fold = FOLD): boolean {
  const [pat, p] = fold ? [pattern.toLowerCase(), path.toLowerCase()] : [pattern, path];
  if (!hasStars(pat)) return p === pat || p.startsWith(`${pat}/`);
  // "*.css" fits at any depth.
  return namesFit((pat.includes("/") ? pat : `**/${pat}`).split("/"), p.split("/"));
}

/** Notes about this file. */
export function notesOn(notes: readonly Memory[], path: string): Memory[] {
  return notes.filter((m) => m.files?.some((f) => covers(f, path)));
}

/** Files of a note that changed since it was written. */
export function changedSince(m: Memory, view: MapView): string[] {
  if (m.type !== "project" || !m.seen?.length) return [];
  const seen = new Set(m.seen.map(key));
  const changed = (m.files ?? []).filter((f) => {
    const file = view.files.get(f);
    return file !== undefined && !seen.has(key(file.id));
  });
  return [...new Set(changed)];
}

/** The note with file ids and new paths, or null when nothing changed. */
export function brought(m: Memory, view: MapView): Memory | null {
  const files = m.files ?? [];
  const here = new Set(files.flatMap((f) => (view.files.has(f) ? [key(view.files.get(f)!.id)] : [])));
  if (!m.seen?.length) return here.size ? { ...m, seen: [...here] } : null;
  const gone = files.filter((f) => !hasStars(f) && !view.files.has(f));
  // Usually nothing moved, so this stops early.
  if (!gone.length) return null;
  const paths = [...view.files.keys()];
  const missing = gone.filter((f) => !paths.some((p) => p.startsWith(`${f}/`)));
  const seen = new Set(m.seen.map(key).filter((id) => id !== EMPTY));
  // If the file is still there, the other one is a copy.
  const moved = [...view.files.values()].filter((f) => seen.has(key(f.id)) && !here.has(key(f.id)) && !files.some((p) => covers(p, f.path)));
  return moved.length && moved.length <= missing.length ? { ...m, files: [...files, ...moved.map((f) => f.path)] } : null;
}

const cutAt = (s: string, max: number) => (s.length > max ? `${s.slice(0, max)}…` : s);

/** One note as lines. */
function noteLines(m: Memory, changed: string[]): string[] {
  const cut = cutAt(m.body.trim() || m.description.trim(), BODY_CHARS);
  const about = m.files?.length ? `, about ${aboutText(m.files.map(clean))}` : "";
  const body = cut.split(/\r?\n/).map((l) => clean(l.trimEnd())).filter(Boolean);
  const lines = [`- ${clean(cutAt(m.name, NAME_CHARS))} (${m.type}${about}): ${body[0] ?? ""}`.trimEnd(), ...body.slice(1).map((l) => `  ${l}`)];
  if (changed.length) lines.push(`  Written when ${aboutText(changed.map(clean))} ${changed.length === 1 ? "was" : "were"} different, so check it.`);
  return lines;
}

/** Text of the notes that fit in the room. */
export function notesText(notes: readonly Memory[], view: MapView | null): { text: string; notes: Memory[] } {
  let text = "";
  const kept: Memory[] = [];
  for (const m of notes) {
    const block = noteLines(m, view ? changedSince(m, view) : []).join("\n");
    const next = text ? `${text}\n${block}` : `${HEAD}\n${block}`;
    if (next.length >= NOTE_CHARS) continue;
    text = next;
    kept.push(m);
  }
  return kept.length ? { text, notes: kept } : { text: "", notes: [] };
}
