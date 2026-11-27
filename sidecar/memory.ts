// Agent memory: one Markdown file per memory, with frontmatter
// (name, description, type). Global memories and per-project memories live in
// the app data folder, never in the repo:
//
//   <data>/memory/global/<slug>.md
//   <data>/memory/projects/<fnv64 of the repo root>/<slug>.md
//
// The Rust core uses the same layout for Settings › Memory
// (src-tauri/src/sessions.rs: memory_dir). Nothing that looks like a key,
// token or password is ever stored.

import { mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { StartOptions } from "./protocol.ts";

export * from "./memfmt.ts";
import { MEMORY_TYPES, findSecret, format, parse, slugName, fnv64, oneLine, projectKey, type Memory, type MemoryType, type Scope } from "./memfmt.ts";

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

export class MemoryStore {
  private dirs: { global: string; project: string | null };
  constructor(dataDir: string, projectRoot: string | null) {
    this.dirs = memoryDirs(dataDir, projectRoot);
  }

  async list(): Promise<Memory[]> {
    return [...(await listDir(this.dirs.project, "project")), ...(await listDir(this.dirs.global, "global"))];
  }

  /** The index the agent reads at the start of a session (bodies included, within a budget). */
  async index(budget = 8000): Promise<string> {
    const all = await this.list();
    if (!all.length) return "";
    const lines: string[] = [];
    let used = 0;
    for (const m of all) {
      const head = `- ${m.name} (${m.type}, ${m.scope}): ${m.description}`;
      const body = m.body ? `\n  ${m.body.slice(0, 600).replace(/\n/g, "\n  ")}` : "";
      const entry = used + head.length + body.length < budget ? head + body : head;
      if (used + entry.length > budget * 1.2) break;
      lines.push(entry);
      used += entry.length;
    }
    return lines.join("\n");
  }

  /** Saves or updates a memory. Throws when it holds a secret or is malformed. */
  async save(scope: Scope, m: { name: string; description: string; type: string; body: string }): Promise<{ file: string; updated: boolean; scope: Scope }> {
    const dir = scope === "project" ? this.dirs.project : this.dirs.global;
    if (!dir) throw new Error("there is no project for a project memory; use the global scope");
    const name = oneLine(String(m.name ?? ""));
    if (!name) throw new Error("a memory needs a name");
    const type = (MEMORY_TYPES as readonly string[]).includes(m.type) ? (m.type as MemoryType) : null;
    if (!type) throw new Error(`type must be one of ${MEMORY_TYPES.join(", ")}`);
    const all = `${name}\n${m.description ?? ""}\n${m.body ?? ""}`;
    const secret = findSecret(all);
    if (secret) throw new Error(`not saved: it looks like it contains ${secret}. Memories never hold secrets.`);
    const file = `${slugName(name)}.md`;
    await mkdir(dir, { recursive: true });
    const p = path.join(dir, file);
    let updated = false;
    try {
      await readFile(p);
      updated = true;
    } catch {
      /* new */
    }
    const tmp = `${p}.tmp`;
    await writeFile(tmp, format({ name, description: String(m.description ?? ""), type, body: String(m.body ?? "") }), "utf8");
    await rename(tmp, p);
    return { file, updated, scope };
  }
}

/** A memory from "remember this" in the chat: name from its first words. */
export function fromRemember(text: string): { name: string; description: string; type: MemoryType; body: string } {
  const t = oneLine(text);
  const words = t.split(" ").slice(0, 8).join(" ");
  return { name: words.length > 60 ? words.slice(0, 60) : words, description: t.length > 140 ? t.slice(0, 138) + "…" : t, type: "user", body: t };
}

export const MEMORY_TOOL = {
  name: "memory_save",
  description:
    "Save or update a memory that should carry over to future sessions: who the user is (user), how they want you to work (feedback), facts about this project not in the code (project), or pointers to outside resources (reference). Use the same name to update an entry. Never include keys, tokens or passwords.",
  parameters: {
    type: "object",
    properties: {
      scope: { type: "string", enum: ["project", "global"], description: "project: this repository only; global: every project" },
      type: { type: "string", enum: [...MEMORY_TYPES] },
      name: { type: "string", description: "short title; the same name updates the entry" },
      description: { type: "string", description: "one line used to decide when it matters" },
      body: { type: "string", description: "the fact itself, with why it matters" },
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
