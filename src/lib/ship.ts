// Review and ship for the session on screen: commit, push, the pull request
// and its checks and comments, sending a failure back to the agent, merge,
// and the Changes walkthrough. Git runs in the session's own folder.

import { createSignal } from "solid-js";
import { finishDraft, scriptedDraft, type DraftInput, type DraftKind } from "../../sidecar/draftfmt.ts";
import type { WalkStep } from "../../sidecar/hunks.ts";
import type { ProviderRef } from "../../sidecar/protocol.ts";
import { providerRef, resolveModel, type AgentSettings } from "./agentcfg";
import type { Chat } from "./chat";
import type { GitSettings } from "./gitcfg";
import { t, tn } from "./i18n";
import { errText } from "./errtext";
import { prLine, type SessionMeta, type SessionPr } from "./sessions";
import type { BranchInfo, Check, Pr, RemoteRepo, ReviewComment, ShipApi } from "./shipapi";
import type { Item as ThreadItem } from "./thread";

export interface ShipDeps {
  api: ShipApi;
  draft(provider: ProviderRef, model: string, kind: DraftKind, input: DraftInput): Promise<string>;
  git: () => GitSettings;
  /** The agent settings a session sees; null when no session is on screen. */
  agent: (id: string | null) => AgentSettings;
  meta: () => SessionMeta | null;
  patchMeta: (id: string, p: Partial<SessionMeta>) => void;
  chatOf: (id: string) => Chat | undefined;
  refreshStatus: () => Promise<void>;
  toast: (msg: string) => void;
  ask: (title: string, body: string, options: { id: string; label: string; primary?: boolean; danger?: boolean }[]) => Promise<string>;
  openAt: (path: string, line: number, end?: number) => Promise<boolean>;
  /** Drops the session's worktree and local branch after a merge (dirty check first). */
  retire: (id: string, mergedHead: string) => Promise<boolean>;
  hidden: () => boolean;
  /** Timers, so tests can drive polling. */
  setTimer?: (f: () => void, ms: number) => unknown;
  clearTimer?: (t: unknown) => void;
}

export type CheckState = "pass" | "fail" | "pending" | "skip";

export function checkState(c: Check): CheckState {
  if (c.status !== "completed") return "pending";
  if (c.conclusion === "success") return "pass";
  if (c.conclusion === "skipped" || c.conclusion === "neutral") return "skip";
  return "fail";
}

/** Counts for the session list and header. */
export function summarize(pr: Pr, checks: Check[], owner: string, repo: string): SessionPr {
  const states = checks.map(checkState);
  return {
    number: pr.number,
    url: pr.url,
    owner,
    repo,
    state: pr.merged ? "merged" : pr.state === "closed" ? "closed" : "open",
    draft: pr.draft,
    headSha: pr.headSha,
    total: checks.length,
    failing: states.filter((s) => s === "fail").length,
    pending: states.filter((s) => s === "pending").length,
    ...(pr.mergeableState === "dirty" && !pr.merged ? { conflict: true } : {}),
  };
}

export { prLine };

/** "3 checks still running", "1 failing, 2 running", "2 checks failing". */
export function notPassingText(checks: Check[]): string {
  const st = checks.map(checkState);
  const fail = st.filter((s) => s === "fail").length;
  const run = st.filter((s) => s === "pending").length;
  if (fail && run) return t("{fail} failing, {run} running", { fail, run });
  if (fail) return tn(fail, "{n} check failing", "{n} checks failing");
  if (run) return tn(run, "{n} check still running", "{n} checks still running");
  return t("all checks passed");
}

export function duration(c: Check, now = Date.now()): string {
  if (!c.startedAt) return c.status === "queued" ? t("queued") : "";
  const end = c.completedAt ? Date.parse(c.completedAt) : now;
  const s = Math.max(0, Math.round((end - Date.parse(c.startedAt)) / 1000));
  return s < 60 ? t("{s} s", { s }) : t("{m} m {s} s", { m: Math.floor(s / 60), s: s % 60 });
}

