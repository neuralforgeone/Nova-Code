// Changes (left sidebar): the big +/− readout, changed files with a stage
// checkbox (real git add / git restore --staged), and the source-control box,
// whose commit and push arrive in M4.

import { For, Show, createEffect, createMemo, on, onCleanup, type JSX } from "solid-js";
import type { FileStatus } from "../lib/ipc";
import { basename, dirname } from "../lib/paths";
import type { AppState } from "../state";

/** Counts up to a new value like the mockup's readout (700 ms ease-out). */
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

const TAG: Record<string, string> = { new: "new", M: "M", D: "D", U: "conflict" };

export function Changes(props: { app: AppState }): JSX.Element {
  const app = props.app;
  const ws = app.ws;
  const files = createMemo(() => ws.status()?.files ?? []);
  const totals = createMemo(() => files().reduce((a, f) => ({ added: a.added + f.added, deleted: a.deleted + f.deleted }), { added: 0, deleted: 0 }));
  const stagedCount = createMemo(() => files().filter((f) => f.staged !== "none").length);
  const activeDiff = () => {
    const t = ws.tabs().active;
    return t?.startsWith("diff:") ? t.slice(5) : null;
  };

  const toggle = (f: FileStatus) => void ws.setStaged([f.path], f.staged !== "all");
  const toggleAll = () => {
    const all = files().length > 0 && files().every((f) => f.staged === "all");
    void ws.setStaged(
      files().map((f) => f.path),
      !all,
    );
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

  return (
    <Show
      when={ws.project()}
      fallback={
        <div class="empty sm">
          <b>No folder open</b>
          Open a project to see its git changes here.
        </div>
      }
    >
      <Show
        when={ws.status()?.repo !== false}
        fallback={
          <div class="empty sm">
            <b>Not a git repository</b>
            {ws.project()!.name} has no git history, so there is nothing to compare against.
          </div>
        }
      >
        <div class="readout">
          <div>
            <div class="big a" ref={(el) => countUp(el, "+", () => totals().added)}>
              +0
            </div>
            <div class="lab">lines added</div>
          </div>
          <div>
            <div class="big d" ref={(el) => countUp(el, "−", () => totals().deleted)}>
              −0
            </div>
            <div class="lab">removed</div>
          </div>
        </div>
        <Show
          when={files().length}
          fallback={
            <div class="empty sm">
              <b>No changes</b>
              The work tree matches {ws.branch() ?? "HEAD"}. Edits you save show up here, file by file.
            </div>
          }
        >
          <div class="vhead vbar">
            <span class="vt">
              {files().length} changed · {stagedCount()} staged
            </span>
            <span class="sp" />
            <button class="lnkb" onClick={toggleAll}>
              {files().every((f) => f.staged === "all") ? "unstage all" : "stage all"}
            </button>
          </div>
          <div class="flist" onKeyDown={onListKey}>
            <For each={files().map((x) => x.path)}>
              {(path) => {
                // Rows are keyed by path, so a status refresh keeps focus on the row.
                const f = () => ws.statusOf(path) ?? files()[0];
                return (
                <div class="frow" classList={{ on: activeDiff() === f().path }}>
                  <input
                    type="checkbox"
                    checked={f().staged === "all"}
                    ref={(el) => createEffect(() => (el.indeterminate = f().staged === "partial"))}
                    aria-label={`${f().staged === "all" ? "unstage" : "stage"} ${f().path}`}
                    title={f().staged === "partial" ? "partly staged: click to stage all of it" : f().staged === "all" ? "staged: click to unstage" : "click to stage"}
                    onClick={(e) => {
                      e.preventDefault();
                      toggle(f());
                    }}
                  />
                  <button class="fp" title={f().path} onClick={() => ws.openDiff(f().path)}>
                    <Show when={dirname(f().path)}>
                      <span class="fd">{dirname(f().path)}/</span>
                    </Show>
                    {basename(f().path)}
                  </button>
                  <span class="tag" classList={{ del: f().kind === "D" }}>
                    {TAG[f().kind]}
                  </span>
                  <span class="c">
                    <Show when={!f().binary} fallback={<span class="bin">bin</span>}>
                      <span class="a">+{f().added}</span> <span class="d">−{f().deleted}</span>
                    </Show>
                  </span>
                </div>
                );
              }}
            </For>
          </div>
        </Show>
        <div class="commit">
          <div class="ch2">
            <span>source control</span>
            <span>{ws.branch() ?? "no branch"}</span>
          </div>
          <label class="sr" for="cmsg">
            Commit message
          </label>
          <textarea id="cmsg" rows="2" disabled placeholder="Commit message · arrives in M4" />
          <div class="ca">
            <span class="ms">commit, push and PR arrive in M4</span>
            <span class="sp" />
            <button class="btn" disabled title="arrives in M4">
              push
            </button>
            <button class="btn pri" disabled title="arrives in M4">
              commit staged
            </button>
          </div>
        </div>
      </Show>
    </Show>
  );
}
