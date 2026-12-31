// File notes and project_map answers for one session. Each note is sent once per agent.

import path from "node:path";
import { estTokens, newId, sleep } from "./engine.ts";
import { mapFor, type MapView } from "./map.ts";
import { brought, notesOn, notesText } from "./mapnotes.ts";
import { mapAnswer } from "./maptool.ts";
import { memoryFor, type Memory } from "./memory.ts";
import type { AgentEvent, StartOptions } from "./protocol.ts";
import { projectPath } from "./tools.ts";

export interface Notes {
  text: string;
  count: number;
}
const NONE: Notes = { text: "", count: 0 };

/** How long a note waits for the map. */
const VIEW_WAIT = 2000;

/** An edited note counts as new. Its files and ids do not matter. */
const keyOf = (m: Memory) => `${m.scope}/${m.file}\n${m.description}\n${m.body}`;

/** A path as the project has it. Other text stays as it is. */
const inProject = (root: string, p: string) => {
  try {
    return projectPath(root, p).rel;
  } catch {
    return p;
  }
};

/** Files a model gives for a memory. Some are full paths. */
export const noteFiles = (root: string, files: unknown): string[] | undefined => (Array.isArray(files) ? files.map((f) => inProject(root, String(f))) : typeof files === "string" ? files.split(",").map((f) => inProject(root, f)) : undefined);

/** The chat row for notes sent with a file. */
export function notesRow(n: Notes): AgentEvent[] {
  const id = newId("map");
  return [
    { t: "step", id, kind: "map", target: `${n.count} note${n.count === 1 ? "" : "s"}` },
    { t: "step_end", id, ok: true, meta: `about ${estTokens(n.text)} tokens`, detail: { kind: "text", text: n.text } },
  ];
}

type GuideOptions = Pick<StartOptions, "map" | "root" | "memory">;

export class Guide {
  private o: GuideOptions;
  /** Notes each agent already has. "" is the main agent. */
  private told = new Map<string, Set<string>>();

  /** Used when the map is on, or to preview what a message sends. */
  constructor(o: GuideOptions) {
    this.o = o;
  }

  view(): Promise<MapView> {
    return mapFor(this.o.map!.project).at(this.o.root);
  }

  /** After a compaction or a failed turn the notes may be gone. */
  clear() {
    this.told.clear();
  }

  /** Notes about files. Follows moved files; `writes` false only reads. */
  private async list(view: MapView | null, writes = true): Promise<Memory[]> {
    const mem = memoryFor(this.o);
    if (!mem?.read) return [];
    // A memory that cannot be read must not block the map.
    const notes = (await mem.store.list().catch(() => [])).filter((m) => m.files?.length);
    if (!view) return notes;
    return Promise.all(
      notes.map(async (m) => {
        const next = brought(m, view);
        if (next && mem.write && writes) await mem.store.refresh(m, next).catch(() => false);
        return next ?? m;
      }),
    );
  }

  private fresh(notes: Memory[], paths: readonly string[], who: string): Memory[] {
    const had = this.told.get(who);
    return [...new Set(paths.flatMap((p) => notesOn(notes, p)))].filter((m) => !had?.has(keyOf(m)));
  }

  private tell(fresh: Memory[], view: MapView | null, who: string): Notes {
    const { text, notes } = notesText(fresh, view);
    this.told.set(who, new Set([...(this.told.get(who) ?? []), ...notes.map(keyOf)]));
    return { text, count: notes.length };
  }

  /** Notes about these files the agent does not have yet. */
  async notes(paths: readonly string[], view: MapView, who = ""): Promise<Notes> {
    return this.tell(this.fresh(await this.list(view), paths, who), view, who);
  }

  /** Same as `notes`, but sends and saves nothing. */
  async peek(paths: readonly string[], view: MapView): Promise<Notes> {
    const { text, notes } = notesText(this.fresh(await this.list(view, false), paths, ""), view);
    return { text, count: notes.length };
  }

  /** Notes for a file the agent just read or changed. */
  async opened(file: string, who = ""): Promise<Notes> {
    try {
      const fresh = this.fresh(await this.list(null), [projectPath(this.o.root, file).rel], who);
      if (!fresh.length) return NONE;
      const wait = new AbortController();
      const view = await Promise.race([this.view().catch(() => null), sleep(VIEW_WAIT, wait.signal)]);
      wait.abort();
      return this.tell(fresh, view ?? null, who);
    } catch {
      return NONE; // A file outside the project has no notes.
    }
  }

  /** What the model asks about, as the project has it. Can also be words. */
  place(about: string): string {
    return path.isAbsolute(about) ? inProject(this.o.root, about) : about;
  }

  /** Answers the project_map tool. `ok` is false when the map cannot be read. */
  async answer(about: string): Promise<{ text: string; ok: boolean }> {
    try {
      const view = await this.view();
      const notes = await this.list(view);
      return { text: mapAnswer(view, this.place(about), (p) => notesText(notesOn(notes, p), view).text).text, ok: true };
    } catch (e) {
      return { text: `Error: the project map could not be read: ${(e as Error).message}`, ok: false };
    }
  }
}