/** The thread as plain text for a pull request's why and testing notes. */
export function threadText(items: readonly ThreadItem[]): string {
  const out: string[] = [];
  for (const i of items) {
    if (i.k === "user") out.push(`user: ${i.text}`);
    else if (i.k === "text" && !i.narration) out.push(`NovaCode: ${i.text}`);
    else if (i.k === "step" && i.kind === "run") out.push(`ran ${i.target}: ${i.meta}`);
  }
  return out.join("\n").slice(-8000);
}

/** The last `n` lines, trimmed, for a follow-up message. */
export function trimLog(text: string, n = 40): string {
  const lines = text.replace(/\r/g, "").split("\n").map((l) => l.replace(/\s+$/, ""));
  while (lines.length && !lines[lines.length - 1]) lines.pop();
  return lines.slice(-n).join("\n").slice(-4000);
}

export function checkFollowUp(c: Check, pr: number, log: string): string {
  return `The "${c.name}" check failed on pull request #${pr}.${c.summary ? ` GitHub says: ${c.summary}.` : ""}\n\nLog tail:\n\`\`\`\n${trimLog(log)}\n\`\`\`\n\nFind the cause and fix it.`;
}

export function commentFollowUp(c: ReviewComment, pr: number): string {
  const where = c.path ? `${c.path}${c.line ? `:${c.line}` : ""}` : "the pull request";
  return `Review comment on pull request #${pr} from @${c.author}, on ${where}:\n\n> ${c.body.replace(/\n/g, "\n> ")}\n\nAddress the comment.`;
}

type PrDraft = { title: string; body: string; draft: boolean };

const POLL_MIN = 4000;
const POLL_MAX = 60_000;

