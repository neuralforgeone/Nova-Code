// The bottom panel's Dev server tab: this session's dev-server output,
// start and stop, and the address it printed.

import { For, Show, createEffect, type JSX } from "solid-js";
import { followsEnd, openDevPage } from "../lib/browser";
import { t } from "../lib/i18n";
import { withLinks } from "../lib/markdown";
import { toast } from "../lib/toast";
import type { AppState } from "../state";
import { sessionLinks, textEvents } from "./chat/links";

export function DevServerPanel(props: { app: AppState }): JSX.Element {
  const app = props.app;
  const b = app.browser;
  const sid = () => app.sessions.currentId();
  /** The dev server of this folder, from this or another session. */
  const seen = () => (sid() ? b.devOf(sid()!) : null);
  const st = () => seen()?.state;
  /** Server state, and the session that started it. */
  const head = () => {
    const v = seen();
    const from = v && v.sid !== sid() ? app.sessions.meta(v.sid)?.title ?? t("another session") : null;
    const s = v?.state;
    if (!s?.running) return t("not running");
    if (from) return s.url ? t("running at {url}, started by “{session}”", { url: s.url, session: from }) : t("starting…, started by “{session}”", { session: from });
    return s.url ? t("running at {url}", { url: s.url }) : t("starting…");
  };
  let box!: HTMLDivElement;
  // Keeps the place when scrolled up. A new session starts at the end.
  let following = true;
  let shown: string | null = null;
  createEffect(() => {
    const id = sid();
    st()?.lines.length;
    if (id !== shown) {
      shown = id;
      following = true;
    }
    if (following) queueMicrotask(() => box && (box.scrollTop = box.scrollHeight));
  });
  return (
    <div class="devp">
      <div class="devh">
        <span class={`st ${st()?.running ? "working" : "idle"}`} aria-hidden="true" />
        <span>{head()}</span>
        <span class="sp" />
        <Show when={st()?.url}>
          <button class="btn pri" onClick={() => void openDevPage(b, st()!.url!, toast)}>
            {t("open in the Browser tab")}
          </button>
        </Show>
        <Show
          when={st()?.running}
          fallback={
            <button class="btn" disabled={!sid()} onClick={() => void b.startDev(sid()!, false).then((r) => !r.ok && toast(r.text))}>
              {t("start dev server")}
            </button>
          }
        >
          <button class="btn" onClick={() => void b.stopDev(seen()!.sid)}>
            {t("stop")}
          </button>
        </Show>
      </div>
      <div class="devlog" ref={box} onScroll={(e) => (following = followsEnd(e.currentTarget))} {...textEvents(sessionLinks(app))} role="log" aria-label={t("dev-server output")}>
        <Show when={st()?.lines.length} fallback={<div class="empty sm">{t("The dev server's output shows here. Its command comes from the session's environment (Settings › Environments).")}</div>}>
          <For each={st()!.lines}>{(l) => <div class={`dl ${l.stream}`} innerHTML={withLinks(l.line)} />}</For>
        </Show>
      </div>
    </div>
  );
}
