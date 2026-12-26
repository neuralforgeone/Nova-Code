// Changes (left sidebar): the +/− readout, changed files with per-hunk staging, the
// pull request with its checks and comments, and commit and push. Git runs in the
// session's own folder (its worktree).

import { For, Show, createEffect, createMemo, createResource, createSignal, on, onCleanup, onMount, type JSX } from "solid-js";
import { hunkPatch, parseDiff, type FileDiff } from "../../sidecar/hunks.ts";
import { confirmAction } from "../lib/dialog";
import { t, tn } from "../lib/i18n";
import { isMac } from "../lib/os";
import { errText } from "../lib/errtext";
import type { FileStatus } from "../lib/ipc";
import { basename, dirname } from "../lib/paths";
import { checkState, duration, notPassingText, prLine } from "../lib/ship";
import { shipApi, type Check } from "../lib/shipapi";
import { toast } from "../lib/toast";
import type { AppState } from "../state";
import { Icon } from "./Icon";

/** Counts up to a new value (700 ms ease-out). */
function countUp(el: HTMLElement, sign: string, value: () => number) {
  let raf = 0;
  let shown = 0;
  createEffect(
    on(value, (to) => {
      cancelAnimationFrame(raf);
      const from = shown;
      const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
      if (still || from === to) {
        shown = to;
        el.textContent = sign + to;
        return;
      }
      const t0 = performance.now();
      const step = (now: number) => {
        const p = Math.min(1, (now - t0) / 700);
        shown = Math.round(from + (to - from) * (1 - Math.pow(1 - p, 3)));
        el.textContent = sign + shown;
        if (p < 1) raf = requestAnimationFrame(step);
      };
      raf = requestAnimationFrame(step);
    }),
  );
  onCleanup(() => cancelAnimationFrame(raf));
}

/** The status tag after a file name (read at display time, so it follows the language). */
const tag = (kind: string): string => (kind === "new" ? t("new") : kind === "U" ? t("conflict") : kind);

/** A hunk's line range label, with "staged" in front once staged. */
const hunkLines = (start: number, lines: number, staged: boolean) => {
  const v = { a: String(start), b: String(start + Math.max(1, lines) - 1) };
  return staged ? t("staged · lines {a}–{b}", v) : t("lines {a}–{b}", v);
};


