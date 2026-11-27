// Left sidebar: New session, the Sessions / Explorer / Changes switch, and the
// bottom links. Content is placeholder until the milestones that fill it.

import { Match, Switch, type JSX } from "solid-js";
import type { SidebarView } from "../lib/settings";
import type { AppState } from "../state";
import { Icon, type IconName } from "./Icon";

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
        <button class="newbtn" disabled title="sessions arrive in M3">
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
            </button>
          ))}
        </div>
      </div>
      <div class="sview" role="tabpanel" aria-label={view()}>
        <Switch>
          <Match when={view() === "sessions"}>
            <div class="empty sm">
              <b>No sessions yet</b>
              Each agent session gets its own thread, worktree and terminal here.
              <div class="ms">arrives in M3</div>
            </div>
          </Match>
          <Match when={view() === "explorer"}>
            <div class="vhead">no project open</div>
            <div class="empty sm">
              <b>Explorer</b>
              Open a project to browse its files.
              <div class="ms">arrives in M1</div>
            </div>
          </Match>
          <Match when={view() === "changes"}>
            <div class="empty sm">
              <b>Changes</b>
              Git status, staged files and the commit box live here.
              <div class="ms">arrives in M1</div>
            </div>
          </Match>
        </Switch>
      </div>
      <nav class="sidebot" aria-label="more">
        <button disabled title="arrives in M3">
          <Icon name="dash" size={15} />
          <span>Dashboard</span>
        </button>
        <button disabled title="arrives in M6">
          <Icon name="clock" size={15} />
          <span>Scheduled</span>
        </button>
        <button disabled title="arrives in M6">
          <Icon name="plug" size={15} />
          <span>Plugins</span>
        </button>
        <button onClick={app.actions.openSettings}>
          <Icon name="gear" size={15} />
          <span>Settings</span>
        </button>
      </nav>
    </>
  );
}
