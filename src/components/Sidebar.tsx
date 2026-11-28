// Left sidebar: New session, the Sessions / Explorer / Changes switch, and the
// bottom links. Explorer and Changes show the current session's folder.

import { Match, Show, Switch, type JSX } from "solid-js";
import { t } from "../lib/i18n";
import type { SidebarView } from "../lib/settings";
import type { AppState } from "../state";
import { Grip } from "./Grip";
import { Changes } from "./Changes";
import { Explorer } from "./Explorer";
import { Icon, type IconName } from "./Icon";
import { SessionList } from "./SessionList";
import { displayCombo } from "../lib/keybindings";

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
        <div class="sidehead">
        <Grip app={app} col="sessions" />
        <button class="newbtn" disabled={!app.projectRoot()} data-tip={app.projectRoot() ? `${t("new session")}${app.keys.comboFor("session.new") ? ` (${displayCombo(app.keys.comboFor("session.new")!)})` : ""}` : t("Open a folder first")} onClick={() => void app.sessions.newSession().then(() => app.actions.setSidebarView("sessions"))}>
          <Icon name="plus" />
          <span class="tx">{t("New session")}</span>
          <kbd>ctrl n</kbd>
        </button>
        </div>
        <div class="vsw" role="tablist" aria-label={t("sidebar view")} onKeyDown={onTabKey}>
          {VIEWS.map(([v, ic, label]) => (
            <button
              role="tab"
              data-v={v}
              aria-selected={view() === v}
              tabIndex={view() === v ? 0 : -1}
              onClick={() => app.actions.setSidebarView(v)}
            >
              <Icon name={ic} size={14} />
              <span>{t(label)}</span>
              <Show when={v === "changes" && (app.ws.status()?.files.length ?? 0) > 0}>
                <span class="n">{app.ws.status()!.files.length}</span>
              </Show>
            </button>
          ))}
        </div>
      </div>
      <div class="sview" role="tabpanel" aria-label={t(VIEWS.find((v) => v[0] === view())?.[2] ?? "Sessions")}>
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
      <nav class="sidebot" aria-label={t("more")}>
        <button onClick={() => app.setDashOpen(true)} data-tip={t("everything that needs you, across projects")}>
          <Icon name="dash" size={15} />
          <span>{t("Dashboard")}</span>
        </button>
        <button onClick={() => app.actions.openSettings("scheduled")} data-tip={t("prompts that start sessions on a schedule")}>
          <Icon name="clock" size={15} />
          <span>{t("Scheduled")}</span>
          <Show when={app.scheduler.tasks().some((t) => t.missed)}>
            <span class="tag2" data-tip={t("a task missed its run")}>{t("missed")}</span>
          </Show>
        </button>
        <button onClick={() => app.actions.openSettings("skills")} data-tip={t("skills and MCP servers")}>
          <Icon name="plug" size={15} />
          <span>{t("Plugins")}</span>
        </button>
        <button onClick={() => app.actions.openSettings()}>
          <Icon name="gear" size={15} />
          <span>{t("Settings")}</span>
        </button>
      </nav>
    </>
  );
}
