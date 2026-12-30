// Data for the Map tab: files as numbers, and notes with file numbers.

import type { MapView } from "./map.ts";
import { brought, changedSince, covers } from "./mapnotes.ts";
import type { Memory } from "./memfmt.ts";
import type { MapData, MapNote } from "./protocol.ts";

/** Numbers of the files a note is about. An exact file wins over a folder or pattern. */
function onFiles(files: readonly string[], paths: readonly string[], index: ReadonlyMap<string, number>): number[] {
  const on = new Set<number>();
  for (const f of files) {
    const exact = index.get(f);
    if (exact !== undefined) on.add(exact);
    else paths.forEach((p, i) => covers(f, p) && on.add(i));
  }
  return [...on].sort((a, b) => a - b);
}

/** Builds the data for the Map tab. */
export function mapData(view: MapView, memories: readonly Memory[]): MapData {
  const paths = [...view.files.keys()].sort();
  const index = new Map(paths.map((p, i) => [p, i]));
  const files = paths.map((p) => {
    const f = view.files.get(p)!;
    // Skips self links and files outside the map.
    const uses = [...new Set(f.uses.map((u) => index.get(u)))].filter((i): i is number => i !== undefined && i !== index.get(p)).sort((a, b) => a - b);
    return { path: p, lines: f.lines, say: f.say, uses };
  });
  const notes = memories
    .filter((m) => m.scope === "project")
    .map((m): MapNote => {
      // Follows moved files, but does not save the note.
      const now = brought(m, view) ?? m;
      const changed = changedSince(now, view).flatMap((p) => index.get(p) ?? []).sort((a, b) => a - b);
      return { file: m.file, name: m.name, description: m.description, type: m.type, body: m.body, files: m.files ?? [], on: onFiles(now.files ?? [], paths, index), changed };
    });
  return { files, notes, cut: view.cut };
}
