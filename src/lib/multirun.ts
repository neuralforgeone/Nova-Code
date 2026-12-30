// Multi-run (+ › Run on several models): one task on 2 to 5 models at once,
// each in its own hidden session, worktree and branch. "keep" makes one run
// the session; "fusion review" has a chosen model merge all diffs into one run.

import type { ModelRef } from "./agentcfg";
import type { Chat } from "./chat";
import type { SessionMeta, SessionState, Sessions } from "./sessions";
import { t as tr } from "./i18n";
import { errText } from "./errtext";
import { displayCombo } from "./keybindings";
import { en } from "./notes";
import { isWaiting } from "../../sidecar/protocol.ts";
import type { ModelUsage } from "./usage";

/**
 * Sessions the user has to act on now: a question, an approval, a run to pick.
 * A multi-run parent whose runs are still going is not one (its waiting runs
 * are); once none runs, it waits for the pick and counts.
 */
export function needsYou(list: SessionMeta[], state: (m: SessionMeta) => SessionState, running: (id: string) => boolean): SessionMeta[] {
  return list.filter((m) => state(m) === "waiting" && !(m.multi && !m.multi.picked && m.multi.runs.some(running)));
}

export const MIN_RUNS = 2;
export const MAX_RUNS = 5;

/** What a multi-run is likely to cost: each chosen model's average past run cost, once per run on it. Null when none of them has a recorded past cost. */
export function runEstimate(history: Record<string, ModelUsage>, keys: string[]): { usd: number; runs: number } | null {
  let usd = 0;
  let runs = 0;
  for (const k of keys) {
    const h = history[k];
    if (!h?.runs || h.usd === undefined) continue;
    usd += (h.usd ?? 0) / h.runs;
    runs += h.runs;
  }
  return runs ? { usd, runs } : null;
}

export interface MultiDeps {
  sessions: Sessions;
  /** The run's changes as a unified diff (against its base, with uncommitted work). */
  diff(m: SessionMeta): Promise<string>;
  runBranchDelete(repo: string, branch: string): Promise<void>;
  modelName(m: ModelRef | undefined): string;
  ask: (title: string, body: string, options: { id: string; label: string; primary?: boolean; danger?: boolean }[]) => Promise<string>;
  toast(t: string): void;
  showFolder(folder: string): Promise<void>;
  /** Settings › Git & GitHub branch prefix. */
  prefix(): string | undefined;
}

export interface RunView {
  meta: SessionMeta;
  chat: Chat | undefined;
  label: string;
  model: string;
  running: boolean;
  /** Running, but stopped on an approval or a question. */
  waiting: boolean;
  failed: boolean;
  /** The last test command's step, when the run ran one. */
  test: { ok: boolean; meta: string; command: string } | null;
  tokens: number;
  ms: number;
}

/** The last test step of a run's thread (cargo test, npm test, pytest, …). */
export function testResult(c: Chat | undefined): RunView["test"] {
  const items = c?.thread().items ?? [];
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    if (it.k === "step" && it.kind === "run" && it.state !== "run" && /\b(test|tests|pytest|jest|vitest|spec)\b/i.test(it.target)) return { ok: it.state === "ok", meta: it.meta, command: it.target };
  }
  return null;
}

export function fusionPrompt(text: string, runs: { label: string; model: string; diff: string }[]): string {
  return [
    "Fuse these runs into one change.",
    "",
    `Task: ${text}`,
    "",
    "Each run below solved the task on its own branch. Read their diffs, then make one merged change in this worktree (it starts from the base): keep what they agree on, take the best part where they differ, and run the tests.",
    "Finish with a short **Why:** section: what you took from which run, and why.",
    ...runs.flatMap((r) => ["", `## ${r.label} · ${r.model}`, "```diff", r.diff.trim() || "(no changes)", "```"]),
  ].join("\n");
}

