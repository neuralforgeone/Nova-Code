// Modal question from src/lib/dialog.ts: delete confirmation, unsaved changes.
// Enter picks the primary option, Esc or a click outside cancels, and Tab
// stays inside the dialog.

import { For, Show, onCleanup, onMount, type JSX } from "solid-js";
import { answer, dialogState } from "../lib/dialog";

export function Dialog(): JSX.Element {
  return (
    <Show when={dialogState.current()}>
      {(req) => {
        const prevFocus = document.activeElement as HTMLElement | null;
        let box!: HTMLDivElement;
        const onKey = (e: KeyboardEvent) => {
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            answer(req().cancelId);
          } else if (e.key === "Tab") {
            const btns = [...box.querySelectorAll<HTMLButtonElement>("button")];
            const i = btns.indexOf(document.activeElement as HTMLButtonElement);
            e.preventDefault();
            btns[(i + (e.shiftKey ? btns.length - 1 : 1)) % btns.length]?.focus();
          }
        };
        onMount(() => {
          document.addEventListener("keydown", onKey, true);
          (box.querySelector<HTMLButtonElement>("button.pri") ?? box.querySelector<HTMLButtonElement>("button.danger") ?? box.querySelector("button"))?.focus();
        });
        onCleanup(() => {
          document.removeEventListener("keydown", onKey, true);
          prevFocus?.focus?.();
        });
        return (
          <div class="scrim dlgs" onMouseDown={(e) => e.target === e.currentTarget && answer(req().cancelId)}>
            <div class="dlg" role="alertdialog" aria-modal="true" aria-labelledby="dlgt" aria-describedby="dlgb" ref={box}>
              <h3 id="dlgt">{req().title}</h3>
              <Show when={req().body}>
                <p id="dlgb">{req().body}</p>
              </Show>
              <div class="da">
                <For each={req().options}>
                  {(o) => (
                    <button class="btn" classList={{ pri: !!o.primary, danger: !!o.danger }} onClick={() => answer(o.id)}>
                      {o.label}
                    </button>
                  )}
                </For>
              </div>
            </div>
          </div>
        );
      }}
    </Show>
  );
}