export function createShip(d: ShipDeps) {
  const setT = d.setTimer ?? ((f, ms) => setTimeout(f, ms));
  const clearT = d.clearTimer ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>));

  const [branch, setBranch] = createSignal<BranchInfo | null>(null);
  const [remote, setRemote] = createSignal<RemoteRepo | null>(null);
  const [identityMissing, setIdentityMissing] = createSignal(false);
  const [login, setLogin] = createSignal<string | null>(null);
  const [pr, setPr] = createSignal<Pr | null>(null);
  const [checks, setChecks] = createSignal<Check[]>([]);
  const [comments, setComments] = createSignal<ReviewComment[]>([]);
  const [logs, setLogs] = createSignal<Record<number, string>>({});
  /** What runs, as "session action". */
  const [running, setRunning] = createSignal<ReadonlySet<string>>(new Set());
  const [error, setError] = createSignal("");
  const [pushOut, setPushOut] = createSignal("");
  const [message, setMessage] = createSignal("");
  const [prDraft, setPrDraft] = createSignal<PrDraft | null>(null);
  const [walk, setWalk] = createSignal<{ steps: WalkStep[]; i: number } | null>(null);
  const [panelOpen, setPanelOpen] = createSignal(false);

  let timer: unknown = null;
  let delay = POLL_MIN;
  let sessionId: string | null = null;
  /** Commit message and pull request text of the sessions that are not on screen. */
  const kept = new Map<string, { message: string; pr: PrDraft | null }>();

  const m = () => d.meta();
  /** Is this session still the one on screen? Asked after every wait: what belongs to another session must not land here. */
  const here = (s: { id: string }) => m()?.id === s.id;
  const busy = (what: string) => running().has(`${m()?.id} ${what}`);
  const base = () => m()?.base ?? "main";
  /** What diffs and counts compare with: the fetched remote base when there is one. */
  const cmp = () => m()?.baseRef ?? base();
  const api = () => d.git().api;

  function reset() {
    setBranch(null);
    setRemote(null);
    setPr(null);
    setChecks([]);
    setComments([]);
    setLogs({});
    setError("");
    setPushOut("");
    setMessage("");
    setPrDraft(null);
    setWalk(null);
    stopPolling();
  }

  /** Runs one action of a session. The same one does not start twice. */
  async function guard<T>(s: { id: string }, what: string, f: () => Promise<T>): Promise<T | undefined> {
    const key = `${s.id} ${what}`;
    if (running().has(key)) return undefined;
    setRunning(new Set([...running(), key]));
    setError("");
    try {
      return await f();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (here(s)) setError(msg);
      else d.toast(errText(msg));
      return undefined;
    } finally {
      setRunning(new Set([...running()].filter((x) => x !== key)));
    }
  }

  /** Puts a text into its session, on screen or not. */
  function put(s: { id: string }, text: { message?: string; pr?: PrDraft | null }) {
    if (here(s)) {
      if (text.message !== undefined) setMessage(text.message);
      if (text.pr !== undefined) setPrDraft(text.pr);
    } else kept.set(s.id, { message: "", pr: null, ...kept.get(s.id), ...text });
  }

  /** Reads branch, remote, identity and, when connected, the pull request. */
  async function refresh() {
    const s = m();
    if (!s) return;
    if (s.id !== sessionId) {
      if (sessionId) kept.set(sessionId, { message: message(), pr: prDraft() });
      reset();
      sessionId = s.id;
      const k = kept.get(s.id);
      if (k) put(s, k);
      kept.delete(s.id);
    }
    const folder = s.folder;
    const [b, id, r, who] = await Promise.all([
      d.api.branchInfo(folder, cmp()).catch(() => null),
      d.api.identity(folder).catch(() => null),
      d.api.remote(folder, d.git().remote).catch(() => null),
      d.api.ghStatus(api()).catch(() => null),
    ]);
    if (m()?.id !== s.id) return;
    setBranch(b);
    setIdentityMissing(!!id && (!id.name || !id.email));
    setRemote(r);
    setLogin(who?.login ?? null);
    if (who) await refreshPr();
    // An open pull request found on a switch or a restart starts polling too.
    if (pr()) kick();
  }

  async function refreshPr() {
    const s = m();
    const r = remote();
    if (!s || !r?.owner || !r.name || !login()) return;
    // A merged pull request is final: nothing to poll.
    if (s.pr?.state === "merged" && pr()?.merged) return;
    try {
      let p: Pr | null = null;
      if (s.pr) p = await d.api.prGet(api(), r.owner, r.name, s.pr.number);
      else if (branch()?.branch && branch()?.upstream) p = await d.api.prFind(api(), r.owner, r.name, branch()!.branch!);
      if (m()?.id !== s.id) return;
      setPr(p);
      if (!p) return;
      const [cs, cm] = await Promise.all([d.api.checks(api(), r.owner, r.name, p.headSha).catch(() => []), d.api.comments(api(), r.owner, r.name, p.number).catch(() => [])]);
      if (m()?.id !== s.id) return;
      setChecks(cs);
      setComments(cm);
      const sum = summarize(p, cs, r.owner, r.name);
      d.patchMeta(s.id, { pr: sum, ...(sum.state === "merged" && s.last !== "running" ? { last: "done", note: `merged #${p.number}` } : {}) });
    } catch (e) {
      if (here(s)) setError(e instanceof Error ? e.message : String(e));
    }
  }

  const anyPending = () => checks().some((c) => checkState(c) === "pending");

  /** Polls while the panel is open or a check is pending; waits while the app is hidden. */
  function schedule() {
    stopPolling();
    const p = pr();
    if (!p || p.merged || p.state === "closed") return;
    if (!panelOpen() && !anyPending()) return;
    timer = setT(async () => {
      timer = null;
      if (d.hidden()) return; // resumes on visibility
      await refreshPr();
      delay = anyPending() ? Math.min(POLL_MAX, delay * 2) : Math.min(POLL_MAX, Math.max(delay, 15_000));
      schedule();
    }, delay);
  }
  function stopPolling() {
    if (timer !== null) clearT(timer);
    timer = null;
  }
  function kick() {
    delay = POLL_MIN;
    schedule();
  }
  function onVisible() {
    if (!d.hidden() && timer === null) kick();
  }

  function provider(s: { id: string }): { provider: ProviderRef; model: string } | null {
    const r = resolveModel(d.agent(s.id));
    return r ? { provider: providerRef(r.provider), model: r.model.id } : null;
  }

  /** A draft from the session's model; NovaCode's own wording when there is none. */
  async function draft(s: { id: string }, kind: DraftKind, input: DraftInput): Promise<string> {
    const p = provider(s);
    if (p) {
      try {
        return await d.draft(p.provider, p.model, kind, input);
      } catch {
        /* fall back below */
      }
    }
    return finishDraft(kind, scriptedDraft(kind, input), input);
  }

  async function generateMessage() {
    const s = m();
    if (!s) return;
    await guard(s, "message", async () => {
      const diff = await d.api.fileDiff(s.folder, ".", true);
      if (!diff.trim()) throw new Error(t("Stage at least one file."));
      put(s, { message: await draft(s, "commit", { diff }) });
    });
  }

  async function saveIdentity(name: string, email: string) {
    const s = m();
    if (!s) return false;
    const ok = await guard(s, "identity", async () => {
      await d.api.setIdentity(s.folder, name, email);
      return true;
    });
    if (ok) setIdentityMissing(false);
    return !!ok;
  }

  async function commit() {
    const s = m();
    if (!s) return false;
    const r = await guard(s, "commit", () => d.api.commit(s.folder, message()));
    if (error() === "identity") {
      setError("");
      setIdentityMissing(true);
      return false;
    }
    if (!r) return false;
    put(s, { message: "" });
    d.toast(tn(r.files, "Committed {n} file: {summary}", "Committed {n} files: {summary}", { summary: r.summary }));
    await d.refreshStatus();
    if (here(s)) await reread(s);
    return true;
  }

  /** The branch's state after a commit or a push. */
  async function reread(s: SessionMeta) {
    const b = await d.api.branchInfo(s.folder, cmp()).catch(() => null);
    if (b && here(s)) setBranch(b);
  }

  async function push() {
    const s = m();
    const b = branch();
    if (!s || !b?.branch) return false;
    const out = await guard(s, "push", () => d.api.push(s.folder, d.git().remote, b.branch!, login() ? api() : null));
    if (out === undefined) return false;
    d.toast(t("Pushed to {remote}/{branch}", { remote: d.git().remote, branch: b.branch }));
    if (!here(s)) return true;
    setPushOut(out);
    await reread(s);
    if (pr() && here(s)) {
      await refreshPr();
      kick();
    }
    return true;
  }

  async function startPr() {
    const s = m();
    if (!s) return;
    const about = { branch: branch()?.branch ?? undefined, base: base() };
    await guard(s, "draft", async () => {
      const [diff, commits] = await Promise.all([d.api.rangeDiff(s.folder, cmp(), false), d.api.log(s.folder, cmp())]);
      const text = await draft(s, "pr", { diff, commits, thread: threadText(d.chatOf(s.id)?.thread().items ?? []), ...about });
      const [title, ...rest] = text.split("\n");
      put(s, { pr: { title: title.trim(), body: rest.join("\n").trim(), draft: d.git().draftPrs } });
    });
  }

  async function createPr() {
    const s = m();
    const r = remote();
    const p = prDraft();
    const b = branch();
    if (!s || !r?.owner || !r.name || !p || !b?.branch) return false;
    const made = await guard(s, "pr", () => d.api.prCreate(api(), r.owner!, r.name!, { title: p.title, body: p.body, head: b.branch!, base: base(), draft: p.draft }));
    if (!made) return false;
    put(s, { pr: null });
    d.patchMeta(s.id, { pr: summarize(made, [], r.owner, r.name) });
    d.toast(made.draft ? t("Pull request #{n} opened as a draft", { n: String(made.number) }) : t("Pull request #{n} opened", { n: String(made.number) }));
    if (!here(s)) return true;
    setPr(made);
    await refreshPr();
    if (here(s)) kick();
    return true;
  }

  async function logOf(c: Check): Promise<string> {
    const r = remote();
    if (logs()[c.id] !== undefined) return logs()[c.id];
    if (!r?.owner || !r.name) return "";
    const s = m();
    const text = await d.api.checkLog(api(), r.owner, r.name, c.id).catch((e) => `Could not read the log: ${e instanceof Error ? e.message : e}`); // also goes to the agent: English
    if (s && here(s)) setLogs({ ...logs(), [c.id]: text });
    return text;
  }

  async function sendCheck(c: Check) {
    const s = m();
    const p = pr();
    if (!s || !p) return;
    const log = await logOf(c);
    await d.chatOf(s.id)?.send(checkFollowUp(c, p.number, log), { later: true });
    d.toast(t("Sent the {name} check to the agent", { name: c.name }));
  }

  async function sendComment(c: ReviewComment) {
    const s = m();
    const p = pr();
    if (!s || !p) return;
    await d.chatOf(s.id)?.send(commentFollowUp(c, p.number), { later: true });
    d.toast(t("Sent the review comment to the agent"));
  }

  /**
   * Merges with the chosen method. Checks are read again first; failing or
   * pending checks need `confirmed` (the second click). Returns "confirm"
   * when it needs that, true when merged.
   */
  async function merge(confirmed: boolean): Promise<boolean | "confirm"> {
    const s = m();
    const r = remote();
    if (!s || !r?.owner || !r.name || !pr()) return false;
    await refreshPr();
    const p = here(s) ? pr() : null;
    if (!p || p.merged) return false;
    const notPassing = checks().filter((c) => checkState(c) === "fail" || checkState(c) === "pending");
    if (notPassing.length && !confirmed) return "confirm";
    const cs = checks();
    const res = await guard(s, "merge", () => d.api.merge(api(), r.owner!, r.name!, p.number, d.git().mergeMethod, p.headSha));
    if (!res?.merged) {
      if (res && here(s)) setError(res.message || t("GitHub did not merge the pull request."));
      return false;
    }
    const merged = { ...p, merged: true, state: "closed" };
    if (here(s)) {
      stopPolling();
      setPr(merged);
    }
    d.patchMeta(s.id, { pr: { ...summarize(merged, cs, r.owner, r.name) }, last: "done", note: `merged #${p.number}` });
    d.toast(t("Merged #{n} into {base}", { n: String(p.number), base: p.baseRef || (s.base ?? "main") }));
    if (d.git().cleanupAfterMerge) await cleanup(s, r.owner, r.name, p);
    return true;
  }

  async function cleanup(s: SessionMeta, owner: string, name: string, p: Pr) {
    try {
      await d.api.deleteRemoteBranch(api(), owner, name, p.headRef);
    } catch (e) {
      d.toast(t("The remote branch was kept: {error}", { error: errText(e) }));
    }
    if (s.worktree) await d.retire(s.id, p.headSha);
  }

  async function startWalk() {
    const s = m();
    if (!s) return;
    await guard(s, "walk", async () => {
      const diff = await d.api.rangeDiff(s.folder, cmp(), true);
      if (!diff.trim()) throw new Error(t("Nothing to walk through in this session yet."));
      const steps = JSON.parse(await draft(s, "walkthrough", { diff })) as WalkStep[];
      if (!here(s)) return;
      if (!steps.length) throw new Error(t("The agent could not point at the changes. Try again."));
      setWalk({ steps, i: 0 });
      await go(0);
    });
  }

  async function go(i: number) {
    const w = walk();
    if (!w) return;
    if (i < 0 || i >= w.steps.length) {
      setWalk(null);
      return;
    }
    setWalk({ ...w, i });
    const st = w.steps[i];
    await d.openAt(st.file, st.start, st.end);
  }

  return {
    branch,
    remote,
    identityMissing,
    login,
    pr,
    checks,
    comments,
    logs,
    busy,
    error,
    setError,
    pushOut,
    message,
    setMessage,
    prDraft,
    setPrDraft,
    walk,
    panelOpen,
    setPanelOpen: (v: boolean) => {
      setPanelOpen(v);
      if (v) kick();
      else if (!anyPending()) stopPolling();
    },
    refresh,
    refreshPr,
    generateMessage,
    saveIdentity,
    commit,
    push,
    startPr,
    createPr,
    logOf,
    sendCheck,
    sendComment,
    merge,
    startWalk,
    next: () => go((walk()?.i ?? -1) + 1),
    prev: () => go(Math.max(0, (walk()?.i ?? 1) - 1)),
    closeWalk: () => setWalk(null),
    onVisible,
    stopPolling,
    pollDelay: () => delay,
    polling: () => timer !== null,
  };
}

export type Ship = ReturnType<typeof createShip>;
