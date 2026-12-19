// Open editor tabs per project, saved in settings so a restart brings them
// back: which tabs, which one was active, and the cursor line of each file.

import type { TabKind, TabsState } from "./tabs";

export interface SavedTab {
  kind: TabKind;
  path: string;
}

export interface ProjectSession {
  tabs: SavedTab[];
  /** Index into `tabs` of the active tab, or -1. */
  active: number;
  /** 1-based cursor line per file path. */
  lines: Record<string, number>;
}

/** Keyed by the project's absolute root, as Rust reports it. */
export type Sessions = Record<string, ProjectSession>;

const MAX_TABS = 40;

function sanitizeSession(v: unknown): ProjectSession | null {
  if (!v || typeof v !== "object") return null;
  const r = v as Record<string, unknown>;
  const tabs: SavedTab[] = [];
  if (Array.isArray(r.tabs)) {
    for (const t of r.tabs) {
      const o = (t && typeof t === "object" ? t : {}) as Record<string, unknown>;
      const ok = (o.kind === "file" || o.kind === "diff") && typeof o.path === "string" && o.path && !o.path.includes("..");
      if (ok && !tabs.some((x) => x.kind === o.kind && x.path === o.path)) tabs.push({ kind: o.kind as TabKind, path: o.path as string });
      if (tabs.length >= MAX_TABS) break;
    }
  }
  if (!tabs.length) return null;
  const a = typeof r.active === "number" && Number.isInteger(r.active) ? r.active : -1;
  const lines: Record<string, number> = {};
  if (r.lines && typeof r.lines === "object") {
    for (const [p, n] of Object.entries(r.lines as Record<string, unknown>)) {
      if (typeof n === "number" && Number.isInteger(n) && n >= 1 && tabs.some((t) => t.path === p)) lines[p] = n;
    }
  }
  return { tabs, active: a >= 0 && a < tabs.length ? a : -1, lines };
}

/** Anything read from disk becomes valid sessions; only projects in `recents` are kept. */
export function sanitizeSessions(v: unknown, recents: readonly string[]): Sessions {
  const out: Sessions = {};
  if (!v || typeof v !== "object" || Array.isArray(v)) return out;
  for (const [root, s] of Object.entries(v as Record<string, unknown>)) {
    if (!recents.includes(root)) continue;
    const clean = sanitizeSession(s);
    if (clean) out[root] = clean;
  }
  return out;
}

/** The session to save for the current tabs. `lineOf` gives a file's cursor line. */
export function snapshot(tabs: TabsState, lineOf: (path: string) => number | undefined): ProjectSession | null {
  if (!tabs.tabs.length) return null;
  // Only files and diffs come back on restore; the others would shift the active index.
  const saved = tabs.tabs
    .filter((t) => t.kind === "file" || t.kind === "diff")
    .slice(0, MAX_TABS)
    .map((t) => ({ kind: t.kind, path: t.path }));
  if (!saved.length) return null;
  const lines: Record<string, number> = {};
  for (const t of saved) {
    if (t.kind !== "file") continue;
    const n = lineOf(t.path);
    if (n && n > 1) lines[t.path] = n;
  }
  return { tabs: saved, active: saved.findIndex((t) => `${t.kind}:${t.path}` === tabs.active), lines };
}

/** Sessions with `root` set to `s` (or removed when null), keeping only recent projects. */
export function withSession(all: Sessions, root: string, s: ProjectSession | null, recents: readonly string[]): Sessions {
  const out: Sessions = {};
  for (const [k, v] of Object.entries(all)) if (k !== root && recents.includes(k)) out[k] = v;
  if (s && recents.includes(root)) out[root] = s;
  return out;
}

/** Plain-data equality, so unchanged snapshots do not rewrite settings. */
export const sameSession = (a: ProjectSession | undefined | null, b: ProjectSession | undefined | null): boolean =>
  JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
