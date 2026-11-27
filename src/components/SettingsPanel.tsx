// Settings stub (ctrl ,): Appearance and Keyboard shortcuts only. The full
// 15-section settings page from the mockup comes in later milestones.

import { For, Show, createSignal, onCleanup, onMount, type JSX } from "solid-js";
import { displayCombo } from "../lib/keybindings";
import { ACCENTS, LOOKS, type Look } from "../lib/theme";
import type { AppState } from "../state";

// Swatches from the mockup's Appearance section: background, panel, surface.
const SW: Record<Look, [string, string, string]> = {
  soft: ["#0c0c0e", "#18181b", "#232328"],
  hard: ["#000", "#0a0a09", "#1c1c1a"],
  paper: ["#e8e2d5", "#f3eee4", "#faf7f0"],
  system: ["linear-gradient(90deg,#0c0c0e 50%,#e8e2d5 50%)", "#18181b", "#f3eee4"],
};

export function SettingsPanel(props: { app: AppState }): JSX.Element {
  const app = props.app;
  const [section, setSection] = createSignal<"appearance" | "keys">("appearance");
  const prevFocus = document.activeElement as HTMLElement | null;
  let done!: HTMLButtonElement;

  // Capture phase: runs before the palette's own Esc handler, so an Esc meant
  // for the palette (open on top of settings) leaves settings open.
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape" && !app.paletteOpen()) app.actions.closeSettings();
  };
  onMount(() => {
    document.addEventListener("keydown", onKey, true);
    done.focus();
  });
  onCleanup(() => {
    document.removeEventListener("keydown", onKey, true);
    prevFocus?.focus?.();
  });

  return (
    <div class="set" role="dialog" aria-label="settings">
      <nav class="setnav" aria-label="settings sections">
        <div class="sh">settings</div>
        <div class="sgh">GENERAL</div>
        <button aria-current={section() === "appearance"} onClick={() => setSection("appearance")}>
          Appearance
        </button>
        <button aria-current={section() === "keys"} onClick={() => setSection("keys")}>
          Keyboard shortcuts
        </button>
      </nav>
      <div class="setbody">
        <Show when={section() === "appearance"}>
          <h2>Appearance</h2>
          <p class="sub">Saved on this computer and applied right away.</p>
          <div class="sr2">
            <div>
              <div class="l">Look</div>
              <div class="d">System follows your OS: paper in light mode, soft in dark mode.</div>
            </div>
            <div class="looks" role="group" aria-label="look">
              <For each={[...LOOKS]}>
                {(n) => (
                  <button class="lk" aria-pressed={app.settings().look === n} onClick={() => app.actions.setLook(n)}>
                    <div class="sw" style={{ background: SW[n][0] }}>
                      <i style={{ background: SW[n][1] }} />
                      <i style={{ background: SW[n][2] }} />
                      <i style={{ background: SW[n][1] }} />
                    </div>
                    <span class="nm">
                      {n}
                    </span>
                  </button>
                )}
              </For>
            </div>
          </div>
          <div class="sr2">
            <div>
              <div class="l">Accent</div>
              <div class="d">Used only where the agent is active or where you need to act.</div>
            </div>
            <div class="seg" role="group" aria-label="accent">
              <For each={[...ACCENTS]}>
                {(a) => (
                  <button aria-pressed={app.settings().accent === a} onClick={() => app.actions.setAccent(a)}>
                    {a}
                  </button>
                )}
              </For>
            </div>
          </div>
          <div class="sr2">
            <div>
              <div class="l">Motion</div>
              <div class="d">
                Panel slides use one 0.52 s ease-out. Turn on "reduce motion" in your OS to switch every animation off.
              </div>
            </div>
            <span class="d">follows the OS</span>
          </div>
          <div class="sr2">
            <div>
              <div class="l">Panel sizes</div>
              <div class="d">Double-click any resize handle to reset just that panel.</div>
            </div>
            <button class="btn" onClick={app.actions.resetSizes}>
              reset all
            </button>
          </div>
        </Show>
        <Show when={section() === "keys"}>
          <h2>Keyboard shortcuts</h2>
          <p class="sub">On macOS, ctrl means ⌘. Changing shortcuts comes in a later milestone.</p>
          <div class="tbl">
            <For each={app.keys.list()}>
              {([combo, id]) => (
                <div class="tr2">
                  <span class="a1">{app.commands.get(id)?.title ?? id}</span>
                  <span>
                    <kbd>{displayCombo(combo)}</kbd>
                  </span>
                </div>
              )}
            </For>
          </div>
        </Show>
      </div>
      <button ref={done} class="btn setclose" onClick={app.actions.closeSettings}>
        done
      </button>
    </div>
  );
}
