// Custom title bar (decorations are off; macOS keeps its own window buttons). Empty stretches carry data-tauri-drag-region
// so the window drags from them; Tauri only drags from the element that has the attribute.

import { For, Show, createResource, createSignal, onCleanup, type JSX } from "solid-js";
import { displayCombo } from "../lib/keybindings";
import { folderName } from "../lib/paths";
import { inTauri, isMac, windowControls } from "../lib/platform";
import { t } from "../lib/i18n";
import { zoomOf } from "../lib/menupos";
import { layer } from "../lib/layers";
import type { AppState } from "../state";
import { resizeEdge } from "../lib/layout";
import { folderName as basename } from "../lib/paths";
import { Icon } from "./Icon";
import { missingPaths } from "../lib/recent";

/** "C:\Users\me\code\nova-api" → "…\code\nova-api": enough to tell two same-named folders apart. */
function shortPath(p: string): string {
  const sep = p.includes("\\") ? "\\" : "/";
  const parts = p.split(/[\\/]+/).filter(Boolean);
  return parts.length > 3 ? `…${sep}${parts.slice(-3, -1).join(sep)}` : parts.slice(0, -1).join(sep);
}

export function TitleBar(props: { app: AppState }): JSX.Element {
  const app = props.app;
  const l = () => app.layout();
  /** What the dot on the project button says: a failure first. */
  const elsewhere = () => ([...app.unseen().values()].includes("failed") ? t("a session failed in another project") : t("a session finished in another project"));
  /** The panel icons show the pane on the side of the editor it is on now (panes can be moved by their grip). */
  const side = (c: "sessions" | "convo") => (resizeEdge(l().order, c) === "r" ? "pleft" : "pright");
  const [projOpen, setProjOpen] = createSignal(false);
  // Checked when the project menu opens: a deleted folder shows as missing, with "remove".
  const [missing] = createResource(() => (projOpen() ? app.settings().recentProjects : null), missingPaths);
  let projBtn!: HTMLButtonElement;
  const hint = (id: string) => {
    const c = app.keys.comboFor(id);
    return c ? ` (${displayCombo(c)})` : "";
  };

  const closeOnOutside = (e: MouseEvent) => {
    if (!(e.target as HTMLElement).closest(".projpop, .proj")) setProjOpen(false);
  };
  const closeOnEsc = (e: KeyboardEvent) => {
    if (e.key === "Escape" && projOpen()) {
      setProjOpen(false);
      projBtn.focus();
    }
  };
  document.addEventListener("mousedown", closeOnOutside);
  document.addEventListener("keydown", closeOnEsc);
  onCleanup(() => {
    document.removeEventListener("mousedown", closeOnOutside);
    document.removeEventListener("keydown", closeOnEsc);
  });

  const projPos = () => {
    if (!projBtn) return {};
    const r = projBtn.getBoundingClientRect();
    const zoom = zoomOf(projBtn);
    return { left: `${r.left / zoom}px`, top: `${(r.bottom + 6) / zoom}px` };
  };

  // Double-click on an empty stretch maximizes or restores (Windows convention).
  // Tauri's drag handler starts a window drag on the first press, and the system
  // then loses the click count, so the second press is counted here. This runs on
  // the bar, before Tauri's document handler; buttons never carry the attribute.
  // The state at the first press decides, so a second toggle from elsewhere cannot undo it.
  let lastDown = { t: 0, x: 0, y: 0, max: false };
  const onBarDown = (e: MouseEvent) => {
    if (e.button !== 0 || !(e.target as HTMLElement).hasAttribute?.("data-tauri-drag-region")) return;
    const now = performance.now();
    if (now - lastDown.t < 500 && Math.abs(e.clientX - lastDown.x) < 6 && Math.abs(e.clientY - lastDown.y) < 6) {
      const wasMax = lastDown.max;
      lastDown = { t: 0, x: 0, y: 0, max: false };
      e.preventDefault();
      e.stopPropagation();
      void windowControls.setMaximized(!wasMax);
      return;
    }
    lastDown = { t: now, x: e.clientX, y: e.clientY, max: app.maximized() };
  };

  return (
    <header class="bar" classList={{ mac: isMac() && inTauri() }} data-tauri-drag-region ref={(el) => el.addEventListener("mousedown", onBarDown)}>
      <div class="side" data-tauri-drag-region>
        <span class="word" data-tauri-drag-region>
          novacode
        </span>
        <button
          ref={projBtn}
          class="proj"
          aria-haspopup="menu"
          aria-expanded={projOpen()}
          aria-label={app.unseen().size ? `${app.projectRoot() ? basename(app.projectRoot()!) : t("no project")}${app.ws.branch() ? ` ${app.ws.branch()}` : ""} · ${elsewhere()}` : undefined}
          data-tip={app.unseen().size ? elsewhere() : undefined}
          onClick={() => setProjOpen(!projOpen())}
        >
          <span class="pn">{app.projectRoot() ? basename(app.projectRoot()!) : t("no project")}</span>
          <Show when={app.ws.branch()}>
            <span class="br">{app.ws.branch()}</span>
          </Show>
          <Show when={app.unseen().size}>
            <span class="unseen" aria-hidden="true" />
          </Show>
          <span aria-hidden="true">▾</span>
        </button>
        <Show when={projOpen()}>
          <div class="pop menu projpop" ref={(el) => layer(el)} role="menu" aria-label={t("projects")} style={projPos()}>
            <Show when={app.settings().recentProjects.length}>
              <div class="h">{t("recent")}</div>
              <For each={app.settings().recentProjects}>
                {(p) => (
                  <div class="rrow">
                    <button
                      class="it2"
                      classList={{ gone: !!missing()?.has(p) }}
                      role="menuitem"
                      data-tip={p}
                      aria-current={app.projectRoot() === p}
                      disabled={!!missing()?.has(p)}
                      onClick={() => {
                        setProjOpen(false);
                        if (app.projectRoot() !== p) void app.actions.openProjectPath(p);
                      }}
                    >
                      <span class="rn">
                        {folderName(p)}
                        <Show when={app.unseen().get(p)}>
                          {(st) => <span class="tag2">{st() === "failed" ? t("failed") : t("finished")}</span>}
                        </Show>
                      </span>
                      <span class="k rp">{missing()?.has(p) ? t("missing") : app.projectRoot() === p ? t("open") : shortPath(p)}</span>
                    </button>
                    <button class="rx" aria-label={t("remove {name} from recent", { name: folderName(p) })} data-tip={t("remove from recent")} onClick={() => app.actions.forgetRecent(p)}>
                      <Icon name="close" size={12} />
                    </button>
                  </div>
                )}
              </For>
              <hr />
            </Show>
            <button
              class="it2"
              role="menuitem"
              onClick={() => {
                setProjOpen(false);
                void app.actions.openFolder();
              }}
            >
              {t("Open folder…")}<span class="k">{displayCombo(app.keys.comboFor("project.open") ?? "")}</span>
            </button>
            <Show when={app.ws.project()}>
              <button
                class="it2"
                role="menuitem"
                onClick={() => {
                  setProjOpen(false);
                  void app.actions.closeProject();
                }}
              >
                {t("Close project")}
              </button>
            </Show>
            <button
              class="it2"
              role="menuitem"
              onClick={() => {
                setProjOpen(false);
                app.setCloneOpen(true);
              }}
            >
              {t("Clone from GitHub…")}
            </button>
          </div>
        </Show>
      </div>
      <button class="cmdc" onClick={app.actions.openPalette}>
        <Icon name="search" size={14} />
        <span>{t("Search commands")}</span>
        <kbd>{displayCombo(app.keys.comboFor("palette.open") ?? "ctrl+k")}</kbd>
      </button>
      <div class="side end" data-tauri-drag-region>
        <div class="win view" role="group" aria-label={t("view")}>
          <button
            aria-label={t("toggle sidebar")}
            data-tip={`${t("sessions and explorer")}${hint("view.toggleSidebar")}`}
            aria-pressed={l().sidebarOpen}
            onClick={() => app.actions.toggle("sidebar")}
          >
            <Icon name={side("sessions")} />
          </button>
          <button
            aria-label={t("toggle bottom panel")}
            data-tip={`${t("terminal panel")}${hint("view.toggleBottom")}`}
            aria-pressed={l().bottomOpen}
            onClick={() => app.actions.toggle("bottom")}
          >
            <Icon name="pbottom" />
          </button>
          <button aria-label={t("toggle chat")} data-tip={t("chat")} aria-pressed={l().chatOpen} onClick={() => app.actions.toggle("chat")}>
            <Icon name={side("convo")} />
          </button>
        </div>
        <Show when={!isMac()}>
          <div class="win" role="group" aria-label={t("window")}>
            <button aria-label={t("minimize")} data-tip={t("minimize")} onClick={() => void windowControls.minimize()}>
              <Icon name="min" size={14} />
            </button>
            <button
              aria-label={app.maximized() ? t("restore") : t("maximize")}
              data-tip={app.maximized() ? t("restore") : t("maximize")}
              onClick={() => void windowControls.toggleMaximize()}
            >
              <Icon name={app.maximized() ? "restore" : "max"} size={14} />
            </button>
            <button class="close" aria-label={t("close")} data-tip={t("close")} onClick={() => void windowControls.close()}>
              <Icon name="close" size={14} />
            </button>
          </div>
        </Show>
      </div>
    </header>
  );
}
