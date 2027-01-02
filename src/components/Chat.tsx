// Right column: the chat header band, the thread, the live status line, the
// environment bar (new sessions) and the composer, for the current session.
// The agent itself runs in the sidecar (src/lib/chat.ts).

import { For, Show, createEffect, createSignal, on, onCleanup, onMount, type JSX, lazy } from "solid-js";
// The compare view loads when a multi-run first shows.
const RunsPanel = lazy(() => import("./Runs").then((m) => ({ default: m.RunsPanel })));
import { isRetired, prLine, unmergedSibling } from "../lib/sessions";
import type { Chat as ChatStore } from "../lib/chat";
import { ENV_TYPES } from "../lib/envcfg";
import type { SessionMeta } from "../lib/sessions";
import type { AppState } from "../state";
import { Grip } from "./Grip";
import { Sky } from "./Sky";
import { Composer } from "./chat/Composer";
import { StatusLine } from "./chat/StatusLine";
import { Thread } from "./chat/Thread";
import { createThreadView } from "./chat/view";
import { FindBar, type FindApi } from "./chat/FindBar";
import { Icon } from "./Icon";
import { fill } from "./chat/Thread";
import { linkHost } from "./chat/links";
import { titleText } from "../lib/sessions";
import { t } from "../lib/i18n";
import { layer } from "../lib/layers";
import { createFinder } from "../lib/findchat";
import { placeAbove } from "../lib/menupos";
import { waitingAt } from "../lib/threadview";
import { displayCombo } from "../lib/keybindings";
import { isMac } from "../lib/os";
import { startLine } from "../lib/startline";

export function Chat(props: { app: AppState }): JSX.Element {
  const app = props.app;
  return (
    <Show
      when={app.chat()}
      keyed
      fallback={
        <div class="chatcol">
          <div class="cgrip">
            <Grip app={app} col="convo" />
          </div>
          <div class="empty">
            <b>{app.projectRoot() ? t("No session") : t("No project open")}</b>
            {app.projectRoot() ? (app.keys.comboFor("session.new") ? t("Start a session with New session ({keys}).", { keys: displayCombo(app.keys.comboFor("session.new")!) }) : t("Start a session with New session.")) : t("Open a folder to start a session.")}
            <Show when={app.projectRoot()}>
              <div style={{ "margin-top": "10px" }}>
                <button class="btn pri" onClick={() => void app.sessions.newSession()}>
                  {t("new session")}
                </button>
              </div>
            </Show>
          </div>
        </div>
      }
    >
      {(chat) => <ChatView app={app} chat={chat} />}
    </Show>
  );
}

