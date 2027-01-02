// The right-click menu for text fields, the editor and terminals (lib/textmenu.ts).
// Items keep the focus where it was (mousedown is prevented), so the selection survives.

import { For, Show, createEffect, on, onCleanup, onMount, type JSX } from "solid-js";
import { t } from "../lib/i18n";
import { displayCombo } from "../lib/keybindings";
import { layer } from "../lib/layers";
import { placeAt } from "../lib/menupos";
import { closeTextMenu, runTextAction, textMenu, type TextAction } from "../lib/textmenu";

const ITEMS: { a: TextAction; label: string; keys: string }[] = [
  { a: "cut", label: "Cut", keys: "ctrl+x" },
  { a: "copy", label: "Copy", keys: "ctrl+c" },
  { a: "paste", label: "Paste", keys: "ctrl+v" },
  { a: "selectAll", label: "Select all", keys: "ctrl+a" },
];

export function TextMenu(): JSX.Element {
  let el: HTMLDivElement | undefined;
  const away = (e: Event) => {
    if (textMenu() && !(e.target instanceof Node && el?.contains(e.target))) closeTextMenu();
  };
  const key = (e: KeyboardEvent) => {
    if (e.key === "Escape" && textMenu()) {
      e.preventDefault();
      e.stopPropagation();
      closeTextMenu();
    }
  };
  onMount(() => {
    document.addEventListener("mousedown", away, true);
    document.addEventListener("keydown", key, true);
    window.addEventListener("blur", closeTextMenu);
    window.addEventListener("resize", closeTextMenu);
    document.addEventListener("scroll", closeTextMenu, true);
  });
  onCleanup(() => {
    document.removeEventListener("mousedown", away, true);
    document.removeEventListener("keydown", key, true);
    window.removeEventListener("blur", closeTextMenu);
    window.removeEventListener("resize", closeTextMenu);
    document.removeEventListener("scroll", closeTextMenu, true);
  });
  const enabled = (a: TextAction) => {
    const m = textMenu();
    if (!m) return false;
    if (a === "cut") return m.canCut;
    if (a === "copy") return m.canCopy;
    return true;
  };
  return (
    <Show when={textMenu()}>
      {(m) => {
        createEffect(on(m, (at) => requestAnimationFrame(() => el?.isConnected && placeAt(el, at.x, at.y))));
        return (
          <div class="pop menu textmenu" ref={(x) => ((el = x), layer())} role="menu" aria-label={t("text actions")} style={{ left: "0px", top: "0px", width: "200px", visibility: "hidden" }}>
            <For each={m().kind === "terminal" ? ITEMS.filter((i) => i.a !== "cut") : ITEMS}>
              {(i) => (
                <button class="it2" role="menuitem" disabled={!enabled(i.a)} onMouseDown={(e) => e.preventDefault()} onClick={() => void runTextAction(m(), i.a)}>
                  {t(i.label)}
                  <span class="k">{displayCombo(i.keys)}</span>
                </button>
              )}
            </For>
          </div>
        );
      }}
    </Show>
  );
}
