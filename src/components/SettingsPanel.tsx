// Settings (ctrl ,): the sections in lib/setreg.ts, with search. The mockup's
// sections that are not here yet are listed in docs/POWER.md.

import { For, Show, createMemo, createSignal, onCleanup, onMount, type JSX } from "solid-js";
import { searchSections, type SettingsSection } from "../lib/setreg";
import { AgentsSettings } from "./AgentsSettings";
import { SkillsSettings } from "./SkillsSettings";
import { McpSettings } from "./McpSettings";
import { HooksSettings } from "./HooksSettings";
import { ScheduledSettings } from "./ScheduledSettings";
import { displayCombo } from "../lib/keybindings";
import { SCROLLBACK } from "../lib/settings";
import { APPROVALS, EFFORTS } from "../../sidecar/protocol.ts";
import { COMPACT } from "../lib/agentcfg";
import { Environments } from "./Environments";
import { GitSettings } from "./GitSettings";
import { BrowserSettings } from "./BrowserSettings";
import { MemorySettings } from "./MemorySettings";
import { Providers } from "./Providers";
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
  const section = app.settingsSection;
  const setSection = app.setSettingsSection;
  void app.terms.loadShells();
  const prevFocus = document.activeElement as HTMLElement | null;
  let done!: HTMLButtonElement;
  const [q, setQ] = createSignal("");
  const found = createMemo(() => searchSections(q()));
  const groups = createMemo(() => {
    const out: { name: string; items: SettingsSection[] }[] = [];
    for (const it of found()) {
      const g = out.find((x) => x.name === it.group);
      if (g) g.items.push(it);
      else out.push({ name: it.group, items: [it] });
    }
    return out;
  });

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
        <input
          class="sin setq"
          placeholder="search settings"
          aria-label="search settings"
          value={q()}
          onInput={(e) => setQ(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && found()[0]) setSection(found()[0].id);
            if (e.key === "Escape" && q()) {
              e.stopPropagation();
              setQ("");
            }
          }}
        />
        <For each={groups()}>
          {(g) => (
            <>
              <div class="sgh">{g.name}</div>
              <For each={g.items}>
                {(it) => (
                  <button aria-current={section() === it.id} onClick={() => setSection(it.id)}>
                    {it.title}
                  </button>
                )}
              </For>
            </>
          )}
        </For>
        <Show when={!found().length}>
          <div class="noresult">No setting matches “{q()}”.</div>
        </Show>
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
        <Show when={section() === "browser"}>
          <BrowserSettings app={app} />
        </Show>
        <Show when={section() === "git"}>
          <GitSettings app={app} />
        </Show>
        <Show when={section() === "envs"}>
          <Environments app={app} />
        </Show>
        <Show when={section() === "memory"}>
          <MemorySettings app={app} />
        </Show>
        <Show when={section() === "providers"}>
          <Providers app={app} />
        </Show>
        <Show when={section() === "agent"}>
          <h2>Agent</h2>
          <p class="sub">Applies to the open chat right away and to new ones.</p>
          <div class="sr2">
            <div>
              <div class="l">Approvals</div>
              <div class="d">Ask approves every edit and command; auto edits lets edits apply and asks for commands; full auto asks nothing.</div>
            </div>
            <div class="seg" role="group" aria-label="approvals">
              <For each={[...APPROVALS]}>
                {(m) => (
                  <button aria-pressed={app.settings().agent.approvals === m} onClick={() => app.actions.setApprovals(m)}>
                    {m}
                  </button>
                )}
              </For>
            </div>
          </div>
          <div class="sr2">
            <div>
              <div class="l">Effort</div>
              <div class="d">How much the model thinks before it acts. NovaCode defaults to high.</div>
            </div>
            <div class="seg" role="group" aria-label="effort">
              <For each={[...EFFORTS]}>
                {(e) => (
                  <button aria-pressed={app.settings().agent.effort === e} onClick={() => app.actions.setEffort(e)}>
                    {e}
                  </button>
                )}
              </For>
            </div>
          </div>
          <div class="sr2">
            <div>
              <div class="l">Auto-compact at</div>
              <div class="d">When the context passes this share of the model's window, older turns are summarized after the run ends. A divider marks it in the chat. /compact does it now.</div>
            </div>
            <div class="rng">
              <input
                type="range"
                aria-label="auto-compact threshold"
                min={COMPACT.min * 100}
                max={COMPACT.max * 100}
                step={1}
                value={Math.round(app.settings().agent.compactAt * 100)}
                onChange={(e) => app.actions.setCompactAt(Number(e.currentTarget.value) / 100)}
              />
              <span>{Math.round(app.settings().agent.compactAt * 100)}%</span>
            </div>
          </div>
        </Show>
        <Show when={section() === "agents"}>
          <AgentsSettings app={app} />
        </Show>
        <Show when={section() === "skills"}>
          <SkillsSettings app={app} />
        </Show>
        <Show when={section() === "mcp"}>
          <McpSettings app={app} />
        </Show>
        <Show when={section() === "hooks"}>
          <HooksSettings app={app} />
        </Show>
        <Show when={section() === "scheduled"}>
          <ScheduledSettings app={app} />
        </Show>
        <Show when={section() === "terminal"}>
          <h2>Terminal</h2>
          <p class="sub">The shell applies to new terminals; font and scrollback change open ones too.</p>
          <div class="sr2">
            <div>
              <div class="l">Shell</div>
              <div class="d">Detected on this computer. Automatic picks PowerShell 7 when it is installed, else Windows PowerShell; zsh or bash on macOS and Linux.</div>
            </div>
            <select
              class="sin"
              aria-label="shell"
              value={app.settings().terminal.shell ?? ""}
              onChange={(e) => app.actions.setTerminal({ shell: e.currentTarget.value || null })}
            >
              <option value="">automatic{app.terms.shells()[0] ? ` (${app.terms.shells()[0].name})` : ""}</option>
              <For each={app.terms.shells()}>{(s) => <option value={s.id}>{s.name}</option>}</For>
            </select>
          </div>
          <div class="sr2">
            <div>
              <div class="l">Font family</div>
              <div class="d">
                Tried first, then Geist Mono, then installed Nerd and Powerline fonts (Caskaydia, JetBrains Mono, Meslo, FiraCode…) for prompt icons. A comma list works too. Leave empty for the default.
              </div>
            </div>
            <input
              class="sin"
              type="text"
              aria-label="terminal font family"
              placeholder="Geist Mono"
              spellcheck={false}
              value={app.settings().terminal.fontFamily}
              onChange={(e) => app.actions.setTerminal({ fontFamily: e.currentTarget.value.trim() })}
            />
          </div>
          <div class="sr2">
            <div>
              <div class="l">Scrollback</div>
              <div class="d">
                Lines each terminal keeps above the screen, {SCROLLBACK.min.toLocaleString("en")} to {SCROLLBACK.max.toLocaleString("en")}.
              </div>
            </div>
            <input
              class="sin num"
              type="number"
              aria-label="scrollback lines"
              min={SCROLLBACK.min}
              max={SCROLLBACK.max}
              step={500}
              value={app.settings().terminal.scrollback}
              onChange={(e) => {
                const n = Math.round(Number(e.currentTarget.value));
                const v = Number.isFinite(n) ? Math.min(SCROLLBACK.max, Math.max(SCROLLBACK.min, n)) : SCROLLBACK.default;
                e.currentTarget.value = String(v);
                app.actions.setTerminal({ scrollback: v });
              }}
            />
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