/** The hunks of one file, staged and not, with stage, unstage and discard per hunk. */
function Hunks(props: { app: AppState; folder: string; f: FileStatus; version: number }): JSX.Element {
  const api = shipApi();
  const [diffs, { refetch }] = createResource(
    () => ({ folder: props.folder, path: props.f.path, v: props.version, x: props.f.x, y: props.f.y }),
    async (k) => {
      const [work, index] = await Promise.all([api.fileDiff(k.folder, k.path, false), api.fileDiff(k.folder, k.path, true)]);
      return { work: parseDiff(work)[0] as FileDiff | undefined, index: parseDiff(index)[0] as FileDiff | undefined };
    },
  );
  const act = async (fd: FileDiff, i: number, cached: boolean, reverse: boolean, label: "stage" | "unstage" | "discard") => {
    try {
      await api.apply(props.folder, hunkPatch(fd, [i]), cached, reverse);
      await props.app.ws.refreshStatus();
      void refetch();
    } catch (e) {
      const error = errText(e);
      toast(
        label === "stage"
          ? t("Could not stage the hunk: {error}", { error })
          : label === "unstage"
            ? t("Could not unstage the hunk: {error}", { error })
            : t("Could not discard the hunk: {error}", { error }),
      );
    }
  };
  const block = (fd: FileDiff | undefined, staged: boolean) => (
    <For each={fd?.hunks ?? []}>
      {(h, i) => (
        <div class="hk" classList={{ staged }}>
          <div class="hh">
            <span class="hr">{hunkLines(h.newStart, h.newLines, staged)}</span>
            <span class="sp" />
            <Show
              when={staged}
              fallback={
                <>
                  <button class="lnkb" onClick={() => void act(fd!, i(), true, false, "stage")}>
                    {t("stage")}
                  </button>
                  <button
                    class="lnkb del"
                    onClick={async () => {
                      if (
                        await confirmAction(
                          t("Discard this hunk?"),
                          t("Lines {a}–{b} of {path} go back to how they were. This cannot be undone.", { a: String(h.newStart), b: String(h.newStart + Math.max(1, h.newLines) - 1), path: props.f.path }),
                          t("discard"),
                          true,
                        )
                      )
                        await act(fd!, i(), false, true, "discard");
                    }}
                  >
                    {t("discard")}
                  </button>
                </>
              }
            >
              <button class="lnkb" onClick={() => void act(fd!, i(), true, true, "unstage")}>
                {t("unstage")}
              </button>
            </Show>
          </div>
          <pre class="hl">
            <For each={h.lines.slice(0, 14)}>{(l) => <div class={l[0] === "+" ? "a" : l[0] === "-" ? "d" : "c"}>{l.replace(/\r$/, "") || " "}</div>}</For>
            <Show when={h.lines.length > 14}>
              <div class="more">{t("… {n} more lines", { n: h.lines.length - 14 })}</div>
            </Show>
          </pre>
        </div>
      )}
    </For>
  );
  return (
    <div class="hunks">
      <Show when={props.f.kind === "new" && props.f.x === "?"}>
        <div class="hnote">{t("A new file: stage it as a whole with the checkbox.")}</div>
      </Show>
      <Show when={!diffs.loading || diffs()} fallback={<div class="hnote">{t("reading…")}</div>}>
        {block(diffs()?.index, true)}
        {block(diffs()?.work, false)}
      </Show>
    </div>
  );
}

function CheckRow(props: { app: AppState; c: Check }): JSX.Element {
  // props.c is read through getters, so status updates show in the same row.
  const ship = props.app.ship;
  const [open, setOpen] = createSignal(false);
  const st = () => checkState(props.c);
  return (
    <div class="ck" classList={{ open: open() }}>
      <button class="ckh" aria-expanded={open()} onClick={() => {
        setOpen(!open());
        if (!open()) return;
        void ship.logOf(props.c);
      }}>
        <span class={`sdot ${st() === "pass" ? "ok" : st() === "fail" ? "no" : st() === "pending" ? "mid" : "off"}`} aria-hidden="true" />
        <span class="ckn">{props.c.name}</span>
        <span class="ckd">{st() === "pending" ? (props.c.status === "queued" ? t("queued") : t("running · {time}", { time: duration(props.c) })) : props.c.summary || props.c.conclusion}</span>
        <span class="ckt">{st() !== "pending" ? duration(props.c) : ""}</span>
      </button>
      <Show when={open()}>
        <pre class="cklog">{ship.logs()[props.c.id] ?? t("reading the log…")}</pre>
      </Show>
      <Show when={st() === "fail"}>
        <div class="ckact">
          <button class="btn" onClick={() => void ship.sendCheck(props.c)}>
            {t("send to agent")}
          </button>
        </div>
      </Show>
    </div>
  );
}

/** "pull request #12", with " · merged" or " · draft". */
function prHead(p: { number: number; merged: boolean; draft: boolean }): string {
  const n = String(p.number);
  return p.merged ? t("pull request #{n} · merged", { n }) : p.draft ? t("pull request #{n} · draft", { n }) : t("pull request #{n}", { n });
}

/** The merge button for the chosen method ("squash and merge"). */
function mergeLabel(method: string): string {
  if (method === "squash") return t("squash and merge");
  if (method === "rebase") return t("rebase and merge");
  if (method === "merge") return t("merge and merge");
  return t("{method} and merge", { method });
}

