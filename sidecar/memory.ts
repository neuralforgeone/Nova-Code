// Agent memory: one Markdown file per memory, in app data and never the repo:
// <data>/memory/global/ and <data>/memory/projects/<fnv64 of the repo root>/.
// The Rust core uses the same layout (src-tauri/src/sessions.rs: memory_dir).

import { mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { StartOptions } from "./protocol.ts";

export * from "./memfmt.ts";
import { MEMORY_TYPES, aboutText, fileList, findSecret, format, parse, slugName, fnv64, oneLine, projectKey, sameName, type Memory, type MemoryType, type Scope } from "./memfmt.ts";

export function memoryDirs(dataDir: string, projectRoot: string | null) {
  const base = path.join(dataDir, "memory");
  return {
    global: path.join(base, "global"),
    project: projectRoot ? path.join(base, "projects", fnv64(projectKey(projectRoot))) : null,
  };
}

async function listDir(dir: string | null, scope: Scope): Promise<Memory[]> {
  if (!dir) return [];
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return [];
  }
  const out: Memory[] = [];
  for (const f of names.sort()) {
    if (!/^[a-z0-9_-]+\.md$/i.test(f)) continue;
    try {
      const m = parse(f, await readFile(path.join(dir, f), "utf8"), scope);
      if (m) out.push(m);
    } catch {
      /* unreadable file: skip */
    }
  }
  return out;
}

const readText = (p: string): Promise<string | null> => readFile(p, "utf8").catch(() => null);

/** Same text and same files. */
const sameNote = (a: Memory, b: Memory) =>
  a.name === b.name && a.description === b.description && a.type === b.type && a.body === b.body && (a.files ?? []).join("\n") === (b.files ?? []).join("\n");

/** One write at a time per file. All sessions run in this process. */
const turns = new Map<string, Promise<unknown>>();
const inTurn = <T>(file: string, write: () => Promise<T>): Promise<T> => {
  const mine = (turns.get(file) ?? Promise.resolve()).then(write);
  turns.set(
    file,
    mine.catch(() => {}),
  );
  return mine;
};

let tmpSeq = 0;

export class MemoryStore {
  private dirs: { global: string; project: string | null };
  constructor(dataDir: string, projectRoot: string | null) {
    this.dirs = memoryDirs(dataDir, projectRoot);
  }

  async list(): Promise<Memory[]> {
    return [...(await listDir(this.dirs.project, "project")), ...(await listDir(this.dirs.global, "global"))];
  }

  /** The memory list for the start of a session. `files: false` leaves out notes about files. */
  async index(budget = 8000, o: { files?: boolean } = {}): Promise<string> {
    const all = await this.list();
    if (!all.length) return "";
    const shown = o.files === false ? all.filter((m) => !m.files?.length) : all;
    const hidden = all.length - shown.length;
    const lines: string[] = [];
    let used = 0;
    for (const m of shown) {
      const about = m.files?.length ? `; about ${aboutText(m.files)}` : "";
      const head = `- ${m.name} (${m.type}, ${m.scope}${about}): ${m.description}`;
      const body = m.body ? `\n  ${m.body.slice(0, 600).replace(/\n/g, "\n  ")}` : "";
      const entry = used + head.length + body.length < budget ? head + body : head;
      if (used + entry.length > budget * 1.2) break;
      lines.push(entry);
      used += entry.length;
    }
    if (hidden) lines.push(hidden === 1 ? "- 1 more is about certain files and comes with those files." : `- ${hidden} more are about certain files and come with those files.`);
    return lines.join("\n");
  }

