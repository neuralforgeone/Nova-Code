// Sessions: many agent sessions per project, each with its own thread, environment,
// folder (a git worktree by default), branch, terminal and run. Switching never stops the
// others. The list is a small state file written atomically; threads live in chat files.

import { batch, createMemo, createSignal } from "solid-js";
import { APPROVALS, isWaiting } from "../../sidecar/protocol.ts";
import type { AgentEvent, Approvals, Attachment, Effort, Envelope, EnvSpec, MapAsk, MapPick, StepDetail } from "../../sidecar/protocol.ts";
import { memoryFor, type AgentSettings, type ModelRef } from "./agentcfg";
import type { Power } from "./power";
import { effectiveRole, roleSpec } from "./powercfg";
import type { AgentApi } from "./agentapi";
import { chatKey, createChat, type Chat, type ChatDeps } from "./chat";
import { dropChat } from "./chatfile";
import type { EnvConfig } from "./envcfg";
import type { Providers } from "./providers";
import { titleOf, type Item } from "./thread";
import { picsOf } from "./stepmeta";
import { t as tr, tn } from "./i18n";
import { shortCommand } from "./runlabel";
import { errText } from "./errtext";
import { mdName, saveMarkdownFile, snapApi, type Restored, type SnapApi } from "./snapapi";
import { sessionMarkdown } from "./exportmd";

export type SessionState = "working" | "waiting" | "failed" | "done" | "idle" | "draft";

export interface SessionMeta {
  id: string;
  /** The project (repo root) the session belongs to. */
  project: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  envId: string;
  envType: EnvSpec["type"];
  envName: string;
  /** The folder the agent works in: a worktree, or the project itself. */
  folder: string;
  branch: string | null;
  base: string | null;
  /** NovaCode made the folder as a git worktree (and removes it with the session). */
  worktree: boolean;
  setupDone: boolean;
  archived: boolean;
  /** The + menu's "no memory" switch: neither reads nor writes memory. */
  noMemory: boolean;
  /** How the last run ended; "running" is written before a run starts (write-ahead). */
  last: "none" | "running" | "done" | "failed" | "stopped" | "interrupted";
  /** Why, in a few words (the list's meta line). */
  note: string;
  /** The whole branch against its base, committed and not; `uncommitted` is the part not committed yet. */
  changes: { added: number; removed: number; uncommitted?: { added: number; removed: number } };
  /** The ref the branch was cut from and is compared with, e.g. origin/main after a fetch. */
  baseRef?: string | null;
  /** Its branch went into the base (a Review merge, or found fully merged); the worktree may still be there. */
  merged?: boolean;
  /** The session's pull request, as last read from GitHub. */
  pr?: SessionPr;
  /** Settings › Agents role ("build", "plan", …); the default role when absent. */
  role?: string;
  /** Pinned to this session (a run's model, a scheduled task's, or a change made here). */
  model?: ModelRef;
  /** The model in `model` came from keepModel at the first send, not from a pick. */
  modelKept?: boolean;
  /** Picked in the unsent draft: the project remembers it at the first send, not at the pick. */
  modelPick?: boolean;
  approvals?: Approvals;
  effort?: Effort;
  /** "scheduled": started by a scheduled task; "run": one run of a multi-run. */
  tag?: "scheduled" | "run";
  /** A run: the session it belongs to, and its number (r1, r2, …). */
  runOf?: string;
  runNo?: number;
  /** A run made by fusion review. */
  fusion?: boolean;
  /** A multi-run: the runs and, once picked, the kept one. */
  multi?: MultiRun;
  /** A run's tokens and time, for the compare view. */
  runStats?: { tokens: number; ms: number };
  /** What the session has spent, in US dollars (the Claude engine's cost events, summed). */
  spentUsd?: number;
  /** The scheduled task that started this session. */
  taskId?: string;
  /** A run's branch, set before its worktree is made (nova/<slug>-r1). */
  wantBranch?: string;
  /** Row menu › Pin to top: the session shows in the pinned group at the top of the list. */
  pinned?: boolean;
  /** Row menu › Add tag: chips on the row, matched by the session search. */
  tags?: string[];
  /** Turns with a file snapshot to rewind to, oldest first (the Rust core keeps the same few). */
  snaps?: string[];
  /** On-demand MCP servers (Settings › MCP, not every session) turned on in this session from + in the chat. */
  mcpOn?: string[];
}

/** Snapshots kept per session; the same number as KEEP in src-tauri/src/snapshot.rs. */
export const SNAP_KEEP = 5;

/** The most recent worktree session of the project whose branch has work the base lacks (not merged, not the one's own branch). */
export function unmergedSibling(list: SessionMeta[], m: SessionMeta, base: string): SessionMeta | undefined {
  return list
    .filter((s) => s.project === m.project && s.id !== m.id && s.worktree && !s.archived && !s.runOf && !!s.branch && s.branch !== base && s.pr?.state !== "merged" && s.changes.added + s.changes.removed > 0)
    .sort((a, b) => b.updatedAt - a.updatedAt)[0];
}
export const MAX_TAGS = 8;

