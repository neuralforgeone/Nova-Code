// Sessions: many agent sessions per project, each with its own thread,
// environment, folder (a git worktree by default), branch, terminal and
// agent run. Switching sessions never stops the others.
//
// The session list is a small state file written atomically on every change;
// each session's thread lives in its own chat file (see chat.ts).

import { batch, createMemo, createSignal } from "solid-js";
import { isWaiting } from "../../sidecar/protocol.ts";
import type { AgentEvent, Approvals, Attachment, Effort, Envelope, EnvSpec } from "../../sidecar/protocol.ts";
import { memoryFor, type AgentSettings, type ModelRef } from "./agentcfg";
import type { Power } from "./power";
import { effectiveRole } from "./powercfg";
import type { AgentApi } from "./agentapi";
import { chatKey, createChat, type Chat, type ChatDeps } from "./chat";
import type { EnvConfig } from "./envcfg";
import type { Providers } from "./providers";
import { titleOf } from "./thread";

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
  /** The session's pull request, as last read from GitHub. */
  pr?: SessionPr;
  /** Settings › Agents role ("build", "plan", …); the default role when absent. */
  role?: string;
  /** Pinned to this session (a run's model, a scheduled task's, or a change made here). */
  model?: ModelRef;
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
  /** The scheduled task that started this session. */
  taskId?: string;
  /** A run's branch, set before its worktree is made (nova/<slug>-r1). */
  wantBranch?: string;
}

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
  if (p.state === "merged") return `merged #${p.number}`;
  if (p.state === "closed") return `PR #${p.number} · closed`;
  if (p.conflict) return `PR #${p.number} · merge conflicts`;
  if (p.failing) return `PR #${p.number} · ${p.failing} check${p.failing === 1 ? "" : "s"} failing`;
  if (p.pending) return `PR #${p.number} · checks running`;
  if (p.draft) return `PR #${p.number} · draft`;
  return `PR #${p.number} · ${p.total ? "ready to merge" : "open"}`;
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
  branches(repo: string): Promise<{ branches: string[]; current: string | null; default: string | null }>;
  worktreeCreate(repo: string, branch: string, base: string): Promise<{ path: string; branch: string; base: string }>;
  worktreeDirty(path: string): Promise<boolean>;
  worktreeRemove(repo: string, path: string, force: boolean): Promise<void>;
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
  /** A session is being deleted: its terminals end. */
  onRemove?: (id: string) => void;
  /** Settings › Git & GitHub: the prefix for session branches. */
  branchPrefix?: () => string;
  /** Settings › Browser: the agent gets the browser tools. */
  browserEnabled?: () => boolean;
  /** Settings › Git & GitHub: fetch the base before a new session's worktree. */
  fetchBase?: () => { enabled: boolean; remote: string; api: string | null };
  /** M6: roles, skills, MCP servers and hooks for each start. */
  power?: Power;
  /** Deletes a multi-run's runs (worktrees, branches) after a confirm; false when cancelled. */
  discardRuns?: (m: SessionMeta) => Promise<boolean>;
  /** The session's changes against its base, as a unified diff (the Review role reads it). */
  diffOf?: (m: SessionMeta) => Promise<string>;
  now?: () => number;
}

