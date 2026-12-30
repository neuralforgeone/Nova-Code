// Builds the memory file for a note on the map.

import type { MapNote } from "../../sidecar/protocol.ts";
import { findSecret, fileList, format, oneLine, slugName } from "../../sidecar/memfmt.ts";
import { t } from "./i18n";

const NAME_WORDS = 6;
const NAME_MAX = 60;
const DESC_MAX = 140;

/** Name of a new note: its first words, 60 characters at most. */
const nameOf = (text: string): string => oneLine(text).split(" ").slice(0, NAME_WORDS).join(" ").slice(0, NAME_MAX).trimEnd();

/** Description: the first line, 140 characters at most. */
const descOf = (text: string): string => {
  const line = text.trim().split(/\r?\n/)[0].trim();
  return line.length > DESC_MAX ? line.slice(0, DESC_MAX - 1) + "…" : line;
};

/** First free name: as it is, then with " 2", " 3" and so on. */
function freeName(base: string, taken: readonly string[]): { name: string; file: string } {
  for (let k = 1; ; k++) {
    const suffix = k === 1 ? "" : ` ${k}`;
    const name = base.slice(0, NAME_MAX - suffix.length).trimEnd() + suffix;
    const file = `${slugName(name)}.md`;
    if (!taken.includes(file)) return { name, file };
  }
}

/** File name and text for a note. `taken`: names in use. */
export function noteFile(text: string, files: string[], old: MapNote | null, taken: readonly string[]): { file: string; text: string } {
  const keep = fileList(files.join(", "));
  if (old) {
    // Keep a description the user wrote.
    const description = old.description === descOf(old.body) ? descOf(text) : old.description;
    return { file: old.file, text: format({ name: old.name, description, type: old.type, body: text, files: keep }) };
  }
  const { name, file } = freeName(nameOf(text), taken);
  return { file, text: format({ name, description: descOf(text), type: "project", body: text, files: keep }) };
}

/** Where notes show: at their files, or at the folder for more than three. */
export function noteMarks(notes: readonly MapNote[], folderOf: (file: number) => number): { files: Set<number>; folders: Set<number> } {
  const files = new Set<number>();
  const folders = new Set<number>();
  for (const n of notes) {
    const inside = new Map<number, number[]>();
    for (const i of n.on) inside.set(folderOf(i), [...(inside.get(folderOf(i)) ?? []), i]);
    for (const [f, its] of inside) {
      if (its.length > 3) folders.add(f);
      else its.forEach((i) => files.add(i));
    }
  }
  return { files, folders };
}

/** Why a note cannot be saved, or null. */
export function noteProblem(text: string, files: string[]): string | null {
  if (!text.trim()) return t("A note needs some text");
  const secret = findSecret(`${text}\n${files.join("\n")}`);
  return secret ? t("Not saved: it looks like it contains {what}. Memories never hold secrets.", { what: t(secret) }) : null;
}