/** A tag as typed in the row menu: no leading #, no spaces, at most 24 characters. */
export function cleanTag(s: string): string {
  return s.trim().replace(/^#+/, "").trim().replace(/\s+/g, "-").slice(0, 24);
}

/** A message the user sent, or a goal turn NovaCode sent: where a turn starts. One sent while the agent worked belongs to that turn. */
export const isTurn = (i: Item) => (i.k === "user" && !i.steered) || i.k === "goalturn";

/** Where the last turn starts, or -1. */
export function lastTurnIndex(items: Item[]): number {
  for (let i = items.length - 1; i >= 0; i--) if (isTurn(items[i])) return i;
  return -1;
}

/** Fork from an item: everything up to the end of its turn (the next message starts the next turn). */
export function forkCut(items: Item[], from?: string): number {
  const i = from ? items.findIndex((x) => x.id === from) : -1;
  if (i < 0) return items.length;
  const j = items.findIndex((x, k) => k > i && isTurn(x));
  return j < 0 ? items.length : j;
}

/** What the toast says after a rewind (English, shown translated). */
export function rewindNote(r: Restored | null): string {
  if (!r) return "Rewound the last turn. There was no snapshot of the files for it, so they stay as they are";
  if (r.commits === "undone") return "Rewound the last turn. Files were restored from the snapshot and the turn's commit was taken off the branch";
  if (r.commits === "pushed") return "Rewound the last turn. Files were restored from the snapshot; the turn's commit stays because it was pushed";
  if (r.commits === "moved") return "Rewound the last turn. Files were restored from the snapshot; the turn's commit stays because the branch moved on since";
  return "Rewound the last turn. Files were restored from the snapshot";
}

export type RewindMode = "rewind" | "edit" | "resend";

export interface MultiRun {
  text: string;
  /** The branch name the runs share (each adds -r1, -r2, …). */
  slug: string;
  runs: string[];
  startedAt: number;
  picked?: string;
}

export interface SessionPr {
  number: number;
  url: string;
  owner: string;
  repo: string;
  state: "open" | "merged" | "closed";
  draft: boolean;
  headSha: string;
  total: number;
  failing: number;
  pending: number;
  /** GitHub says the branch conflicts with its base. */
  conflict?: boolean;
}

/** "PR #12 · 2 checks failing", "PR #12 · ready to merge", "merged #12". */
export function prLine(p: SessionPr): string {
  const pr = String(p.number);
  if (p.state === "merged") return tr("merged #{pr}", { pr });
  if (p.state === "closed") return tr("PR #{pr} · closed", { pr });
  if (p.conflict) return tr("PR #{pr} · merge conflicts", { pr });
  if (p.failing) return tn(p.failing, "PR #{pr} · {n} check failing", "PR #{pr} · {n} checks failing", { pr });
  if (p.pending) return tr("PR #{pr} · checks running", { pr });
  if (p.draft) return tr("PR #{pr} · draft", { pr });
  return p.total ? tr("PR #{pr} · ready to merge", { pr }) : tr("PR #{pr} · open", { pr });
}

function restorePr(v: unknown): SessionPr | undefined {
  if (!v || typeof v !== "object") return undefined;
  const r = v as Record<string, unknown>;
  const n = (k: string) => (typeof r[k] === "number" && Number.isFinite(r[k]) ? (r[k] as number) : 0);
  const t = (k: string) => (typeof r[k] === "string" ? (r[k] as string) : "");
  if (!n("number")) return undefined;
  const state = (["open", "merged", "closed"] as const).includes(r.state as never) ? (r.state as SessionPr["state"]) : "open";
  return { number: n("number"), url: t("url"), owner: t("owner"), repo: t("repo"), state, draft: r.draft === true, headSha: t("headSha"), total: n("total"), failing: n("failing"), pending: n("pending"), ...(r.conflict === true ? { conflict: true } : {}) };
}

/** The Rust commands sessions use (src-tauri/src/sessions.rs). */
export interface SessionApi {
  stateLoad(name: string): Promise<string | null>;
  stateSave(name: string, data: string): Promise<void>;
  branchName(text: string, prefix?: string): Promise<string>;
  /** `unborn`: the repository has no commit yet. With a detached HEAD, `default` can be a commit id. */
  branches(repo: string): Promise<{ branches: string[]; current: string | null; default: string | null; unborn?: boolean }>;
  /** `copyFiles`: the environment's patterns for ignored files to copy in; `copied` says what came along. */
  worktreeCreate(repo: string, branch: string, base: string, copyFiles?: string[]): Promise<{ path: string; branch: string; base: string; copied?: CopyReport }>;
  worktreeDirty(path: string): Promise<boolean>;
  /** Ignored files that would go with the worktree, without build output. */
  ignoredWork?(path: string, project: string): Promise<string[]>;
  worktreeRemove(repo: string, path: string, force: boolean): Promise<void>;
  /** Relinks worktrees of a project that moved here; resolves to the folders that work again. */
  worktreeReconnect?(repo: string, sessions: { project: string; folder: string }[]): Promise<string[]>;
  folderChanges(path: string, base?: string | null): Promise<{ added: number; removed: number; files: number; uncommitted?: { added: number; removed: number; files: number } }>;
  /** Fetches the base from the remote; resolves to the remote-tracking ref (origin/main). */
  fetchBase?(repo: string, remote: string, base: string, api: string | null): Promise<string>;
  isRepo(path: string): Promise<boolean>;
  /** Deletes a merged session branch (only at the merged commit). */
  deleteMergedBranch?(repo: string, branch: string, mergedHead: string): Promise<void>;
}

export interface SessionsDeps {
  api: AgentApi;
  sapi: SessionApi;
  providers: Providers;
  agent: () => AgentSettings;
  setAgent: (a: AgentSettings) => void;
  environments: () => EnvConfig[];
  defaultEnv: () => string;
  /** The open project (repo root). */
  project: () => string | null;
  /** Shows a folder in the Explorer, editor and Changes (the current session's). */
  showFolder: (folder: string) => Promise<void>;
  fileText: ChatDeps["fileText"];
  toast: (s: string) => void;
  ask: (title: string, body: string, options: { id: string; label: string; primary?: boolean; danger?: boolean }[]) => Promise<string>;
  ui: ChatDeps["ui"];
  /** A session is being deleted or let go of its worktree: its terminals and dev server end. */
  onRemove?: (id: string) => void | Promise<void>;
  /** Settings › Git & GitHub: the prefix for session branches. */
  branchPrefix?: () => string;
  /** Settings › Browser: the agent gets the browser tools. */
  browserEnabled?: () => boolean;
  /** Settings › Git & GitHub: fetch the base before a new session's worktree. */
  fetchBase?: () => { enabled: boolean; remote: string; api: string | null };
  /** Roles, skills, MCP servers and hooks for each start. */
  power?: Power;
  /** Deletes a multi-run's runs (worktrees, branches) after a confirm; false when cancelled. */
  discardRuns?: (m: SessionMeta) => Promise<boolean>;
  /** The session's changes against its base, as a unified diff (the Review role reads it). */
  diffOf?: (m: SessionMeta) => Promise<string>;
  /** Turn snapshots and forks (src-tauri/src/snapshot.rs); null rewinds the thread only. */
  snap?: SnapApi | null;
  /** Asks where to save a Markdown file and writes it; the path, or null when cancelled. */
  saveMarkdown?: (name: string, text: string) => Promise<string | null>;
  /** A short title from the session's model, for its first finished turn (`thread`: the request and reply). */
  nameSession?: (id: string, thread: string) => Promise<string>;
  /** What the map would send with a message. */
  mapPick?: (sid: string, ask: MapAsk) => Promise<MapPick>;
  now?: () => number;
}

const newId = () => `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const STATE = "sessions";

/** A run of a multi-run, for the parent's state and meta line. */
export type RunOf = (id: string) => { chat?: Chat; meta?: SessionMeta } | undefined;

/** One run's word for the list: r2 running, r3 fusion done. */
export function runWord(m: SessionMeta | undefined, c: Chat | undefined): string {
  return `r${m?.runNo ?? "?"}${m?.fusion ? ` ${tr("fusion")}` : ""} ${runState(m, c)}`;
}

/** The state part of runWord alone, in the UI language: running, needs you, done… */
export function runState(m: SessionMeta | undefined, c: Chat | undefined): string {
  const t = c?.thread();
  const st = t?.running ? (t.status && isWaiting(t.status.kind) ? "needs you" : "running") : m?.last === "failed" ? "failed" : m?.last === "stopped" ? "stopped" : m?.last === "interrupted" ? "interrupted" : m?.last === "done" ? "done" : "starting";
  return tr(st);
}

/** A session title for display: the "New session" placeholder is stored in English and shown translated. */
export const titleText = (title: string | undefined) => (!title || title === "New session" ? tr("New session") : title);

/** A stored note ("finished", "kept r2", "merged #12") in the UI language; the stored value stays English. */
export function noteText(note: string): string {
  const kept = /^kept r(\d+)$/.exec(note);
  if (kept) return tr("kept r{run}", { run: kept[1] });
  const merged = /^merged #(\d+)$/.exec(note);
  if (merged) return tr("merged #{pr}", { pr: merged[1] });
  return tr(note);
}

/** Status of a session for the list: live chat first, then how its last run ended. */
export function stateOf(meta: SessionMeta, chat: Chat | undefined, runs?: RunOf): SessionState {
  if (meta.multi && !meta.multi.picked) {
    const rs = meta.multi.runs.map((r) => runs?.(r)?.chat?.thread());
    if (rs.some((t) => t?.running && t.status && isWaiting(t.status.kind))) return "waiting";
    if (rs.some((t) => t?.running)) return "working";
    return "waiting";
  }
  const t = chat?.thread();
  if (t?.running) return t.status && isWaiting(t.status.kind) ? "waiting" : "working";
  if (meta.last === "failed") return "failed";
  if (meta.last === "done") return "done";
  if (meta.last === "none" && !(t?.items.length ?? 0)) return "draft";
  return "idle";
}

/** The meta line under a session's title: why it is in that state. */
export function metaLine(meta: SessionMeta, chat: Chat | undefined, now = Date.now(), runs?: RunOf): string {
  if (meta.multi && !meta.multi.picked) {
    const words = meta.multi.runs.map((r) => runWord(runs?.(r)?.meta, runs?.(r)?.chat));
    const going = meta.multi.runs.some((r) => runs?.(r)?.chat?.thread().running);
    return going ? words.join(" · ") : `${tr("pick a run")} · ${words.join(" · ")}`;
  }
  const t = chat?.thread();
  if (t?.running) {
    const s = t.status;
    if (!s) return tr("starting");
    if (s.kind === "ask") return tr("question for you");
    if (s.kind === "approve") return tr("needs approval");
    // The hold target is English (the key): shortened first, then shown translated.
    if (s.kind === "hold") return tr(s.target.replace(/^Waiting for you to /, "").replace(/^Browser /, "browser "));
    const verb = tr({ think: "thinking", read: "reading", search: "searching", write: "writing", edit: "editing", run: "running", skill: "loading a skill", agent: "subagent", agentread: "reading subagent output", browse: "browser", map: "reading the project map", setup: "setting up", reply: "writing the reply", pick: "pick a run", multi: "running in parallel" }[s.kind]);
    if (s.kind === "run" && s.target) return tr("{verb} {target}", { verb, target: shortCommand(s.target) });
    return s.target ? tr("{verb} {target}", { verb, target: s.target.split("/").pop() ?? "" }) : verb;
  }
  if (meta.last === "interrupted") return `${tr("interrupted")} · ${ago(meta.updatedAt, now)}`;
  if (meta.last === "none") return t?.items.length ? tr("idle") : tr("draft");
  if (meta.pr) return `${prLine(meta.pr)} · ${ago(meta.updatedAt, now)}`;
  return `${meta.note ? noteText(meta.note) : tr(meta.last)} · ${ago(meta.updatedAt, now)}`;
}

/** The whole command a running session is on, for the status line's tooltip (the line shows its short form). */
export function metaTip(chat: Chat | undefined): string | undefined {
  const th = chat?.thread();
  return th?.running && th.status?.kind === "run" && th.status.target ? `${tr("running")} ${th.status.target}` : undefined;
}

export function ago(t: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 60) return tr("just now");
  if (s < 3600) return tr("{n} min ago", { n: Math.round(s / 60) });
  if (s < 86400) return tr("{n} h ago", { n: Math.round(s / 3600) });
  return tr("{n} d ago", { n: Math.round(s / 86400) });
}

/**
 * A session nobody used yet: no message, no draft text, no setting changed from the defaults.
 * A model picked in it does not count: its project and the app keep that pick.
 */
export function untouchedMeta(m: SessionMeta, defaultEnv: string): boolean {
  return m.last === "none" && m.title === "New session" && !m.archived && !m.noMemory && !m.base && !m.worktree && m.envId === defaultEnv && !m.role && !m.multi && !m.runOf && !m.tag && !m.pinned && !m.tags?.length;
}

/** The chat file of an untouched session holds no message, draft or queued follow-up. */
export function untouchedChat(text: string | null): boolean {
  if (!text) return true;
  try {
    const j = JSON.parse(text) as { items?: unknown[]; draft?: unknown; queue?: unknown[] };
    return !(Array.isArray(j.items) && j.items.length) && !(typeof j.draft === "string" && j.draft.trim()) && !(Array.isArray(j.queue) && j.queue.length);
  } catch {
    return false;
  }
}

/** What "copy into new worktrees" brought along (the worktree's `copied`). */
export interface CopyReport {
  copied: { path: string; files: number; dir: boolean }[];
  failed: string[];
}

/** The step line for a copy: `copied 2 files (.env, .env.local)`, `copied node_modules (1,203 files)`. */
export function copiedLine(c: CopyReport): string {
  if (!c.copied.length) return tr("copy into worktree");
  if (c.copied.length === 1 && c.copied[0].dir) return tr("copied {path} ({n} files)", { path: c.copied[0].path, n: c.copied[0].files });
  const files = c.copied.reduce((n, x) => n + x.files, 0);
  return tn(files, "copied {n} file ({names})", "copied {n} files ({names})", { names: c.copied.map((x) => x.path).join(", ") });
}

/** A trace step for what the copy brought in; problems are a warning, never a stop. */
function copyStep(id: string, c: CopyReport, chat: Chat) {
  if (!c.copied.length && !c.failed.length) return;
  const sid = `copy-${id}`;
  chat.inject({ t: "step", id: sid, kind: "setup", target: copiedLine(c) });
  chat.inject(c.failed.length ? { t: "step_end", id: sid, ok: true, meta: tr("warning"), detail: { kind: "text", text: c.failed.join("\n") } } : { t: "step_end", id: sid, ok: true, meta: "done" });
}

/** Merged, and its worktree is gone: the session is finished and takes no new messages. */
export function isRetired(m: SessionMeta | null | undefined): boolean {
  return !!m && m.pr?.state === "merged" && m.envType === "worktree" && !m.worktree;
}

function restoreChanges(v: unknown): SessionMeta["changes"] {
  if (!v || typeof v !== "object") return { added: 0, removed: 0 };
  const r = v as { added?: unknown; removed?: unknown; uncommitted?: { added?: unknown; removed?: unknown } };
  const out: SessionMeta["changes"] = { added: Number(r.added) || 0, removed: Number(r.removed) || 0 };
  if (r.uncommitted && typeof r.uncommitted === "object") out.uncommitted = { added: Number(r.uncommitted.added) || 0, removed: Number(r.uncommitted.removed) || 0 };
  return out;
}

/** "+69 −1" for the branch and "12 uncommitted" (lines not committed yet), for lists and headers. */
export function changesText(c: SessionMeta["changes"]): { added: number; removed: number; uncommitted: number } {
  return { added: c.added, removed: c.removed, uncommitted: (c.uncommitted?.added ?? 0) + (c.uncommitted?.removed ?? 0) };
}

const ref = (v: unknown): ModelRef | undefined => {
  const r = v as Record<string, unknown> | null;
  return r && typeof r.provider === "string" && typeof r.id === "string" ? { provider: r.provider, id: r.id } : undefined;
};

/** The extra fields of a stored session (role, pinned settings, runs, tags). */
function restorePower(r: Partial<SessionMeta>): Partial<SessionMeta> {
  const o: Partial<SessionMeta> = {};
  if (typeof r.role === "string" && /^[a-z0-9][a-z0-9_-]{0,47}$/.test(r.role)) o.role = r.role;
  const m = ref(r.model);
  if (m) o.model = m;
  if (r.modelKept === true) o.modelKept = true;
  if (r.approvals === "ask" || r.approvals === "auto edits" || r.approvals === "full auto") o.approvals = r.approvals;
  if (["low", "medium", "high", "xhigh", "max"].includes(r.effort as string)) o.effort = r.effort;
  if (r.tag === "scheduled" || r.tag === "run") o.tag = r.tag;
  if (typeof r.runOf === "string") o.runOf = r.runOf;
  if (typeof r.runNo === "number") o.runNo = r.runNo;
  if (r.fusion === true) o.fusion = true;
  if (typeof r.taskId === "string") o.taskId = r.taskId;
  if (r.runStats && typeof r.runStats === "object") o.runStats = { tokens: Number(r.runStats.tokens) || 0, ms: Number(r.runStats.ms) || 0 };
  if (typeof r.wantBranch === "string") o.wantBranch = r.wantBranch;
  if (r.pinned === true) o.pinned = true;
  if (Array.isArray(r.tags)) {
    const tags = [...new Set(r.tags.filter((x): x is string => typeof x === "string").map(cleanTag).filter(Boolean))].slice(0, MAX_TAGS);
    if (tags.length) o.tags = tags;
  }
  if (Array.isArray(r.mcpOn)) {
    const mcpOn = r.mcpOn.filter((x): x is string => typeof x === "string").slice(0, 32);
    if (mcpOn.length) o.mcpOn = mcpOn;
  }
  if (Array.isArray(r.snaps)) {
    const snaps = r.snaps.filter((x): x is string => typeof x === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(x)).slice(-SNAP_KEEP);
    if (snaps.length) o.snaps = snaps;
  }
  const mr = r.multi as MultiRun | undefined;
  if (mr && typeof mr === "object" && Array.isArray(mr.runs)) o.multi = { text: String(mr.text ?? ""), slug: String(mr.slug ?? ""), runs: mr.runs.filter((x) => typeof x === "string"), startedAt: Number(mr.startedAt) || 0, ...(typeof mr.picked === "string" ? { picked: mr.picked } : {}) };
  return o;
}

/** Sanitizes the stored list; runs that were going when the app died become interrupted. */
export function restoreList(raw: unknown): SessionMeta[] {
  const arr = raw && typeof raw === "object" && Array.isArray((raw as { sessions?: unknown }).sessions) ? (raw as { sessions: unknown[] }).sessions : [];
  const out: SessionMeta[] = [];
  // One time for every entry that has none, so they tie and keep their stored order.
  const now = Date.now();
  for (const x of arr) {
    if (!x || typeof x !== "object") continue;
    const r = x as Partial<SessionMeta>;
    if (typeof r.id !== "string" || typeof r.project !== "string" || typeof r.folder !== "string") continue;
    out.push({
      id: r.id,
      project: r.project,
      title: typeof r.title === "string" ? r.title : "New session",
      createdAt: Number(r.createdAt) || now,
      updatedAt: Number(r.updatedAt) || now,
      envId: typeof r.envId === "string" ? r.envId : "local",
      envType: (["local", "worktree", "container", "ssh"] as const).includes(r.envType as never) ? (r.envType as SessionMeta["envType"]) : "local",
      envName: typeof r.envName === "string" ? r.envName : "This folder",
      folder: r.folder,
      branch: typeof r.branch === "string" ? r.branch : null,
      base: typeof r.base === "string" ? r.base : null,
      worktree: r.worktree === true,
      setupDone: r.setupDone === true,
      archived: r.archived === true,
      noMemory: r.noMemory === true,
      last: r.last === "running" ? "interrupted" : (["none", "done", "failed", "stopped", "interrupted"] as const).includes(r.last as never) ? (r.last as SessionMeta["last"]) : "none",
      note: r.last === "running" ? "interrupted" : typeof r.note === "string" ? r.note : "",
      changes: restoreChanges(r.changes),
      baseRef: typeof r.baseRef === "string" ? r.baseRef : null,
      ...(r.merged === true ? { merged: true } : {}),
      pr: restorePr(r.pr),
      ...restorePower(r),
    });
  }
  return out;
}

export function createSessions(d: SessionsDeps) {
  const [list, setList] = createSignal<SessionMeta[]>([]);
  const [currentId, setCurrentId] = createSignal<string | null>(null);
  const [chatsVersion, setChatsVersion] = createSignal(0);
  const chats = new Map<string, Chat>();
  let saveTimer: ReturnType<typeof setTimeout> | undefined;

  const meta = (id: string) => list().find((s) => s.id === id);
  const patch = (id: string, p: Partial<SessionMeta>, immediate = false) => {
    setList((l) => l.map((s) => (s.id === id ? { ...s, ...p } : s)));
    if (immediate) void save();
    else scheduleSave();
  };

  function scheduleSave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => void save(), 250);
  }
  async function save() {
    clearTimeout(saveTimer);
    await d.sapi.stateSave(STATE, JSON.stringify({ v: 1, sessions: list() })).catch((e) => console.error("novacode: could not save sessions", e));
  }

  const envOf = (id: string): EnvConfig => d.environments().find((e) => e.id === id) ?? d.environments()[0];

  function chatFor(id: string): Chat {
    let c = chats.get(id);
    if (c) return c;
    c = createChat({
      api: d.api,
      sid: id,
      agent: () => effectiveAgent(id),
      setAgent: (a) => setAgentFor(id, a),
      root: () => meta(id)?.folder ?? null,
      fileText: d.fileText,
      toast: d.toast,
      ui: d.ui,
      now: d.now,
      hooks: hooksFor(id),
    });
    chats.set(id, c);
    setChatsVersion((v) => v + 1);
    void c.load();
    return c;
  }

  /** The role a session runs in, with the project's override. */
  const roleOf = (m: SessionMeta) => effectiveRole(d.agent().power, m.role, m.project);

  /**
   * The agent settings a session sees: its pinned settings, then its role's defaults,
   * then (for the model) the one last picked in its project, then the app's.
   */
  function effectiveAgent(id: string): AgentSettings {
    const a = d.agent();
    const m = meta(id);
    if (!m) return a;
    const r = roleOf(m);
    return { ...a, model: m.model ?? r.model ?? a.projectModels[m.project] ?? a.model, approvals: m.approvals ?? r.approvals ?? a.approvals, effort: m.effort ?? r.effort ?? a.effort };
  }

  /**
   * A change from the composer: a picked model stays with the session and becomes its
   * project's model and the app's; other pinned settings stay with the session, the rest goes to the app.
   */
  function setAgentFor(id: string, next: AgentSettings) {
    const m = meta(id);
    const a = d.agent();
    if (!m) return d.setAgent(next);
    const r = roleOf(m);
    const eff = effectiveAgent(id);
    const same = (x: ModelRef | null | undefined, y: ModelRef | null | undefined) => x?.provider === y?.provider && x?.id === y?.id;
    const newModel = !same(next.model, eff.model);
    // A pick in an unsent draft stays with the draft: the project and the app keep their model until the first send.
    const drafting = m.last === "none" && !chats.get(id)?.thread().items.length;
    const pinAppr = !!(m.approvals || r.approvals);
    const pinEffort = !!(m.effort || r.effort);
    const p: Partial<SessionMeta> = {};
    if (newModel) Object.assign(p, { model: next.model ?? undefined, modelKept: undefined, modelPick: drafting && next.model ? true : undefined });
    if (pinAppr && next.approvals !== eff.approvals) p.approvals = next.approvals;
    if (pinEffort && next.effort !== eff.effort) p.effort = next.effort;
    if (Object.keys(p).length) patch(id, p, true);
    const pick = newModel && !drafting && next.model;
    const projectModels = pick ? { ...a.projectModels, [m.project]: next.model! } : a.projectModels;
    d.setAgent({ ...next, model: pick ? next.model : a.model, projectModels, approvals: pinAppr ? a.approvals : next.approvals, effort: pinEffort ? a.effort : next.effort });
  }

  /** A session keeps the model it first sends with, so a pick in another session of its project does not switch it. */
  function keepModel(id: string) {
    const m = meta(id);
    if (m?.modelPick && m.model) {
      patch(id, { modelPick: undefined }, true);
      d.setAgent({ ...d.agent(), model: m.model, projectModels: { ...d.agent().projectModels, [m.project]: m.model } });
      return;
    }
    if (!m || m.model || roleOf(m).model) return;
    const model = effectiveAgent(id).model;
    if (model) patch(id, { model, modelKept: true }, true);
  }

  function hooksFor(id: string): ChatDeps["hooks"] {
    return {
      // The snapshot comes after the folder is ready: the first message makes the worktree.
      beforeSend: async (text, chat) => (keepModel(id), (await prepareFolder(id, text, chat)) && (await snapshot(id, chat), true)),
      fork: (from) => void fork(id, from),
      rewind: (mode) => void rewind(id, mode),
      blocked: () => {
        const m = meta(id);
        if (m?.multi && !m.multi.picked) return tr("Compare the runs and keep one first; then this session takes messages");
        // A run takes no messages of its own, except picking up a run NovaCode closed on.
        if (m?.runOf && m.last !== "interrupted" && chats.get(id)?.thread().items.some((i) => i.k === "user")) return tr("A run takes no messages of its own. Keep it from the compare view to continue with it");
        return null;
      },
      attachments: async () => {
        const m = meta(id);
        if (!m || !d.diffOf || !roleOf(m).comments) return [] as Attachment[];
        const diff = await d.diffOf(m).catch(() => "");
        return diff.trim() ? [{ path: "changes.diff", text: diff.length > 400_000 ? diff.slice(0, 400_000) + "\n…(cut)" : diff }] : [{ path: "changes.diff", text: "(no changes yet)" }];
      },
      startExtras: async () => {
        const m = meta(id);
        if (!m) return {};
        // Unattended starts never ask: a scheduled task, or a run of a multi-run (it uses the
        // project's stored decisions, the ones its parent session made).
        const pw = d.power ? await d.power.startPower(m.project, m.role, !m.tag && !m.runOf, (t) => chats.get(id)?.note(t), (t) => chats.get(id)?.inject({ t: "status", kind: "hold", target: t }), m.mcpOn) : undefined;
        const e = envOf(m.envId);
        const env: EnvSpec = { id: e.id, name: e.name, type: e.type, setup: e.setup, dev: e.dev, vars: e.vars, secrets: e.secrets, container: e.container, ssh: e.ssh, firstRun: !m.setupDone };
        return {
          env,
          memory: memoryFor(d.agent().memory, m.project, m.noMemory),
          allow: d.agent().projectAllow[m.project] ?? { edits: false, commands: [] },
          browser: d.browserEnabled?.() ?? false,
          outside: d.agent().outsideFolder,
          map: d.agent().projectMap ? { project: m.project } : null,
          spentUsd: m.spentUsd ?? 0,
          ...(pw ?? {}),
        };
      },
      onRemember: (tool, command) => {
        const m = meta(id);
        if (!m) return;
        const a = d.agent();
        const cur = a.projectAllow[m.project] ?? { edits: false, commands: [] };
        const next = tool === "edit" ? { ...cur, edits: true } : { ...cur, commands: command && !cur.commands.includes(command) ? [...cur.commands, command] : cur.commands };
        d.setAgent({ ...a, projectAllow: { ...a.projectAllow, [m.project]: next } });
      },
      onEnvReady: () => patch(id, { setupDone: true }, true),
      onActivity: (e) => activity(id, e),
      // Uses the same files and memory as a real start.
      mapPick: async (ask) => {
        const m = meta(id);
        if (!d.mapPick || !m || !d.agent().projectMap || m.envType === "ssh") return null;
        return d.mapPick(id, { ...ask, project: m.project, root: m.folder, memory: memoryFor(d.agent().memory, m.project, m.noMemory) });
      },
    };
  }

  /** Keeps the list's state, meta line and change counts current. */
  function activity(id: string, e: AgentEvent | null) {
    const m = meta(id);
    const c = chats.get(id);
    if (!m || !c) return;
    if (e?.t === "cost") return void patch(id, { spentUsd: (m.spentUsd ?? 0) + e.usd }, true);
    if (e === null) {
      // A message just went out: written before the run starts, so a crash shows it interrupted.
      const title = m.title === "New session" ? titleOf(c.thread().items) : m.title;
      patch(id, { last: "running", note: "", title, updatedAt: Date.now() }, true);
      return;
    }
    // The engine went on by itself (a background task finished): the session is running again.
    if (e.t === "woke") {
      patch(id, { last: "running", note: "", updatedAt: Date.now() }, true);
      return;
    }
    // Only a run in progress ends: a late "done" (closing an idle engine) never overwrites a finished state.
    if (e.t === "done" && m.last === "running") {
      const last = e.reason === "end" ? "done" : e.reason === "interrupted" ? "stopped" : "failed";
      const err = [...c.thread().items].reverse().find((i) => i.k === "error") as { message: string } | undefined;
      patch(id, { last, note: last === "done" ? "finished" : last === "stopped" ? "stopped" : (err?.message ?? "failed").slice(0, 60), updatedAt: Date.now() }, true);
      // A run keeps its tokens and time for the compare view.
      const parent = m.runOf ? meta(m.runOf) : undefined;
      if (parent?.multi) patch(id, { runStats: { tokens: (m.runStats?.tokens ?? 0) + (c.thread().usage?.output ?? 0), ms: Date.now() - (m.createdAt || parent.multi.startedAt) } }, true);
      if (last === "done") autoName(id);
      void refreshChanges(id);
    } else if (e.t === "step_end" && e.detail?.kind === "diff") void refreshChanges(id);
  }

  /**
   * After a session's first finished turn, its model names it in a few words. It is asked once;
   * the title from the first message stays when the model cannot (no provider draft, an error),
   * and a title the user gave, a run's or a scheduled task's is never replaced.
   */
  const named = new Set<string>();
  function autoName(id: string) {
    const m = meta(id);
    const c = chats.get(id);
    if (!m || !c || !d.nameSession || named.has(id) || m.runOf || m.tag) return;
    named.add(id);
    const items = c.thread().items;
    const auto = titleOf(items);
    if (m.title !== auto) return;
    const asked = items.find((i) => i.k === "user") as { text: string } | undefined;
    const reply = items.find((i) => i.k === "text") as { text: string } | undefined;
    if (!asked) return;
    void d
      .nameSession(id, `user: ${asked.text.slice(0, 2000)}\nassistant: ${(reply?.text ?? "").slice(0, 800)}`)
      .then((title) => {
        if (title.trim() && meta(id)?.title === auto) patch(id, { title: title.trim() }, true);
      })
      .catch(() => {});
  }

  async function refreshChanges(id: string) {
    const m = meta(id);
    if (!m) return;
    try {
      const c = await d.sapi.folderChanges(m.folder, m.worktree ? (m.baseRef ?? m.base) : null);
      const unc = c.uncommitted ?? c;
      patch(id, { changes: { added: c.added, removed: c.removed, uncommitted: { added: unc.added, removed: unc.removed } } });
    } catch {
      /* not a repo */
    }
  }

  /** First message: names the branch and creates the worktree, showing the steps in the trace. */
  async function prepareFolder(id: string, text: string, chat: Chat): Promise<boolean> {
    const m = meta(id);
    if (!m) return false;
    // Never run in a folder that is gone: a merged session's worktree was removed.
    if (isRetired(m)) {
      d.toast(tr("Merged #{pr}. Start a new session to keep working", { pr: String(m.pr!.number) }));
      return false;
    }
    if (m.title === "New session") {
      const title = text.replace(/\s+/g, " ").trim();
      patch(id, { title: title.length > 60 ? title.slice(0, 58) + "…" : title }, true);
    }
    if (m.envType === "local" || m.envType === "ssh" || m.worktree) return true;
    let repo: boolean;
    try {
      repo = await d.sapi.isRepo(m.project);
    } catch (e) {
      // git could not answer: running in the real checkout without snapshots would lose the isolation the user picked.
      const why = e instanceof Error ? e.message : String(e);
      chat.inject({ t: "step", id: `wt-${id}`, kind: "setup", target: "worktree" });
      chat.inject({ t: "step_end", id: `wt-${id}`, ok: false, meta: "git error", detail: { kind: "text", text: why } });
      chat.inject({ t: "error", kind: "internal", message: tr("This worktree session cannot start: {why}", { why }) });
      return false;
    }
    if (!repo) {
      chat.inject({ t: "status", kind: "setup", target: tr("this folder") });
      chat.inject({ t: "step", id: `wt-${id}`, kind: "setup", target: "this folder (not a git repository, so no worktree)" });
      chat.inject({ t: "step_end", id: `wt-${id}`, ok: true, meta: "no isolation" });
      return true;
    }
    const info = await d.sapi.branches(m.project).catch(() => null);
    if (info?.unborn) return noCommitYet(id, chat);
    const base = m.base ?? info?.default ?? info?.current ?? "main";
    // Cut from the remote's current base when it can be fetched; else from the local one, with a note.
    // A commit id (the base of a detached HEAD) has no remote copy to fetch.
    let from = base;
    const fb = d.fetchBase?.();
    if (fb?.enabled && d.sapi.fetchBase && (!info || info.branches.includes(base))) {
      const fid = `fetch-${id}`;
      chat.inject({ t: "status", kind: "setup", target: `fetch ${fb.remote}/${base}` });
      // The row is written once the outcome is known, so "no remote" reads as skipped.
      try {
        from = await d.sapi.fetchBase(m.project, fb.remote, base, fb.api);
        chat.inject({ t: "step", id: fid, kind: "setup", target: `fetch ${fb.remote}/${base}` });
        chat.inject({ t: "step_end", id: fid, ok: true, meta: "up to date" });
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        const noRemote = /no remote named/i.test(msg);
        // A private repo without a login: git's own logins are not used here, only NovaCode's.
        const noLogin = /could not read (username|password)|authentication failed|terminal prompts disabled|repository not found/i.test(msg);
        chat.inject({ t: "step", id: fid, kind: "setup", target: noRemote ? "fetch skipped" : `fetch ${fb.remote}/${base}` });
        chat.inject({ t: "step_end", id: fid, ok: noRemote, meta: noRemote ? "no remote" : noLogin ? `not signed in: local ${base}` : `offline: local ${base}`, detail: { kind: "text", text: noLogin ? `NovaCode is not signed in to ${fb.remote}, so the session starts from the local ${base}. Connect GitHub in Settings › Git & GitHub to fetch it.\n\n${msg}` : msg } });
      }
    }
    const wanted = m.wantBranch ?? (await d.sapi.branchName(text, d.branchPrefix?.()));
    const stepId = `wt-${id}`;
    chat.inject({ t: "status", kind: "setup", target: `worktree ${wanted}` });
    chat.inject({ t: "step", id: stepId, kind: "setup", target: `worktree ${wanted} from ${from}` });
    const t0 = performance.now();
    try {
      const w = await d.sapi.worktreeCreate(m.project, wanted, from, envOf(m.envId).copyFiles);
      chat.inject({ t: "step_end", id: stepId, ok: true, meta: `${((performance.now() - t0) / 1000).toFixed(1)} s`, detail: { kind: "text", text: tr("Created {path} on branch {branch}, from {base}. The agent's files and commands stay in this folder.", { path: w.path, branch: w.branch, base: w.base }) } });
      if (w.copied) copyStep(id, w.copied, chat);
      patch(id, { folder: w.path, branch: w.branch, base, baseRef: from === base ? null : from, worktree: true }, true);
      if (currentId() === id) await show(id, w.path);
      return true;
    } catch (e) {
      chat.inject({ t: "step_end", id: stepId, ok: false, meta: "failed", detail: { kind: "text", text: String(e instanceof Error ? e.message : e) } });
      chat.inject({ t: "error", kind: "internal", message: `Could not create the worktree: ${e instanceof Error ? e.message : e}` });
      return false;
    }
  }

  /**
   * A repository with no commit: a worktree has nothing to start from. Asks to
   * run in the project folder instead; an unattended start only says why it stopped.
   */
  async function noCommitYet(id: string, chat: Chat): Promise<boolean> {
    const m = meta(id);
    if (!m) return false;
    const stepId = `wt-${id}`;
    const choice =
      m.tag || m.runOf
        ? "cancel"
        : await d.ask(tr("This repository has no commit yet"), tr("A worktree starts from a commit, and {project} has none. Make a first commit and send again, or run this session in the project folder itself, without a worktree.", { project: m.project }), [
            { id: "cancel", label: tr("cancel") },
            { id: "here", label: tr("run in the project folder"), primary: true },
          ]);
    if (choice === "here") {
      const e = envOf("local");
      patch(id, { envId: e.id, envType: e.type, envName: e.name }, true);
      chat.inject({ t: "step", id: stepId, kind: "setup", target: "this folder (no commit yet, so no worktree)" });
      chat.inject({ t: "step_end", id: stepId, ok: true, meta: "no isolation" });
      return true;
    }
    chat.inject({ t: "step", id: stepId, kind: "setup", target: "worktree" });
    chat.inject({ t: "step_end", id: stepId, ok: false, meta: "no commit yet" });
    chat.inject({ t: "error", kind: "internal", message: tr("This repository has no commit yet, so a worktree cannot start. Make a first commit, or run the session in the project folder.") });
    return false;
  }

  const snapOf = () => (d.snap === undefined ? snapApi() : d.snap);

  /** Before each turn: the folder's files as they are now, for /rewind. Never stops the send. */
  async function snapshot(id: string, chat: Chat) {
    const m = meta(id);
    const sa = snapOf();
    // An ssh session's files are on the remote; the local folder is not what the turn changes.
    if (!m || !sa || m.envType === "ssh") return;
    const turn = [...chat.thread().items].reverse().find(isTurn);
    if (!turn) return;
    try {
      await sa.take(m.folder, id, turn.id);
      patch(id, { snaps: [...(meta(id)?.snaps ?? []).filter((x) => x !== turn.id), turn.id].slice(-SNAP_KEEP) });
    } catch (e) {
      console.warn("novacode: no snapshot for this turn", e);
    }
  }

  /**
   * /rewind: the last turn leaves the thread and its file changes are undone
   * from the snapshot taken before it. "edit" puts the message back in the
   * box; "resend" sends it again. Asks first.
   */
  async function rewind(id: string, mode: RewindMode = "rewind"): Promise<boolean> {
    const m = meta(id);
    const c = chats.get(id);
    if (!m || !c) return false;
    if (c.thread().running) {
      d.toast(tr("Stop the run first"));
      return false;
    }
    // A run is rewound from nowhere (its composer is hidden), and a merged session's worktree is gone.
    if ((m.multi && !m.multi.picked) || m.runOf) {
      d.toast(tr("Keep a run first, then rewind the session"));
      return false;
    }
    if (isRetired(m)) {
      d.toast(tr("Merged #{pr}. Start a new session to keep working", { pr: String(m.pr!.number) }));
      return false;
    }
    const items = c.thread().items;
    const at = lastTurnIndex(items);
    if (at < 0) {
      d.toast(tr("Nothing to rewind"));
      return false;
    }
    const turn = items[at];
    const text = items.slice(at).flatMap((i) => (i.k === "user" ? [i.text] : [])).join("\n\n");
    if (mode !== "rewind" && turn.k !== "user") return false;
    const sa = snapOf();
    const has = !!sa && !!m.snaps?.includes(turn.id);
    const what = has
      ? tr("Your last message and everything after it leave the thread, and the files go back to how they were before it. Files the turn created are deleted.")
      : tr("Your last message and everything after it leave the thread. There is no snapshot of the files for that turn, so they stay as they are.");
    const [title, label, extra] =
      mode === "edit"
        ? [tr("Edit your last message?"), tr("rewind and edit"), tr("The message goes back into the box to change and send.")]
        : mode === "resend"
          ? [tr("Send your last message again?"), tr("rewind and resend"), tr("Then the message goes out again.")]
          : [tr("Rewind the last turn?"), tr("rewind"), ""];
    const choice = await d.ask(title, extra ? `${what} ${extra}` : what, [
      { id: "cancel", label: tr("cancel") },
      { id: "go", label, primary: true, danger: has },
    ]);
    if (choice !== "go") return false;
    if (c.thread().running) {
      d.toast(tr("Stop the run first"));
      return false;
    }
    let done: Restored | null = null;
    if (has) {
      try {
        done = await sa!.restore(m.folder, id, turn.id);
      } catch (e) {
        const raw = e instanceof Error ? e.message : String(e);
        // A snapshot that is gone rewinds the thread only; any other failure changes nothing.
        if (!/snapshot for that turn is gone/.test(raw)) {
          d.toast(tr("Could not restore the files: {err}", { err: errText(e) }));
          return false;
        }
      }
      patch(id, { snaps: (meta(id)?.snaps ?? []).filter((x) => x !== turn.id) }, true);
    }
    c.stopGoal();
    await c.truncate(turn.id);
    void refreshChanges(id);
    d.toast(tr(rewindNote(done)));
    if (mode === "edit") {
      c.setDraft([text, c.draft().trim()].filter(Boolean).join("\n\n"));
      d.ui.focusComposer?.();
    }
    if (mode === "resend") void c.send(text);
    return true;
  }

  /**
   * /fork and a message's fork: a new session with the thread so far (up to
   * the end of `from`'s turn) that continues separately. A worktree session
   * gets its own worktree on `<branch>-fork`, cut from its HEAD, with its files
   * as they are (or as they were at that turn, while its snapshot is kept).
   * Other sessions fork the thread only and share the folder.
   */
  async function fork(id: string, from?: string): Promise<SessionMeta | null> {
    const m = meta(id);
    if (!m) return null;
    const c = chatFor(id);
    await c.load();
    if (c.thread().running) {
      d.toast(tr("Stop the run first"));
      return null;
    }
    if ((m.multi && !m.multi.picked) || m.runOf) {
      d.toast(tr("Keep a run first, then fork the session"));
      return null;
    }
    const items = c.thread().items;
    const cut = forkCut(items, from);
    const kept = items.slice(0, cut);
    const next = cut < items.length ? items[cut] : undefined;
    let place: Partial<SessionMeta>;
    let exact = true;
    if (m.worktree) {
      const sa = snapOf();
      if (!sa) {
        d.toast(tr("Forking a worktree needs the NovaCode desktop app"));
        return null;
      }
      try {
        const f = await sa.fork(m.project, m.folder, `${m.branch ?? "nova/session"}-fork`, id, next?.id ?? null);
        place = { folder: f.path, branch: f.branch, worktree: true, setupDone: false };
        exact = f.exact;
      } catch (e) {
        d.toast(tr("Could not fork the worktree: {err}", { err: errText(e) }));
        return null;
      }
    } else place = { folder: m.folder, branch: m.branch, worktree: false, setupDone: m.setupDone };
    const s = create(m.project, m.envId, {
      title: tr("Fork: {title}", { title: titleText(m.title) }).slice(0, 80),
      ...pinnedSettings(m),
      base: m.base,
      baseRef: m.baseRef ?? null,
      last: kept.some(isTurn) ? "done" : "none",
      note: kept.some(isTurn) ? "forked" : "",
      ...place,
    });
    // The fork gets its own picture files.
    let items2 = kept;
    const own = (file: string) => (file.startsWith(`${id}/`) ? `${s.id}/${file.slice(id.length + 1)}` : file);
    if (kept.some((i) => i.k === "shot" || (i.k === "user" && i.imgs?.length) || (i.k === "step" && picsOf(i.detail)))) {
      const copied = await snapOf()
        ?.copyImages?.(id, s.id)
        .then(() => true)
        .catch(() => false);
      if (copied)
        items2 = kept.map((i) => {
          if (i.k === "shot") return { ...i, file: own(i.file) };
          if (i.k === "user" && i.imgs) return { ...i, imgs: i.imgs.map((g) => ({ ...g, file: own(g.file) })) };
          if (i.k === "step" && picsOf(i.detail)) return { ...i, detail: { ...i.detail, pics: picsOf(i.detail)!.map(own) } as StepDetail };
          return i;
        });
    }
    // The new thread starts its own engine from the copied text (no shared resume state).
    await d.api.chatSave(chatKey(s.id), JSON.stringify({ v: 2, sid: s.id, items: items2, usage: null, wasRunning: false, interrupted: false, draft: "", queue: [] })).catch(() => {});
    await open(s.id);
    d.toast(
      !m.worktree
        ? tr("Forked into a new session. It works in the same folder")
        : exact
          ? tr("Forked into a new session with its own worktree")
          : tr("Forked into a new session with its own worktree. The files are as they are now: the snapshot for that point is gone"),
    );
    return s;
  }

  /** The settings a copy keeps: role, pinned model, approvals, effort, memory switch. */
  function pinnedSettings(m: SessionMeta): Partial<SessionMeta> {
    const o: Partial<SessionMeta> = { noMemory: m.noMemory };
    if (m.role) o.role = m.role;
    if (m.model) o.model = m.model;
    if (m.model && m.modelKept) o.modelKept = true;
    if (m.approvals) o.approvals = m.approvals;
    if (m.effort) o.effort = m.effort;
    return o;
  }

  /** Row menu › Duplicate: a new draft with the same first message and settings. */
  async function duplicate(id: string): Promise<SessionMeta | null> {
    const m = meta(id);
    if (!m) return null;
    const c = chatFor(id);
    await c.load();
    const first = c.thread().items.find((i) => i.k === "user");
    const text = first?.k === "user" ? first.text : c.draft();
    const s = create(m.project, m.envId, {
      title: m.title === "New session" ? "New session" : tr("{title} (copy)", { title: m.title }).slice(0, 80),
      ...pinnedSettings(m),
      ...(m.base ? { base: m.base } : {}),
    });
    await d.api.chatSave(chatKey(s.id), JSON.stringify({ v: 2, sid: s.id, items: [], draft: text, queue: [] })).catch(() => {});
    await open(s.id);
    d.ui.focusComposer?.();
    d.toast(text ? tr("Duplicated. The first message is in the box") : tr("Duplicated"));
    return s;
  }

  /** Row menu › Export as Markdown and /export: the thread as a .md file where the user picks. */
  async function exportMarkdown(id: string): Promise<string | null> {
    const m = meta(id);
    if (!m) return null;
    const c = chatFor(id);
    await c.load();
    if (!c.thread().items.length) {
      d.toast(tr("Nothing to export yet"));
      return null;
    }
    try {
      const path = await (d.saveMarkdown ?? saveMarkdownFile)(mdName(titleText(m.title)), sessionMarkdown(m, c.thread().items));
      if (path) d.toast(tr("Saved as {file}", { file: path.split(/[\\/]/).pop() ?? path }));
      return path;
    } catch (e) {
      d.toast(tr("Could not save the file: {err}", { err: errText(e) }));
      return null;
    }
  }

  function setPinned(id: string, pinned: boolean) {
    patch(id, { pinned: pinned || undefined }, true);
    d.toast(pinned ? tr("Pinned to the top") : tr("Unpinned"));
  }

  /** Adds a tag; false when it is empty or the session has the most tags it can have. */
  function addTag(id: string, raw: string): boolean {
    const m = meta(id);
    const tag = cleanTag(raw);
    if (!m || !tag) return false;
    const tags = m.tags ?? [];
    if (tags.some((x) => x.toLowerCase() === tag.toLowerCase())) return true;
    if (tags.length >= MAX_TAGS) {
      d.toast(tr("A session keeps up to {n} tags", { n: MAX_TAGS }));
      return false;
    }
    patch(id, { tags: [...tags, tag] }, true);
    return true;
  }

  function removeTag(id: string, tag: string) {
    const next = (meta(id)?.tags ?? []).filter((x) => x !== tag);
    patch(id, { tags: next.length ? next : undefined }, true);
  }

  /** /rename with no name: the session list starts renaming the row. */
  const [renameReq, setRenameReq] = createSignal<string | null>(null);

  /** Loads the list and the open project's sessions. */
  async function load() {
    let raw: unknown = null;
    try {
      const s = await d.sapi.stateLoad(STATE);
      raw = s ? JSON.parse(s) : null;
    } catch (e) {
      console.error("novacode: could not read sessions", e);
    }
    let l = restoreList(raw);
    // Empty drafts from the last run are not kept: nothing was typed or changed in them.
    const drop = new Set<string>();
    for (const m of l) {
      if (!untouchedMeta(m, d.defaultEnv())) continue;
      const text = await d.api.chatLoad(chatKey(m.id)).catch(() => "x");
      if (untouchedChat(text)) drop.add(m.id);
    }
    if (drop.size) l = l.filter((m) => !drop.has(m.id));
    setList(l);
    if (drop.size) await save();
    // Bring interrupted sessions' chats in, so their threads show what happened.
    for (const s of l) if (s.last === "interrupted") chatFor(s.id);
    // A multi-run waiting for a pick: its runs' threads feed the compare view.
    for (const s of l) if (s.multi && !s.multi.picked) for (const r of [s.id, ...s.multi.runs]) if (l.some((x) => x.id === r)) chatFor(r);
    // Record the interruption, so the next start does not report it again.
    if (JSON.stringify(raw ?? {}).includes('"last":"running"')) await save();
  }

  function create(project: string, envId = d.defaultEnv(), extra: Partial<SessionMeta> = {}): SessionMeta {
    const e = envOf(envId);
    const s: SessionMeta = {
      id: newId(),
      project,
      title: "New session",
      createdAt: Date.now(),
      updatedAt: Date.now(),
      envId: e.id,
      envType: e.type,
      envName: e.name,
      folder: project,
      branch: null,
      base: null,
      worktree: false,
      setupDone: false,
      archived: false,
      noMemory: false,
      last: "none",
      note: "",
      changes: { added: 0, removed: 0 },
      ...extra,
    };
    setList((l) => [s, ...l]);
    void save();
    return s;
  }

  /**
   * The project's empty draft: nothing typed, sent, queued or changed yet. It only holds the
   * composer, so lists leave it out; deleting the last session would just make another.
   */
  function blank(m: SessionMeta): boolean {
    if (!untouchedMeta(m, d.defaultEnv())) return false;
    chatsVersion();
    const c = chats.get(m.id);
    return !c || (!c.thread().items.length && !c.draft().trim() && !c.queue().length);
  }

  /** A new session in the open project (ctrl n). */
  async function newSession(): Promise<SessionMeta | null> {
    const p = d.project();
    if (!p) {
      d.toast(tr("Open a folder first"));
      return null;
    }
    // One empty draft per project: ctrl n goes back to it instead of making another.
    const empty = list().find((m) => m.project === p && blank(m));
    if (empty) {
      await open(empty.id);
      d.ui.focusComposer?.();
      return empty;
    }
    const s = create(p);
    await open(s.id);
    return s;
  }

  async function open(id: string) {
    const m = meta(id);
    if (!m) return;
    chatFor(id);
    setCurrentId(id);
    if (m.folder) await show(id, m.folder).catch(() => {});
    void refreshChanges(id);
  }

  /** Shows a session's folder and loads its file list for @ and links. */
  async function show(id: string, folder: string) {
    await d.showFolder(folder);
    void chats.get(id)?.refreshFiles();
  }

  /**
   * The project folder moved here: git still lists the worktrees of sessions
   * stored under the old path, which is gone. Those are relinked, and every
   * session of that old path follows the project.
   */
  async function followMoved(project: string) {
    const cands = list().filter((s) => s.worktree && s.project !== project);
    if (!cands.length || !d.sapi.worktreeReconnect) return;
    const back = new Set(await d.sapi.worktreeReconnect(project, cands.map((s) => ({ project: s.project, folder: s.folder }))).catch(() => [] as string[]));
    const moved = new Set(cands.filter((s) => back.has(s.folder)).map((s) => s.project));
    if (!moved.size) return;
    for (const s of list()) if (moved.has(s.project)) patch(s.id, { project, ...(s.folder === s.project ? { folder: project } : {}) });
    await save();
    d.toast(tr("This project moved to {path}. Its sessions moved with it", { path: project }));
  }

  /** The open project's sessions; the most recent one opens, or a first one is made. */
  async function openProject(project: string) {
    await followMoved(project);
    const mine = list().filter((s) => s.project === project && !s.archived && !s.runOf);
    if (mine.length) {
      const pick = mine.find((s) => s.id === currentId()) ?? [...mine].sort((a, b) => b.updatedAt - a.updatedAt)[0];
      await open(pick.id);
      return;
    }
    // A project with no sessions yet: the chat from before sessions (which ran
    // in the project folder) becomes the first one; otherwise a fresh session.
    const old = await d.api.chatLoad(project).catch(() => null);
    const hadChat = !!old && old.includes('"items":[{');
    const s = create(project, hadChat ? "local" : d.defaultEnv());
    if (old && hadChat) {
      try {
        const j = JSON.parse(old);
        if (Array.isArray(j.items) && j.items.length) {
          await d.api.chatSave(chatKey(s.id), JSON.stringify({ ...j, sid: s.id }));
          patch(s.id, { title: titleOf(j.items), last: "done", note: "from before sessions" }, true);
        }
      } catch {
        /* unreadable: start empty */
      }
    }
    await open(s.id);
  }

  function rename(id: string, title: string) {
    const t = title.trim().replace(/\s+/g, " ");
    if (t) patch(id, { title: t.slice(0, 80) }, true);
  }

  function setArchived(id: string, archived: boolean) {
    const mm = meta(id);
    if (archived && mm?.multi && !mm.multi.picked) {
      d.toast(tr("Keep a run first, or delete the session to discard its runs"));
      return;
    }
    if (archived && chats.get(id)?.thread().running) {
      d.toast(tr("Stop the run first"));
      return;
    }
    patch(id, { archived }, true);
    if (archived && currentId() === id) void openNext(id);
  }

  async function openNext(gone: string) {
    const m = meta(gone);
    const next = list().find((s) => s.id !== gone && !s.archived && !s.runOf && s.project === (m?.project ?? d.project()));
    if (next) await open(next.id);
    else setCurrentId(null);
  }

  /** Names of ignored files that go with a session's worktree, or "". */
  async function ignoredIn(m: SessionMeta): Promise<string> {
    const all = (await d.sapi.ignoredWork?.(m.folder, m.project).catch(() => [])) ?? [];
    const files = all.slice(0, 5).join(", ");
    return all.length > 5 ? tr("{files} and {n} more", { files, n: all.length - 5 }) : files;
  }
  const alsoGone = (files: string) => (files ? ` ${tr("Files that git ignores go too: {files}.", { files })}` : "");

  /**
   * After a merge: the session stays (finished, "merged #12") but its worktree
   * and local branch go. Asks first when the worktree has uncommitted changes.
   * The branch is only deleted while it still points at the merged commit.
   */
  async function retire(id: string, mergedHead: string): Promise<boolean> {
    const m = meta(id);
    if (!m || !m.worktree) return false;
    const dirty = await d.sapi.worktreeDirty(m.folder).catch(() => false);
    const ignored = await ignoredIn(m);
    if (dirty || ignored) {
      const text = dirty
        ? tr("It has uncommitted changes on {branch}. The pull request is merged; removing the folder throws those changes away.", { branch: m.branch ?? "" }) + alsoGone(ignored)
        : tr("It has files that git ignores: {files}. The pull request is merged; removing the folder deletes them.", { files: ignored });
      const choice = await d.ask(tr('Remove the worktree of "{title}"?', { title: titleText(m.title) }), text, [
        { id: "keep", label: tr("keep the worktree"), primary: true },
        { id: "remove", label: dirty ? tr("remove with changes") : tr("remove"), danger: true },
      ]);
      if (choice !== "remove") return false;
    }
    await d.api.send({ sid: id, c: "close" }).catch(() => {});
    await d.onRemove?.(id);
    // Move the session to the project folder first, so its terminal and the
    // workspace follow it there and nothing keeps the worktree open.
    patch(id, { folder: m.project, worktree: false, setupDone: false }, true);
    if (currentId() === id) await d.showFolder(m.project).catch(() => {});
    // Shells end a moment after they are told to; give them that before the folder goes.
    await new Promise((r) => setTimeout(r, 600));
    try {
      await d.sapi.worktreeRemove(m.project, m.folder, dirty);
    } catch (e) {
      patch(id, { folder: m.folder, worktree: true }, true);
      d.toast(tr("Could not remove the worktree: {err}", { err: errText(e) }));
      return false;
    }
    if (m.branch && d.sapi.deleteMergedBranch) {
      await d.sapi.deleteMergedBranch(m.project, m.branch, mergedHead).catch((e) => d.toast(tr("The local branch was kept: {err}", { err: errText(e) })));
    }
    // Its snapshots were of the worktree that is gone: none is left to rewind to.
    await snapOf()?.drop(m.project, id).catch(() => {});
    patch(id, { snaps: undefined }, true);
    d.toast(m.branch ? tr("Removed the worktree and {branch}", { branch: m.branch }) : tr("Removed the worktree"));
    return true;
  }

  /**
   * The worktree part of a delete the user confirmed. When git cannot remove it
   * (a removal stopped half way, a file held open), asks to remove the folder
   * anyway; when even that fails, the session can still go and leave the folder.
   * False keeps the session.
   */
  async function removeTree(m: SessionMeta, force: boolean): Promise<boolean> {
    const attempt = (f: boolean) => d.sapi.worktreeRemove(m.project, m.folder, f).then(() => null, (e: unknown) => errText(e));
    let err = await attempt(force);
    if (err && !force) {
      const choice = await d.ask(tr("Could not remove the worktree"), tr("{err}. Remove its folder anyway? Files in it that are not committed are lost; commits on {branch} stay in the repository.", { err, branch: m.branch ?? "" }), [
        { id: "cancel", label: tr("cancel") },
        { id: "force", label: tr("remove the folder"), danger: true, primary: true },
      ]);
      if (choice !== "force") return false;
      err = await attempt(true);
    }
    if (!err) return true;
    const choice = await d.ask(tr("Could not remove the worktree"), tr("{err}. Delete the session anyway? Its folder stays at {path}; delete it yourself later.", { err, path: m.folder }), [
      { id: "cancel", label: tr("keep the session"), primary: true },
      { id: "leave", label: tr("delete and leave the folder"), danger: true },
    ]);
    return choice === "leave";
  }

  /** Deletes a session; its worktree goes too (asks first when it has uncommitted changes). */
  async function remove(id: string): Promise<boolean> {
    const m = meta(id);
    if (!m) return false;
    const c = chats.get(id);
    if (c?.thread().running) {
      d.toast(tr("Stop the run first"));
      return false;
    }
    let force = false;
    // A multi-run waiting for a pick: its runs go first, after one confirm that lists them.
    if (m.multi && !m.multi.picked) {
      if (!d.discardRuns || !(await d.discardRuns(m))) return false;
    } else if (m.worktree) {
      const dirty = await d.sapi.worktreeDirty(m.folder).catch(() => false);
      const text = dirty
        ? tr("Its worktree has uncommitted changes on {branch}. Deleting removes the folder and those changes. Commits on the branch are kept unless it is fully merged.", { branch: m.branch ?? "" })
        : tr("Its worktree ({branch}) is removed. The thread is deleted.", { branch: m.branch ?? "" });
      const choice = await d.ask(
        tr('Delete "{title}"?', { title: titleText(m.title) }),
        text + alsoGone(await ignoredIn(m)),
        [
          { id: "cancel", label: tr("cancel") },
          { id: "delete", label: dirty ? tr("delete with changes") : tr("delete"), danger: true, primary: !dirty },
        ],
      );
      if (choice !== "delete") return false;
      force = dirty;
    } else {
      const choice = await d.ask(tr('Delete "{title}"?', { title: titleText(m.title) }), tr("The thread is deleted. Files in the folder stay as they are."), [
        { id: "cancel", label: tr("cancel") },
        { id: "delete", label: tr("delete"), danger: true, primary: true },
      ]);
      if (choice !== "delete") return false;
    }
    // Let go of the folder first: the engine, its shells and the workspace.
    await d.api.send({ sid: id, c: "close" }).catch(() => {});
    await d.onRemove?.(id);
    if (currentId() === id) {
      await openNext(id);
      if (!currentId()) await d.showFolder(m.project).catch(() => {});
    }
    if (m.worktree) {
      await new Promise((r) => setTimeout(r, 400)); // shells end a moment after they are told to
      if (!(await removeTree(m, force))) return false;
    }
    // Its turn snapshots go too (refs are shared by the repo and its worktrees); only once the
    // delete goes through, so a session kept after a failed removal can still rewind.
    await snapOf()?.drop(m.project, id).catch(() => {});
    await dropChat(d.api, chatKey(id)).catch(() => {});
    await snapOf()?.dropImages?.(id).catch(() => {});
    chats.delete(id);
    const wasCurrent = !currentId();
    batch(() => {
      setList((l) => l.filter((s) => s.id !== id));
      setChatsVersion((v) => v + 1);
    });
    await save();
    if (wasCurrent && !currentId() && d.project()) await newSession();
    return true;
  }

  /** Before the first message only: where the session runs and its base branch. */
  function setEnv(id: string, envId: string) {
    const m = meta(id);
    if (!m || m.worktree || chats.get(id)?.thread().items.length) return;
    const e = envOf(envId);
    patch(id, { envId: e.id, envType: e.type, envName: e.name, setupDone: false }, true);
    chats.get(id)?.restart();
  }
  function setBase(id: string, base: string) {
    patch(id, { base }, true);
  }
  /** + › MCP: turns an on-demand server on or off for this session; the next message starts or stops it. */
  function setMcpOn(id: string, server: string, on: boolean) {
    const m = meta(id);
    if (!m) return;
    const cur = m.mcpOn ?? [];
    const next = on ? [...new Set([...cur, server])].slice(0, 32) : cur.filter((x) => x !== server);
    patch(id, { mcpOn: next.length ? next : undefined }, true);
  }
  function toggleNoMemory(id: string) {
    const m = meta(id);
    if (!m) return;
    patch(id, { noMemory: !m.noMemory }, true);
    chats.get(id)?.restart();
    d.toast(m.noMemory ? tr("Memory is on for this session") : tr("No memory in this session: it neither reads nor saves memories"));
  }

  /** Settings › Agents: the session's role. True when it waits for the running turn to end. */
  function setRole(id: string, role: string): boolean {
    const m = meta(id);
    if (!m) return false;
    const before = effectiveAgent(id).approvals;
    const fixed = effectiveRole(d.agent().power, role, m.project).model;
    patch(id, { role, ...(m.modelKept && fixed ? { model: undefined, modelKept: undefined } : {}) }, true);
    const now = effectiveAgent(id).approvals;
    return chats.get(id)?.setRole(roleSpec(roleOf(meta(id)!)), APPROVALS.indexOf(now) < APPROVALS.indexOf(before) ? now : undefined) ?? false;
  }

  /** Drops a session record and its chat file; its folder is left as it is (the caller owns it). */
  async function forget(id: string) {
    const project = meta(id)?.project;
    await d.api.send({ sid: id, c: "close" }).catch(() => {});
    // Images stay: a kept run's thread moves to its parent and still points at them.
    if (project) await snapOf()?.drop(project, id).catch(() => {});
    await dropChat(d.api, chatKey(id)).catch(() => {});
    chats.delete(id);
    batch(() => {
      setList((l) => l.filter((s) => s.id !== id));
      setChatsVersion((v) => v + 1);
    });
    await save();
  }

  /** Routes sidecar events to providers and to the session they belong to. */
  function dispatch(e: Envelope<AgentEvent>) {
    if (d.providers.onEvent(e)) return;
    if (e.sid === "*") for (const c of chats.values()) c.onEvent(e);
    else chats.get(e.sid)?.onEvent(e);
  }

  /** Restarts every session's engine that uses a provider (key changed). */
  function restartAll() {
    for (const c of chats.values()) c.restart();
  }

  const current = createMemo(() => {
    chatsVersion();
    const id = currentId();
    return id ? (chats.get(id) ?? null) : null;
  });
  const currentMeta = createMemo(() => (currentId() ? (meta(currentId()!) ?? null) : null));

  return {
    list,
    currentId,
    current,
    currentMeta,
    /** Updates a session's meta (PR state from review and ship). */
    patch: (id: string, p: Partial<SessionMeta>) => patch(id, p, true),
    meta,
    chat: (id: string) => {
      chatsVersion();
      return chats.get(id);
    },
    chatFor,
    load,
    save,
    newSession,
    blank,
    retire,
    open,
    openProject,
    rename,
    setArchived,
    remove,
    setEnv,
    setBase,
    toggleNoMemory,
    setMcpOn,
    refreshChanges,
    dispatch,
    restartAll,
    state: (m: SessionMeta) => stateOf(m, chats.get(m.id), (r) => ({ chat: chats.get(r), meta: meta(r) })),
    metaLine: (m: SessionMeta) => metaLine(m, chats.get(m.id), Date.now(), (r) => ({ chat: chats.get(r), meta: meta(r) })),
    metaTip: (m: SessionMeta) => metaTip(chats.get(m.id)),
    create,
    forget,
    fork,
    rewind,
    duplicate,
    exportMarkdown,
    setPinned,
    addTag,
    removeTag,
    renameReq,
    /** /rename with no name: asks the session list to start renaming `id` (null when it did). */
    askRename: (id: string | null) => setRenameReq(id),
    setRole,
    roleOf,
    effectiveAgent,
    pinnedSettings,
    sapi: d.sapi,
    /** All chats that are running right now (dashboard, status bar). */
    running: () => {
      chatsVersion();
      return list().filter((s) => chats.get(s.id)?.thread().running);
    },
  };
}

export type Sessions = ReturnType<typeof createSessions>;