function ChatView(props: { app: AppState; chat: ChatStore }): JSX.Element {
  const app = props.app;
  const chat = props.chat;
  const meta = () => app.sessions.meta(chat.sid);
  let host!: HTMLDivElement;
  const thread = () => host?.querySelector(".thread") as HTMLElement | null;
  /** The rows near what is in view; the others are not on the page. */
  const view = createThreadView({ items: () => chat.thread().items, open: chat.isOpen, el: thread });

  const jump = (p: string, line: number) => {
    if (app.chatFocus()) app.setChatFocus(false);
    void app.ws.openAt(p, line);
  };
  const links = linkHost(app, chat.root, chat.files);

  // Follow the bottom until the user scrolls up; scrolling back to the bottom follows again.
  // Only a move up stops it: the thread growing under a programmatic scroll never does.
  let stick = true;
  let lastTop = 0;
  const atBottom = (t: HTMLElement) => t.scrollHeight - t.scrollTop - t.clientHeight < 24;
  const onScroll = () => {
    const t = thread();
    if (!t) return;
    // Any move up counts, however slow (a touchpad moves a pixel or two per event).
    // Still exactly at the bottom after a move up: the thread shrank under it, not the user.
    if (t.scrollTop < lastTop - 0.5) stick = t.scrollHeight - t.scrollTop - t.clientHeight < 2;
    else if (atBottom(t)) stick = true;
    lastTop = t.scrollTop;
    fit(t);
  };
  /**
   * A wheel turned up stops following at once, before the scroll it causes. Not a zoom
   * (ctrl), and not one that scrolls a box inside the thread (a long command in a card).
   */
  const onWheel = (e: WheelEvent) => {
    const t = thread();
    // A sideways swipe (a wide code block) often carries a stray deltaY: not a move up.
    if (!t || e.deltaY >= 0 || e.ctrlKey || t.scrollTop <= 0 || Math.abs(e.deltaX) >= Math.abs(e.deltaY)) return;
    for (let el = e.target as HTMLElement | null; el && el !== t; el = el.parentElement) {
      if (el.scrollTop > 0 && el.scrollHeight > el.clientHeight && /auto|scroll/.test(getComputedStyle(el).overflowY)) return;
    }
    stick = false;
  };
  /** Scrolls to the bottom; the scroll event it causes is not read as the user moving. */
  const follow = (t: HTMLElement) => {
    t.scrollTop = t.scrollHeight;
    lastTop = t.scrollTop;
  };
  /** Brings the rows near the view onto the page: what is in view now, the rest over the next frames. */
  let fitting = 0;
  const fit = (t: HTMLElement) => {
    for (let i = 0; i < 4; i++) {
      const did = view.settle();
      if (did && stick) follow(t);
      // Real heights differ from the guess: at the end, and after a jump, look again.
      if (!did || (did === "step" && !stick)) break;
    }
    if (view.more()) fitting ||= requestAnimationFrame(() => ((fitting = 0), t.isConnected && fit(t)));
  };
  // A card that waits on the user (approval, question, site) is always brought fully
  // into view, even when the user had scrolled up, and kept there while the thread
  // shrinks (the wait line appearing, the window narrowing).
  // `shown`: the id of its item.
  let shown: string | null = null;
  const reveal = () => {
    const t = thread();
    const items = chat.thread().items;
    const at = waitingAt(items);
    shown = at < 0 ? null : items[at].id;
    const card = at < 0 ? null : view.reach(at)?.querySelector<HTMLElement>("[data-wait]");
    if (!t || !card) return;
    // Offsets, not getBoundingClientRect: the compact look is zoomed, and that gives other pixels.
    const top = card.offsetTop;
    const end = top + card.offsetHeight;
    const high = t.clientHeight;
    const pad = 8;
    // Taller than the view: show its top (the question); otherwise its bottom (the buttons).
    if (end - top > high - pad * 2 || top < t.scrollTop) t.scrollTop = top - pad;
    else if (end > t.scrollTop + high - pad) t.scrollTop = end - high + pad;
    lastTop = t.scrollTop;
    stick = atBottom(t) && !view.below();
  };
  // The thread shrinks when the wait line shows or the window narrows: keep a waiting card visible.
  const shrink = new ResizeObserver(() => {
    const t = thread();
    if (!t) return;
    const at = shown ? waitingAt(chat.thread().items) : -1;
    if (at >= 0 && view.row(at)) reveal();
    else if (stick) follow(t);
    fit(t);
  });
  /**
   * Listens on the thread on screen. It can mount after this view (a multi-run opens on its
   * compare view), so every pass checks it is the one listened to.
   */
  let bound: HTMLElement | null = null;
  const bind = (t: HTMLElement) => {
    if (t === bound) return;
    bound?.removeEventListener("scroll", onScroll);
    bound?.removeEventListener("wheel", onWheel);
    shrink.disconnect();
    t.addEventListener("scroll", onScroll, { passive: true });
    t.addEventListener("wheel", onWheel, { passive: true });
    shrink.observe(t);
    bound = t;
    lastTop = t.scrollTop;
  };
  let watched: Element | null = null;
  let count = -1;
  /** A hidden window draws no frames, and a long run would fill the page with rows. */
  const soon = (f: () => void) => void (document.hidden ? setTimeout(f) : requestAnimationFrame(f));
  const grow = new ResizeObserver(() => {
    const t = thread();
    if (t && stick && !shown) follow(t);
  });
  onCleanup(() => grow.disconnect());
  createEffect(
    on(
      () => chat.thread().items,
      () => {
        soon(() => {
          const t = thread();
          if (!t) return;
          bind(t);
          const items = chat.thread().items;
          if (items.length !== count) fit(t);
          count = items.length;
          const at = waitingAt(items);
          if (at >= 0 && items[at].id !== shown) return reveal();
          // The card was answered: following is no longer held for it.
          if (at < 0) shown = null;
          if (stick) follow(t);
          // The last item can still grow after this (its layout settling, an image loading).
          const end = view.last();
          if (end && end !== watched) {
            grow.disconnect();
            grow.observe(end);
            watched = end;
          }
        });
      },
    ),
  );

  // esc stops a run, unless something else on screen wants the key.
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || e.defaultPrevented || !chat.thread().running) return;
    if (app.paletteOpen() || app.settingsOpen() || app.findOpen() || app.chatMenu() || app.dashOpen()) return;
    if ((e.target as HTMLElement)?.closest?.(".xterm, .cm-editor, [role=dialog]")) return;
    e.preventDefault();
    void chat.interrupt();
  };
  onMount(() => {
    document.addEventListener("keydown", onKey);
    requestAnimationFrame(() => {
      const t = thread();
      if (t) {
        bind(t);
        follow(t);
        fit(t);
      }
      reveal();
    });
  });
  onCleanup(() => {
    bound?.removeEventListener("scroll", onScroll);
    bound?.removeEventListener("wheel", onWheel);
    shrink.disconnect();
  });
  onCleanup(() => document.removeEventListener("keydown", onKey));

  // Find in this conversation: ctrl f while the chat has focus.
  // A click on the thread leaves focus on the page, so the last click counts too.
  // The editor keeps its own ctrl f (CodeMirror search), Find in Files is ctrl shift f.
  const [finding, setFinding] = createSignal(false);
  let findApi: FindApi | undefined;
  let lastIn = false;
  const onDownAny = (e: PointerEvent) => void (lastIn = !!host?.contains(e.target as Node));
  const onFindKey = (e: KeyboardEvent) => {
    // On macOS, ⌃F moves the caret in a text field.
    const mod = isMac() ? e.metaKey && !e.ctrlKey : e.ctrlKey || e.metaKey;
    if (e.defaultPrevented || !mod || e.altKey || e.shiftKey || e.key.toLowerCase() !== "f") return;
    const a = document.activeElement;
    const inChat = a && a !== document.body ? host.contains(a) : lastIn;
    if (!inChat || (e.target as HTMLElement)?.closest?.(".cm-editor, .xterm, [role=dialog]")) return;
    e.preventDefault();
    if (finding()) findApi?.focus();
    else setFinding(true);
  };
  const finder = createFinder((it) => chat.isOpen(it.id, it.k === "step" && (it.kind === "edit" || it.kind === "write")));
  /** Shows an item in the middle of the view, wherever it is in the chat. */
  const goTo = (item: number) => {
    const t = thread();
    const row = view.reach(item)?.firstElementChild;
    if (!t || !row) return;
    row.scrollIntoView({ block: "center", behavior: "auto" });
    lastTop = t.scrollTop;
    stick = atBottom(t) && !view.below();
  };
  // "Select all" in the conversation means all of it, also what is not on the page.
  const onSelectAll = (e: KeyboardEvent) => {
    const el = e.target as HTMLElement | null;
    if (e.defaultPrevented || !(isMac() ? e.metaKey : e.ctrlKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== "a") return;
    if (lastIn && !el?.closest?.("input, textarea, [contenteditable], .cm-editor, .xterm, [role=dialog]")) view.all();
  };
  const closeFind = () => {
    setFinding(false);
    (host?.querySelector("#q") as HTMLElement | null)?.focus();
  };
  onMount(() => {
    document.addEventListener("keydown", onFindKey);
    document.addEventListener("keydown", onSelectAll);
    document.addEventListener("pointerdown", onDownAny, true);
  });
  onCleanup(() => {
    document.removeEventListener("keydown", onFindKey);
    document.removeEventListener("keydown", onSelectAll);
    document.removeEventListener("pointerdown", onDownAny, true);
  });

  const cur = () => chat.current();
  const fresh = () => !chat.thread().items.some((i) => i.k === "user") && !meta()?.multi;
  const eff = () => app.sessions.effectiveAgent(chat.sid);
  const role = () => (meta() ? app.sessions.roleOf(meta()!) : null);
  const roleLabel = () => { const r = role(); return r ? (r.builtin ? t(r.name) : r.name) : t("Build"); };
  /** A multi-run waiting for a pick shows the compare view instead of a thread. */
  const comparing = () => !!meta()?.multi && !meta()!.multi!.picked;
  const parent = () => (meta()?.runOf ? app.sessions.meta(meta()!.runOf!) : undefined);
  const startText = () => {
    const m = meta();
    const r = role();
    if (!m || !r) return "";
    const provider = app.settings().agent.providers.find((p) => p.id === eff().model?.provider);
    return startLine({ worktree: m.envType === "worktree" || m.worktree, approvals: eff().approvals, claude: provider?.kind === "anthropic", outsideFolder: eff().outsideFolder, role: r });
  };
  /** A turn in Plan ended with a reply: it can go straight to Build. */
  const planReady = () => role()?.id === "plan" && chat.turnRole() === "plan" && !chat.thread().running && !chat.thread().interrupted && !chat.queue().length && chat.thread().items.at(-1)?.k === "text";
  const buildPlan = () => {
    app.sessions.setRole(chat.sid, "build");
    void chat.send(t("Carry out the plan above."), { about: "" });
  };
  const openAgent = () => host.querySelector<HTMLElement>('[data-chip="agent"]')?.click();
  return (
    <div class="chatcol" ref={host}>
      <div class="sky">
        <Sky app={app} chat={chat} />
        <Grip app={app} col="convo" />
        <div class="chath">
          <button class="ib" aria-label={t("pop out as mini chat")} data-tip={t("pop out as mini chat")} onClick={() => void app.openMini()}>
            <Icon name="popout" />
          </button>
          <button
            class="ib"
            aria-label={t("expand chat")}
            aria-pressed={app.chatFocus()}
            data-tip={app.chatFocus() ? t("back to the editor") : t("expand chat")}
            onClick={() => app.setChatFocus(!app.chatFocus())}
          >
            <Icon name="expand" />
          </button>
        </div>
        <div class="skytext">
          <h1>{titleText(meta()?.title)}</h1>
          <Show when={chat.goal()}>
            {(g) => (
              <div class="goalbar" role="status" aria-label={t("session goal")}>
                <b>{t(g().state === "met" ? "goal met" : g().state === "limit" ? "goal · stopped at the limit" : g().state === "stopped" ? "goal · paused" : "goal")}</b>
                <span data-tip={g().text}>{g().text}</span>
                <b>{t("turn {turn} of {limit}", { turn: String(Math.min(g().turns + (g().state === "active" && chat.thread().running ? 1 : 0), g().limit)), limit: String(g().limit) })}</b>
              </div>
            )}
          </Show>
          <Show when={parent()}>
            {(p) => (
              <div class="goalbar" role="status">
                <b>{meta()!.fusion ? t("fusion run") : t("run r{run}", { run: String(meta()!.runNo) })}</b>
                <span>{t("of “{title}”", { title: titleText(p().title) })}</span>
                <button class="lnk2" onClick={() => void app.sessions.open(p().id)}>
                  {t("back to compare")}
                </button>
              </div>
            )}
          </Show>
          <Show when={meta()?.tag === "scheduled"}>
            <div class="goalbar" role="status">
              <b>{t("scheduled")}</b>
              <span>{t("started by a scheduled task")}</span>
            </div>
          </Show>
          {/* One row that truncates: model, effort, approvals, environment, branch. */}
          <div class="meta one">
            <Show when={meta()?.pr}>
              {(p) => (
                <span class="prm" classList={{ bad: p().failing > 0 && p().state === "open" }} data-tip={prLine(p())}>
                  <b>{prLine(p())}</b>
                </span>
              )}
            </Show>
            <Show
              when={cur()}
              fallback={
                <span>
                  {fill(t("agent {state}"), { state: <b>{t("not connected")}</b> })} ·{" "}
                  <button class="lnk2" onClick={() => app.actions.openSettings("providers")}>
                    {t("add a provider")}
                  </button>
                </span>
              }
            >
              {(c) => (
                <>
                  <span data-tip={t("model {v}", { v: c().model.name })}>{fill(t("model {v}"), { v: <b>{c().model.name}</b> })}</span>
                  <span data-tip={t("agent role {v}", { v: roleLabel() })}>{fill(t("agent {v}"), { v: <b>{roleLabel()}</b> })}</span>
                  <span data-tip={t("effort {v}", { v: t(eff().effort) })}>{fill(t("effort {v}"), { v: <b>{t(eff().effort)}</b> })}</span>
                  <span data-tip={t("approvals {v}", { v: t(eff().approvals) })}>{fill(t("approvals {v}"), { v: <b>{t(eff().approvals)}</b> })}</span>
                </>
              )}
            </Show>
            <Show when={meta()}>
              {(m) => {
                // Lowercased before t(): Turkish casing (i/İ) must come from the dictionary.
                const label = () => {
                  const type = t(ENV_TYPES[m().envType][0].toLowerCase());
                  return m().envName === ENV_TYPES[m().envType][0] ? type : `${type} ${m().envName}`;
                };
                return (
                  <span class="shr" data-tip={t("runs in {v}", { v: label() })}>
                    {fill(t("runs in {v}"), { v: <b>{label()}</b> })}
                  </span>
                );
              }}
            </Show>
            <Show when={meta()?.branch ?? app.ws.branch()}>
              {(b) => (
                <span class="shr" data-tip={t("branch {v}", { v: b() })}>
                  {fill(t("branch {v}"), { v: <b>{b()}</b> })}
                </span>
              )}
            </Show>
          </div>
        </div>
      </div>
      <Show when={comparing()}>
        <RunsPanel app={app} parentId={chat.sid} />
      </Show>
      <Show when={!comparing()}>
      <Show when={finding()}>
        <FindBar find={(q) => finder(chat.thread().items, q)} watch={() => chat.thread().items} view={view} goTo={goTo} onClose={closeFind} api={(a) => (findApi = a)} />
      </Show>
      <Thread
        chat={chat}
        view={view}
        jump={jump}
        links={links}
        openProviders={() => app.actions.openSettings("providers")}
        readShot={(f) => app.browser.shotRead(f)}
        openShot={(u) => app.browser.setLightbox(u)}
        decideSite={(id, d) => app.browser.decideSite(id, d)}
        start={startText()}
        openAgent={openAgent}
        openMap={(p) => app.map.open(p)}
      />
      <StatusLine status={chat.thread().status} tokens={chat.thread().tokens} mine={chat.thread().running} />
      </Show>
      <Show when={fresh() && meta()}>{(m) => <EnvBar app={app} meta={m()} />}</Show>
      <Show
        when={isRetired(meta()) || comparing() || !!meta()?.runOf}
        fallback={
          <>
            <Show when={planReady()}>
              <div class="planbar" role="status">
                <span>{t("Plan is ready. Build edits files and runs commands.")}</span>
                <button class="btn pri" onClick={buildPlan}>
                  {t("build this plan")}
                </button>
              </div>
            </Show>
            <Composer app={app} chat={chat} />
          </>
        }
      >
        <Show when={comparing() || meta()?.runOf}>
          <div class="retired" role="status">
            <span>{comparing() ? t("Compare the runs, then keep one to continue in this session.") : t("A run takes no messages of its own. Keep it from the compare view to continue with it.")}</span>
          </div>
        </Show>
        <Show when={isRetired(meta())}>
        <div class="retired" role="status">
          <span>{t("Merged #{pr}. Its worktree was removed.", { pr: String(meta()!.pr!.number) })}</span>
          <button
            class="btn pri"
            onClick={async () => {
              const s = await app.sessions.newSession();
              if (s && meta()?.base && s.base !== meta()!.base) app.sessions.setBase(s.id, meta()!.base!);
            }}
          >
            {t("new session from {base}", { base: meta()?.base ?? "main" })}
          </button>
        </div>
        </Show>
      </Show>
    </div>
  );
}