function PrCard(props: { app: AppState }): JSX.Element {
  const app = props.app;
  const ship = app.ship;
  const [armed, setArmed] = createSignal(false);
  let armTimer: ReturnType<typeof setTimeout> | undefined;
  onMount(() => ship.setPanelOpen(true));
  onCleanup(() => {
    ship.setPanelOpen(false);
    clearTimeout(armTimer);
  });
  const notPassing = () => ship.checks().filter((c) => ["fail", "pending"].includes(checkState(c))).length;
  const base = () => app.sessions.currentMeta()?.base ?? "main";
  const doMerge = async () => {
    const r = await ship.merge(armed());
    if (r === "confirm") {
      setArmed(true);
      clearTimeout(armTimer);
      armTimer = setTimeout(() => setArmed(false), 6000);
      return;
    }
    setArmed(false);
  };
  return (
    <div class="prc">
      <Show
        when={ship.login()}
        fallback={
          <>
            <div class="ch2">
              <span>{t("pull request")}</span>
            </div>
            <div class="hnote">{t("Connect GitHub to open a pull request and see its checks.")}</div>
            <button class="btn" onClick={() => app.actions.openSettings("git")}>
              {t("connect in settings")}
            </button>
          </>
        }
      >
        <Show
          when={ship.pr()}
          fallback={
            <Show
              when={ship.prDraft()}
              fallback={
                <>
                  <div class="ch2">
                    <span>{t("pull request")}</span>
<span class="hb" data-tip={`${ship.branch()?.branch} → ${base()}`}>
                      <span class="br">{ship.branch()?.branch}</span> → {base()}
                    </span>
                  </div>
                  <Show when={!ship.remote()?.owner}>
                    <div class="hnote">{t("The {remote} remote is not a GitHub repository NovaCode can read.", { remote: app.settings().git.remote })}</div>
                  </Show>
                  <button
                    class="btn pri"
                    disabled={!ship.branch()?.upstream || (ship.branch()?.ahead ?? 0) > 0 || !ship.remote()?.owner || ship.busy() === "draft"}
                    data-tip={!ship.branch()?.upstream || (ship.branch()?.ahead ?? 0) > 0 ? t("push first") : ""}
                    onClick={() => void ship.startPr()}
                  >
                    {ship.busy() === "draft" ? t("writing…") : !ship.branch()?.upstream || (ship.branch()?.ahead ?? 0) > 0 ? t("push first, then create pull request") : t("create pull request")}
                  </button>
                </>
              }
            >
              {(d) => (
                <div class="prf">
                  <div class="ch2">
                    <span>{t("new pull request")}</span>
<span class="hb" data-tip={`${ship.branch()?.branch} → ${base()}`}>
                      <span class="br">{ship.branch()?.branch}</span> → {base()}
                    </span>
                  </div>
                  <label class="sr" for="prtitle">
                    {t("Title")}
                  </label>
                  <input id="prtitle" class="sin" value={d().title} onInput={(e) => ship.setPrDraft({ ...d(), title: e.currentTarget.value })} />
                  <label class="sr" for="prbody">
                    {t("Description")}
                  </label>
                  <textarea id="prbody" rows="8" value={d().body} onInput={(e) => ship.setPrDraft({ ...d(), body: e.currentTarget.value })} />
                  <label class="chk">
                    <input type="checkbox" checked={d().draft} onChange={(e) => ship.setPrDraft({ ...d(), draft: e.currentTarget.checked })} /> {t("open as a draft")}
                  </label>
                  <div class="ca">
                    <button class="btn" onClick={() => ship.setPrDraft(null)}>
                      {t("cancel")}
                    </button>
                    <span class="sp" />
                    <button class="btn pri" disabled={!d().title.trim() || ship.busy() === "pr"} onClick={() => void ship.createPr()}>
                      {ship.busy() === "pr" ? t("opening…") : t("open pull request")}
                    </button>
                  </div>
                </div>
              )}
            </Show>
          }
        >
          {(p) => (
            <>
              <div class="ch2">
                <span class="one" data-tip={prHead(p())}>
                  {prHead(p())}
                </span>
<span class="hb" data-tip={`${p().headRef} → ${p().baseRef}`}>
                  <span class="br">{p().headRef}</span> → {p().baseRef}
                </span>
              </div>
              <div class="prt" data-tip={p().url}>
                {p().title}
              </div>
              <Show when={app.sessions.currentMeta()?.pr}>{(sp) => <div class="prs">{prLine(sp())}</div>}</Show>
              <Show when={ship.checks().length} fallback={<Show when={!p().merged}><div class="hnote">{t("No checks reported yet.")}</div></Show>}>
                <div class="cks">
                  {/* Keyed by id, so a poll keeps an open log open. */}
                  <For each={ship.checks().map((c) => c.id)}>{(id) => <Show when={ship.checks().find((c) => c.id === id)}>{(c) => <CheckRow app={app} c={c()} />}</Show>}</For>
                </div>
              </Show>
              <Show when={ship.comments().length}>
                <div class="cms">
                  <For each={ship.comments()}>
                    {(c) => (
                      <div class="cm">
                        <div class="cmh">
                          <b>@{c.author}</b> {t("on {path}", { path: `${c.path}${c.line ? `:${c.line}` : ""}` })}
                        </div>
                        <div class="cmb">{c.body}</div>
                        <Show when={!p().merged}>
                          <button class="btn" onClick={() => void ship.sendComment(c)}>
                            {t("send to agent")}
                          </button>
                        </Show>
                      </div>
                    )}
                  </For>
                </div>
              </Show>
              <Show when={!p().merged && p().mergeableState === "dirty"}>
                <div class="warnb">{t("This branch conflicts with {base}. Ask the agent to merge {base} into it and resolve the conflicts, then push.", { base: p().baseRef })}</div>
              </Show>
              <Show when={!p().merged && p().state === "open"}>
                <Show when={armed()}>
                  <div class="warnb" role="alert">
                    {t("{status}. Merging now lands the change anyway.", { status: notPassingText(ship.checks()) })}
                  </div>
                </Show>
                <div class="ca">
                  <button class="btn" onClick={() => void ship.refreshPr()}>
                    {t("refresh")}
                  </button>
                  <span class="sp" />
                  <button class="btn" classList={{ pri: !armed() && !notPassing(), warn: armed() }} disabled={ship.busy() === "merge"} onClick={() => void doMerge()}>
                    {ship.busy() === "merge" ? t("merging…") : armed() ? t("{status} · merge anyway", { status: notPassingText(ship.checks()) }) : mergeLabel(app.settings().git.mergeMethod)}
                  </button>
                </div>
              </Show>
              <Show when={p().merged}>
                <div class="hnote">{t("Merged into {base}. The session is finished.", { base: p().baseRef })}</div>
              </Show>
            </>
          )}
        </Show>
      </Show>
    </div>
  );
}