const newId = () => `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const STATE = "sessions";

/** Status of a session for the list: live chat first, then how its last run ended. */
export function stateOf(meta: SessionMeta, chat: Chat | undefined, runs?: (id: string) => Chat | undefined): SessionState {
  if (meta.multi && !meta.multi.picked) {
    const rs = meta.multi.runs.map((r) => runs?.(r)?.thread());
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
export function metaLine(meta: SessionMeta, chat: Chat | undefined, now = Date.now(), runs?: (id: string) => Chat | undefined): string {
  if (meta.multi && !meta.multi.picked) {
    const going = meta.multi.runs.filter((r) => runs?.(r)?.thread().running).length;
    return going ? `${meta.multi.runs.length} runs · ${going} going` : `${meta.multi.runs.length} runs · pick a run`;
  }
  const t = chat?.thread();
  if (t?.running) {
    const s = t.status;
    if (!s) return "starting";
    if (s.kind === "ask") return "question for you";
    if (s.kind === "approve") return "needs approval";
    if (s.kind === "hold") return s.target.replace(/^Waiting for you to /, "").replace(/^Browser /, "browser ");
    const verb = { think: "thinking", read: "reading", search: "searching", write: "writing", edit: "editing", run: "running", skill: "loading a skill", agent: "subagent", agentread: "reading subagent output", browse: "browser", setup: "setting up", reply: "writing the reply", pick: "pick a run", multi: "running in parallel" }[s.kind];
    return s.target ? `${verb} ${s.target.split("/").pop()}` : verb;
  }
  if (meta.last === "interrupted") return `interrupted · ${ago(meta.updatedAt, now)}`;
  if (meta.last === "none") return t?.items.length ? "idle" : "draft";
  if (meta.pr) return `${prLine(meta.pr)} · ${ago(meta.updatedAt, now)}`;
  return `${meta.note || meta.last} · ${ago(meta.updatedAt, now)}`;
}

export function ago(t: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}

/** Sanitizes the stored list; runs that were going when the app died become interrupted. */
/** A session nobody used yet: no message, no draft text, no setting changed from the defaults. */
export function untouchedMeta(m: SessionMeta, defaultEnv: string): boolean {
  return m.last === "none" && m.title === "New session" && !m.archived && !m.noMemory && !m.base && !m.worktree && m.envId === defaultEnv && !m.role && !m.multi && !m.runOf && !m.tag && !m.model;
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

/** The M6 fields of a stored session (role, pinned settings, runs, tags). */
function restorePower(r: Partial<SessionMeta>): Partial<SessionMeta> {
  const o: Partial<SessionMeta> = {};
  if (typeof r.role === "string" && /^[a-z0-9][a-z0-9_-]{0,47}$/.test(r.role)) o.role = r.role;
  const m = ref(r.model);
  if (m) o.model = m;
  if (r.approvals === "ask" || r.approvals === "auto edits" || r.approvals === "full auto") o.approvals = r.approvals;
  if (["low", "medium", "high", "xhigh", "max"].includes(r.effort as string)) o.effort = r.effort;
  if (r.tag === "scheduled" || r.tag === "run") o.tag = r.tag;
  if (typeof r.runOf === "string") o.runOf = r.runOf;
  if (typeof r.runNo === "number") o.runNo = r.runNo;
  if (r.fusion === true) o.fusion = true;
  if (typeof r.taskId === "string") o.taskId = r.taskId;
  if (r.runStats && typeof r.runStats === "object") o.runStats = { tokens: Number(r.runStats.tokens) || 0, ms: Number(r.runStats.ms) || 0 };
  if (typeof r.wantBranch === "string") o.wantBranch = r.wantBranch;
  const mr = r.multi as MultiRun | undefined;
  if (mr && typeof mr === "object" && Array.isArray(mr.runs)) o.multi = { text: String(mr.text ?? ""), slug: String(mr.slug ?? ""), runs: mr.runs.filter((x) => typeof x === "string"), startedAt: Number(mr.startedAt) || 0, ...(typeof mr.picked === "string" ? { picked: mr.picked } : {}) };
  return o;
}

export function restoreList(raw: unknown): SessionMeta[] {
  const arr = raw && typeof raw === "object" && Array.isArray((raw as { sessions?: unknown }).sessions) ? (raw as { sessions: unknown[] }).sessions : [];
  const out: SessionMeta[] = [];
  for (const x of arr) {
    if (!x || typeof x !== "object") continue;
    const r = x as Partial<SessionMeta>;
    if (typeof r.id !== "string" || typeof r.project !== "string" || typeof r.folder !== "string") continue;
    out.push({
      id: r.id,
      project: r.project,
      title: typeof r.title === "string" ? r.title : "New session",
      createdAt: Number(r.createdAt) || Date.now(),
      updatedAt: Number(r.updatedAt) || Date.now(),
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
   * The agent settings a session sees: its pinned model, approvals and effort,
   * then its role's defaults, then the app's.
   */
  function effectiveAgent(id: string): AgentSettings {
    const a = d.agent();
    const m = meta(id);
    if (!m) return a;
    const r = roleOf(m);
    return { ...a, model: m.model ?? r.model ?? a.model, approvals: m.approvals ?? r.approvals ?? a.approvals, effort: m.effort ?? r.effort ?? a.effort };
  }

  /** A change from the composer: pinned settings stay with the session, the rest goes to the app. */
  function setAgentFor(id: string, next: AgentSettings) {
    const m = meta(id);
    const a = d.agent();
    if (!m) return d.setAgent(next);
    const r = roleOf(m);
    const eff = effectiveAgent(id);
    const same = (x: ModelRef | null | undefined, y: ModelRef | null | undefined) => x?.provider === y?.provider && x?.id === y?.id;
    const pinModel = !!(m.model || r.model);
    const pinAppr = !!(m.approvals || r.approvals);
    const pinEffort = !!(m.effort || r.effort);
    const p: Partial<SessionMeta> = {};
    if (pinModel && !same(next.model, eff.model)) p.model = next.model ?? undefined;
    if (pinAppr && next.approvals !== eff.approvals) p.approvals = next.approvals;
    if (pinEffort && next.effort !== eff.effort) p.effort = next.effort;
    if (Object.keys(p).length) patch(id, p, true);
    d.setAgent({ ...next, model: pinModel ? a.model : next.model, approvals: pinAppr ? a.approvals : next.approvals, effort: pinEffort ? a.effort : next.effort });
  }

  function hooksFor(id: string): ChatDeps["hooks"] {
    return {
      beforeSend: (text, chat) => prepareFolder(id, text, chat),
      attachments: async () => {
        const m = meta(id);
        if (!m || !d.diffOf || !roleOf(m).comments) return [] as Attachment[];
        const diff = await d.diffOf(m).catch(() => "");
        return diff.trim() ? [{ path: "changes.diff", text: diff.length > 400_000 ? diff.slice(0, 400_000) + "\n…(cut)" : diff }] : [{ path: "changes.diff", text: "(no changes yet)" }];
      },
      startExtras: async () => {
        const m = meta(id);
        if (!m) return {};
        const pw = d.power ? await d.power.startPower(m.project, m.role, m.tag !== "scheduled", (t) => chats.get(id)?.note(t), (t) => chats.get(id)?.inject({ t: "status", kind: "hold", target: t })) : undefined;
        const e = envOf(m.envId);
        const env: EnvSpec = { id: e.id, name: e.name, type: e.type, setup: e.setup, dev: e.dev, vars: e.vars, secrets: e.secrets, container: e.container, ssh: e.ssh, firstRun: !m.setupDone };
        return {
          env,
          memory: memoryFor(d.agent().memory, m.project, m.noMemory),
          allow: d.agent().projectAllow[m.project] ?? { edits: false, commands: [] },
          browser: d.browserEnabled?.() ?? false,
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
    };
  }

  /** Keeps the list's state, meta line and change counts current. */
  function activity(id: string, e: AgentEvent | null) {
    const m = meta(id);
    const c = chats.get(id);
    if (!m || !c) return;
    if (e === null) {
      // A message just went out: written before the run starts, so a crash shows it interrupted.
      const title = m.title === "New session" ? titleOf(c.thread().items) : m.title;
      patch(id, { last: "running", note: "", title, updatedAt: Date.now() }, true);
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
      void refreshChanges(id);
    } else if (e.t === "step_end" && e.detail?.kind === "diff") void refreshChanges(id);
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
      d.toast(`Merged #${m.pr!.number}. Start a new session to keep working`);
      return false;
    }
    if (m.title === "New session") {
      const title = text.replace(/\s+/g, " ").trim();
      patch(id, { title: title.length > 60 ? title.slice(0, 58) + "…" : title }, true);
    }
    if (m.envType === "local" || m.envType === "ssh" || m.worktree) return true;
    if (!(await d.sapi.isRepo(m.project))) {
      chat.inject({ t: "status", kind: "setup", target: "this folder" });
      chat.inject({ t: "step", id: `wt-${id}`, kind: "setup", target: "this folder (not a git repository, so no worktree)" });
      chat.inject({ t: "step_end", id: `wt-${id}`, ok: true, meta: "no isolation" });
      return true;
    }
    const base = m.base ?? (await d.sapi.branches(m.project).then((b) => b.default ?? b.current ?? "main").catch(() => "main"));
    // Cut from the remote's current base when it can be fetched; else from the local one, with a note.
    let from = base;
    const fb = d.fetchBase?.();
    if (fb?.enabled && d.sapi.fetchBase) {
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
        chat.inject({ t: "step", id: fid, kind: "setup", target: noRemote ? "fetch skipped" : `fetch ${fb.remote}/${base}` });
        chat.inject({ t: "step_end", id: fid, ok: noRemote, meta: noRemote ? "no remote" : `offline: local ${base}`, detail: { kind: "text", text: msg } });
      }
    }
    const wanted = m.wantBranch ?? (await d.sapi.branchName(text, d.branchPrefix?.()));
    const stepId = `wt-${id}`;
    chat.inject({ t: "status", kind: "setup", target: `worktree ${wanted}` });
    chat.inject({ t: "step", id: stepId, kind: "setup", target: `worktree ${wanted} from ${from}` });
    const t0 = performance.now();
    try {
      const w = await d.sapi.worktreeCreate(m.project, wanted, from);
      chat.inject({ t: "step_end", id: stepId, ok: true, meta: `${((performance.now() - t0) / 1000).toFixed(1)} s`, detail: { kind: "text", text: `Created ${w.path} on branch ${w.branch}, from ${w.base}. The agent's files and commands stay in this folder.` } });
      patch(id, { folder: w.path, branch: w.branch, base, baseRef: from === base ? null : from, worktree: true }, true);
      if (currentId() === id) await d.showFolder(w.path);
      return true;
    } catch (e) {
      chat.inject({ t: "step_end", id: stepId, ok: false, meta: "failed", detail: { kind: "text", text: String(e instanceof Error ? e.message : e) } });
      chat.inject({ t: "error", kind: "internal", message: `Could not create the worktree: ${e instanceof Error ? e.message : e}` });
      return false;
    }
  }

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

  /** A new session in the open project (ctrl n). */
  async function newSession(): Promise<SessionMeta | null> {
    const p = d.project();
    if (!p) {
      d.toast("Open a folder first");
      return null;
    }
    // One empty draft per project: ctrl n goes back to it instead of making another.
    const empty = list().find((m) => {
      if (m.project !== p || !untouchedMeta(m, d.defaultEnv())) return false;
      const c = chats.get(m.id);
      return !c || (!c.thread().items.length && !c.draft().trim() && !c.queue().length);
    });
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
    if (m.folder) await d.showFolder(m.folder).catch(() => {});
    void refreshChanges(id);
  }

  /** The open project's sessions; the most recent one opens, or a first one is made. */
  async function openProject(project: string) {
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
    const t = title.trim();
    if (t) patch(id, { title: t.slice(0, 80) }, true);
  }

  function setArchived(id: string, archived: boolean) {
    const mm = meta(id);
    if (archived && mm?.multi && !mm.multi.picked) {
      d.toast("Keep a run first, or delete the session to discard its runs");
      return;
    }
    if (archived && chats.get(id)?.thread().running) {
      d.toast("Stop the run first");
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

  /** Deletes a session; its worktree goes too (asks first when it has uncommitted changes). */
  /**
   * After a merge: the session stays (finished, "merged #12") but its worktree
   * and local branch go. Asks first when the worktree has uncommitted changes.
   * The branch is only deleted while it still points at the merged commit.
   */
  async function retire(id: string, mergedHead: string): Promise<boolean> {
    const m = meta(id);
    if (!m || !m.worktree) return false;
    const dirty = await d.sapi.worktreeDirty(m.folder).catch(() => false);
    if (dirty) {
      const choice = await d.ask(`Remove the worktree of "${m.title}"?`, `It has uncommitted changes on ${m.branch}. The pull request is merged; removing the folder throws those changes away.`, [
        { id: "keep", label: "keep the worktree", primary: true },
        { id: "remove", label: "remove with changes", danger: true },
      ]);
      if (choice !== "remove") return false;
    }
    await d.api.send({ sid: id, c: "close" }).catch(() => {});
    d.onRemove?.(id);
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
      d.toast(`Could not remove the worktree: ${e instanceof Error ? e.message : e}`);
      return false;
    }
    if (m.branch && d.sapi.deleteMergedBranch) {
      await d.sapi.deleteMergedBranch(m.project, m.branch, mergedHead).catch((e) => d.toast(`The local branch was kept: ${e instanceof Error ? e.message : e}`));
    }
    d.toast(`Removed the worktree${m.branch ? ` and ${m.branch}` : ""}`);
    return true;
  }

  async function remove(id: string): Promise<boolean> {
    const m = meta(id);
    if (!m) return false;
    const c = chats.get(id);
    if (c?.thread().running) {
      d.toast("Stop the run first");
      return false;
    }
    let force = false;
    // A multi-run waiting for a pick: its runs go first, after one confirm that lists them.
    if (m.multi && !m.multi.picked) {
      if (!d.discardRuns || !(await d.discardRuns(m))) return false;
    } else if (m.worktree) {
      const dirty = await d.sapi.worktreeDirty(m.folder).catch(() => false);
      const choice = await d.ask(
        `Delete "${m.title}"?`,
        dirty
          ? `Its worktree has uncommitted changes on ${m.branch}. Deleting removes the folder and those changes. Commits on the branch are kept unless it is fully merged.`
          : `Its worktree (${m.branch}) is removed. The thread is deleted.`,
        [
          { id: "cancel", label: "cancel" },
          { id: "delete", label: dirty ? "delete with changes" : "delete", danger: true, primary: !dirty },
        ],
      );
      if (choice !== "delete") return false;
      force = dirty;
    } else {
      const choice = await d.ask(`Delete "${m.title}"?`, "The thread is deleted. Files in the folder stay as they are.", [
        { id: "cancel", label: "cancel" },
        { id: "delete", label: "delete", danger: true, primary: true },
      ]);
      if (choice !== "delete") return false;
    }
    // Let go of the folder first: the engine, its shells and the workspace.
    await d.api.send({ sid: id, c: "close" }).catch(() => {});
    d.onRemove?.(id);
    if (currentId() === id) {
      await openNext(id);
      if (!currentId()) await d.showFolder(m.project).catch(() => {});
    }
    if (m.worktree) {
      await new Promise((r) => setTimeout(r, 400)); // shells end a moment after they are told to
      try {
        await d.sapi.worktreeRemove(m.project, m.folder, force);
      } catch (e) {
        d.toast(`Could not remove the worktree: ${e instanceof Error ? e.message : e}`);
        return false;
      }
    }
    await d.api.chatSave(chatKey(id), "{}").catch(() => {});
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
  function toggleNoMemory(id: string) {
    const m = meta(id);
    if (!m) return;
    patch(id, { noMemory: !m.noMemory }, true);
    chats.get(id)?.restart();
    d.toast(m.noMemory ? "Memory is on for this session" : "No memory in this session: it neither reads nor saves memories");
  }

  /** Settings › Agents: the session's role (the next message starts the engine in it). */
  function setRole(id: string, role: string) {
    const m = meta(id);
    if (!m) return;
    patch(id, { role }, true);
    chats.get(id)?.restart();
  }

  /** Drops a session record and its chat file; its folder is left as it is (the caller owns it). */
  async function forget(id: string) {
    await d.api.send({ sid: id, c: "close" }).catch(() => {});
    await d.api.chatSave(chatKey(id), "{}").catch(() => {});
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
    retire,
    open,
    openProject,
    rename,
    setArchived,
    remove,
    setEnv,
    setBase,
    toggleNoMemory,
    refreshChanges,
    dispatch,
    restartAll,
    state: (m: SessionMeta) => stateOf(m, chats.get(m.id), (r) => chats.get(r)),
    metaLine: (m: SessionMeta) => metaLine(m, chats.get(m.id), Date.now(), (r) => chats.get(r)),
    create,
    forget,
    setRole,
    roleOf,
    effectiveAgent,
    sapi: d.sapi,
    /** All chats that are running right now (dashboard, status bar). */
    running: () => {
      chatsVersion();
      return list().filter((s) => chats.get(s.id)?.thread().running);
    },
  };
}

export type Sessions = ReturnType<typeof createSessions>;
