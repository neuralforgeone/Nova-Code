// Dashboard v1: everything that needs you, across all projects, from the
// real session list (mockup: renderDash).

import { For, Show, createMemo, onCleanup, onMount, type JSX } from "solid-js";
import { folderName as basename } from "../lib/paths";
import { ago, type SessionMeta, changesText } from "../lib/sessions";
import type { AppState } from "../state";

export function Dashboard(props: { app: AppState }): JSX.Element {
  const app = props.app;
  const s = app.sessions;
  let done!: HTMLButtonElement;
  const live = createMemo(() => s.list().filter((m) => !m.archived && !m.runOf));
  const need = () => live().filter((m) => s.state(m) === "waiting");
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
            <span class="unc"> · {changesText(p.m.changes).uncommitted} uncommitted</span>
          </Show>
        </Show>
      </span>
      <span class="dbtns">
        <Show when={p.m.last === "interrupted"}>
          <button
            class="btn pri"
            title="Pick the interrupted run back up"
            onClick={async () => {
              await openS(p.m);
              await s.chatFor(p.m.id).continueRun();
            }}
          >
            continue
          </button>
        </Show>
        <button class="btn" onClick={() => void openS(p.m)}>
          open
        </button>
      </span>
    </div>
  );

  return (
    <div class="set dash" role="dialog" aria-label="dashboard">
      <div class="setbody" style={{ "grid-column": "1/-1" }}>
        <h2>Dashboard</h2>
        <p class="sub">
          Everything that needs you, across {projects()} project{projects() === 1 ? "" : "s"}.
        </p>
        <div class="dgrid">
          <div class="dcard">
            <div class="big">{need().length}</div>
            <div class="lab">waiting on you</div>
          </div>
          <div class="dcard">
            <div class="big">{work().length}</div>
            <div class="lab">working now</div>
          </div>
          <div class="dcard">
            <div class="big">{today().length}</div>
            <div class="lab">sessions active today</div>
          </div>
          <div class="dcard">
            <div class="big">{lines()}</div>
            <div class="lab">lines changed today · {tokens() >= 1000 ? `${(tokens() / 1000).toFixed(1)}k` : tokens()} output tokens</div>
          </div>
        </div>
        <div class="dsec">
          <h3>Needs you</h3>
          <For each={need()} fallback={<div class="drow"><span /><span class="dd2">Nothing is waiting on you.</span></div>}>
            {(m) => <Row m={m} cls="waiting" />}
          </For>
        </div>
        <div class="dsec">
          <h3>Working</h3>
          <For each={work()} fallback={<div class="drow"><span /><span class="dd2">No session is running.</span></div>}>
            {(m) => <Row m={m} cls="working" />}
          </For>
        </div>
        <Show when={interrupted().length || failed().length}>
          <div class="dsec">
            <h3>Stopped</h3>
            <For each={[...interrupted(), ...failed()]}>{(m) => <Row m={m} cls={s.state(m) === "failed" ? "failed" : "idle"} />}</For>
          </div>
        </Show>
        <div class="dsec">
          <h3>Recently finished</h3>
          <For each={finished()} fallback={<div class="drow"><span /><span class="dd2">Nothing finished yet.</span></div>}>
            {(m) => <Row m={m} cls="done" />}
          </For>
        </div>
        <p class="sub dnote">Costs arrive with usage tracking in a later milestone; token counts come from the providers. Updated {ago(Date.now())}.</p>
      </div>
      <button ref={done} class="btn setclose" onClick={() => app.setDashOpen(false)}>
        done
      </button>
    </div>
  );
}
