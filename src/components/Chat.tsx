// Right column: the chat header band, the thread, the live status line, the
// environment bar (new sessions) and the composer, for the current session.
// The agent itself runs in the sidecar (src/lib/chat.ts).

import { For, Show, createEffect, createSignal, on, onCleanup, onMount, type JSX } from "solid-js";
import { RunsPanel } from "./Runs";
import { isRetired, prLine } from "../lib/sessions";
import type { Chat as ChatStore } from "../lib/chat";
import { ENV_TYPES } from "../lib/envcfg";
import type { SessionMeta } from "../lib/sessions";
import type { AppState } from "../state";
import { Composer } from "./chat/Composer";
import { StatusLine } from "./chat/StatusLine";
import { Thread } from "./chat/Thread";
import { Icon } from "./Icon";

export function Chat(props: { app: AppState }): JSX.Element {
  const app = props.app;
  return (
    <Show
      when={app.chat()}
      keyed
      fallback={
        <div class="chatcol">
          <div class="empty">
            <b>{app.projectRoot() ? "No session" : "No project open"}</b>
            {app.projectRoot() ? "Start a session with New session (ctrl n)." : "Open a folder to start a session."}
            <Show when={app.projectRoot()}>
              <div style={{ "margin-top": "10px" }}>
                <button class="btn pri" onClick={() => void app.sessions.newSession()}>
                  new session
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

  const jump = (p: string, line: number) => {
    if (app.chatFocus()) app.setChatFocus(false);
    void app.ws.openAt(p, line);
  };

  // Follow the bottom while the user is near it.
  let stick = true;
  const onScroll = () => {
    const t = thread();
    if (t) stick = t.scrollHeight - t.scrollTop - t.clientHeight < 80;
  };
  createEffect(
    on(
      () => chat.thread().items,
      () => {
        const t = thread();
        if (t && stick) requestAnimationFrame(() => (t.scrollTop = t.scrollHeight));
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
    thread()?.addEventListener("scroll", onScroll, { passive: true });
    requestAnimationFrame(() => {
      const t = thread();
      if (t) t.scrollTop = t.scrollHeight;
    });
  });
  onCleanup(() => document.removeEventListener("keydown", onKey));

  const cur = () => chat.current();
  const fresh = () => !chat.thread().items.some((i) => i.k === "user") && !meta()?.multi;
  const eff = () => app.sessions.effectiveAgent(chat.sid);
  const role = () => (meta() ? app.sessions.roleOf(meta()!) : null);
  /** A multi-run waiting for a pick shows the compare view instead of a thread. */
  const comparing = () => !!meta()?.multi && !meta()!.multi!.picked;
  const parent = () => (meta()?.runOf ? app.sessions.meta(meta()!.runOf!) : undefined);
  return (
    <div class="chatcol" ref={host}>
      <div class="sky">
        <div class="chath">
          <button class="ib" aria-label="pop out as mini chat" title="pop out as mini chat" onClick={() => void app.openMini()}>
            <Icon name="popout" />
          </button>
          <button
            class="ib"
            aria-label="expand chat"
            aria-pressed={app.chatFocus()}
            title={app.chatFocus() ? "back to the editor" : "expand chat"}
            onClick={() => app.setChatFocus(!app.chatFocus())}
          >
            <Icon name="expand" />
          </button>
        </div>
        <div class="skytext">
          <h1>{meta()?.title ?? "New session"}</h1>
          <Show when={chat.goal()}>
            {(g) => (
              <div class="goalbar" role="status" aria-label="session goal">
                <b>{g().state === "met" ? "goal met" : g().state === "limit" ? "goal · stopped at the limit" : g().state === "stopped" ? "goal · paused" : "goal"}</b>
                <span title={g().text}>{g().text}</span>
                <b>
                  turn {Math.min(g().turns + (g().state === "active" && chat.thread().running ? 1 : 0), g().limit)} of {g().limit}
                </b>
              </div>
            )}
          </Show>
          <Show when={parent()}>
            {(p) => (
              <div class="goalbar" role="status">
                <b>{meta()!.fusion ? "fusion run" : `run r${meta()!.runNo}`}</b>
                <span>of “{p().title}”</span>
                <button class="lnk2" onClick={() => void app.sessions.open(p().id)}>
                  back to compare
                </button>
              </div>
            )}
          </Show>
          <Show when={meta()?.tag === "scheduled"}>
            <div class="goalbar" role="status">
              <b>scheduled</b>
              <span>started by a scheduled task</span>
            </div>
          </Show>
          {/* One row that truncates: model, effort, approvals, environment, branch. */}
          <div class="meta one">
            <Show when={meta()?.pr}>
              {(p) => (
                <span class="prm" classList={{ bad: p().failing > 0 && p().state === "open" }} title={prLine(p())}>
                  <b>{prLine(p())}</b>
                </span>
              )}
            </Show>
            <Show
              when={cur()}
              fallback={
                <span>
                  agent <b>not connected</b> ·{" "}
                  <button class="lnk2" onClick={() => app.actions.openSettings("providers")}>
                    add a provider
                  </button>
                </span>
              }
            >
              {(c) => (
                <>
                  <span title={`model ${c().model.name}`}>
                    model <b>{c().model.name}</b>
                  </span>
                  <span title={`agent role ${role()?.name ?? "Build"}`}>
                    agent <b>{role()?.name ?? "Build"}</b>
                  </span>
                  <span title={`effort ${eff().effort}`}>
                    effort <b>{eff().effort}</b>
                  </span>
                  <span title={`approvals ${eff().approvals}`}>
                    approvals <b>{eff().approvals}</b>
                  </span>
                </>
              )}
            </Show>
            <Show when={meta()}>
              {(m) => {
                const label = () => {
                  const t = ENV_TYPES[m().envType][0].toLowerCase();
                  return m().envName === ENV_TYPES[m().envType][0] ? t : `${t} ${m().envName}`;
                };
                return (
                  <span class="shr" title={`runs in ${label()}`}>
                    runs in <b>{label()}</b>
                  </span>
                );
              }}
            </Show>
            <Show when={meta()?.branch ?? app.ws.branch()}>
              {(b) => (
                <span class="shr" title={`branch ${b()}`}>
                  branch <b>{b()}</b>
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
      <Thread
        chat={chat}
        jump={jump}
        openProviders={() => app.actions.openSettings("providers")}
        readShot={(f) => app.browser.shotRead(f)}
        openShot={(u) => app.browser.setLightbox(u)}
        decideSite={(id, d) => app.browser.decideSite(id, d)}
      />
      <StatusLine status={chat.thread().status} tokens={chat.thread().tokens} mine={chat.thread().running} />
      </Show>
      <Show when={fresh() && meta()}>{(m) => <EnvBar app={app} meta={m()} />}</Show>
      <Show
        when={isRetired(meta()) || comparing() || !!meta()?.runOf}
        fallback={<Composer app={app} chat={chat} />}
      >
        <Show when={comparing() || meta()?.runOf}>
          <div class="retired" role="status">
            <span>{comparing() ? "Compare the runs, then keep one to continue in this session." : "A run takes no messages of its own. Keep it from the compare view to continue with it."}</span>
          </div>
        </Show>
        <Show when={isRetired(meta())}>
        <div class="retired" role="status">
          <span>
            Merged #{meta()!.pr!.number}. Its worktree was removed.
          </span>
          <button
            class="btn pri"
            onClick={async () => {
              const s = await app.sessions.newSession();
              if (s && meta()?.base && s.base !== meta()!.base) app.sessions.setBase(s.id, meta()!.base!);
            }}
          >
            new session from {meta()?.base ?? "main"}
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
  onMount(() => {
    void import("../lib/agentapi").then(({ sessionApi }) =>
      sessionApi()
        .branches(m().project)
        .then(setBranches)
        .catch(() => setBranches({ branches: [], current: null, default: null })),
    );
  });
  const place = (pop: HTMLElement, anchor: HTMLElement) => {
    const r = anchor.getBoundingClientRect();
    pop.style.left = `${Math.max(8, Math.min(innerWidth - 340, r.left))}px`;
    pop.style.bottom = `${innerHeight - r.top + 6}px`;
  };
  const close = (e: MouseEvent) => {
    if (!(e.target as HTMLElement).closest?.(".envpop,.envbar")) setMenu(null);
  };
  onMount(() => document.addEventListener("mousedown", close, true));
  onCleanup(() => document.removeEventListener("mousedown", close, true));
  return (
    <>
      <div class="envbar" role="group" aria-label="environment for this session">
        <span class="k">run in</span>
        <button type="button" class="csel" ref={envBtn} aria-haspopup="true" aria-expanded={menu() === "env"} onClick={() => setMenu(menu() === "env" ? null : "env")}>
          <span>{m().envName}</span>
          <Icon name="chev" size={12} />
        </button>
        <Show when={!local()}>
          <span class="k">from</span>
          <button type="button" class="csel" ref={baseBtn} aria-haspopup="true" aria-expanded={menu() === "base"} onClick={() => setMenu(menu() === "base" ? null : "base")}>
            <span>{base()}</span>
            <Icon name="chev" size={12} />
          </button>
        </Show>
        <span class="k envbr">{local() ? (m().envType === "ssh" ? "runs on the SSH host" : "works on your current branch") : "branch named from your first message"}</span>
      </div>
      <Show when={menu() === "env"}>
        <div class="pop menu envpop" ref={(el) => requestAnimationFrame(() => place(el, envBtn))} role="menu" aria-label="environment">
          <div class="h">run this session in</div>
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
                  {e.name}
                  <span class="envtype">{ENV_TYPES[e.type][0]}</span>
                </span>
                <span class="k">{ENV_TYPES[e.type][1]}</span>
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
            Manage environments…
          </button>
        </div>
      </Show>
      <Show when={menu() === "base"}>
        <div class="pop menu envpop" ref={(el) => requestAnimationFrame(() => place(el, baseBtn))} role="menu" aria-label="base branch">
          <div class="h">start from</div>
          <For each={branches()?.branches ?? []} fallback={<div class="h">No branches found.</div>}>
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
                <span class="k">{b === branches()?.default ? "default branch" : b === branches()?.current ? "the project's current branch" : ""}</span>
              </button>
            )}
          </For>
        </div>
      </Show>
    </>
  );
}
