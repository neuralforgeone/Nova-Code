// Review: the sessions of the open project that wait for a look. Each row shows
// its changes, the files it shares with other rows, and runs the project's tests
// in its worktree; a merge or squash lands it on its base branch in the project.

import { For, Show, createEffect, createMemo, createSignal, on, onMount, type JSX } from "solid-js";
import { createStore } from "solid-js/store";
import { errText } from "../lib/errtext";
import { workspaceApi } from "../lib/ipc";
import { t, tn } from "../lib/i18n";
import { REVIEW_STATE, detectTestCommand, hasUncommitted, overlaps, reviewable, sanitizeTestCommands, testOutcome, uncommittedLines, type Overlap } from "../lib/review";
import { reviewApi, type TestRun } from "../lib/reviewapi";
import { changesText, titleText, type SessionMeta } from "../lib/sessions";
import { shipApi } from "../lib/shipapi";
import type { AppState } from "../state";

type Busy = "" | "merge" | "squash" | "test" | "discard" | "retire";

export function Review(props: { app: AppState }): JSX.Element {
  const app = props.app;
  const s = app.sessions;
  const [files, setFiles] = createStore<Record<string, string[]>>({});
  const [saved, setSaved] = createSignal<Record<string, string>>({});
  const [draft, setDraft] = createSignal<Record<string, string>>({});
  const [detected, setDetected] = createSignal("");
  // Sessions merged here stay listed until their worktree is gone.
  const [done, setDone] = createSignal<string[]>([]);

  const rows = createMemo(() => {
    const root = app.projectRoot();
    const running = new Set(s.running().map((m) => m.id));
    const listed = reviewable(s.list(), root, running);
    const kept = s
      .list()
      .filter((m) => done().includes(m.id) && m.project === root && m.worktree && !m.archived && !running.has(m.id) && !listed.some((x) => x.id === m.id));
    return [...listed, ...kept];
  });

  const overlap = createMemo(() =>
    overlaps(
      rows()
        .filter((m) => files[m.id])
        .map((m) => ({ id: m.id, title: titleText(m.title), files: files[m.id] })),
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

  const sig = (m: SessionMeta) => [m.id, m.folder, m.base, m.updatedAt, m.changes.added, m.changes.removed, uncommittedLines(m.changes)].join(":");
  const loadFiles = async (m: SessionMeta) => {
    if (!m.base) return;
    const list = await reviewApi.changedFiles(m.folder, m.base).catch(() => null);
    if (list) setFiles(m.id, list);
  };
  createEffect(
    on(
      () => rows().map(sig).join("|"),
      () => rows().forEach((m) => void loadFiles(m)),
    ),
  );

  return (
    <div class="rv" role="region" aria-label={t("Review")}>
      <Show when={app.projectRoot()} fallback={<div class="empty sm">{t("Open a folder to start sessions.")}</div>}>
        <Show when={rows().length} fallback={<div class="empty sm">{t("No session waits for review.")}</div>}>
          <For each={rows()}>
            {(m) => (
              <ReviewRow
                app={app}
                m={m}
                overlap={overlap().get(m.id)}
                files={files[m.id]}
                command={command(m.project)}
                onCommand={(c) => setDraft({ ...draft(), [m.project]: c })}
                onSaveCommand={(c) => saveCommand(m.project, c)}
                onDone={(id) => setDone([...done().filter((x) => x !== id), id])}
              />
            )}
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
  files?: string[];
  command: string;
  onCommand: (c: string) => void;
  onSaveCommand: (c: string) => void;
  onDone: (id: string) => void;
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
  const [mergedHead, setMergedHead] = createSignal<string | null>(null);

  const c = () => changesText(p.m.changes);
  const shared = () => new Set(p.overlap?.shared ?? []);

  const openSession = async () => {
    await s.open(p.m.id);
    p.app.actions.setSidebarView("sessions");
  };
  // The session's changes view holds its commit and pull request flow.
  const openShip = async () => {
    await s.open(p.m.id);
    p.app.actions.setSidebarView("changes");
  };

  const test = async () => {
    setBusy("test");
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
      const head = (await shipApi().branchInfo(p.m.folder, p.m.base!)).head;
      const r = await reviewApi.merge(p.m.project, p.m.folder, p.m.branch!, p.m.base!, squash, titleText(p.m.title));
      if (r.status === "conflict") {
        setConflicts(r.files);
        setNote(t("The merge would conflict, so nothing was changed. Resolve it on the session branch."));
      } else {
        setMergedHead(head);
        p.onDone(p.m.id);
        setNote(squash ? t("Squashed into {base}.", { base: p.m.base ?? "" }) : t("Merged into {base}.", { base: p.m.base ?? "" }));
      }
    } catch (e) {
      setNote(errText(e));
    } finally {
      setBusy("");
    }
  };

  const retire = async () => {
    const head = mergedHead();
    if (!head) return;
    setBusy("retire");
    try {
      if (await s.retire(p.m.id, head)) setMergedHead(null);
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
    <div class="rvrow" data-session={p.m.id}>
      <div class="rvtop">
        <button class="rvtog" aria-expanded={open()} aria-label={`${t("Files")}: ${titleText(p.m.title)}`} onClick={() => setOpen(!open())}>
          {open() ? "▾" : "▸"}
        </button>
        <span class="rvtitle" data-tip={titleText(p.m.title)}>
          {titleText(p.m.title)}
        </span>
        <Show when={hasUncommitted(p.m)}>
          <span class="rvunc">{t("{n} uncommitted", { n: c().uncommitted })}</span>
        </Show>
      </div>
      <div class="rvmeta">
        {p.m.branch} · <span class="da">+{c().added}</span> <span class="dr">−{c().removed}</span>
        <Show when={p.files}>{(f) => <span> · {tn(f().length, "{n} file", "{n} files")}</span>}</Show>
      </div>
      <Show when={p.overlap}>{(o) => <div class="rvov">{t("Also changed in: {names}", { names: o().others.join(", ") })}</div>}</Show>
      <Show when={open() && p.files}>
        {(f) => (
          <div class="rvfiles">
            <For each={f()}>{(file) => <span class={shared().has(file) ? "sh" : ""}>{file}</span>}</For>
          </div>
        )}
      </Show>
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
      <Show when={note()}>
        <div class="rvnote" role="status">
          {note()}
        </div>
      </Show>
      <Show when={conflicts().length}>
        <div class="rvfiles">
          <For each={conflicts()}>{(f) => <span class="sh">{f}</span>}</For>
        </div>
      </Show>
      <Show when={mergedHead()}>
        <div class="rvact">
          <button class="btn" disabled={!!busy()} onClick={() => void retire()}>
            {t("Remove worktree and branch")}
          </button>
        </div>
      </Show>
    </div>
  );
}
