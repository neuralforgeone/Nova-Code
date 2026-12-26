// Settings › Keyboard shortcuts: "change" waits for the next key combo (nothing else
// gets the keys meanwhile), esc cancels, and a combo another command had is taken from
// it with a toast.

import { For, Show, createSignal, onCleanup, type JSX } from "solid-js";
import { assignCombo, captureStep, displayCombo, keyRows, resetCombo, type KeyOverrides } from "../lib/keybindings";
import { isMac } from "../lib/platform";
import { toast } from "../lib/toast";
import { t } from "../lib/i18n";
import type { AppState } from "../state";

export function KeysSettings(props: { app: AppState }): JSX.Element {
  const app = props.app;
  const over = (): KeyOverrides => app.settings().prefs.keys ?? {};
  const rows = () => keyRows(over()).filter((r) => app.commands.get(r.id));
  const title = (id: string) => t(app.commands.get(id)?.title ?? id);
  const [waiting, setWaiting] = createSignal<string | null>(null);
  const [hint, setHint] = createSignal("");

  const save = (r: { over: KeyOverrides; took?: string }, id: string) => {
    app.actions.setPrefs({ keys: r.over });
    const now = keyRows(r.over).find((x) => x.id === id)?.combo ?? "";
    if (r.took && now) toast(t("{keys} was unassigned from {command}", { keys: displayCombo(now), command: title(r.took) }));
    else toast(t("Shortcut saved"));
  };

  // Window, capture phase: runs before every document listener (the app's
  // shortcuts, settings' own esc), so the keys reach nothing else.
  const onKey = (e: KeyboardEvent) => {
    const id = waiting();
    if (!id) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    const s = captureStep(e, isMac());
    if (s.kind === "wait") return;
    if (s.kind === "cancel") return stop();
    if (s.kind === "bad") {
      setHint(s.why === "reserved" ? t("{keys} stays with copy, paste, undo and find. Try other keys.", { keys: displayCombo(s.combo) }) : isMac() ? t("Use ⌘ or ⌥ with a key.") : t("Use ctrl or alt with a key."));
      return;
    }
    stop();
    save(assignCombo(over(), id, s.combo), id);
  };
  const onDown = (e: MouseEvent) => {
    if (!(e.target as HTMLElement).closest?.(".tr2.cap")) stop();
  };
  function start(id: string) {
    if (!waiting()) {
      window.addEventListener("keydown", onKey, true);
      window.addEventListener("mousedown", onDown, true);
      window.addEventListener("blur", stop);
    }
    app.keys.suspended = true;
    setHint("");
    setWaiting(id);
  }
  function stop() {
    window.removeEventListener("keydown", onKey, true);
    window.removeEventListener("mousedown", onDown, true);
    window.removeEventListener("blur", stop);
    app.keys.suspended = false;
    setWaiting(null);
    setHint("");
  }
  onCleanup(stop);

  return (
    <>
      <p class="sub">{t("Pick change, then press the new keys; esc cancels.")}</p>
      <div class="tbl keys">
        <For each={rows()}>
          {(r) => (
            <div class="tr2 keyrow" classList={{ cap: waiting() === r.id }}>
              <span class="a1">{title(r.id)}</span>
              <span>
                <kbd classList={{ none: !r.combo && waiting() !== r.id }}>{waiting() === r.id ? t("press keys…") : r.combo ? displayCombo(r.combo) : t("none")}</kbd>
              </span>
              <span class="keyact">
                <button type="button" class="btn" aria-label={t("change the keys for {command}", { command: title(r.id) })} onClick={() => (waiting() === r.id ? stop() : start(r.id))}>
                  {waiting() === r.id ? t("cancel") : t("change")}
                </button>
                <Show when={r.changed && waiting() !== r.id}>
                  <button type="button" class="btn" aria-label={t("reset {command} to its default", { command: title(r.id) })} onClick={() => save(resetCombo(over(), r.id), r.id)}>
                    {t("reset")}
                  </button>
                </Show>
              </span>
              <Show when={waiting() === r.id && hint()}>
                <span class="keyhint" role="status">
                  {hint()}
                </span>
              </Show>
            </div>
          )}
        </For>
      </div>
      <Show when={Object.keys(over()).length}>
        <div class="keyall">
          <button
            type="button"
            class="btn"
            onClick={() => {
              stop();
              app.actions.setPrefs({ keys: {} });
              toast(t("All shortcuts are back to their defaults"));
            }}
          >
            {t("reset all to default")}
          </button>
        </div>
      </Show>
    </>
  );
}
