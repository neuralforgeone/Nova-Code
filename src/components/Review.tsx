// Review: the sessions of the open project that wait for a look. Each row shows
// its changes, the files it shares with other rows, and runs the project's tests
// in its worktree; a merge or squash lands it on its base branch in the project.

import { For, Show, createEffect, createMemo, createSignal, on, onMount, type JSX } from "solid-js";
import { createStore } from "solid-js/store";
import { errText } from "../lib/errtext";
import { workspaceApi } from "../lib/ipc";
import { t, tn } from "../lib/i18n";
import { REVIEW_STATE, detectTestCommand, hasChanges, hasUncommitted, mergedSessions, overlaps, reviewable, sanitizeTestCommands, testOutcome, type Overlap } from "../lib/review";
import { reviewApi, type ReviewChanges, type TestRun } from "../lib/reviewapi";
import { changesText, titleText, type SessionMeta } from "../lib/sessions";
import { shipApi } from "../lib/shipapi";
import type { AppState } from "../state";

type Busy = "" | "merge" | "squash" | "test" | "discard" | "retire";

export function Review(props: { app: AppState }): JSX.Element {
  const app = props.app;
  const s = app.sessions;
  const [changes, setChanges] = createStore<Record<string, ReviewChanges>>({});
  const [saved, setSaved] = createSignal<Record<string, string>>({});
  const [draft, setDraft] = createSignal<Record<string, string>>({});
  const [detected, setDetected] = createSignal("");

  // Open sessions first; the merged ones follow until their worktree is removed.
  const rows = createMemo(() => {
    const root = app.projectRoot();
    const running = new Set(s.running().map((m) => m.id));
    return [...reviewable(s.list(), root, running), ...mergedSessions(s.list(), root, running)];
  });

  const overlap = createMemo(() =>
    overlaps(
      rows()
        .filter((m) => !m.merged && changes[m.id])
        .map((m) => ({ id: m.id, title: titleText(m.title), files: changes[m.id].files })),
    ),
  );

  const command = (project: string) => draft()[project] ?? saved()[project] ?? detected();

  const saveCommand = (project: string, cmd: string) => {
    const next = { ...saved(), [project]: cmd.trim() };
    setSaved(next);
    void s.sapi.stateSave(REVIEW_STATE, JSON.stringify(next)).catch((e) => console.error("novacode: could not save the test command", e));
  };

  onMount(() => {
    void s.sapi
      .stateLoad(REVIEW_STATE)
      .then((raw) => setSaved(sanitizeTestCommands(raw ? (JSON.parse(raw) as unknown) : {})))
      .catch(() => {});
  });

  createEffect(
    on(
      () => app.projectRoot(),
      async (root) => {
        if (!root) return setDetected("");
        const ws = workspaceApi();
        const entries = await ws.listDir("").then((l) => l.map((e) => e.name)).catch(() => [] as string[]);
        const pkg = await ws.readFile("package.json").then((f) => f.text).catch(() => null);
        setDetected(detectTestCommand(entries, pkg));
      },
    ),
  );

  const sig = (m: SessionMeta) => [m.id, m.folder, m.base, m.updatedAt, m.merged ? 1 : 0, m.changes.added, m.changes.removed, m.changes.uncommitted?.added ?? 0, m.changes.uncommitted?.removed ?? 0].join(":");
  const loadChanges = async (m: SessionMeta) => {
    if (!m.base) return;
    const c = await reviewApi.changes(m.folder, m.base).catch(() => null);
    if (!c) return;
    setChanges(m.id, c);
    // Found in its base after it had work: it is merged, and leaves the open list.
    if (c.merged && !m.merged && hasChanges(m)) s.patch(m.id, { merged: true });
  };
  createEffect(
    on(
      () => rows().map(sig).join("|"),
      () => rows().forEach((m) => void loadChanges(m)),
    ),
  );

  return (
    <div class="rv" role="region" aria-label={t("Review")}>
      <Show when={app.projectRoot()} fallback={<div class="empty sm">{t("Open a folder to start sessions.")}</div>}>
        <Show when={rows().length} fallback={<div class="empty sm">{t("No session waits for review.")}</div>}>
          {/* By id: a row keeps its test run while the session changes. */}
          <For each={rows().map((m) => m.id)}>
            {(id) => {
              const m = createMemo<SessionMeta>((was) => rows().find((x) => x.id === id) ?? was!);
              return (
                <ReviewRow
                  app={app}
                  m={m()}
                  overlap={overlap().get(id)}
                  changes={changes[id]}
                  command={command(m().project)}
                  onCommand={(c) => setDraft({ ...draft(), [m().project]: c })}
                  onSaveCommand={(c) => saveCommand(m().project, c)}
                />
              );
            }}
          </For>
        </Show>
      </Show>
    </div>
  );
}

