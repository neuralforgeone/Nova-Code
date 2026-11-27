// Right column: the chat header band, the thread, the live status line and the
// composer. The agent itself runs in the sidecar (src/lib/chat.ts).

import { Show, createEffect, on, onCleanup, onMount, type JSX } from "solid-js";
import { titleOf } from "../lib/thread";
import type { AppState } from "../state";
import { Composer } from "./chat/Composer";
import { StatusLine } from "./chat/StatusLine";
import { Thread } from "./chat/Thread";
import { Icon } from "./Icon";

export function Chat(props: { app: AppState }): JSX.Element {
  const app = props.app;
  const chat = app.chat;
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
    if (app.paletteOpen() || app.settingsOpen() || app.findOpen() || app.chatMenu()) return;
    if ((e.target as HTMLElement)?.closest?.(".xterm, .cm-editor, [role=dialog]")) return;
    e.preventDefault();
    void chat.interrupt();
  };
  onMount(() => {
    document.addEventListener("keydown", onKey);
    thread()?.addEventListener("scroll", onScroll, { passive: true });
  });
  onCleanup(() => document.removeEventListener("keydown", onKey));

  const cur = () => chat.current();
  return (
    <div class="chatcol" ref={host}>
      <div class="sky">
        <div class="chath">
          <button class="ib" disabled aria-label="pop out as mini chat" title="pop out as mini chat (arrives in M3)">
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
          <h1>{titleOf(chat.thread().items)}</h1>
          <div class="meta">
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
                  <span>
                    model <b>{c().model.name}</b>
                  </span>
                  <span>
                    effort <b>{app.settings().agent.effort}</b>
                  </span>
                  <span>
                    approvals <b>{app.settings().agent.approvals}</b>
                  </span>
                </>
              )}
            </Show>
            <Show when={app.ws.branch()}>
              <span>
                branch <b>{app.ws.branch()}</b>
              </span>
            </Show>
          </div>
        </div>
      </div>
      <Thread chat={chat} jump={jump} openProviders={() => app.actions.openSettings("providers")} />
      <StatusLine status={chat.thread().status} tokens={chat.thread().tokens} mine={chat.thread().running} />
      <Composer app={app} />
    </div>
  );
}