function WalkCard(props: { app: AppState }): JSX.Element {
  const ship = props.app.ship;
  return (
    <Show when={ship.walk()}>
      {(w) => {
        const st = () => w().steps[w().i];
        return (
          <div
            class="walk"
            tabindex="-1"
            ref={(e) => queueMicrotask(() => e.focus())}
            role="region"
            aria-label={t("walkthrough")}
            onKeyDown={(e) => {
              if (e.key === "ArrowRight" || e.key === "j") {
                e.preventDefault();
                void ship.next();
              } else if (e.key === "ArrowLeft" || e.key === "k") {
                e.preventDefault();
                void ship.prev();
              } else if (e.key === "Escape") ship.closeWalk();
            }}
          >
            <div class="wh">
              <span>{t("step {i} of {n} · {file} {start}–{end}", { i: w().i + 1, n: w().steps.length, file: basename(st().file), start: String(st().start), end: String(st().end) })}</span>
              <span class="wbar">{w().steps.map((_, j) => (j <= w().i ? "●" : "○")).join("")}</span>
            </div>
            <div class="wt">{st().reason}</div>
            <div class="wa">
              <button class="btn" disabled={w().i === 0} onClick={() => void ship.prev()}>
                {t("back")}
              </button>
              <button class="btn pri" onClick={() => void ship.next()}>
                {w().i === w().steps.length - 1 ? t("done") : t("next")}
              </button>
              <button class="btn" onClick={() => ship.closeWalk()}>
                {t("close")}
              </button>
              <span class="wk">{t("← → or {keys}", { keys: isMac() ? "⌥ [ ]" : "alt [ ]" })}</span>
            </div>
          </div>
        );
      }}
    </Show>
  );
}

