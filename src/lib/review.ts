// Review: which sessions wait for a look, which files they share, and the test
// command of a project. Pure; the git calls are in reviewapi.ts.

import { titleText, type SessionMeta } from "./sessions";

export const REVIEW_STATE = "review";

type Changes = SessionMeta["changes"];

export function uncommittedLines(c: Changes): number {
  return (c.uncommitted?.added ?? 0) + (c.uncommitted?.removed ?? 0);
}

/** Work not committed yet: a merge or squash waits for a commit first. */
export function hasUncommitted(m: Pick<SessionMeta, "changes">): boolean {
  return uncommittedLines(m.changes) > 0;
}

export function hasChanges(m: Pick<SessionMeta, "changes">): boolean {
  return m.changes.added + m.changes.removed > 0 || hasUncommitted(m);
}

/** The sessions of the open project with their own branch and worktree, not running, archived or a run of a multi-run. */
function withWorktree(list: SessionMeta[], project: string | null, running: Set<string>): SessionMeta[] {
  if (!project) return [];
  return list
    .filter(
      (m) =>
        m.project === project &&
        !m.archived &&
        !m.runOf &&
        !(m.multi && !m.multi.picked) &&
        m.worktree &&
        !!m.branch &&
        !!m.base &&
        !running.has(m.id),
    )
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

/**
 * The sessions that wait for review: changes against their base and not merged
 * yet. Newest first. The Review badge counts these.
 */
export function reviewable(list: SessionMeta[], project: string | null, running: Set<string>): SessionMeta[] {
  return withWorktree(list, project, running).filter((m) => !m.merged && hasChanges(m));
}

/** The sessions whose branch is in its base and whose worktree is still there. Newest first. */
export function mergedSessions(list: SessionMeta[], project: string | null, running: Set<string>): SessionMeta[] {
  return withWorktree(list, project, running).filter((m) => !!m.merged);
}

export interface Overlap {
  /** Files this row changes that another row changes too. */
  shared: string[];
  /** The titles of the other rows that share at least one of them. */
  others: string[];
}

/** Which rows change the same files. Rows that share nothing are left out. */
export function overlaps(rows: { id: string; title: string; files: string[] }[]): Map<string, Overlap> {
  const out = new Map<string, Overlap>();
  for (const r of rows) {
    const mine = new Set(r.files);
    const shared = new Set<string>();
    const others = new Set<string>();
    for (const o of rows) {
      if (o.id === r.id) continue;
      const common = o.files.filter((f) => mine.has(f));
      if (!common.length) continue;
      common.forEach((f) => shared.add(f));
      others.add(titleText(o.title));
    }
    if (shared.size) out.set(r.id, { shared: [...shared].sort(), others: [...others] });
  }
  return out;
}

/**
 * The test command a project's root suggests: `test` in package.json (run with
 * the package manager its lockfile names), else `cargo test` for a Cargo project.
 * `entries` are the root's file names.
 */
export function detectTestCommand(entries: string[], pkgJson: string | null): string {
  if (pkgJson && hasTestScript(pkgJson)) {
    const pm = entries.includes("pnpm-lock.yaml") ? "pnpm" : entries.includes("yarn.lock") ? "yarn" : "npm";
    return `${pm} test`;
  }
  if (entries.includes("Cargo.toml")) return "cargo test";
  return "";
}

function hasTestScript(json: string): boolean {
  try {
    const p = JSON.parse(json) as { scripts?: Record<string, unknown> };
    return typeof p.scripts?.test === "string" && p.scripts.test.trim() !== "";
  } catch {
    return false;
  }
}

/** The saved test command per project (project path → command). */
export function sanitizeTestCommands(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [project, cmd] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof cmd === "string" && cmd.trim()) out[project] = cmd.trim();
  }
  return out;
}

/** How a test run ended: it passed, failed, was stopped by the user, or ran past its time limit. */
export function testOutcome(run: { ok: boolean; timedOut: boolean }, stopped: boolean): "passed" | "failed" | "stopped" | "timedOut" {
  if (run.timedOut) return "timedOut";
  if (stopped) return "stopped";
  return run.ok ? "passed" : "failed";
}