  /** Saves a memory. Throws on a secret. Without `files` the old ones stay. */
  async save(scope: Scope, m: { name: string; description: string; type: string; body: string; files?: string[] }): Promise<{ file: string; updated: boolean; scope: Scope }> {
    const dir = scope === "project" ? this.dirs.project : this.dirs.global;
    if (!dir) throw new Error("there is no project for a project memory; use the global scope");
    const name = oneLine(String(m.name ?? ""));
    if (!name) throw new Error("a memory needs a name");
    const type = (MEMORY_TYPES as readonly string[]).includes(m.type) ? (m.type as MemoryType) : null;
    if (!type) throw new Error(`type must be one of ${MEMORY_TYPES.join(", ")}`);
    // Some models send null for missing values.
    const given = m.files == null ? null : fileList(String(m.files));
    if (given?.length && scope === "global") throw new Error("a memory about certain files needs the project scope");
    const body = String(m.body ?? "");
    const description = String(m.description ?? "");
    const secret = findSecret(`${name}\n${description}\n${body}\n${(given ?? []).join("\n")}`);
    if (secret) throw new Error(`not saved: it looks like it contains ${secret}. Memories never hold secrets.`);
    // File names use only a to z, so two names can clash. The second gets a number.
    for (let n = 1; ; n++) {
      const file = `${slugName(name)}${n > 1 ? `-${n}` : ""}.md`;
      const p = path.join(dir, file);
      const saved = await inTurn(p, async () => {
        const old = await readText(p);
        const was = old === null ? null : parse(file, old, scope);
        if (was && !sameName(was.name, name)) return null;
        await this.write(p, format({ name, description, type, body, files: given ?? was?.files }));
        return { file, updated: old !== null, scope };
      });
      if (saved) return saved;
    }
  }

  /** Updates a note's files and ids, unless it changed meanwhile. */
  async refresh(was: Memory, now: Memory): Promise<boolean> {
    const dir = was.scope === "project" ? this.dirs.project : this.dirs.global;
    if (!dir) return false;
    const p = path.join(dir, was.file);
    return inTurn(p, async () => {
      // Compare with the file on disk.
      const text = await readText(p);
      const disk = text === null ? null : parse(was.file, text, was.scope);
      if (!disk || !sameNote(disk, was)) return false;
      await this.write(p, format({ ...disk, files: now.files, seen: now.seen }));
      return true;
    });
  }

  /** Each save uses its own temp file. */
  private async write(p: string, text: string): Promise<void> {
    await mkdir(path.dirname(p), { recursive: true });
    const tmp = `${p}.${process.pid}-${++tmpSeq}.tmp`;
    await writeFile(tmp, text, "utf8");
    await rename(tmp, p);
  }
}

/** A memory from "remember this" in the chat: name from its first words. */
export function fromRemember(text: string): { name: string; description: string; type: MemoryType; body: string } {
  const t = oneLine(text);
  const words = t.split(" ").slice(0, 6).join(" ");
  return { name: words.length > 60 ? words.slice(0, 60) : words, description: t.length > 140 ? t.slice(0, 138) + "…" : t, type: "user", body: t };
}

export const MEMORY_TOOL = {
  name: "memory_save",
  description:
    "Save or update a memory that should carry over to future sessions: who the user is (user), how they want you to work (feedback), facts about this project not in the code (project), or pointers to outside resources (reference). Use the same name to update an entry. Never include keys, tokens or passwords. When it is about certain files, name them in files: it then comes back when those files matter.",
  parameters: {
    type: "object",
    properties: {
      scope: { type: "string", enum: ["project", "global"], description: "project: this repository only; global: every project" },
      type: { type: "string", enum: [...MEMORY_TYPES] },
      name: { type: "string", description: "short title; the same name updates the entry" },
      description: { type: "string", description: "one line used to decide when it matters" },
      body: { type: "string", description: "the fact itself, with why it matters" },
      files: {
        type: "array",
        items: { type: "string" },
        description: "project scope only: the files this is about, as paths or patterns like src/styles/*. Leave it out when it is about the whole project",
      },
    },
    required: ["scope", "type", "name", "description", "body"],
  },
} as const;

export const memoryPrompt = (index: string, write: boolean) =>
  [
    "## Memory",
    index ? `What you remembered from earlier sessions:\n${index}` : "No memories saved yet.",
    write
      ? "When the user tells you something worth keeping across sessions (a preference, a correction, a project fact), save it with memory_save. Never save secrets."
      : "Memory is read-only in this session; do not try to save new memories.",
  ].join("\n");

/** The app data folder (memory lives in `<data>/memory`). */
export const dataDir = () => (process.env.NOVA_DATA_DIR ? path.dirname(process.env.NOVA_DATA_DIR) : path.join(os.tmpdir(), "novacode-data"));

/** The memory store and switches for a session, or undefined when memory is off. */
export function memoryFor(o: Pick<StartOptions, "memory">, dir = dataDir()) {
  return o.memory && (o.memory.read || o.memory.write) ? { store: new MemoryStore(dir, o.memory.project || null), read: o.memory.read, write: o.memory.write } : undefined;
}