/** "run in [environment ▾] from [base branch ▾]" above a new session's composer. */
function EnvBar(props: { app: AppState; meta: SessionMeta }): JSX.Element {
  const app = props.app;
  const [menu, setMenu] = createSignal<null | "env" | "base">(null);
  const [branches, setBranches] = createSignal<{ branches: string[]; current: string | null; default: string | null } | null>(null);
  let envBtn!: HTMLButtonElement;
  let baseBtn!: HTMLButtonElement;
  const m = () => props.meta;
  const local = () => m().envType === "local" || m().envType === "ssh";
  const base = () => m().base ?? branches()?.default ?? branches()?.current ?? "main";
  const sibling = () => unmergedSibling(app.sessions.list(), m(), base());
  onMount(() => {
    void import("../lib/agentapi").then(({ sessionApi }) =>
      sessionApi()
        .branches(m().project)
        .then(setBranches)
        .catch(() => setBranches({ branches: [], current: null, default: null })),
    );
  });
  const close = (e: MouseEvent) => {
    if (!(e.target as HTMLElement).closest?.(".envpop,.envbar")) setMenu(null);
  };
  onMount(() => document.addEventListener("mousedown", close, true));
  onCleanup(() => document.removeEventListener("mousedown", close, true));
  return (
    <>
      <div class="envbar" role="group" aria-label={t("environment for this session")}>
        <span class="k">{t("run in")}</span>
        <button type="button" class="csel" ref={envBtn} aria-haspopup="true" aria-expanded={menu() === "env"} onClick={() => setMenu(menu() === "env" ? null : "env")}>
          <span>{m().envName === ENV_TYPES[m().envType][0] ? t(m().envName) : m().envName}</span>
          <Icon name="chev" size={12} />
        </button>
        <Show when={!local()}>
          <span class="k">{t("from")}</span>
          <button type="button" class="csel" ref={baseBtn} aria-haspopup="true" aria-expanded={menu() === "base"} onClick={() => setMenu(menu() === "base" ? null : "base")}>
            <span>{base()}</span>
            <Icon name="chev" size={12} />
          </button>
        </Show>
        <span class="k envbr">{local() ? (m().envType === "ssh" ? t("runs on the SSH host") : t("works on your current branch")) : t("branch named from your first message")}</span>
      </div>
      <Show when={!local() && sibling()}>
        {(s) => (
          <div class="envnote" role="status">
            {t("{title} has work that isn't on {base} yet.", { title: s().title, base: base() })}{" "}
            <button type="button" class="btn" onClick={() => app.sessions.setBase(m().id, s().branch!)}>
              {t("start from its branch")}
            </button>
          </div>
        )}
      </Show>
      <Show when={menu() === "env"}>
        <div class="pop menu envpop" ref={(el) => (layer(), requestAnimationFrame(() => placeAbove(el, envBtn)))} role="menu" aria-label={t("environment")}>
          <div class="h">{t("run this session in")}</div>
          <For each={app.settings().environments}>
            {(e) => (
              <button
                class="it2"
                role="menuitemradio"
                aria-checked={e.id === m().envId}
                onClick={() => {
                  app.sessions.setEnv(m().id, e.id);
                  setMenu(null);
                }}
              >
                <span>
                  {e.name === ENV_TYPES[e.type][0] ? t(e.name) : e.name}
                  <span class="envtype">{t(ENV_TYPES[e.type][0])}</span>
                </span>
                <span class="k">{t(ENV_TYPES[e.type][1])}</span>
              </button>
            )}
          </For>
          <hr />
          <button
            class="it2"
            onClick={() => {
              setMenu(null);
              app.actions.openSettings("envs");
            }}
          >
            {t("Manage environments…")}
          </button>
        </div>
      </Show>
      <Show when={menu() === "base"}>
        <div class="pop menu envpop" ref={(el) => (layer(), requestAnimationFrame(() => placeAbove(el, baseBtn)))} role="menu" aria-label={t("base branch")}>
          <div class="h">{t("start from")}</div>
          <For each={branches()?.branches ?? []} fallback={<div class="h">{t("No branches found.")}</div>}>
            {(b) => (
              <button
                class="it2"
                role="menuitemradio"
                aria-checked={b === base()}
                onClick={() => {
                  app.sessions.setBase(m().id, b);
                  setMenu(null);
                }}
              >
                {b}
                <span class="k">{b === branches()?.default ? t("default branch") : b === branches()?.current ? t("the project's current branch") : ""}</span>
              </button>
            )}
          </For>
        </div>
      </Show>
    </>
  );
}
