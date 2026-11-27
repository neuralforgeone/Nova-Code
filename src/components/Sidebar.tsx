// Left sidebar: New session, the Sessions / Explorer / Changes switch, and the
// bottom links. Explorer and Changes show the current session's folder.

import { Match, Show, Switch, type JSX } from "solid-js";
import type { SidebarView } from "../lib/settings";
import type { AppState } from "../state";
import { Changes } from "./Changes";
import { Explorer } from "./Explorer";
import { Icon, type IconName } from "./Icon";
import { SessionList } from "./SessionList";

const VIEWS: [SidebarView, IconName, string][] = [
  ["sessions", "sessions", "Sessions"],
  ["explorer", "files", "Explorer"],
  ["changes", "branch", "Changes"],
];

export function Sidebar(props: { app: AppState }): JSX.Element {
  const app = props.app;
  const view = () => app.settings().sidebarView;

  const onTabKey = (e: KeyboardEvent) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const i = VIEWS.findIndex((v) => v[0] === view());
    const next = VIEWS[(i + (e.key === "ArrowRight" ? 1 : VIEWS.length - 1)) % VIEWS.length][0];
    app.actions.setSidebarView(next);
    (e.currentTarget as HTMLElement).querySelector<HTMLElement>(`[data-v="${next}"]`)?.focus();
  };

  return (
    <>
      <div class="sidetop">
        <button class="newbtn" disabled={!app.projectRoot()} title={app.projectRoot() ? "new session (ctrl n)" : "open a folder first"} onClick={() => void app.sessions.newSession().then(() => app.actions.setSidebarView("sessions"))}>
          <Icon name="plus" />
          <span class="tx">New session</span>
          <kbd>ctrl n</kbd>
        </button>
        <div class="vsw" role="tablist" aria-label="sidebar view" onKeyDown={onTabKey}>
          {VIEWS.map(([v, ic, label]) => (
            <button
              role="tab"
              data-v={v}
              aria-selected={view() === v}
              tabIndex={view() === v ? 0 : -1}
              onClick={() => app.actions.setSidebarView(v)}
            >
              <Icon name={ic} size={14} />
              <span>{label}</span>
              <Show when={v === "changes" && (app.ws.status()?.files.length ?? 0) > 0}>
                <span class="n">{app.ws.status()!.files.length}</span>
              </Show>
            </button>
          ))}
        </div>
      </div>
      <div class="sview" role="tabpanel" aria-label={view()}>
        <Switch>
          <Match when={view() === "sessions"}>
            <SessionList app={app} />
          </Match>
          <Match when={view() === "explorer"}>
            <Explorer app={app} />
          </Match>
          <Match when={view() === "changes"}>
            <Changes app={app} />
          </Match>
        </Switch>
      </div>
      <nav class="sidebot" aria-label="more">
        <button onClick={() => app.setDashOpen(true)} title="everything that needs you, across projects">
          <Icon name="dash" size={15} />
          <span>Dashboard</span>
        </button>
        <button onClick={() => app.actions.openSettings("scheduled")} title="prompts that start sessions on a schedule">
          <Icon name="clock" size={15} />
          <span>Scheduled</span>
          <Show when={app.scheduler.tasks().some((t) => t.missed)}>
            <span class="tag2" title="a task missed its run">missed</span>
          </Show>
        </button>
        <button onClick={() => app.actions.openSettings("skills")} title="skills and MCP servers">
          <Icon name="plug" size={15} />
          <span>Plugins</span>
        </button>
        <button onClick={() => app.actions.openSettings()}>
          <Icon name="gear" size={15} />
          <span>Settings</span>
        </button>
      </nav>
    </>
  );
}