interface RowProps {
  app: AppState;
  m: SessionMeta;
  overlap?: Overlap;
  changes?: ReviewChanges;
  command: string;
  onCommand: (c: string) => void;
  onSaveCommand: (c: string) => void;
}

function testText(r: TestRun, o: ReturnType<typeof testOutcome>): string {
  if (o === "passed") return t("Tests passed");
  if (o === "stopped") return t("Tests stopped");
  if (o === "timedOut") return t("Tests timed out after 10 minutes");
  return t("Tests failed (exit {code})", { code: r.code ?? "?" });
}

function ReviewRow(p: RowProps): JSX.Element {
  const s = p.app.sessions;
  const [open, setOpen] = createSignal(false);
  const [busy, setBusy] = createSignal<Busy>("");
  const [note, setNote] = createSignal("");
  const [conflicts, setConflicts] = createSignal<string[]>([]);
  const [run, setRun] = createSignal<TestRun | null>(null);
  const [stopped, setStopped] = createSignal(false);
  const outcome = () => (run() ? testOutcome(run()!, stopped()) : null);

  const c = () => changesText(p.m.changes);
  const shared = () => new Set(p.overlap?.shared ?? []);

  const openSession = async () => {
    await s.open(p.m.id);
    p.app.actions.setSidebarView("sessions");
  };
  // The agent gets the merge into its base and the conflicts to resolve, then commits.
  const resolve = async () => {
    const files = conflicts().join(", ");
    setConflicts([]);
    setNote("");
    await openSession();
    void s.chatFor(p.m.id).send(`Merge ${p.m.base} into this branch and resolve the conflicts in ${files}, keeping both sides' intent. Run the tests, then commit.`);
  };
  // The session's changes view holds its commit and pull request flow.
  const openShip = async () => {
    await s.open(p.m.id);
    p.app.actions.setSidebarView("changes");
  };

  const test = async () => {
    setBusy("test");
    setOpen(true);
    setRun(null);
    setStopped(false);
    setNote("");
    try {
      setRun(await reviewApi.runTests(p.m.folder, p.command));
    } catch (e) {
      setNote(errText(e));
    } finally {
      setBusy("");
    }
  };

  const stopTests = () => {
    setStopped(true);
    reviewApi.stopTests(p.m.folder).catch((e) => setNote(errText(e)));
  };

  const merge = async (squash: boolean) => {
    if (busy()) return;
    setNote("");
    setConflicts([]);
    if (hasUncommitted(p.m)) {
      setNote(t("This session has uncommitted work. Commit it first."));
      return;
    }
    setBusy(squash ? "squash" : "merge");
    try {
      const r = await reviewApi.merge(p.m.project, p.m.folder, p.m.branch!, p.m.base!, squash, titleText(p.m.title));
      if (r.status === "conflict") {
        setConflicts(r.files);
        setNote(t("The merge would conflict, so nothing was changed. Resolve it on the session branch."));
      } else {
        await s.patch(p.m.id, { merged: true });
        setNote(squash ? t("Squashed into {base}.", { base: p.m.base ?? "" }) : t("Merged into {base}.", { base: p.m.base ?? "" }));
      }
    } catch (e) {
      setNote(errText(e));
    } finally {
      setBusy("");
    }
  };

  const retire = async () => {
    setBusy("retire");
    try {
      // The session branch's tip: the merged branch goes only while it is still there.
      const head = (await shipApi().branchInfo(p.m.folder, p.m.base!)).head;
      if (head) await s.retire(p.m.id, head);
    } catch (e) {
      setNote(errText(e));
    } finally {
      setBusy("");
    }
  };

  const discard = async () => {
    setBusy("discard");
    try {
      await s.remove(p.m.id);
    } catch (e) {
      setNote(errText(e));
    } finally {
      setBusy("");
    }
  };

  return (
    <div
      class="rvrow"
      data-session={p.m.id}
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key !== "Enter" || e.target !== e.currentTarget || p.m.merged) return;
        e.preventDefault();
        setOpen(!open());
      }}
    >
      <div class="rvline">
        <Show when={!p.m.merged}>
          <button class="rvtog" aria-expanded={open()} aria-label={`${t("Files")}: ${titleText(p.m.title)}`} onClick={() => setOpen(!open())}>
            {open() ? "▾" : "▸"}
          </button>
        </Show>
        <span class="rvtitle" data-tip={titleText(p.m.title)}>
          {titleText(p.m.title)}
        </span>
        <Show when={p.overlap && !p.m.merged}>
          <span class="rvchip" data-tip={p.overlap?.shared.join(", ")}>
            {t("overlaps")}
          </span>
        </Show>
        <Show when={hasUncommitted(p.m)}>
          <span class="rvunc">{t("{n} uncommitted", { n: c().uncommitted })}</span>
        </Show>
        <span class="rvmeta">{p.m.branch}</span>
        <Show
          when={!p.m.merged}
          fallback={<span class="rvstat">· {t("merged into {base}", { base: p.m.base ?? "" })}</span>}
        >
          <Show when={p.changes}>
            {(f) => (
              <span class="rvstat">
                · <span class="da">+{f().added}</span> <span class="dr">−{f().removed}</span> · {tn(f().files.length, "{n} file", "{n} files")}
              </span>
            )}
          </Show>
        </Show>
        <Show
          when={!p.m.merged}
          fallback={
            <div class="rvact">
              <button class="btn" onClick={() => void openSession()}>
                {t("Open")}
              </button>
              <button class="btn" disabled={!!busy()} onClick={() => void retire()}>
                {t("Remove worktree and branch")}
              </button>
            </div>
          }
        >
          <div class="rvact">
            <button class="btn" onClick={() => void openSession()}>
              {t("Open")}
            </button>
            <input
              class="rvcmd"
              aria-label={t("Test command")}
              placeholder={t("test command")}
              value={p.command}
              onInput={(e) => p.onCommand(e.currentTarget.value)}
              onChange={(e) => p.onSaveCommand(e.currentTarget.value)}
            />
            <button class="btn" disabled={!!busy() || !p.command.trim()} onClick={() => void test()}>
              {busy() === "test" ? t("Running…") : t("Run tests")}
            </button>
            <Show when={busy() === "test"}>
              <button class="btn" onClick={stopTests}>
                {t("Stop")}
              </button>
            </Show>
            <button class="btn" disabled={!!busy()} onClick={() => void merge(false)}>
              {t("Merge")}
            </button>
            <button class="btn" disabled={!!busy()} onClick={() => void merge(true)}>
              {t("Squash")}
            </button>
            <button class="btn" disabled={!!busy()} onClick={() => void openShip()}>
              {t("Open PR")}
            </button>
            <Show when={hasUncommitted(p.m)}>
              <button class="btn" onClick={() => void openShip()}>
                {t("Commit first")}
              </button>
            </Show>
            <button class="btn danger" disabled={!!busy()} onClick={() => void discard()}>
              {t("Discard")}
            </button>
          </div>
        </Show>
      </div>
      <Show when={open()}>
        <div class="rvbody">
          <Show when={p.overlap}>{(o) => <div class="rvov">{t("Also changed in another session: {files}", { files: o().shared.join(", ") })}</div>}</Show>
          <Show when={p.changes}>
            {(f) => (
              <div class="rvfiles">
                <For each={f().files}>{(file) => <span class={shared().has(file) ? "sh" : ""}>{file}</span>}</For>
              </div>
            )}
          </Show>
          <Show when={run()}>
            {(r) => (
              <>
                <div class={outcome() === "passed" ? "rvres ok" : "rvres bad"}>{testText(r(), outcome()!)}</div>
                <Show when={r().tail}>
                  <pre class="rvtest">{r().tail}</pre>
                </Show>
              </>
            )}
          </Show>
        </div>
      </Show>
      <Show when={note()}>
        <div class="rvnote" role="status">
          {note()}
        </div>
      </Show>
      <Show when={conflicts().length}>
        <div class="rvbody">
          <div class="rvfiles">
            <For each={conflicts()}>{(f) => <span class="sh">{f}</span>}</For>
          </div>
          <div class="rvact">
            <button class="btn" disabled={!!busy()} onClick={() => void resolve()}>
              {t("Resolve with agent")}
            </button>
          </div>
        </div>
      </Show>
    </div>
  );
}

/** Sessions that wait for a look: the sidebar count and the Review tab's. */
export function reviewCount(app: AppState): number {
  return reviewable(app.sessions.list(), app.projectRoot(), new Set(app.sessions.running().map((m) => m.id))).length;
}
