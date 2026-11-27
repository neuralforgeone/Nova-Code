// Custom title bar (decorations are off). Left to right: wordmark and project
// switcher, centered search, the three panel toggles, a separator, then the
// window controls. Empty stretches carry data-tauri-drag-region so the window
// drags from them; Tauri only drags from the element that has the attribute.

import { For, Show, createSignal, onCleanup, type JSX } from "solid-js";
import { displayCombo } from "../lib/keybindings";
import { folderName } from "../lib/paths";
import { windowControls } from "../lib/platform";
import type { AppState } from "../state";
import { folderName as basename } from "../lib/paths";
import { Icon } from "./Icon";

/** "C:\Users\me\code\nova-api" → "…\code\nova-api": enough to tell two same-named folders apart. */
function shortPath(p: string): string {
  const sep = p.includes("\\") ? "\\" : "/";
  const parts = p.split(/[\\/]+/).filter(Boolean);
  return parts.length > 3 ? `…${sep}${parts.slice(-3, -1).join(sep)}` : parts.slice(0, -1).join(sep);
}

export function TitleBar(props: { app: AppState }): JSX.Element {
  const app = props.app;
  const l = () => app.layout();
  const [projOpen, setProjOpen] = createSignal(false);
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
    const r = projBtn?.getBoundingClientRect();
    return r ? { left: `${r.left}px`, top: `${r.bottom + 6}px` } : {};
  };

  return (
    <header class="bar" data-tauri-drag-region>
      <div class="side" data-tauri-drag-region>
        <span class="word" data-tauri-drag-region>
          novacode
        </span>
        <button
          ref={projBtn}
          class="proj"
          aria-label="switch project"
          aria-haspopup="menu"
          aria-expanded={projOpen()}
          onClick={() => setProjOpen(!projOpen())}
        >
          <span class="pn">{app.projectRoot() ? basename(app.projectRoot()!) : "no project"}</span>
          <Show when={app.ws.branch()}>
            <span class="br">{app.ws.branch()}</span>
          </Show>
          <span aria-hidden="true">▾</span>
        </button>
        <Show when={projOpen()}>
          <div class="pop menu projpop" role="menu" aria-label="projects" style={projPos()}>
            <Show when={app.settings().recentProjects.length}>
              <div class="h">recent</div>
              <For each={app.settings().recentProjects}>
                {(p) => (
                  <div class="rrow">
                    <button
                      class="it2"
                      role="menuitem"
                      title={p}
                      aria-current={app.projectRoot() === p}
                      onClick={() => {
                        setProjOpen(false);
                        if (app.projectRoot() !== p) void app.actions.openProjectPath(p);
                      }}
                    >
                      <span class="rn">{folderName(p)}</span>
                      <span class="k rp">{app.projectRoot() === p ? "open" : shortPath(p)}</span>
                    </button>
                    <button class="rx" aria-label={`remove ${folderName(p)} from recent`} title="remove from recent" onClick={() => app.actions.forgetRecent(p)}>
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
              Open folder…<span class="k">{displayCombo(app.keys.comboFor("project.open") ?? "")}</span>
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
                Close project
              </button>
            </Show>
            <button class="it2" role="menuitem" disabled>
              Clone from GitHub…<span class="k">arrives later</span>
            </button>
          </div>
        </Show>
      </div>
      <button class="cmdc" onClick={app.actions.openPalette} aria-label="search commands">
        <Icon name="search" size={14} />
        <span>Search commands</span>
        <kbd>{displayCombo(app.keys.comboFor("palette.open") ?? "ctrl+k")}</kbd>
      </button>
      <div class="side end" data-tauri-drag-region>
        <div class="win view" role="group" aria-label="view">
          <button
            aria-label="toggle sidebar"
            title={`sessions and explorer${hint("view.toggleSidebar")}`}
            aria-pressed={l().sidebarOpen}
            onClick={() => app.actions.toggle("sidebar")}
          >
            <Icon name="pleft" />
          </button>
          <button
            aria-label="toggle bottom panel"
            title={`terminal panel${hint("view.toggleBottom")}`}
            aria-pressed={l().bottomOpen}
            onClick={() => app.actions.toggle("bottom")}
          >
            <Icon name="pbottom" />
          </button>
          <button aria-label="toggle chat" title="chat" aria-pressed={l().chatOpen} onClick={() => app.actions.toggle("chat")}>
            <Icon name="pright" />
          </button>
        </div>
        <div class="win" role="group" aria-label="window">
          <button aria-label="minimize" title="minimize" onClick={() => void windowControls.minimize()}>
            <Icon name="min" size={14} />
          </button>
          <button
            aria-label={app.maximized() ? "restore" : "maximize"}
            title={app.maximized() ? "restore" : "maximize"}
            onClick={() => void windowControls.toggleMaximize()}
          >
            <Icon name={app.maximized() ? "restore" : "max"} size={14} />
          </button>
          <button class="close" aria-label="close" title="close" onClick={() => void windowControls.close()}>
            <Icon name="close" size={14} />
          </button>
        </div>
      </div>
    </header>
  );
}
