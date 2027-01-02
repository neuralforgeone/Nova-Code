// Right-click menu for paths and addresses in the chat.

import { For, Show, onCleanup, onMount, type JSX } from "solid-js";
import { t } from "../lib/i18n";
import { layer } from "../lib/layers";
import { closePathMenu, pathApi, pathError, pathMenu, type PathMenuState } from "../lib/pathmenu";
import { isMac } from "../lib/platform";
import { toast } from "../lib/toast";
import type { AppState } from "../state";

export function PathMenu(props: { app: AppState }): JSX.Element {
  const app = props.app;
  let el: HTMLDivElement | undefined;
  const attempt = (p: Promise<unknown>) => void p.catch((e) => toast(pathError(e)));
  const root = () => app.ws.project()?.root ?? null;
  const copy = (text: string, done: string) =>
    void navigator.clipboard?.writeText(text).then(
      () => toast(done),
      () => toast(t("Could not copy")),
    );
  const edit = (path: string, line: number) => {
    if (app.chatFocus()) app.setChatFocus(false);
    void app.ws.openAt(path, line);
  };
  /** Menu items for the clicked path or address. */
  const itemsFor = (m: PathMenuState): { label: string; run: () => void }[] =>
    m.url !== undefined
      ? [
          { label: t("Open in your browser"), run: () => attempt(app.browser.openExternal(m.url)) },
          { label: t("Open in NovaCode's browser"), run: () => attempt(app.browser.go(m.url)) },
          { label: t("Copy address"), run: () => copy(m.url, t("Address copied")) },
        ]
      : [
          { label: isMac() ? t("Show in Finder") : t("Show in folder"), run: () => attempt(pathApi.reveal(m.abs, root())) },
          ...(m.rel ? [{ label: t("Open in the editor"), run: () => edit(m.rel!, m.line) }] : []),
          { label: t("Open in VS Code"), run: () => attempt(pathApi.openIn(m.abs, "vscode", root())) },
          ...(isMac() || navigator.userAgent.includes("Windows") ? [{ label: isMac() ? t("Open in TextEdit") : t("Open in Notepad"), run: () => attempt(pathApi.openIn(m.abs, "notepad", root())) }] : []),
          { label: t("Copy path"), run: () => copy(m.abs, t("Path copied")) },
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
        const items = () => itemsFor(m());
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
                    closePathMenu();
                    i.run();
                  }}
                >
                  {i.label}
                </button>
              )}
            </For>
          </div>
        );
      }}
    </Show>
  );
}
