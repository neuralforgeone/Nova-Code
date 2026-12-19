// Settings (ctrl ,): the sections in lib/setreg.ts, with search.

import { For, Show, createMemo, createSignal, onCleanup, onMount, type JSX } from "solid-js";
import { searchSections, type SettingsSection } from "../lib/setreg";
import { AgentsSettings } from "./AgentsSettings";
import { AgentExtras } from "./AgentExtras";
import { SkillsSettings } from "./SkillsSettings";
import { McpSettings } from "./McpSettings";
import { HooksSettings } from "./HooksSettings";
import { ScheduledSettings } from "./ScheduledSettings";
import { KeysSettings } from "./KeysSettings";
import { SCROLLBACK } from "../lib/settings";
import { APPROVALS, EFFORTS } from "../../sidecar/protocol.ts";
import { COMPACT, SUBAGENT_MODELS, type SubagentModel } from "../lib/agentcfg";
import { Environments } from "./Environments";
import { Select } from "./Select";
import { Range, Stepper } from "./Controls";
import { GitSettings } from "./GitSettings";
import { BrowserSettings } from "./BrowserSettings";
import { MemorySettings } from "./MemorySettings";
import { Providers } from "./Providers";
import { ACCENTS, LOOKS, type Look } from "../lib/theme";
import { fmtNumber, t } from "../lib/i18n";
import type { AppState } from "../state";
import { AboutSettings, EditorSettings, GeneralSettings, NetworkSettings, NotifySettings, PrivacySettings, RemoteSettings, UsageSettings } from "./MoreSettings";

