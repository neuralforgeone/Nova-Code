// Finds files on the map by path, text and notes.

import type { MapData, MapNote } from "../../sidecar/protocol.ts";
import { basename } from "./paths";

/** Text without case and accents. The Turkish ı counts as i. */
export const fold = (s: string) => s.toLowerCase().normalize("NFD").replace(/\p{M}+/gu, "").replaceAll("ı", "i");

const wordsOf = (query: string) => fold(query).split(/\s+/).filter(Boolean);

/** Notes with every word. All notes without words. */
export function findNotes(notes: readonly MapNote[], query: string): MapNote[] {
  const words = wordsOf(query);
  return notes.filter((n) => {
    const text = fold([n.name, n.body || n.description, ...n.files].join("\n"));
    return words.every((w) => text.includes(w));
  });
}

/** Files with every word, best first. Null without words. */
export function findFiles(data: MapData, degree: readonly number[], query: string): number[] | null {
  const words = wordsOf(query);
  if (!words.length) return null;
  const notes = data.files.map(() => "");
  for (const n of data.notes) for (const i of n.on) notes[i] += `\n${n.name}\n${n.body || n.description}`;
  const holds = (text: string) => words.every((w) => text.includes(w));
  const found: [rank: number, i: number][] = [];
  data.files.forEach((f, i) => {
    const path = fold(f.path);
    const name = basename(path);
    if (holds(path)) found.push([name.startsWith(words.join(" ")) ? 0 : holds(name) ? 1 : 2, i]);
    else if (holds(fold(`${path}\n${f.say}${notes[i]}`))) found.push([3, i]);
  });
  return found.sort((a, b) => a[0] - b[0] || degree[b[1]] - degree[a[1]] || a[1] - b[1]).map(([, i]) => i);
}
