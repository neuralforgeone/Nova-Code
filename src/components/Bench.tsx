// Center column: editor tabs and editor area on top, the bottom panel
// (Terminal / Agents / Status) below. The bottom panel slides by animating the
// column's grid rows; its height comes from the layout state.

import { Match, Switch, type JSX } from "solid-js";
import { displayCombo } from "../lib/keybindings";
import { LIMITS, bottomMax } from "../lib/layout";
import { inTauri } from "../lib/platform";
import type { BottomTab } from "../lib/settings";
import type { AppState } from "../state";
import { Icon } from "./Icon";
import { Resizer } from "./Resizer";

const TABS: [BottomTab, string][] = [
  ["terminal", "Terminal"],
  ["agents", "Agents"],
  ["status", "Status"],
];

export function Editor(props: { app: AppState }): JSX.Element {
  const app = props.app;
  const row = (id: string, label: string) => (
    <button onClick={() => app.commands.run(id)}>
      <span>{label}</span>
      <kbd>{displayCombo(app.keys.comboFor(id) ?? "")}</kbd>
    </button>
  );
  return (
    <>
      <div class="etabs" role="tablist" aria-label="open editors">
        <button class="etab" role="tab" aria-selected="true">
          <span>Welcome</span>
        </button>
      </div>
      <div class="editor" role="tabpanel" aria-label="welcome">
        <div class="welcome">
          <h2>No file open</h2>
          <p>Projects, files and the editor arrive in M1. Everything in this window already responds to the keyboard.</p>
          <div class="keys">
            {row("palette.open", "Search commands")}
            {row("view.toggleSidebar", "Toggle left sidebar")}
            {row("view.toggleBottom", "Toggle bottom panel")}
            {row("settings.open", "Open settings")}
          </div>
        </div>
      </div>
    </>
  );
}

export function BottomPanel(props: { app: AppState; onDragging: (on: boolean) => void }): JSX.Element {
  const app = props.app;
  const tab = () => app.settings().bottomTab;
  const open = () => app.layout().bottomOpen;

  const onTabKey = (e: KeyboardEvent) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const i = TABS.findIndex((t) => t[0] === tab());
    const next = TABS[(i + (e.key === "ArrowRight" ? 1 : TABS.length - 1)) % TABS.length][0];
    app.actions.setBottomTab(next);
    (e.currentTarget as HTMLElement).querySelector<HTMLElement>(`[data-t="${next}"]`)?.focus();
  };

  return (
    <div class="bpanel" classList={{ gone: !open() }} inert={!open()} aria-hidden={!open()}>
      <Resizer
        edge="top"
        label="resize the bottom panel"
        hidden={!open()}
        size={() => app.bottom()}
        min={LIMITS.bottom.min}
        max={() => bottomMax(app.benchH())}
        onResize={(v, commit) => app.actions.resizeBottom(v, commit)}
        onReset={() => app.actions.resetPanel("bottom")}
        onDragging={props.onDragging}
      />
      <div class="btabs" role="tablist" aria-label="panel" onKeyDown={onTabKey}>
        {TABS.map(([t, label]) => (
          <button
            class="btab"
            role="tab"
            data-t={t}
            aria-selected={tab() === t}
            tabIndex={tab() === t ? 0 : -1}
            onClick={() => app.actions.setBottomTab(t)}
          >
            {label}
          </button>
        ))}
        <span class="sp" />
        <button
          class="ibtn2"
          aria-label="hide panel"
          title={`hide panel (${displayCombo(app.keys.comboFor("view.toggleBottom") ?? "")})`}
          onClick={() => app.actions.show("bottom", false)}
        >
          <Icon name="close" size={14} />
        </button>
      </div>
      <div class="bbody" role="tabpanel" aria-label={tab()}>
        <Switch>
          <Match when={tab() === "terminal"}>
            <div class="term">
              <span class="pr">~ $</span> terminal arrives in M1 (xterm.js and a real PTY)
            </div>
          </Match>
          <Match when={tab() === "agents"}>
            <div class="empty sm">
              <b>No agents running</b>
              Subagents and parallel runs show up here as a tree.
              <div class="ms">arrives in M2</div>
            </div>
          </Match>
          <Match when={tab() === "status"}>
            <dl class="diag">
              <dt>version</dt>
              <dd>0.1.0 (M0)</dd>
              <dt>shell</dt>
              <dd>{inTauri() ? "Tauri 2" : "browser preview"}</dd>
              <dt>look</dt>
              <dd>
                {app.settings().look}
                {app.settings().look === "system" ? ` (showing ${app.look()})` : ""} · {app.settings().accent}
              </dd>
              <dt>telemetry</dt>
              <dd>none: NovaCode sends nothing</dd>
              <dt>settings</dt>
              <dd>{app.saveState()}</dd>
            </dl>
          </Match>
        </Switch>
      </div>
    </div>
  );
}
