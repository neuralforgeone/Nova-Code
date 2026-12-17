// Dashboard: everything that needs you, across all projects, from the real
// session list.

import { For, Show, createMemo, onCleanup, onMount, type JSX } from "solid-js";
import { fmtNumber, t, tn } from "../lib/i18n";
import { folderName as basename } from "../lib/paths";
import { ago, type SessionMeta, changesText } from "../lib/sessions";
import { dayOf, fmtUsd } from "../lib/usage";
import type { AppState } from "../state";

export function Dashboard(props: { app: AppState }): JSX.Element {
  const app = props.app;
  const s = app.sessions;
  let done!: HTMLButtonElement;
  const live = createMemo(() => s.list().filter((m) => !m.archived && !m.runOf && !s.blank(m)));
  // What the user has to act on: each waiting run of a multi-run, not its parent too (same count as the footer).
  const need = () => app.waitingOn().filter((m) => !m.archived);
  const work = () => live().filter((m) => s.state(m) === "working");
  const interrupted = () => live().filter((m) => m.last === "interrupted" && s.state(m) !== "working" && s.state(m) !== "waiting");
  const failed = () => live().filter((m) => s.state(m) === "failed");
  const finished = () =>
    live()
      .filter((m) => s.state(m) === "done")
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, 6);
  const dayStart = () => {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  };
  const today = () => live().filter((m) => m.updatedAt >= dayStart());
  const lines = () => today().reduce((a, m) => a + m.changes.added + m.changes.removed, 0);
  const tokens = () => live().reduce((a, m) => a + (s.chat(m.id)?.thread().usage?.output ?? 0), 0);
  const projects = () => new Set(live().map((m) => m.project)).size;
  const dayCost = (day: string) => app.usage.state().days[day] ?? 0;
  const dayCosts = () => Array.from({ length: 7 }, (_, i) => dayOf(Date.now() - i * 86_400_000)).filter((k) => dayCost(k) > 0).map((k) => [k, dayCost(k)] as const);
  const projectCosts = () => Object.entries(app.usage.state().projects).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);

  const openS = async (m: SessionMeta) => {
    app.setDashOpen(false);
    if (m.project !== app.projectRoot()) await app.actions.openProjectPath(m.project);
    await s.open(m.id);
    app.actions.setSidebarView("sessions");
  };

  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape" && !app.paletteOpen()) app.setDashOpen(false);
  };
  onMount(() => {
    document.addEventListener("keydown", onKey, true);
    done.focus();
  });
  onCleanup(() => document.removeEventListener("keydown", onKey, true));

  const Row = (p: { m: SessionMeta; cls: string }) => (
    <div class="drow">
      <span class={`st ${p.cls}`} aria-hidden="true" />
      <span>
        <span class="dn">{p.m.title}</span> <span class="dd2">· {basename(p.m.project)} · {s.metaLine(p.m)}</span>
      </span>
      <span class="dd2">
        <Show when={p.m.changes.added || p.m.changes.removed}>
          <span class="da">+{p.m.changes.added}</span> <span class="dr">−{p.m.changes.removed}</span>
          <Show when={changesText(p.m.changes).uncommitted}>
            <span class="unc"> · {t("{n} uncommitted", { n: changesText(p.m.changes).uncommitted })}</span>
          </Show>
        </Show>
      </span>
      <span class="dbtns">
        <Show when={p.m.last === "interrupted"}>
          <button
            class="btn pri"
            data-tip={t("Pick the interrupted run back up")}
            onClick={async () => {
              await openS(p.m);
              await s.chatFor(p.m.id).continueRun();
            }}
          >
            {t("continue")}
          </button>
        </Show>
        <button class="btn" onClick={() => void openS(p.m)}>
          {t("open")}
        </button>
      </span>
    </div>
  );

  return (
    <div class="set dash" role="dialog" aria-label={t("dashboard")}>
      <div class="setbody" style={{ "grid-column": "1/-1" }}>
        <h2>{t("Dashboard")}</h2>
        <p class="sub">
          {tn(projects(), "Everything that needs you, across {n} project.", "Everything that needs you, across {n} projects.")}
        </p>
        <div class="dgrid">
          <div class="dcard">
            <div class="big">{fmtNumber(need().length)}</div>
            <div class="lab">{t("waiting on you")}</div>
          </div>
          <div class="dcard">
            <div class="big">{fmtNumber(work().length)}</div>
            <div class="lab">{t("working now")}</div>
          </div>
          <div class="dcard">
            <div class="big">{fmtNumber(today().length)}</div>
            <div class="lab">{t("sessions active today")}</div>
          </div>
          <div class="dcard">
            <div class="big">{fmtUsd(dayCost(dayOf(Date.now())))}</div>
            <div class="lab">{t("spent today")}</div>
          </div>
          <div class="dcard">
            <div class="big">{fmtNumber(lines())}</div>
            <div class="lab">
              {t("lines changed today · {tokens} output tokens", {
                tokens: tokens() >= 1000 ? `${fmtNumber(tokens() / 1000, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}k` : tokens(),
              })}
            </div>
          </div>
        </div>
        <div class="dsec">
          <h3>{t("Needs you")}</h3>
          <For each={need()} fallback={<div class="drow"><span /><span class="dd2">{t("Nothing is waiting on you.")}</span></div>}>
            {(m) => <Row m={m} cls="waiting" />}
          </For>
        </div>
        <div class="dsec">
          <h3>{t("Working")}</h3>
          <For each={work()} fallback={<div class="drow"><span /><span class="dd2">{t("No session is running.")}</span></div>}>
            {(m) => <Row m={m} cls="working" />}
          </For>
        </div>
        <Show when={interrupted().length || failed().length}>
          <div class="dsec">
            <h3>{t("Stopped")}</h3>
            <For each={[...interrupted(), ...failed()]}>{(m) => <Row m={m} cls={s.state(m) === "failed" ? "failed" : "idle"} />}</For>
          </div>
        </Show>
        <Show when={dayCosts().length}>
          <div class="dsec">
            <h3>{t("Cost")}</h3>
            <For each={dayCosts()}>
              {([day, v]) => (
                <div class="drow">
                  <span />
                  <span class="dn">{day}</span>
                  <span class="dd2">{fmtUsd(v)}</span>
                  <span />
                </div>
              )}
            </For>
          </div>
        </Show>
        <Show when={projectCosts().length}>
          <div class="dsec">
            <h3>{t("Cost per project, all time")}</h3>
            <For each={projectCosts()}>
              {([project, v]) => (
                <div class="drow">
                  <span />
                  <span class="dn">{basename(project)}</span>
                  <span class="dd2">{fmtUsd(v)}</span>
                  <span />
                </div>
              )}
            </For>
          </div>
        </Show>
        <div class="dsec">
          <h3>{t("Recently finished")}</h3>
          <For each={finished()} fallback={<div class="drow"><span /><span class="dd2">{t("Nothing finished yet.")}</span></div>}>
            {(m) => <Row m={m} cls="done" />}
          </For>
        </div>
        <p class="sub dnote">{t("Token counts come from the providers; costs are the Claude engine's estimates. Updated {when}.", { when: ago(Date.now()) })}</p>
      </div>
      <button ref={done} class="btn setclose" onClick={() => app.setDashOpen(false)}>
        {t("done")}
      </button>
    </div>
  );
}
