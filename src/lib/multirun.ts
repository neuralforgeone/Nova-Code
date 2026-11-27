// Multi-run (+ › Run on several models): one task on 2–5 models at once.
// Each run is its own hidden session with its own worktree and branch
// (nova/<slug>-r1, -r2, …). The compare view shows every run's diff, test
// result, tokens and time; "keep" makes one run the session and discards the
// others (after one confirm that lists what is lost); "fusion review" asks a
// chosen model to merge all diffs into one more run, with its reasoning.

import type { ModelRef } from "./agentcfg";
import type { Chat } from "./chat";
import type { SessionMeta, Sessions } from "./sessions";

export const MIN_RUNS = 2;
export const MAX_RUNS = 5;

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
          label: `r${m.runNo ?? "?"}${m.fusion ? " · fusion" : ""}`,
          model: d.modelName(m.model),
          running: !!t?.running,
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
      d.toast(`Pick ${MIN_RUNS} to ${MAX_RUNS} models`);
      return false;
    }
    if (p.multi || p.worktree || s.chat(parentId)?.thread().items.length) {
      d.toast("Runs start from a new session. Press ctrl n and pick the models there");
      return false;
    }
    if (!(await s.sapi.isRepo(p.project))) {
      d.toast("Multi-run needs a git repository: each run gets its own worktree");
      return false;
    }
    const slug = await s.sapi.branchName(text, d.prefix());
    const base = p.base ?? (await s.sapi.branches(p.project).then((b) => b.default ?? b.current ?? "main").catch(() => "main"));
    const title = text.replace(/\s+/g, " ").trim();
    const ids: string[] = [];
    models.forEach((model, i) => {
      const r = s.create(p.project, p.envId, { title: `r${i + 1} · ${d.modelName(model)}`, envType: "worktree", tag: "run", runOf: parentId, runNo: i + 1, model, role: p.role, approvals: p.approvals, base, wantBranch: `${slug}-r${i + 1}` });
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
      d.toast("Wait for the runs to finish first");
      return false;
    }
    const cap = (t: string) => (t.length > 60_000 ? t.slice(0, 60_000) + "\n…(cut at 60 kB)" : t);
    const diffs = await Promise.all(list.map(async (r) => ({ label: r.label, model: r.model, diff: cap(await d.diff(r.meta).catch(() => "")) })));
    const n = p.multi.runs.length + 1;
    const r = s.create(p.project, p.envId, { title: `r${n} · fusion · ${d.modelName(model)}`, envType: "worktree", tag: "run", runOf: parentId, runNo: n, fusion: true, model, role: p.role, approvals: p.approvals, base: p.base, wantBranch: `${p.multi.slug}-r${n}` });
    s.patch(parentId, { multi: { ...p.multi, runs: [...p.multi.runs, r.id] } });
    await s.chatFor(r.id).send(fusionPrompt(p.multi.text, diffs));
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
        const going = s.chat(m.id)?.thread().running ? " (still running: it is stopped)" : "";
        return `- r${m.runNo} · ${d.modelName(m.model)}: ${c.added || c.removed ? `+${c.added} −${c.removed}` : "no changes"}${dirty ? ", uncommitted" : ""} on ${m.branch ?? "no branch yet"}${going}`;
      }),
    );
    const choice = await d.ask(
      `Keep r${kept.runNo} · ${d.modelName(kept.model)}?`,
      `This session continues on ${kept.branch ?? "its branch"}. The other runs are discarded: their worktrees, uncommitted changes and branches are deleted.\n\n${lines.join("\n")}`,
      [
        { id: "cancel", label: "cancel", primary: true },
        { id: "keep", label: `keep r${kept.runNo}, discard ${others.length}`, danger: true },
      ],
    );
    if (choice !== "keep") return false;
    const failed: string[] = [];
    for (const m of others) {
      const c = s.chat(m.id);
      if (c?.thread().running) await c.interrupt();
      await s.forget(m.id);
      if (m.worktree) {
        await new Promise((r) => setTimeout(r, 300)); // the engine lets go of the folder
        await s.sapi.worktreeRemove(p.project, m.folder, true).catch((e) => failed.push(`r${m.runNo}: ${e instanceof Error ? e.message : e}`));
      }
      if (m.branch) await d.runBranchDelete(p.project, m.branch).catch((e) => failed.push(`${m.branch}: ${e instanceof Error ? e.message : e}`));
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
    pc.note(`**Kept r${kept.runNo} · ${d.modelName(kept.model)}** on \`${kept.branch}\`. ${others.length} other run${others.length === 1 ? " was" : "s were"} discarded with ${others.length === 1 ? "its branch" : "their branches"}.${failed.length ? `\n\nSome cleanup failed:\n${failed.map((f) => `- ${f}`).join("\n")}` : ""}`);
    void pc.save();
    if (s.currentId() === parentId) await d.showFolder(kept.folder).catch(() => {});
    void s.refreshChanges(parentId);
    return true;
  }

  /** Deleting a multi-run before a pick: every run's worktree and branch goes, after one confirm. */
  async function discardAll(parent: SessionMeta): Promise<boolean> {
    const list = (parent.multi?.runs ?? []).map((id) => s.meta(id)).filter((m): m is SessionMeta => !!m);
    const lines = list.map((m) => `- r${m.runNo} · ${d.modelName(m.model)}: ${m.changes.added || m.changes.removed ? `+${m.changes.added} −${m.changes.removed}` : "no changes"} on ${m.branch ?? "no branch yet"}${s.chat(m.id)?.thread().running ? " (running: it is stopped)" : ""}`);
    const choice = await d.ask(`Delete "${parent.title}" and its ${list.length} runs?`, `Every run's worktree, uncommitted changes and branch are deleted.\n\n${lines.join("\n")}`, [
      { id: "cancel", label: "cancel", primary: true },
      { id: "delete", label: `delete ${list.length} runs`, danger: true },
    ]);
    if (choice !== "delete") return false;
    for (const m of list) {
      const c = s.chat(m.id);
      if (c?.thread().running) await c.interrupt();
      await s.forget(m.id);
      if (m.worktree) {
        await new Promise((r) => setTimeout(r, 300));
        await s.sapi.worktreeRemove(parent.project, m.folder, true).catch((e) => d.toast(`Could not remove r${m.runNo}'s worktree: ${e instanceof Error ? e.message : e}`));
      }
      if (m.branch) await d.runBranchDelete(parent.project, m.branch).catch(() => {});
    }
    return true;
  }

  return { runs, start, fusion, keep, discardAll, diffOf: (m: SessionMeta) => d.diff(m) };
}

export type MultiRunStore = ReturnType<typeof createMultiRun>;
