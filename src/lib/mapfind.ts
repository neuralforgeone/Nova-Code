// Finds files on the map by path, text and notes.

import type { MapData } from "../../sidecar/protocol.ts";
import { basename } from "./paths";

/** Files with every word, best first. Null without words. */
export function findFiles(data: MapData, degree: readonly number[], query: string): number[] | null {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return null;
  const notes = data.files.map(() => "");
  for (const n of data.notes) for (const i of n.on) notes[i] += `\n${n.name}\n${n.body || n.description}`;
  const holds = (text: string) => words.every((w) => text.includes(w));
  const found: [rank: number, i: number][] = [];
  data.files.forEach((f, i) => {
    const path = f.path.toLowerCase();
    const name = basename(path);
    if (holds(path)) found.push([name.startsWith(words.join(" ")) ? 0 : holds(name) ? 1 : 2, i]);
    else if (holds(`${path}\n${f.say}${notes[i]}`.toLowerCase())) found.push([3, i]);
  });
  return found.sort((a, b) => a[0] - b[0] || degree[b[1]] - degree[a[1]] || a[1] - b[1]).map(([, i]) => i);
}
