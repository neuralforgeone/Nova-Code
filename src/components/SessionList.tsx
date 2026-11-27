// The Sessions view: the open project's sessions with the status language
// (DESIGN.md "Status language"): a spinning amber ring while working, a
// steady amber dot when it needs you, a red dot when it failed, a hollow
// ring when done, a dash when idle. Search, rename, archive and delete.

import { For, Show, createMemo, createSignal, onCleanup, onMount, type JSX } from "solid-js";
import { changesText } from "../lib/sessions";
import type { SessionMeta } from "../lib/sessions";
import type { AppState } from "../state";

type Group = "today" | "earlier" | "archived";
const GROUP_NAME: Record<Group, string> = { today: "today", earlier: "earlier", archived: "archived" };

export function SessionList(props: { app: AppState }): JSX.Element {
  const app = props.app;
  const s = app.sessions;
  const [q, setQ] = createSignal("");
  const [showArch, setShowArch] = createSignal(false);
  const [renaming, setRenaming] = createSignal<string | null>(null);
  const [menuFor, setMenuFor] = createSignal<{ id: string; x: number; y: number } | null>(null);

  // A multi-run's runs show in its compare view, not as sessions of their own.
  const mine = createMemo(() => s.list().filter((m) => m.project === app.projectRoot() && !m.runOf));
  const shown = createMemo(() => {
    const f = q().trim().toLowerCase();
    return mine()
      .filter((m) => !f || `${m.title} ${m.branch ?? ""} ${m.envName}`.toLowerCase().includes(f))
      .filter((m) => showArch() || !m.archived)
      .sort((a, b) => b.updatedAt - a.updatedAt);
  });
  const dayStart = () => {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  };
  const groupOf = (m: SessionMeta): Group => (m.archived ? "archived" : m.updatedAt >= dayStart() ? "today" : "earlier");
  const archivedCount = () => mine().filter((m) => m.archived).length;

  const close = (e: MouseEvent) => {
    if (!(e.target as HTMLElement).closest?.(".rowpop")) setMenuFor(null);
  };
  onMount(() => document.addEventListener("mousedown", close, true));
  onCleanup(() => document.removeEventListener("mousedown", close, true));

  const openMenu = (m: SessionMeta, el: HTMLElement) => {
    const r = el.getBoundingClientRect();
    setMenuFor({ id: m.id, x: Math.min(innerWidth - 220, r.right - 180), y: r.bottom + 4 });
  };

  return (
    <div class="slist">
      <div class="ssearch">
        <input class="sin" placeholder="Search sessions" aria-label="search sessions" value={q()} onInput={(e) => setQ(e.currentTarget.value)} />
      </div>
      <Show when={app.projectRoot()} fallback={<div class="empty sm">Open a folder to start sessions.</div>}>
        <Show when={shown().length} fallback={<div class="empty sm">{q() ? "No session matches." : "No sessions in this project yet. Start one with New session."}</div>}>
          <For each={shown()}>
            {(m, i) => {
              const state = () => s.state(m);
              const on = () => s.currentId() === m.id;
              const first = () => i() === 0 || groupOf(shown()[i() - 1]) !== groupOf(m);
              return (
                <>
                  <Show when={first()}>
                    <div class="grp">{GROUP_NAME[groupOf(m)]}</div>
                  </Show>
                  <div
                    class="srow"
                    classList={{ on: on(), working: state() === "working" }}
                    role="button"
                    tabIndex={0}
                    aria-current={on()}
                    aria-label={`${m.title}, ${state()}`}
                    onClick={() => void s.open(m.id)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") void s.open(m.id);
                      if (e.key === "F2") setRenaming(m.id);
                      if (e.key === "Delete") void s.remove(m.id);
                    }}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      openMenu(m, e.currentTarget);
                    }}
                  >
                    <span class={`st ${state()}`} aria-hidden="true" title={state()} />
                    <span class="sinfo">
                      <Show
                        when={renaming() === m.id}
                        fallback={
                          <span class="strow">
                            <span class="stitle">{m.title}</span>
                            <Show when={m.changes.added || m.changes.removed}>
                              <span class="sdelta" title={changesText(m.changes).uncommitted ? `${changesText(m.changes).uncommitted} lines not committed yet` : "all committed"}>
                                <span class="da">+{m.changes.added}</span> <span class="dr">−{m.changes.removed}</span>
                              </span>
                            </Show>
                          </span>
                        }
                      >
                        <input
                          class="sin srename"
                          value={m.title}
                          aria-label="session name"
                          ref={(el) => queueMicrotask(() => (el.focus(), el.select()))}
                          onClick={(e) => e.stopPropagation()}
                          onKeyDown={(e) => {
                            e.stopPropagation();
                            if (e.key === "Enter") {
                              s.rename(m.id, e.currentTarget.value);
                              setRenaming(null);
                            }
                            if (e.key === "Escape") setRenaming(null);
                          }}
                          onBlur={(e) => {
                            s.rename(m.id, e.currentTarget.value);
                            setRenaming(null);
                          }}
                        />
                      </Show>
                      <span class="smeta">
                        <Show when={state() === "waiting"}>
                          <span class="need">needs you</span> ·{" "}
                        </Show>
                        <Show when={state() === "working"}>
                          <span class="need">working</span> ·{" "}
                        </Show>
                        <Show when={state() === "failed"}>
                          <span class="fail">failed</span> ·{" "}
                        </Show>
                        {s.metaLine(m)}
                        <Show when={changesText(m.changes).uncommitted}>
                          <span class="unc"> · {changesText(m.changes).uncommitted} uncommitted</span>
                        </Show>
                        <Show when={m.tag === "scheduled"}>
                          <span class="tag2">scheduled</span>
                        </Show>
                        <Show when={m.multi && !m.multi.picked}>
                          <span class="tag2">{m.multi!.runs.length} runs</span>
                        </Show>
                        <Show when={m.branch}>
                          <span class="sbr"> · {m.branch}</span>
                        </Show>
                      </span>
                    </span>
                    <button
                      class="rdots"
                      aria-label={`actions for ${m.title}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        openMenu(m, e.currentTarget);
                      }}
                    >
                      ⋯
                    </button>
                  </div>
                </>
              );
            }}
          </For>
        </Show>
        <Show when={archivedCount()}>
          <button class="grp archt" onClick={() => setShowArch(!showArch())}>
            {showArch() ? "hide archived" : `show archived (${archivedCount()})`}
          </button>
        </Show>
      </Show>
      <Show when={menuFor()}>
        {(mf) => {
          const m = () => s.meta(mf().id);
          return (
            <div class="pop menu rowpop" style={{ left: `${mf().x}px`, top: `${mf().y}px` }} role="menu" aria-label="session actions">
              <button
                class="it2"
                role="menuitem"
                onClick={() => {
                  setRenaming(mf().id);
                  setMenuFor(null);
                }}
              >
                Rename<span class="k">F2</span>
              </button>
              <button
                class="it2"
                role="menuitem"
                onClick={() => {
                  s.setArchived(mf().id, !m()?.archived);
                  setMenuFor(null);
                }}
              >
                {m()?.archived ? "Unarchive" : "Archive"}
              </button>
              <hr />
              <button
                class="it2 danger"
                role="menuitem"
                onClick={() => {
                  const id = mf().id;
                  setMenuFor(null);
                  void s.remove(id);
                }}
              >
                Delete…<span class="k">{m()?.worktree ? "removes its worktree" : "del"}</span>
              </button>
            </div>
          );
        }}
      </Show>
    </div>
  );
}
