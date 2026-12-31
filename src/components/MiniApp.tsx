// The mini chat window: a session picker, the live status
// line and a composer, always on top. Its state comes from the main window.

import { For, Show, createMemo, createSignal, onCleanup, onMount, type JSX } from "solid-js";
import { lang, setLang, t } from "../lib/i18n";
import { renderMarkdown } from "../lib/markdown";
import { browserApi } from "../lib/browserapi";
import { onLinkClick, type LinkHost } from "../lib/chatlinks";
import { onCopyClick } from "../lib/copycode";
import { NO_TICKS, isTicked, ticksOf, toggleTick, type Ticks } from "../lib/ticks";
import { MINI_CMD, MINI_STATE, type MiniCmd, type MiniSnapshot } from "../lib/mini";
import { pathApi } from "../lib/pathmenu";
import { localTitle } from "./chat/Cards";
import { StatusLine } from "./chat/StatusLine";
import { Tooltips } from "./Tooltips";
import { Select } from "./Select";

/** This window has no editor or browser, so links open outside. */
const reveal = (path: string) => void pathApi.reveal(path).catch(() => {});
const LINKS: LinkHost = { root: () => null, files: () => [], edit: () => {}, reveal, picture: reveal, large: () => {}, page: (url) => void browserApi().openExternal(url).catch(() => {}) };

export function MiniApp(): JSX.Element {
  const [snap, setSnap] = createSignal<MiniSnapshot>({ sessions: [], current: null, lang: lang() });
  const [picked, setPicked] = createSignal<string | null>(null);
  const [text, setText] = createSignal("");
  const [hint, setHint] = createSignal("Message this session");
  /** Options ticked so far on a multi-select question. */
  const [chosen, setChosen] = createSignal<Ticks>(NO_TICKS);
  const isChosen = (id: string, o: string) => isTicked(chosen(), id, o);
  const toggleChosen = (id: string, o: string) => setChosen((c) => toggleTick(c, id, o));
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
    const un = await listen<MiniSnapshot>(MINI_STATE, (e) => {
      // A language switch in the main window reaches this window with the next snapshot.
      if (e.payload.lang && e.payload.lang !== lang()) setLang(e.payload.lang);
      setSnap(e.payload);
    });
    cmd({ type: "hello" });
    onCleanup(un);
  });

  const send = (e: Event) => {
    e.preventDefault();
    const s = shown();
    const msg = text().trim();
    if (!msg) return setHint("Type a message first");
    if (!s) return setHint("No session to send to");
    cmd({ type: "send", sid: s.id, text: msg });
    setText("");
    setHint(s.running ? "Queued as a follow-up" : "Message this session");
  };
  /** "New session" is stored in English. */
  const title = (s: string) => (s === "New session" ? t("New session") : s);
  /** Approval titles come in English; known shapes show translated, with the file or command as code. */
  const approvalHtml = (s: string) => {
    const esc = (x: string) => x.replace(/&/g, "&amp;").replace(/</g, "&lt;");
    const l = localTitle(s);
    return l === s ? esc(s).replace(/`([^`]+)`/g, "<code>$1</code>") : esc(l).replace(/\u0000([^\u0001]*)\u0001/g, "<code>$1</code>");
  };
  const close = async () => {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    await getCurrentWindow().close();
  };

  return (
    <div class="miniwin">
      <Tooltips />
      <div class="mh" data-tauri-drag-region>
        <span class={`st ${shown()?.state ?? "idle"}`} aria-hidden="true" />
        <span class="mpick" data-tip={title(shown()?.title ?? "")}>
          <Select
            class="mpb"
            aria-label={t("session in mini chat")}
            value={shown()?.id ?? ""}
            onChange={setPicked}
            placeholder={t("no session")}
            options={snap().sessions.map((s) => ({ value: s.id, label: title(s.title) }))}
          />
        </span>
        <span class="s2" data-tauri-drag-region>
          {shown() ? t(({ working: "working", waiting: "needs you", failed: "failed", done: "finished", idle: "idle", draft: "draft" } as Record<string, string>)[shown()!.state] ?? shown()!.state) : ""}
        </span>
        <button class="ib" aria-label={t("close mini chat")} onClick={() => void close()}>
          ×
        </button>
      </div>
      <div class="mb">
        <Show when={shown()} fallback={<div class="dim">{t("No sessions yet. Start one in the main window.")}</div>}>
          {(s) => (
            <Show
              when={s().approval}
              fallback={
                <Show
                  when={s().question}
                  fallback={<Show when={s().last} fallback={<div class="dim">{s().meta}</div>}>{(l) => <div class="md" onClick={(e) => void (onCopyClick(e) || onLinkClick(e, LINKS))} innerHTML={renderMarkdown(l())} />}</Show>}
                >
                  {(q) => (
                    <div>
                      <div class="mq">{q().question}</div>
                      <div class="mopts">
                        <For each={q().options}>
                          {(o) => (
                            <button
                              class="opt2"
                              aria-pressed={q().multi ? isChosen(q().id, o) : undefined}
                              onClick={() => (q().multi ? toggleChosen(q().id, o) : cmd({ type: "answer", sid: s().id, id: q().id, answer: { picks: [o], text: "" } }))}
                            >
                              {o}
                            </button>
                          )}
                        </For>
                        <Show when={q().multi}>
                          <button
                            class="btn pri"
                            disabled={!ticksOf(chosen(), q().id, q().options).length}
                            onClick={() => cmd({ type: "answer", sid: s().id, id: q().id, answer: { picks: ticksOf(chosen(), q().id, q().options), text: "" } })}
                          >
                            {t("send selected")}
                          </button>
                        </Show>
                      </div>
                    </div>
                  )}
                </Show>
              }
            >
              {(ap) => (
                <div>
                  <div class="mq" innerHTML={approvalHtml(ap().title)} />
                  <div class="mopts row">
                    <button class="btn pri" onClick={() => cmd({ type: "approve", sid: s().id, id: ap().id, decision: "once" })}>
                      {t("allow once")}
                    </button>
                    <button class="btn" onClick={() => cmd({ type: "approve", sid: s().id, id: ap().id, decision: "deny" })}>
                      {t("deny")}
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
        <input placeholder={t(hint())} aria-label={t("message this session")} value={text()} onInput={(e) => setText(e.currentTarget.value)} autocomplete="off" />
        <Show when={shown()?.running}>
          <button type="button" class="btn stopb" aria-label={t("stop the run")} onClick={() => cmd({ type: "stop", sid: shown()!.id })}>
            {t("stop")}
          </button>
        </Show>
        <button class="send" type="submit" aria-label={t("send")}>
          ↑
        </button>
      </form>
    </div>
  );
}
