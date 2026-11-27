// Scheduled tasks (sidebar › Scheduled, or Settings › Scheduled tasks): a
// prompt that starts as a normal session tagged "scheduled" on a schedule.
// Tasks run only while NovaCode runs; a run that came due while it was
// closed shows "missed" with "run now" and never starts by itself.

import { For, Show, createSignal, type JSX } from "solid-js";
import { APPROVALS, type Approvals } from "../../sidecar/protocol.ts";
import type { ModelRef } from "../lib/agentcfg";
import { folderName } from "../lib/paths";
import { cronError, describe, validTime, when, type Schedule, type Task } from "../lib/scheduled";
import { toast } from "../lib/toast";
import type { AppState } from "../state";
import { modelOptions } from "./AgentsSettings";

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const refKey = (r: ModelRef | null | undefined) => (r ? `${r.provider}|${r.id}` : "");
const localInput = (t: number) => {
  const d = new Date(t - new Date(t).getTimezoneOffset() * 60_000);
  return d.toISOString().slice(0, 16);
};

function TaskForm(props: { app: AppState; task?: Task; onDone: () => void }): JSX.Element {
  const app = props.app;
  const t = props.task;
  const projects = () => [...new Set([app.projectRoot(), ...app.settings().recentProjects].filter((x): x is string => !!x))];
  const [prompt, setPrompt] = createSignal(t?.prompt ?? "");
  const [name, setName] = createSignal(t?.name ?? "");
  const [project, setProject] = createSignal(t?.project ?? projects()[0] ?? "");
  const [env, setEnv] = createSignal(t?.envId ?? app.settings().defaultEnv);
  const [model, setModel] = createSignal(refKey(t?.model));
  const [role, setRole] = createSignal(t?.role ?? "");
  const [appr, setAppr] = createSignal<Approvals>(t?.approvals ?? "ask");
  const [kind, setKind] = createSignal<Schedule["kind"]>(t?.schedule.kind ?? "daily");
  const s0 = t?.schedule;
  const [time, setTime] = createSignal(s0 && "time" in s0 ? s0.time : "09:00");
  const [day, setDay] = createSignal(s0?.kind === "weekly" ? s0.day : 1);
  const [at, setAt] = createSignal(localInput(s0?.kind === "once" ? s0.at : Date.now() + 3_600_000));
  const [cron, setCron] = createSignal(s0?.kind === "cron" ? s0.expr : "0 2 * * *");
  const models = modelOptions(app);
  const err = () => (kind() === "cron" ? cronError(cron()) : kind() === "once" ? (Number.isFinite(new Date(at()).getTime()) ? null : "Pick a date and time") : validTime(time()) ? null : "Time as HH:MM, e.g. 02:00");

  const schedule = (): Schedule =>
    kind() === "once" ? { kind: "once", at: new Date(at()).getTime() } : kind() === "cron" ? { kind: "cron", expr: cron().trim() } : kind() === "weekly" ? { kind: "weekly", day: day(), time: time().trim() } : { kind: kind() as "daily" | "weekdays", time: time().trim() };

  const save = () => {
    if (!prompt().trim()) return toast("Describe the task first");
    if (!project()) return toast("Pick a project");
    if (err()) return toast(err()!);
    const m = models.find((x) => refKey(x.ref) === model())?.ref ?? null;
    const base = { name: name().trim(), prompt: prompt().trim(), project: project(), envId: env(), model: m, approvals: appr(), role: role() || undefined, schedule: schedule() };
    if (t) app.scheduler.update(t.id, base);
    else app.scheduler.add(base);
    toast(t ? "Task saved" : "Task scheduled");
    props.onDone();
  };

  return (
    <div class="envf pform">
      <span>prompt</span>
      <textarea class="sin" rows={3} aria-label="task prompt" value={prompt()} onInput={(e) => setPrompt(e.currentTarget.value)} placeholder="What should the agent do? e.g. Run the tests and fix flaky ones" />
      <span>name</span>
      <input class="sin" aria-label="task name" value={name()} onInput={(e) => setName(e.currentTarget.value)} placeholder="optional; the prompt is used when empty" />
      <span>project</span>
      <select class="sin" aria-label="task project" value={project()} onChange={(e) => setProject(e.currentTarget.value)}>
        <For each={projects()} fallback={<option value="">open a folder first</option>}>{(p) => <option value={p}>{folderName(p)}</option>}</For>
      </select>
      <span>environment</span>
      <select class="sin" aria-label="task environment" value={env()} onChange={(e) => setEnv(e.currentTarget.value)}>
        <For each={app.settings().environments}>{(e) => <option value={e.id}>{e.name}</option>}</For>
      </select>
      <span>model</span>
      <select class="sin" aria-label="task model" value={model()} onChange={(e) => setModel(e.currentTarget.value)}>
        <option value="">the app's model</option>
        <For each={models}>{(m) => <option value={refKey(m.ref)}>{m.label}</option>}</For>
      </select>
      <span>role</span>
      <select class="sin" aria-label="task role" value={role()} onChange={(e) => setRole(e.currentTarget.value)}>
        <option value="">the default role</option>
        <For each={app.power.roles()}>{(r) => <option value={r.id}>{r.name}</option>}</For>
      </select>
      <span>approvals</span>
      <div class="seg" role="group" aria-label="task approvals">
        <For each={[...APPROVALS]}>
          {(a) => (
            <button aria-pressed={appr() === a} onClick={() => setAppr(a)}>
              {a}
            </button>
          )}
        </For>
      </div>
      <span>schedule</span>
      <div>
        <div class="seg" role="group" aria-label="schedule kind">
          <For each={["once", "daily", "weekdays", "weekly", "cron"] as const}>
            {(k) => (
              <button aria-pressed={kind() === k} onClick={() => setKind(k)}>
                {k}
              </button>
            )}
          </For>
        </div>
        <div class="row" style={{ display: "flex", gap: "8px", "margin-top": "8px", "align-items": "center", "flex-wrap": "wrap" }}>
          <Show when={kind() === "weekly"}>
            <select class="sin" aria-label="day of week" value={day()} onChange={(e) => setDay(Number(e.currentTarget.value))}>
              <For each={DAYS}>{(d, i) => <option value={i()}>{d}</option>}</For>
            </select>
          </Show>
          <Show when={kind() === "daily" || kind() === "weekdays" || kind() === "weekly"}>
            <input class="sin" aria-label="time of day" value={time()} onInput={(e) => setTime(e.currentTarget.value)} style={{ width: "80px" }} placeholder="09:00" />
          </Show>
          <Show when={kind() === "once"}>
            <input class="sin" type="datetime-local" aria-label="date and time" value={at()} onInput={(e) => setAt(e.currentTarget.value)} />
          </Show>
          <Show when={kind() === "cron"}>
            <input class="sin" aria-label="cron expression" value={cron()} onInput={(e) => setCron(e.currentTarget.value)} placeholder="minute hour day month weekday" style={{ "font-family": "var(--mono)" }} />
          </Show>
          <span class="pst" classList={{ bad: !!err() }}>
            {err() ?? describe(schedule())}
          </span>
        </div>
      </div>
      <span />
      <div class="acts">
        <button class="btn pri" onClick={save}>
          {t ? "save" : "add task"}
        </button>
        <button class="btn" onClick={props.onDone}>
          cancel
        </button>
      </div>
    </div>
  );
}

