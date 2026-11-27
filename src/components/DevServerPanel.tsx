// The bottom panel's Dev server tab: this session's dev-server output,
// start and stop, and the address it printed.

import { For, Show, createEffect, type JSX } from "solid-js";
import { toast } from "../lib/toast";
import type { AppState } from "../state";

export function DevServerPanel(props: { app: AppState }): JSX.Element {
  const app = props.app;
  const b = app.browser;
  const sid = () => app.sessions.currentId();
  const st = () => (sid() ? b.dev()[sid()!] : undefined);
  let box!: HTMLDivElement;
  createEffect(() => {
    st()?.lines.length;
    queueMicrotask(() => box && (box.scrollTop = box.scrollHeight));
  });
  return (
    <div class="devp">
      <div class="devh">
        <span class={`st ${st()?.running ? "working" : "idle"}`} aria-hidden="true" />
        <span>{st()?.running ? (st()?.url ? `running at ${st()!.url}` : "starting…") : "not running"}</span>
        <span class="sp" />
        <Show when={st()?.url}>
          <button class="btn pri" onClick={() => void b.go(st()!.url!)}>
            open in the Browser tab
          </button>
        </Show>
        <Show
          when={st()?.running}
          fallback={
            <button class="btn" disabled={!sid()} onClick={() => void b.startDev(sid()!, false).then((r) => !r.ok && toast(r.text))}>
              start dev server
            </button>
          }
        >
          <button class="btn" onClick={() => void b.stopDev(sid()!)}>
            stop
          </button>
        </Show>
      </div>
      <div class="devlog" ref={box} role="log" aria-label="dev-server output">
        <Show when={st()?.lines.length} fallback={<div class="empty sm">The dev server's output shows here. Its command comes from the session's environment (Settings › Environments).</div>}>
          <For each={st()!.lines}>{(l) => <div class={`dl ${l.stream}`}>{l.line}</div>}</For>
        </Show>
      </div>
    </div>
  );
}