export function Changes(props: { app: AppState }): JSX.Element {
  const app = props.app;
  const ws = app.ws;
  const ship = app.ship;
  const files = createMemo(() => ws.status()?.files ?? []);
  const uncommitted = createMemo(() => files().reduce((a, f) => ({ added: a.added + f.added, deleted: a.deleted + f.deleted }), { added: 0, deleted: 0 }));
  // The whole branch against its base for a worktree session; the uncommitted part apart.
  const totals = createMemo(() => {
    const m = app.sessions.currentMeta();
    if (m?.worktree && (m.changes.added || m.changes.removed || !files().length)) return { added: m.changes.added, deleted: m.changes.removed };
    return uncommitted();
  });
  const uncommittedLines = () => uncommitted().added + uncommitted().deleted;
  // Counts follow git status (saves, commits, discards).
  createEffect(on(() => ws.status(), () => {
    const id = app.sessions.currentId();
    if (id) void app.sessions.refreshChanges(id);
  }, { defer: true }));
  const stagedCount = createMemo(() => files().filter((f) => f.staged !== "none").length);
  const folder = () => app.sessions.currentMeta()?.folder ?? ws.project()?.root ?? "";
  const [open, setOpen] = createSignal<Record<string, boolean>>({});
  const [version, setVersion] = createSignal(0);
  const [idName, setIdName] = createSignal("");
  const [idEmail, setIdEmail] = createSignal("");
  createEffect(on(() => ws.status(), () => setVersion((v) => v + 1), { defer: true }));
  onMount(() => void ship.refresh());
  const activeDiff = () => {
    const tab = ws.tabs().active;
    return tab?.startsWith("diff:") ? tab.slice(5) : null;
  };

  const toggle = (f: FileStatus) => void ws.setStaged([f.path], f.staged !== "all");
  const toggleAll = () => {
    const all = files().length > 0 && files().every((f) => f.staged === "all");
    void ws.setStaged(
      files().map((f) => f.path),
      !all,
    );
  };
  const discard = async (f: FileStatus) => {
    const body =
      f.kind === "new"
        ? t("{path} is a new file. Discarding deletes it. This cannot be undone.", { path: f.path })
        : t("{path} goes back to the last commit, staged and unstaged changes both. This cannot be undone.", { path: f.path });
    if (!(await confirmAction(t("Discard changes to {name}?", { name: basename(f.path) }), body, t("discard"), true))) return;
    try {
      await shipApi().discard(folder(), [f.path]);
      await ws.refreshStatus();
      toast(t("Discarded {name}", { name: basename(f.path) }));
    } catch (e) {
      toast(t("Could not discard: {error}", { error: errText(e) }));
    }
  };

  const onListKey = (e: KeyboardEvent) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const rows = [...(e.currentTarget as HTMLElement).querySelectorAll<HTMLElement>(".frow .fp")];
    const i = rows.indexOf(document.activeElement as HTMLElement);
    const next = rows[Math.max(0, Math.min(rows.length - 1, i + (e.key === "ArrowDown" ? 1 : -1)))];
    if (next) {
      e.preventDefault();
      next.focus();
    }
  };

  const showPr = () => !!ship.pr() || !!ship.branch()?.upstream || (ship.branch()?.sinceBase ?? 0) > 0;

  return (
    <Show
      when={ws.project()}
      fallback={
        <div class="empty sm">
          <b>{t("No folder open")}</b>
          {t("Open a project to see its git changes here.")}
        </div>
      }
    >
      <Show
        when={ws.status()?.repo !== false}
        fallback={
          <div class="empty sm">
            <b>{t("Not a git repository")}</b>
            {t("{name} has no git history, so there is nothing to compare against.", { name: ws.project()!.name })}
          </div>
        }
      >
        <div class="chscroll">
          <div class="readout">
            <div>
              <div class="big a" ref={(el) => countUp(el, "+", () => totals().added)}>
                +0
              </div>
              <div class="lab">{t("lines added")}</div>
            </div>
            <div>
              <div class="big d" ref={(el) => countUp(el, "−", () => totals().deleted)}>
                −0
              </div>
              <div class="lab">{t("removed")}</div>
            </div>
            <Show when={app.sessions.currentMeta()?.worktree}>
              <div class="uncl" data-tip={t("lines changed since the last commit")}>
                <div class="lab">{uncommittedLines() ? t("{n} uncommitted", { n: uncommittedLines() }) : t("all committed")}</div>
              </div>
            </Show>
            <span class="sp" />
            <div class="walkb">
              <button class="btn" disabled={ship.busy() === "walk"} onClick={() => void ship.startWalk()}>
                {ship.busy() === "walk" ? t("reading…") : t("walk me through")}
              </button>
            </div>
          </div>
          <WalkCard app={app} />
          <Show
            when={files().length}
            fallback={
              <div class="empty sm">
                <b>{t("No uncommitted changes")}</b>
                {t("The work tree matches {branch}.", { branch: ws.branch() ?? "HEAD" })}{" "}
                {(ship.branch()?.sinceBase ?? 0) > 0
                  ? tn(ship.branch()!.sinceBase, "{n} commit on this branch.", "{n} commits on this branch.")
                  : t("Edits you save show up here, file by file.")}
              </div>
            }
          >
            <div class="vhead vbar">
              <span class="vt">{t("{changed} changed · {staged} staged", { changed: files().length, staged: stagedCount() })}</span>
              <span class="sp" />
              <button class="lnkb" onClick={toggleAll}>
                {files().every((f) => f.staged === "all") ? t("unstage all") : t("stage all")}
              </button>
            </div>
            <div class="flist" onKeyDown={onListKey}>
              <For each={files().map((x) => x.path)}>
                {(path) => {
                  // Rows are keyed by path, so a status refresh keeps focus on the row.
                  const f = () => ws.statusOf(path) ?? files()[0];
                  const isOpen = () => !!open()[path];
                  return (
                    <>
                      <div class="frow frow2" classList={{ on: activeDiff() === f().path }}>
                        <input
                          type="checkbox"
                          checked={f().staged === "all"}
                          ref={(el) => createEffect(() => (el.indeterminate = f().staged === "partial"))}
                          aria-label={f().staged === "all" ? t("unstage {path}", { path: f().path }) : t("stage {path}", { path: f().path })}
                          data-tip={f().staged === "partial" ? t("partly staged: click to stage all of it") : f().staged === "all" ? t("staged: click to unstage") : t("click to stage")}
                          onClick={(e) => {
                            e.preventDefault();
                            toggle(f());
                          }}
                        />
                        <button class="car" aria-expanded={isOpen()} aria-label={isOpen() ? t("hide hunks of {path}", { path: f().path }) : t("show hunks of {path}", { path: f().path })} onClick={() => setOpen({ ...open(), [path]: !isOpen() })}>
                          {isOpen() ? "▾" : "▸"}
                        </button>
                        <button class="fp" data-tip={f().path} onClick={() => ws.openDiff(f().path)}>
                          <Show when={dirname(f().path)}>
                            <span class="fd">{dirname(f().path)}/</span>
                          </Show>
                          {basename(f().path)}
                        </button>
                        <span class="tag" classList={{ del: f().kind === "D" }}>
                          {tag(f().kind)}
                        </span>
                        <span class="c">
                          <Show when={!f().binary} fallback={<span class="bin">{t("bin")}</span>}>
                            <span class="a">+{f().added}</span> <span class="d">−{f().deleted}</span>
                          </Show>
                        </span>
                        <button class="ib xd" aria-label={t("discard changes to {path}", { path: f().path })} data-tip={t("discard changes")} onClick={() => void discard(f())}>
                          ×
                        </button>
                      </div>
                      <Show when={isOpen()}>
                        <Hunks app={app} folder={folder()} f={f()} version={version()} />
                      </Show>
                    </>
                  );
                }}
              </For>
            </div>
          </Show>
          <Show when={showPr()}>
            <PrCard app={app} />
          </Show>
        </div>
        <div class="commit">
          <div class="ch2 ch3">
            <span class="one">{t("source control")}</span>
            <span class="br" data-tip={ship.branch()?.branch ?? ws.branch() ?? ""}>{ship.branch()?.branch ?? ws.branch() ?? t("no branch")}</span>
            <span class="ah" data-tip={tn(ship.branch()?.ahead ?? 0, "{n} commit not pushed yet", "{n} commits not pushed yet")}>{t("{n} to push", { n: ship.branch()?.ahead ?? 0 })}</span>
          </div>
          <Show when={ship.identityMissing()}>
            <div class="idf">
              <div class="hnote">{t("This repository has no commit identity yet. It is saved in this repository's own config, not your global one.")}</div>
              <input class="sin" placeholder={t("name")} aria-label={t("commit name")} value={idName()} onInput={(e) => setIdName(e.currentTarget.value)} />
              <input class="sin" placeholder={t("email")} aria-label={t("commit email")} value={idEmail()} onInput={(e) => setIdEmail(e.currentTarget.value)} />
              <button class="btn pri" disabled={!idName().trim() || !idEmail().trim()} onClick={() => void ship.saveIdentity(idName(), idEmail())}>
                {t("save identity")}
              </button>
            </div>
          </Show>
          <label class="sr" for="cmsg">
            {t("Commit message")}
          </label>
          <textarea id="cmsg" rows="2" placeholder={t("Commit message")} value={ship.message()} onInput={(e) => ship.setMessage(e.currentTarget.value)} />
          <Show when={ship.error()}>
            <div class="ce2" role="alert">
              {errText(ship.error())}
            </div>
          </Show>
          <div class="ca">
            <button class="btn" disabled={!stagedCount() || ship.busy() === "message"} onClick={() => void ship.generateMessage()}>
              {ship.busy() === "message" ? t("writing…") : t("generate message")}
            </button>
            <span class="sp" />
            <button class="btn" disabled={!ship.branch()?.branch || ship.busy() === "push" || (ship.branch()?.ahead ?? 0) === 0} onClick={() => void ship.push()}>
              {ship.busy() === "push" ? t("pushing…") : t("push")}
            </button>
            <button
              class="btn pri"
              disabled={!stagedCount() || !ship.message().trim() || ship.busy() === "commit"}
              data-tip={!stagedCount() ? t("Nothing is staged: tick a file or stage a hunk first") : !ship.message().trim() ? t("Write a commit message, or generate one") : t("Commit the staged changes")}
              onClick={() => void ship.commit()}
            >
              {t("commit staged")}
            </button>
          </div>
          <Show when={ship.pushOut()}>
            <details class="pout">
              <summary>
                <Icon name="chev" size={12} />
                {t("push output")}
              </summary>
              <pre>{ship.pushOut()}</pre>
            </details>
          </Show>
        </div>
      </Show>
    </Show>
  );
}
