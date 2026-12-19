// Left sidebar: New session, the Sessions / Explorer / Changes switch, and the
// bottom links. Explorer and Changes show the current session's folder.

import { Match, Show, Switch, type JSX } from "solid-js";
import { t } from "../lib/i18n";
import type { SidebarView } from "../lib/settings";
import type { AppState } from "../state";
import { Grip } from "./Grip";
import { Changes } from "./Changes";
import { Explorer } from "./Explorer";
import { reviewCount } from "./Review";
import { Icon, type IconName } from "./Icon";
import { SessionList } from "./SessionList";
import { displayCombo } from "../lib/keybindings";

// Review is not a sidebar view: its button opens the Review tab in the editor area.
const VIEWS: [SidebarView | "review", IconName, string][] = [
  ["sessions", "sessions", "Sessions"],
  ["explorer", "files", "Explorer"],
  ["changes", "branch", "Changes"],
  ["review", "review", "Review"],
];

export function Sidebar(props: { app: AppState }): JSX.Element {
  const app = props.app;
  const view = () => app.settings().sidebarView;
  const reviews = () => reviewCount(app);
  const tabName = (v: string, label: string) => (v === "changes" && (app.ws.status()?.files.length ?? 0) > 0 ? `${t(label)} · ${app.ws.status()!.files.length}` : v === "review" && reviews() > 0 ? `${t(label)} · ${reviews()}` : t(label));
  const missed = () => app.scheduler.tasks().some((x) => x.missed);
  const pick = (v: SidebarView | "review") => (v === "review" ? app.ws.openReview() : app.actions.setSidebarView(v));

  // Arrows move between the buttons and pick each one, as the tabs of a tablist do.
  const onTabKey = (e: KeyboardEvent) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const from = (e.target as HTMLElement).closest<HTMLElement>("[data-v]")?.dataset.v;
    const i = VIEWS.findIndex((v) => v[0] === from);
    const next = VIEWS[(i + (e.key === "ArrowRight" ? 1 : VIEWS.length - 1)) % VIEWS.length][0];
    pick(next);
    (e.currentTarget as HTMLElement).querySelector<HTMLElement>(`[data-v="${next}"]`)?.focus();
  };

  return (
    <>
      <div class="sidetop">
        <div class="sidehead">
        <Grip app={app} col="sessions" />
        <button class="newbtn" aria-label={t("New session")} disabled={!app.projectRoot()} data-tip={app.projectRoot() ? `${t("New session")}${app.keys.comboFor("session.new") ? ` (${displayCombo(app.keys.comboFor("session.new")!)})` : ""}` : t("Open a folder first")} onClick={() => void app.sessions.newSession().then(() => app.actions.setSidebarView("sessions"))}>
          <Icon name="plus" />
        </button>
        <div class="vsw" role="tablist" aria-label={t("sidebar view")} onKeyDown={onTabKey}>
          {VIEWS.map(([v, ic, label]) => (
            <button
              role="tab"
              data-v={v}
              aria-selected={v !== "review" && view() === v}
              tabIndex={v !== "review" && view() === v ? 0 : -1}
              aria-label={tabName(v, label)}
              data-tip={tabName(v, label)}
              onClick={() => pick(v)}
            >
              <Icon name={ic} size={14} />
              <Show when={v === "changes" && (app.ws.status()?.files.length ?? 0) > 0}>
                <span class="n">{app.ws.status()!.files.length}</span>
              </Show>
              <Show when={v === "review" && reviews() > 0}>
                <span class="n">{reviews()}</span>
              </Show>
            </button>
          ))}
        </div>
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
        <button aria-label={t("Dashboard")} onClick={() => app.setDashOpen(true)} data-tip={`${t("Dashboard")} · ${t("everything that needs you, across projects")}`}>
          <Icon name="dash" size={15} />
        </button>
        <button
          aria-label={missed() ? `${t("Scheduled")} · ${t("a task missed its run")}` : t("Scheduled")}
          onClick={() => app.actions.openSettings("scheduled")}
          data-tip={missed() ? `${t("Scheduled")} · ${t("a task missed its run")}` : `${t("Scheduled")} · ${t("prompts that start sessions on a schedule")}`}
        >
          <Icon name="clock" size={15} />
          <Show when={missed()}>
            <span class="missdot" aria-hidden="true" />
          </Show>
        </button>
        <button aria-label={t("Plugins")} onClick={() => app.actions.openSettings("skills")} data-tip={`${t("Plugins")} · ${t("skills and MCP servers")}`}>
          <Icon name="plug" size={15} />
        </button>
        <button aria-label={t("Settings")} onClick={() => app.actions.openSettings()} data-tip={t("Settings")}>
          <Icon name="gear" size={15} />
        </button>
      </nav>
    </>
  );
}