export function ScheduledSettings(props: { app: AppState }): JSX.Element {
  const app = props.app;
  const sch = app.scheduler;
  const [form, setForm] = createSignal<string | null>(null);
  const now = () => Date.now();
  return (
    <>
      <h2>Scheduled tasks</h2>
      <p class="sub">
        Each run starts as a normal session tagged <i>scheduled</i>. Tasks run only while NovaCode runs: nothing is added to your system's scheduler. A run that comes due while NovaCode is closed shows as missed, with run now.
      </p>
      <div class="tbl">
        <For each={sch.tasks()} fallback={<div class="noresult">No scheduled tasks yet.</div>}>
          {(t) => (
            <>
              <div class="tr2 prow">
                <span class="a1">
                  {t.name || t.prompt}
                  <small>
                    {describe(t.schedule)} · {folderName(t.project)} · {app.modelName(t.model)} · {t.approvals}
                  </small>
                </span>
                <span class="rmeta">
                  <Show when={t.missed}>
                    <span class="missed">missed {when(t.missed!, now())}</span>
                    <br />
                  </Show>
                  next {t.enabled && t.nextRun ? when(t.nextRun, now()) : "—"}
                  <br />
                  last{" "}
                  <Show when={t.lastRun} fallback="never">
                    <button
                      class="lnk2"
                      title="open the session it started"
                      onClick={() => {
                        const id = t.lastSession;
                        if (!id || !app.sessions.meta(id)) return toast("That session is gone");
                        app.actions.closeSettings();
                        void app.sessions.open(id);
                      }}
                    >
                      {when(t.lastRun!, now())}
                    </button>
                  </Show>
                </span>
                <span class="racts">
                  <button class={t.missed ? "btn pri" : "btn"} onClick={() => void sch.runNow(t.id)}>
                    run now
                  </button>
                  <button class="btn" onClick={() => setForm(form() === t.id ? null : t.id)}>
                    edit
                  </button>
                  <button class="btn danger" onClick={() => (sch.remove(t.id), toast("Task deleted"))}>
                    delete
                  </button>
                  <button class="tg" role="switch" aria-checked={t.enabled} aria-label={`enable ${t.name || t.prompt}`} onClick={() => sch.setEnabled(t.id, !t.enabled)} />
                </span>
              </div>
              <Show when={form() === t.id}>
                <TaskForm app={app} task={t} onDone={() => setForm(null)} />
              </Show>
            </>
          )}
        </For>
      </div>
      <Show when={form() === "new"} fallback={<div class="acts" style={{ "margin-top": "10px" }}><button class="btn" onClick={() => setForm("new")}>add task</button></div>}>
        <TaskForm app={app} onDone={() => setForm(null)} />
      </Show>
    </>
  );
}