// Swatches from the design's Appearance section: background, panel, surface.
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
    if (e.key !== "Escape" || app.paletteOpen()) return;
    // Esc in a search box that has text clears it first; the next Esc closes.
    const el = e.target as HTMLElement | null;
    if (el?.classList?.contains("setq") && q()) {
      e.stopPropagation();
      setQ("");
      return;
    }
    app.actions.closeSettings();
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
    <div class="set" role="dialog" aria-label={t("settings")}>
      <nav class="setnav" aria-label={t("settings sections")}>
        <div class="sh">{t("settings")}</div>
        <input
          class="sin setq"
          placeholder={t("search settings")}
          aria-label={t("search settings")}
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
              <div class="sgh">{t(g.name)}</div>
              <For each={g.items}>
                {(it) => (
                  <button aria-current={section() === it.id} onClick={() => setSection(it.id)}>
                    {t(it.title)}
                  </button>
                )}
              </For>
            </>
          )}
        </For>
        <Show when={!found().length}>
          <div class="noresult">{t("No setting matches “{q}”.", { q: q() })}</div>
        </Show>
      </nav>
      <div class="setbody">
        <Show when={section() === "appearance"}>
          <h2>{t("Appearance")}</h2>
          <p class="sub">{t("Saved on this computer and applied right away.")}</p>
          <div class="sr2">
            <div>
              <div class="l">{t("Look")}</div>
              <div class="d">{t("System follows your OS: paper in light mode, soft in dark mode.")}</div>
            </div>
            <div class="looks" role="group" aria-label={t("look")}>
              <For each={[...LOOKS]}>
                {(n) => (
                  <button class="lk" aria-pressed={app.settings().look === n} onClick={() => app.actions.setLook(n)}>
                    <div class="sw" style={{ background: SW[n][0] }}>
                      <i style={{ background: SW[n][1] }} />
                      <i style={{ background: SW[n][2] }} />
                      <i style={{ background: SW[n][1] }} />
                    </div>
                    <span class="nm">
                      {t(n)}
                    </span>
                  </button>
                )}
              </For>
            </div>
          </div>
          <div class="sr2">
            <div>
              <div class="l">{t("Accent")}</div>
              <div class="d">{t("Used only where the agent is active or where you need to act.")}</div>
            </div>
            <div class="seg" role="group" aria-label={t("accent")}>
              <For each={[...ACCENTS]}>
                {(a) => (
                  <button aria-pressed={app.settings().accent === a} onClick={() => app.actions.setAccent(a)}>
                    {t(a)}
                  </button>
                )}
              </For>
            </div>
          </div>
          <div class="sr2">
            <div>
              <div class="l">{t("Motion")}</div>
              <div class="d">
                {t("Panel slides use one 0.52 s ease-out. To switch every animation off, set Motion to reduce in General.")}
              </div>
            </div>
            <button class="btn" onClick={() => setSection("general")}>{t("open General")}</button>
          </div>
          <div class="sr2">
            <div>
              <div class="l">{t("Panel sizes")}</div>
              <div class="d">{t("Double-click any resize handle to reset just that panel.")}</div>
            </div>
            <button class="btn" onClick={app.actions.resetSizes}>
              {t("reset all")}
            </button>
          </div>
          <div class="sr2">
            <div>
              <div class="l">{t("Pane order")}</div>
              <div class="d">{t("Drag a pane by its ⠿ grip to move it, or focus the grip and use the left and right arrow keys. Reset layout puts the panes back in their default order, sizes and visibility.")}</div>
            </div>
            <button class="btn" onClick={app.actions.resetLayout}>
              {t("reset layout")}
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
          <h2>{t("Agent")}</h2>
          <p class="sub">{t("Applies to the open chat right away and to new ones.")}</p>
          <div class="sr2">
            <div>
              <div class="l">{t("Approvals")}</div>
              <div class="d">{t("Ask approves every edit and command; auto edits lets edits apply and asks for commands; full auto asks nothing.")}</div>
            </div>
            <div class="seg" role="group" aria-label={t("approvals")}>
              <For each={[...APPROVALS]}>
                {(m) => (
                  <button aria-pressed={app.settings().agent.approvals === m} onClick={() => app.actions.setApprovals(m)}>
                    {t(m)}
                  </button>
                )}
              </For>
            </div>
          </div>
          <div class="sr2">
            <div>
              <div class="l">{t("Effort")}</div>
              <div class="d">{t("How much the model thinks before it acts. NovaCode defaults to high.")}</div>
            </div>
            <div class="seg" role="group" aria-label={t("effort")}>
              <For each={[...EFFORTS]}>
                {(e) => (
                  <button aria-pressed={app.settings().agent.effort === e} onClick={() => app.actions.setEffort(e)}>
                    {t(e)}
                  </button>
                )}
              </For>
            </div>
          </div>
          <div class="sr2">
            <div>
              <div class="l">{t("Auto-compact at")}</div>
              <div class="d">{t("When the context passes this share of the model's window, older turns are summarized after the run ends. A divider marks it in the chat. /compact does it now.")}</div>
            </div>
            <div class="rng">
              <Range
                aria-label={t("auto-compact threshold")}
                min={COMPACT.min * 100}
                max={COMPACT.max * 100}
                step={1}
                value={Math.round(app.settings().agent.compactAt * 100)}
                onChange={(v) => app.actions.setCompactAt(v / 100)}
              />
              <span>{t("{n}%", { n: Math.round(app.settings().agent.compactAt * 100) })}</span>
            </div>
          </div>
          <div class="sr2">
            <div>
              <div class="l">{t("Spend cap per session")}</div>
              <div class="d">{t("The most US dollars a session may spend. 0 turns the cap off.")}</div>
              <div class="d">{t("Cost and the spend cap are tracked for Claude models only.")}</div>
            </div>
            <input
              type="number"
              min="0"
              step="0.5"
              aria-label={t("Spend cap per session")}
              value={app.settings().agent.spendCap}
              onChange={(e) => app.actions.setSpendCap(Math.max(0, Number(e.currentTarget.value) || 0))}
            />
          </div>
          <div class="sr2">
            <div>
              <div class="l">{t("Subagent model")}</div>
              <div class="d">{t("The model subagents run on when they do not name one.")}</div>
            </div>
            <Select
              aria-label={t("Subagent model")}
              value={app.settings().agent.subagentModel ?? ""}
              onChange={(v) => app.actions.setSubagentModel(v === "" ? null : (v as SubagentModel))}
              options={[{ value: "", label: t("Same as the main model") }, ...SUBAGENT_MODELS.map((m) => ({ value: m, label: t(m) }))]}
            />
          </div>
          <AgentExtras app={app} />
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
        <Show when={section() === "general"}>
          <GeneralSettings app={app} />
        </Show>
        <Show when={section() === "editor"}>
          <EditorSettings app={app} />
        </Show>
        <Show when={section() === "notify"}>
          <NotifySettings app={app} />
        </Show>
        <Show when={section() === "remote"}>
          <RemoteSettings />
        </Show>
        <Show when={section() === "network"}>
          <NetworkSettings app={app} />
        </Show>
        <Show when={section() === "usage"}>
          <UsageSettings app={app} />
        </Show>
        <Show when={section() === "privacy"}>
          <PrivacySettings app={app} />
        </Show>
        <Show when={section() === "about"}>
          <AboutSettings app={app} />
        </Show>
        <Show when={section() === "terminal"}>
          <h2>{t("Terminal")}</h2>
          <p class="sub">{t("The shell applies to new terminals; font and scrollback change open ones too.")}</p>
          <div class="sr2">
            <div>
              <div class="l">{t("Shell")}</div>
              <div class="d">{t("Detected on this computer. Automatic picks PowerShell 7 when it is installed, else Windows PowerShell; zsh or bash on macOS and Linux.")}</div>
            </div>
            <Select
              aria-label={t("shell")}
              value={app.settings().terminal.shell ?? ""}
              onChange={(v) => app.actions.setTerminal({ shell: v || null })}
              options={[
                { value: "", label: app.terms.shells()[0] ? t("automatic ({shell})", { shell: app.terms.shells()[0].name }) : t("automatic") },
                ...app.terms.shells().map((s) => ({ value: s.id, label: s.name })),
              ]}
            />
          </div>
          <div class="sr2">
            <div>
              <div class="l">{t("Font family")}</div>
              <div class="d">
                {t("Tried first, then Geist Mono, then installed Nerd and Powerline fonts (Caskaydia, JetBrains Mono, Meslo, FiraCode…) for prompt icons. A comma list works too. Leave empty for the default.")}
              </div>
            </div>
            <input
              class="sin"
              type="text"
              aria-label={t("terminal font family")}
              placeholder="Geist Mono"
              spellcheck={false}
              value={app.settings().terminal.fontFamily}
              onChange={(e) => app.actions.setTerminal({ fontFamily: e.currentTarget.value.trim() })}
            />
          </div>
          <div class="sr2">
            <div>
              <div class="l">{t("Scrollback")}</div>
              <div class="d">
                {t("Lines each terminal keeps above the screen, {min} to {max}.", { min: fmtNumber(SCROLLBACK.min), max: fmtNumber(SCROLLBACK.max) })}
              </div>
            </div>
            <Stepper
              label={t("scrollback lines")}
              less={t("fewer lines")}
              more={t("more lines")}
              min={SCROLLBACK.min}
              max={SCROLLBACK.max}
              step={500}
              fallback={SCROLLBACK.default}
              value={app.settings().terminal.scrollback}
              onChange={(v) => app.actions.setTerminal({ scrollback: v })}
            />
          </div>
        </Show>
        <Show when={section() === "keys"}>
          <h2>{t("Keyboard shortcuts")}</h2>
          <KeysSettings app={app} />
        </Show>
      </div>
      <button ref={done} class="btn setclose" onClick={app.actions.closeSettings}>
        {t("done")}
      </button>
    </div>
  );
}
