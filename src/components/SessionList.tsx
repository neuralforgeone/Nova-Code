// The Sessions view: the open project's sessions with status dots (DESIGN.md
// "Status language"), search and a row menu. The menu floats at window level, so
// the sidebar never clips it.

import { For, Show, createEffect, createMemo, createSignal, on, onCleanup, onMount, untrack, type JSX } from "solid-js";
import { Portal } from "solid-js/web";
import { changesText, runState, titleText } from "../lib/sessions";
import type { RunView } from "../lib/multirun";
import type { SessionMeta } from "../lib/sessions";
import type { AppState } from "../state";
import { t } from "../lib/i18n";
import { layer } from "../lib/layers";
import { placeMenu, type MenuAnchor } from "../lib/menupos";

type Group = "pinned" | "today" | "earlier" | "archived";
/** English group names (i18n keys), shown with t(). */
const GROUP_NAME: Record<Group, string> = { pinned: "pinned", today: "today", earlier: "earlier", archived: "archived" };
const GROUP_ORDER: Record<Group, number> = { pinned: 0, today: 1, earlier: 1, archived: 2 };

/** Where the row menu opens: under a point (right-click) or under the ⋯ button, right-aligned. */
type MenuAt = MenuAnchor & { id: string };

export function SessionList(props: { app: AppState }): JSX.Element {
  const app = props.app;
  const s = app.sessions;
  const [q, setQ] = createSignal("");
  const [showArch, setShowArch] = createSignal(false);
  const [renaming, setRenaming] = createSignal<string | null>(null);
  const [menuFor, setMenuFor] = createSignal<MenuAt | null>(null);
  /** The row menu shows its items, or the tag editor in their place. */
  const [menuMode, setMenuMode] = createSignal<"items" | "tag">("items");
  const [tagText, setTagText] = createSignal("");

  // A multi-run's runs show in its compare view, not as sessions of their own; the empty draft
  // behind the composer is not a session yet.
  const mine = createMemo(() => s.list().filter((m) => m.project === app.projectRoot() && !m.runOf && !s.blank(m)));
  const dayStart = () => {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  };
  const groupOf = (m: SessionMeta): Group => (m.archived ? "archived" : m.pinned ? "pinned" : m.updatedAt >= dayStart() ? "today" : "earlier");
  const shown = createMemo(() => {
    const f = q().trim().toLowerCase().replace(/^#/, "");
    return mine()
      .filter((m) => !f || `${titleText(m.title)} ${m.branch ?? ""} ${m.envName} ${(m.tags ?? []).map((x) => `${x} #${x}`).join(" ")}`.toLowerCase().includes(f))
      .filter((m) => showArch() || !m.archived)
      .sort((a, b) => GROUP_ORDER[groupOf(a)] - GROUP_ORDER[groupOf(b)] || b.updatedAt - a.updatedAt);
  });
  // /rename with no name: the current session's row turns into the name field.
  createEffect(
    on(s.renameReq, (id) => {
      if (!id) return;
      setRenaming(id);
      s.askRename(null);
    }),
  );
  const archivedCount = () => mine().filter((m) => m.archived).length;

  const close = (e: MouseEvent) => {
    if (!(e.target as HTMLElement).closest?.(".rowpop")) setMenuFor(null);
  };
  // The row menu floats over everything, so anything that changes the view closes it:
  // Esc, the window losing focus or resizing, scrolling the list, and the view itself
  // changing (settings, palette, dashboard, find, another sidebar tab or session).
  const shut = () => setMenuFor(null);
  const onKeyClose = (e: KeyboardEvent) => {
    if (e.key === "Escape" && menuFor()) shut();
  };
  const onScrollClose = (e: Event) => {
    if (menuFor() && !(e.target as HTMLElement)?.closest?.(".rowpop")) shut();
  };
  onMount(() => {
    document.addEventListener("mousedown", close, true);
    document.addEventListener("keydown", onKeyClose, true);
    document.addEventListener("scroll", onScrollClose, true);
    window.addEventListener("blur", shut);
    window.addEventListener("resize", shut);
  });
  onCleanup(() => {
    document.removeEventListener("mousedown", close, true);
    document.removeEventListener("keydown", onKeyClose, true);
    document.removeEventListener("scroll", onScrollClose, true);
    window.removeEventListener("blur", shut);
    window.removeEventListener("resize", shut);
  });
  createEffect(on(() => [app.settingsOpen(), app.paletteOpen(), app.dashOpen(), app.findOpen(), app.chatFocus(), app.settings().sidebarView, s.currentId(), app.projectRoot()], shut, { defer: true }));

  /** Right-click opens at the pointer; the ⋯ button opens under itself, right-aligned. */
  const openMenu = (m: SessionMeta, el: HTMLElement, e?: MouseEvent) => {
    setMenuMode("items");
    if (e && e.clientX) {
      setMenuFor({ id: m.id, x: e.clientX, right: false, below: e.clientY + 2, above: e.clientY - 2 });
      return;
    }
    const r = el.getBoundingClientRect();
    setMenuFor({ id: m.id, x: r.right, right: true, below: r.bottom + 4, above: r.top - 4 });
  };
  let popEl: HTMLDivElement | undefined;
  const place = () => {
    const at = menuFor();
    if (!popEl || !at) return;
    // CSS pixels in here are zoomed (compact density zooms the body); offset sizes
    // ignore the opening animation's scale, rects would not.
    const zoom = (popEl as HTMLElement & { currentCSSZoom?: number }).currentCSSZoom ?? (parseFloat(getComputedStyle(document.body).zoom) || 1);
    const p = placeMenu({ w: popEl.offsetWidth * zoom, h: popEl.offsetHeight * zoom }, at, { w: innerWidth, h: innerHeight }, zoom);
    popEl.style.left = `${p.left}px`;
    popEl.style.top = `${p.top}px`;
    popEl.style.visibility = "visible";
  };
  // Measured after it renders, and again when the tag editor changes its size.
  createEffect(on([menuFor, menuMode], () => requestAnimationFrame(place)));
  const closeMenu = () => {
    setMenuFor(null);
    setMenuMode("items");
  };
  const saveTag = (id: string) => {
    const v = tagText();
    if (!v.trim()) return;
    if (s.addTag(id, v)) setTagText("");
  };

  return (
    <div class="slist">
      <div class="ssearch">
        <input class="sin" placeholder={t("Search sessions")} aria-label={t("search sessions")} value={q()} onInput={(e) => setQ(e.currentTarget.value)} />
      </div>
      <Show when={app.projectRoot()} fallback={<div class="empty sm">{t("Open a folder to start sessions.")}</div>}>
        <Show when={shown().length} fallback={<div class="empty sm">{q() ? t("No session matches.") : t("No sessions in this project yet. Describe a task in the message box to start one.")}</div>}>
          {/* By id: a name being typed in a row must outlive a change of the session. */}
          <For each={shown().map((m) => m.id)}>
            {(id, i) => {
              const m = createMemo<SessionMeta>((was) => s.meta(id) ?? was!);
              // A name that was not touched stays as it is: the session may have got a new one meanwhile.
              const commitName = (el: HTMLInputElement) => {
                if (renaming() === id && el.value !== el.dataset.was) s.rename(id, el.value);
                setRenaming(null);
              };
              const state = () => s.state(m());
              const on = () => s.currentId() === m().id;
              const first = () => i() === 0 || groupOf(shown()[i() - 1]) !== groupOf(m());
              return (
                <>
                  <Show when={first()}>
                    <div class="grp">{t(GROUP_NAME[groupOf(m())])}</div>
                  </Show>
                  <div
                    class="srow"
                    classList={{ on: on(), working: state() === "working" }}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      openMenu(m(), e.currentTarget, e);
                    }}
                  >
                    <button
                      class="sopen"
                      aria-current={on()}
                      aria-label={`${titleText(m().title)}, ${t(state())}, ${s.metaLine(m())}`}
                      onClick={() => void s.open(m().id)}
                      onKeyDown={(e) => {
                        if (e.key === "F2") setRenaming(m().id);
                        if (e.key === "Delete") void s.remove(m().id);
                      }}
                    />
                    <span class={`st ${state()}`} aria-hidden="true" data-tip={t(state())} />
                    <span class="sinfo">
                      <Show
                        when={renaming() === m().id}
                        fallback={
                          <span class="strow">
                            <span class="stitle" data-tip={titleText(m().title)}>
                              {titleText(m().title)}
                            </span>
                            <Show when={m().changes.added || m().changes.removed}>
                              <span class="sdelta" data-tip={changesText(m().changes).uncommitted ? t("{n} lines not committed yet", { n: changesText(m().changes).uncommitted }) : t("all committed")}>
                                <span class="da">+{m().changes.added}</span> <span class="dr">−{m().changes.removed}</span>
                              </span>
                            </Show>
                          </span>
                        }
                      >
                        <input
                          class="sin srename"
                          value={untrack(() => m().title)}
                          data-was={untrack(() => m().title)}
                          aria-label={t("session name")}
                          ref={(el) => queueMicrotask(() => (el.focus(), el.select()))}
                          onClick={(e) => e.stopPropagation()}
                          onKeyDown={(e) => {
                            e.stopPropagation();
                            if (e.key === "Enter") commitName(e.currentTarget);
                            if (e.key === "Escape") setRenaming(null);
                          }}
                          onBlur={(e) => commitName(e.currentTarget)}
                        />
                      </Show>
                      <span class="smeta" data-tip={s.metaTip(m())}>
                        {/* Tags first: the line ends in an ellipsis, and a tag is what the user picked to see. */}
                        <For each={m().tags ?? []}>{(tg) => <span class="tag2 stag">#{tg}</span>}</For>
                        <Show when={state() === "waiting"}>
                          <span class="need">{t("needs you")}</span> ·{" "}
                        </Show>
                        <Show when={state() === "working"}>
                          <span class="need">{t("working")}</span> ·{" "}
                        </Show>
                        <Show when={state() === "failed"}>
                          <span class="fail">{t("failed")}</span> ·{" "}
                        </Show>
                        {s.metaLine(m())}
                        <Show when={changesText(m().changes).uncommitted}>
                          <span class="unc"> · {t("{n} uncommitted", { n: changesText(m().changes).uncommitted })}</span>
                        </Show>
                        <Show when={m().tag === "scheduled"}>
                          <span class="tag2">{t("scheduled")}</span>
                        </Show>
                        <Show when={m().multi && !m().multi!.picked}>
                          <span class="tag2">{t("{n} runs", { n: m().multi!.runs.length })}</span>
                        </Show>
                        <Show when={m().branch}>
                          <span class="sbr"> · {m().branch}</span>
                        </Show>
                      </span>
                    </span>
                    <button
                      class="rdots"
                      aria-label={t("actions for {title}", { title: titleText(m().title) })}
                      onClick={(e) => {
                        e.stopPropagation();
                        openMenu(m(), e.currentTarget);
                      }}
                    >
                      ⋯
                    </button>
                  </div>
                  <Show when={m().multi && !m().multi!.picked}>
                    <div class="sruns" role="group" aria-label={t("runs of {title}", { title: titleText(m().title) })}>
                      <For each={app.multi.runs(m().id).map((r) => r.meta.id)}>
                        {(run) => {
                          const r = createMemo<RunView>((was) => app.multi.runs(m().id).find((x) => x.meta.id === run) ?? was!);
                          return (
                              <button class="srun" aria-current={s.currentId() === r().meta.id} data-tip={`${r().label} · ${r().model}`} onClick={() => void s.open(r().meta.id)}>
                                <span class="g" aria-hidden="true">└</span>
                                <b>{r().label}</b>
                                <span class="srm">{r().model}</span>
                                <span class="srs" classList={{ need: r().running }}>{runState(r().meta, r().chat)}</span>
                              </button>
                          );
                        }}
                      </For>
                    </div>
                  </Show>
                </>
              );
            }}
          </For>
        </Show>
        <Show when={archivedCount()}>
          <button class="grp archt" onClick={() => setShowArch(!showArch())}>
            {showArch() ? t("hide archived") : t("show archived ({n})", { n: archivedCount() })}
          </button>
        </Show>
      </Show>
      <Show when={menuFor()}>
        {(mf) => {
          const m = () => s.meta(mf().id);
          const id = () => mf().id;
          /** Runs an item and closes the menu first. The item gets the session id: once the menu
           * is closed, `m()` and `id()` are stale (Solid throws on reading them), so items use `s.meta(x)`. */
          const act = (f: (id: string) => unknown) => () => {
            const x = id();
            closeMenu();
            void f(x);
          };
          return (
            <Portal>
              <div class="pop menu rowpop" ref={(el) => ((popEl = el), layer())} style={{ left: "0px", top: "0px", visibility: "hidden" }} role="menu" aria-label={t("session actions")}>
                <Show
                  when={menuMode() === "tag"}
                  fallback={
                    <>
                      <button class="it2" role="menuitem" onClick={act((x) => setRenaming(x))}>
                        {t("Rename")}
                        <span class="k">F2</span>
                      </button>
                      <button class="it2" role="menuitem" onClick={act((x) => s.setPinned(x, !s.meta(x)?.pinned))}>
                        {m()?.pinned ? t("Unpin") : t("Pin to top")}
                      </button>
                      <button class="it2" role="menuitem" onClick={act((x) => s.duplicate(x))}>
                        {t("Duplicate")}
                        <span class="k">{t("same first message")}</span>
                      </button>
                      <button
                        class="it2"
                        role="menuitem"
                        onClick={() => {
                          setTagText("");
                          setMenuMode("tag");
                        }}
                      >
                        {t("Add tag")}
                      </button>
                      <button class="it2" role="menuitem" onClick={act((x) => s.exportMarkdown(x))}>
                        {t("Export as Markdown")}
                        <span class="k">.md</span>
                      </button>
                      <button class="it2" role="menuitem" onClick={act((x) => s.setArchived(x, !s.meta(x)?.archived))}>
                        {m()?.archived ? t("Unarchive") : t("Archive")}
                      </button>
                      <hr />
                      <button class="it2 danger" role="menuitem" onClick={act((x) => s.remove(x))}>
                        {t("Delete…")}
                        <span class="k">{m()?.worktree ? t("removes its worktree") : "del"}</span>
                      </button>
                    </>
                  }
                >
                  <div class="h">{t("tags")}</div>
                  <Show when={m()?.tags?.length}>
                    <div class="stags">
                      <For each={m()?.tags ?? []}>
                        {(tg) => (
                          <button class="chip stagx" aria-label={t("remove the tag {tag}", { tag: tg })} data-tip={t("remove")} onClick={() => s.removeTag(id(), tg)}>
                            #{tg} <span aria-hidden="true">×</span>
                          </button>
                        )}
                      </For>
                    </div>
                  </Show>
                  <div class="row">
                    <input
                      class="sin"
                      placeholder="auth"
                      aria-label={t("new tag")}
                      maxLength={24}
                      value={tagText()}
                      ref={(el) => queueMicrotask(() => el.focus())}
                      onInput={(e) => setTagText(e.currentTarget.value)}
                      onKeyDown={(e) => {
                        e.stopPropagation();
                        if (e.key === "Enter") saveTag(id());
                        if (e.key === "Escape") closeMenu();
                      }}
                    />
                    <button class="btn pri" disabled={!tagText().trim()} onClick={() => saveTag(id())}>
                      {t("add")}
                    </button>
                  </div>
                </Show>
              </div>
            </Portal>
          );
        }}
      </Show>
    </div>
  );
}
