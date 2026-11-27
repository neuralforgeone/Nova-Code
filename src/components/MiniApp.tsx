// The mini chat window (mockup: .mini): a session picker, the live status
// line and a composer, always on top. Its state comes from the main window.

import { For, Show, createMemo, createSignal, onCleanup, onMount, type JSX } from "solid-js";
import { renderMarkdown } from "../lib/markdown";
import { MINI_CMD, MINI_STATE, type MiniCmd, type MiniSnapshot } from "../lib/mini";
import { StatusLine } from "./chat/StatusLine";

export function MiniApp(): JSX.Element {
  const [snap, setSnap] = createSignal<MiniSnapshot>({ sessions: [], current: null });
  const [picked, setPicked] = createSignal<string | null>(null);
  const [text, setText] = createSignal("");
  const [hint, setHint] = createSignal("Message this session");
  let emitFn: ((e: string, p: unknown) => Promise<void>) | null = null;
  const cmd = (c: MiniCmd) => void emitFn?.(MINI_CMD, c);

  // The session shown: the one picked here, else one that needs you or works, else the current one.
  const shown = createMemo(() => {
    const s = snap();
    return (
      s.sessions.find((x) => x.id === picked()) ??
      s.sessions.find((x) => x.state === "waiting") ??
      s.sessions.find((x) => x.state === "working") ??
      s.sessions.find((x) => x.id === s.current) ??
      s.sessions[0] ??
      null
    );
  });
  // Rebase the run clock onto this window's performance.now().
  const status = createMemo(() => {
    const x = shown();
    return x?.status ? { kind: x.status.kind, target: x.status.target, since: performance.now() - x.status.ms } : null;
  });

  onMount(async () => {
    const { emit, listen } = await import("@tauri-apps/api/event");
    emitFn = emit;
    const un = await listen<MiniSnapshot>(MINI_STATE, (e) => setSnap(e.payload));
    cmd({ type: "hello" });
    onCleanup(un);
  });

  const send = (e: Event) => {
    e.preventDefault();
    const s = shown();
    const t = text().trim();
    if (!t) return setHint("Type a message first");
    if (!s) return setHint("No session to send to");
    cmd({ type: "send", sid: s.id, text: t });
    setText("");
    setHint(s.running ? "Queued as a follow-up" : "Message this session");
  };
  const close = async () => {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    await getCurrentWindow().close();
  };

  return (
    <div class="miniwin">
      <div class="mh" data-tauri-drag-region>
        <span class={`st ${shown()?.state ?? "idle"}`} aria-hidden="true" />
        {/* A <select> cannot ellipsize, so the title shows in a span and the select sits on top, invisible. */}
        <span class="mpick" title={shown()?.title ?? ""}>
          <span class="mlabel">{shown()?.title ?? "no session"}</span>
          <span class="mchev" aria-hidden="true">▾</span>
          <select class="msel" aria-label="session in mini chat" value={shown()?.id ?? ""} onChange={(e) => setPicked(e.currentTarget.value)}>
            <For each={snap().sessions}>{(s) => <option value={s.id}>{s.title}</option>}</For>
          </select>
        </span>
        <span class="s2" data-tauri-drag-region>
          {shown() ? { working: "working", waiting: "needs you", failed: "failed", done: "finished", idle: "idle", draft: "draft" }[shown()!.state] : ""}
        </span>
        <button class="ib" aria-label="close mini chat" onClick={() => void close()}>
          ×
        </button>
      </div>
      <div class="mb">
        <Show when={shown()} fallback={<div class="dim">No sessions yet. Start one in the main window.</div>}>
          {(s) => (
            <Show
              when={s().approval}
              fallback={
                <Show
                  when={s().question}
                  fallback={<Show when={s().last} fallback={<div class="dim">{s().meta}</div>}>{(l) => <div class="md" innerHTML={renderMarkdown(l())} />}</Show>}
                >
                  {(q) => (
                    <div>
                      <div class="mq">{q().question}</div>
                      <div class="mopts">
                        <For each={q().options}>
                          {(o) => (
                            <button class="opt2" onClick={() => cmd({ type: "answer", sid: s().id, id: q().id, answer: o })}>
                              {o}
                            </button>
                          )}
                        </For>
                      </div>
                    </div>
                  )}
                </Show>
              }
            >
              {(ap) => (
                <div>
                  <div class="mq" innerHTML={ap().title.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/`([^`]+)`/g, "<code>$1</code>")} />
                  <div class="mopts row">
                    <button class="btn pri" onClick={() => cmd({ type: "approve", sid: s().id, id: ap().id, decision: "once" })}>
                      allow once
                    </button>
                    <button class="btn" onClick={() => cmd({ type: "approve", sid: s().id, id: ap().id, decision: "deny" })}>
                      deny
                    </button>
                  </div>
                </div>
              )}
            </Show>
          )}
        </Show>
      </div>
      <StatusLine status={status()} tokens={shown()?.tokens ?? 0} mine={!!shown()?.running} />
      <form onSubmit={send}>
        <input placeholder={hint()} aria-label="message this session" value={text()} onInput={(e) => setText(e.currentTarget.value)} autocomplete="off" />
        <Show when={shown()?.running}>
          <button type="button" class="btn stopb" aria-label="stop the run" onClick={() => cmd({ type: "stop", sid: shown()!.id })}>
            stop
          </button>
        </Show>
        <button class="send" type="submit" aria-label="send">
          ↑
        </button>
      </form>
    </div>
  );
}
