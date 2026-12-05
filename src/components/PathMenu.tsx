// The right-click menu for a path in the chat (lib/pathmenu.ts): show it in its folder,
// open it in NovaCode's editor, VS Code or Notepad, or copy it.

import { For, Show, onCleanup, onMount, type JSX } from "solid-js";
import { t } from "../lib/i18n";
import { layer } from "../lib/layers";
import { closePathMenu, pathApi, pathError, pathMenu, type PathMenuState } from "../lib/pathmenu";
import { isMac } from "../lib/platform";
import { toast } from "../lib/toast";
import type { AppState } from "../state";

type Item = { id: string; label: string; show: (m: PathMenuState) => boolean; run: (m: PathMenuState) => Promise<unknown> | void };

export function PathMenu(props: { app: AppState }): JSX.Element {
  const app = props.app;
  let el: HTMLDivElement | undefined;
  const attempt = (p: Promise<unknown>) => void p.catch((e) => toast(pathError(e)));
  const winOrMac = () => isMac() || navigator.userAgent.includes("Windows");
  const ITEMS: Item[] = [
    { id: "reveal", label: isMac() ? "Show in Finder" : "Show in folder", show: () => true, run: (m) => attempt(pathApi.reveal(m.abs)) },
    {
      id: "editor",
      label: "Open in the editor",
      show: (m) => !!m.rel,
      run: (m) => {
        if (app.chatFocus()) app.setChatFocus(false);
        void app.ws.openAt(m.rel!, m.line);
      },
    },
    { id: "vscode", label: "Open in VS Code", show: () => true, run: (m) => attempt(pathApi.openIn(m.abs, "vscode")) },
    { id: "notepad", label: isMac() ? "Open in TextEdit" : "Open in Notepad", show: winOrMac, run: (m) => attempt(pathApi.openIn(m.abs, "notepad")) },
    {
      id: "copy",
      label: "Copy path",
      show: () => true,
      run: (m) =>
        void navigator.clipboard?.writeText(m.abs).then(
          () => toast(t("Path copied")),
          () => toast(t("Could not copy")),
        ),
    },
  ];
  const away = (e: Event) => {
    if (pathMenu() && !(e.target instanceof Node && el?.contains(e.target))) closePathMenu();
  };
  const key = (e: KeyboardEvent) => {
    if (e.key === "Escape" && pathMenu()) {
      e.preventDefault();
      e.stopPropagation();
      closePathMenu();
    }
  };
  onMount(() => {
    document.addEventListener("mousedown", away, true);
    document.addEventListener("keydown", key, true);
    window.addEventListener("blur", closePathMenu);
    window.addEventListener("resize", closePathMenu);
    document.addEventListener("scroll", closePathMenu, true);
  });
  onCleanup(() => {
    document.removeEventListener("mousedown", away, true);
    document.removeEventListener("keydown", key, true);
    window.removeEventListener("blur", closePathMenu);
    window.removeEventListener("resize", closePathMenu);
    document.removeEventListener("scroll", closePathMenu, true);
  });
  return (
    <Show when={pathMenu()}>
      {(m) => {
        const items = () => ITEMS.filter((i) => i.show(m()));
        // Kept on screen: flipped left or up near the right and bottom edges.
        const W = 220;
        const left = () => Math.max(8, Math.min(m().x, window.innerWidth - W - 8));
        const top = () => {
          const h = items().length * 30 + 10;
          return Math.max(8, m().y + h > window.innerHeight - 8 ? m().y - h : m().y);
        };
        return (
          <div class="pop menu textmenu" ref={(x) => ((el = x), layer())} role="menu" aria-label={t("path actions")} style={{ left: `${left()}px`, top: `${top()}px`, width: `${W}px` }}>
            <For each={items()}>
              {(i) => (
                <button
                  class="it2"
                  role="menuitem"
                  onClick={() => {
                    const cur = m();
                    closePathMenu();
                    void i.run(cur);
                  }}
                >
                  {t(i.label)}
                </button>
              )}
            </For>
          </div>
        );
      }}
    </Show>
  );
}