export function createMultiRun(d: MultiDeps) {
  const s = d.sessions;

  /** A run's folder may stay locked for a moment after its engine and tools stop
   * (Windows holds files a process just closed): try a few times before giving up. */
  async function removeWorktree(project: string, folder: string): Promise<void> {
    let last: unknown;
    for (const wait of [300, 1000, 2500]) {
      await new Promise((r) => setTimeout(r, wait));
      try {
        return await s.sapi.worktreeRemove(project, folder, true);
      } catch (e) {
        last = e;
      }
    }
    throw last;
  }

  function runs(parentId: string): RunView[] {
    const p = s.meta(parentId);
    if (!p?.multi) return [];
    return p.multi.runs
      .map((id) => s.meta(id))
      .filter((m): m is SessionMeta => !!m)
      .map((m) => {
        const chat = s.chat(m.id);
        const t = chat?.thread();
        return {
          meta: m,
          chat,
          label: `r${m.runNo ?? "?"}${m.fusion ? ` · ${tr("fusion")}` : ""}`,
          model: d.modelName(m.model),
          running: !!t?.running,
          waiting: !!t?.running && !!t.status && isWaiting(t.status.kind),
          failed: m.last === "failed",
          test: testResult(chat),
          tokens: m.runStats?.tokens ?? t?.usage?.output ?? 0,
          ms: m.runStats?.ms ?? (t?.running ? Date.now() - m.createdAt : 0),
        };
      });
  }

  /** Starts one run per model from the parent session's first message. */
  async function start(parentId: string, text: string, models: ModelRef[]): Promise<boolean> {
    const p = s.meta(parentId);
    if (!p) return false;
    if (models.length < MIN_RUNS || models.length > MAX_RUNS) {
      d.toast(tr("Pick {min} to {max} models", { min: MIN_RUNS, max: MAX_RUNS }));
      return false;
    }
    if (p.multi || p.worktree || s.chat(parentId)?.thread().items.length) {
      d.toast(tr("Runs start from a new session. Press {keys} and pick the models there", { keys: displayCombo("ctrl+n") }));
      return false;
    }
    const repo = await s.sapi.isRepo(p.project).catch((e: unknown) => {
      d.toast(tr("Multi-run cannot start: {why}", { why: e instanceof Error ? e.message : String(e) }));
      return null;
    });
    if (repo === null) return false;
    if (!repo) {
      d.toast(tr("Multi-run needs a git repository: each run gets its own worktree"));
      return false;
    }
    const info = await s.sapi.branches(p.project).catch(() => null);
    if (info?.unborn) {
      d.toast(tr("This repository has no commit yet, so a worktree cannot start. Make a first commit, or run the session in the project folder."));
      return false;
    }
    const slug = await s.sapi.branchName(text, d.prefix());
    const base = p.base ?? info?.default ?? info?.current ?? "main";
    const title = text.replace(/\s+/g, " ").trim();
    const ids: string[] = [];
    models.forEach((model, i) => {
      const r = s.create(p.project, p.envId, { ...s.pinnedSettings(p), title: `r${i + 1} · ${d.modelName(model)}`, envType: "worktree", tag: "run", runOf: parentId, runNo: i + 1, model, base, wantBranch: `${slug}-r${i + 1}` });
      ids.push(r.id);
    });
    s.patch(parentId, { title: title.length > 60 ? title.slice(0, 58) + "…" : title, multi: { text, slug, runs: ids, startedAt: Date.now() }, base, last: "running", note: "", updatedAt: Date.now() });
    // Worktrees one after another (git locks its worktree list); the runs themselves go in parallel.
    for (const id of ids) await s.chatFor(id).send(text);
    return true;
  }

  /** Fusion review: a chosen model merges every run's diff into one more run. */
  async function fusion(parentId: string, model: ModelRef): Promise<boolean> {
    const p = s.meta(parentId);
    if (!p?.multi || p.multi.picked) return false;
    const list = runs(parentId).filter((r) => !r.meta.fusion);
    if (list.some((r) => r.running)) {
      d.toast(tr("Wait for the runs to finish first"));
      return false;
    }
    const cap = (t: string) => (t.length > 60_000 ? t.slice(0, 60_000) + "\n…(cut at 60 kB)" : t);
    const diffs = await Promise.all(list.map(async (r) => ({ label: r.label, model: r.model, diff: cap(await d.diff(r.meta).catch(() => "")) })));
    const n = p.multi.runs.length + 1;
    const r = s.create(p.project, p.envId, { ...s.pinnedSettings(p), title: `r${n} · fusion · ${d.modelName(model)}`, envType: "worktree", tag: "run", runOf: parentId, runNo: n, fusion: true, model, base: p.base, wantBranch: `${p.multi.slug}-r${n}` });
    s.patch(parentId, { multi: { ...p.multi, runs: [...p.multi.runs, r.id] } });
    await s.chatFor(r.id).send(fusionPrompt(p.multi.text, diffs), { about: p.multi.text });
    return true;
  }

  /** Keeps one run as the session; the others' worktrees and branches go. */
  async function keep(parentId: string, runId: string): Promise<boolean> {
    const p = s.meta(parentId);
    const kept = s.meta(runId);
    if (!p?.multi || !kept || p.multi.picked) return false;
    const others = p.multi.runs.filter((id) => id !== runId).map((id) => s.meta(id)).filter((m): m is SessionMeta => !!m);
    const lines = await Promise.all(
      others.map(async (m) => {
        const dirty = m.worktree ? await s.sapi.worktreeDirty(m.folder).catch(() => true) : false;
        const c = m.changes;
        const going = s.chat(m.id)?.thread().running ? ` ${tr("(still running: it is stopped)")}` : "";
        const ch = `${c.added || c.removed ? `+${c.added} −${c.removed}` : tr("no changes")}${dirty ? `, ${tr("uncommitted")}` : ""}`;
        return `- r${m.runNo} · ${d.modelName(m.model)}: ${tr("{changes} on {branch}", { changes: ch, branch: m.branch ?? tr("no branch yet") })}${going}`;
      }),
    );
    const choice = await d.ask(
      tr("Keep r{run} · {model}?", { run: String(kept.runNo), model: d.modelName(kept.model) }),
      `${tr("This session continues on {branch}. The other runs are discarded: their worktrees, uncommitted changes and branches are deleted.", { branch: kept.branch ?? tr("its branch") })}\n\n${lines.join("\n")}`,
      [
        { id: "cancel", label: tr("cancel"), primary: true },
        { id: "keep", label: tr("keep r{run}, discard {n}", { run: String(kept.runNo), n: others.length }), danger: true },
      ],
    );
    if (choice !== "keep") return false;
    const failed: string[] = [];
    for (const m of others) {
      const c = s.chat(m.id);
      if (c?.thread().running) await c.interrupt();
      await s.forget(m.id);
      if (m.worktree) {
        // Stored raw: the note is kept in English and shown translated (notes.ts).
        await removeWorktree(p.project, m.folder).catch((e) => failed.push(`r${m.runNo}: ${e instanceof Error ? e.message : String(e)}`));
      }
      if (m.branch) await d.runBranchDelete(p.project, m.branch).catch((e) => failed.push(`${m.branch}: ${errText(e)}`));
    }
    // After a restart the run's chat may not be loaded yet: its thread must be read in full.
    const keptChat = s.chatFor(runId);
    await keptChat.load();
    const thread = keptChat.thread();
    s.patch(parentId, {
      folder: kept.folder,
      branch: kept.branch,
      base: kept.base,
      baseRef: kept.baseRef,
      worktree: kept.worktree,
      envType: "worktree",
      setupDone: kept.setupDone,
      model: kept.model,
      changes: kept.changes,
      multi: { ...p.multi, runs: [runId], picked: runId },
      last: "done",
      note: `kept r${kept.runNo}`,
      updatedAt: Date.now(),
    });
    await s.forget(runId);
    const pc = s.chatFor(parentId);
    pc.adopt(thread);
    const kv = { run: String(kept.runNo), model: d.modelName(kept.model), branch: kept.branch ?? "" };
    // Stored in English (the thread also goes to the model); notes.ts shows it in the UI language.
    const keptLine = en(others.length === 1 ? "**Kept r{run} · {model}** on `{branch}`. {n} other run was discarded with its branch." : "**Kept r{run} · {model}** on `{branch}`. {n} other runs were discarded with their branches.", { ...kv, n: others.length });
    pc.note(`${keptLine}${failed.length ? `\n\nSome cleanup failed:\n${failed.map((f) => `- ${f}`).join("\n")}` : ""}`);
    void pc.save();
    if (s.currentId() === parentId) await d.showFolder(kept.folder).catch(() => {});
    void s.refreshChanges(parentId);
    return true;
  }

  /** Deleting a multi-run before a pick: every run's worktree and branch goes, after one confirm. */
  async function discardAll(parent: SessionMeta): Promise<boolean> {
    const list = (parent.multi?.runs ?? []).map((id) => s.meta(id)).filter((m): m is SessionMeta => !!m);
    const lines = list.map(
      (m) =>
        `- r${m.runNo} · ${d.modelName(m.model)}: ${tr("{changes} on {branch}", { changes: m.changes.added || m.changes.removed ? `+${m.changes.added} −${m.changes.removed}` : tr("no changes"), branch: m.branch ?? tr("no branch yet") })}${s.chat(m.id)?.thread().running ? ` ${tr("(running: it is stopped)")}` : ""}`,
    );
    const choice = await d.ask(tr('Delete "{title}" and its {n} runs?', { title: parent.title === "New session" ? tr("New session") : parent.title, n: list.length }), `${tr("Every run's worktree, uncommitted changes and branch are deleted.")}\n\n${lines.join("\n")}`, [
      { id: "cancel", label: tr("cancel"), primary: true },
      { id: "delete", label: tr("delete {n} runs", { n: list.length }), danger: true },
    ]);
    if (choice !== "delete") return false;
    let kept = false;
    for (const m of list) {
      const c = s.chat(m.id);
      if (c?.thread().running) await c.interrupt();
      if (m.worktree) {
        try {
          await removeWorktree(parent.project, m.folder);
        } catch (e) {
          kept = true;
          d.toast(tr("Could not remove r{run}'s worktree: {err}", { run: String(m.runNo), err: errText(e) }));
          continue;
        }
      }
      await s.forget(m.id);
      if (m.branch) await d.runBranchDelete(parent.project, m.branch).catch(() => {});
    }
    return !kept;
  }

  return { runs, start, fusion, keep, discardAll, diffOf: (m: SessionMeta) => d.diff(m) };
}

export type MultiRunStore = ReturnType<typeof createMultiRun>;
