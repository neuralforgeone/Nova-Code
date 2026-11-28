// Scheduled tasks: a prompt that starts a session tagged "scheduled" on a schedule.
// Tasks run only while NovaCode runs; a run that came due while it was closed shows
// "missed" with "run now" and never starts by itself.

import { For, Show, createSignal, type JSX } from "solid-js";
import { APPROVALS, type Approvals } from "../../sidecar/protocol.ts";
import type { ModelRef } from "../lib/agentcfg";
import { folderName } from "../lib/paths";
import { cronError, describe, validTime, when, type Schedule, type Task } from "../lib/scheduled";
import { toast } from "../lib/toast";
import { fmtDate, locale, t } from "../lib/i18n";
import { dayPattern, formatDay, localStamp, parseClock, parseDay, splitStamp } from "../lib/datefield";
import type { AppState } from "../state";
import { modelOptions, roleName } from "./AgentsSettings";
import { Select } from "./Select";

// Weekday names in the UI language, Sunday first (1 Jan 2023 was a Sunday).
const days = () => Array.from({ length: 7 }, (_, i) => fmtDate(new Date(2023, 0, 1 + i), { weekday: "long" }));
const refKey = (r: ModelRef | null | undefined) => (r ? `${r.provider}|${r.id}` : "");
const localInput = (ms: number) => {
  const d = new Date(ms - new Date(ms).getTimezoneOffset() * 60_000);
  return d.toISOString().slice(0, 16);
};

function TaskForm(props: { app: AppState; task?: Task; onDone: () => void }): JSX.Element {
  const app = props.app;
  const task = props.task;
  const projects = () => [...new Set([app.projectRoot(), ...app.settings().recentProjects].filter((x): x is string => !!x))];
  const [prompt, setPrompt] = createSignal(task?.prompt ?? "");
  const [name, setName] = createSignal(task?.name ?? "");
  const [project, setProject] = createSignal(task?.project ?? projects()[0] ?? "");
  const [env, setEnv] = createSignal(task?.envId ?? app.settings().defaultEnv);
  const [model, setModel] = createSignal(refKey(task?.model));
  const [role, setRole] = createSignal(task?.role ?? "");
  const [appr, setAppr] = createSignal<Approvals>(task?.approvals ?? "ask");
  const [kind, setKind] = createSignal<Schedule["kind"]>(task?.schedule.kind ?? "daily");
  const s0 = task?.schedule;
  const [time, setTime] = createSignal(s0 && "time" in s0 ? s0.time : "09:00");
  const [day, setDay] = createSignal(s0?.kind === "weekly" ? s0.day : 1);
  // "Once" is typed as a date in the UI language's order plus HH:MM; at() is the
  // same "YYYY-MM-DDTHH:mm" string the datetime-local input gave.
  const at0 = splitStamp(localInput(s0?.kind === "once" ? s0.at : Date.now() + 3_600_000), locale());
  const [atDate, setAtDate] = createSignal(at0.date);
  const [atTime, setAtTime] = createSignal(at0.time);
  const at = () => localStamp(atDate(), atTime(), locale());
  const badDate = () => !parseDay(atDate(), locale());
  const badTime = () => !parseClock(atTime());
  const datePattern = () => dayPattern(locale(), { day: t("DD"), month: t("MM"), year: t("YYYY") });
  const onceErr = () => {
    if (!atDate().trim() && !atTime().trim()) return t("Pick a date and time");
    if (badDate()) {
      const d = new Date(Date.now() + 86_400_000);
      return t("Date as {pattern}, e.g. {example}", { pattern: datePattern(), example: formatDay(d.getFullYear(), d.getMonth() + 1, d.getDate(), locale()) });
    }
    return badTime() ? t("Time as HH:MM, e.g. 02:00") : null;
  };
  const [cron, setCron] = createSignal(s0?.kind === "cron" ? s0.expr : "0 2 * * *");
  const models = modelOptions(app);
  const err = () => (kind() === "cron" ? cronError(cron()) : kind() === "once" ? onceErr() : validTime(time()) ? null : t("Time as HH:MM, e.g. 02:00"));

  const schedule = (): Schedule =>
    kind() === "once" ? { kind: "once", at: new Date(at()).getTime() } : kind() === "cron" ? { kind: "cron", expr: cron().trim() } : kind() === "weekly" ? { kind: "weekly", day: day(), time: time().trim() } : { kind: kind() as "daily" | "weekdays", time: time().trim() };

  const save = () => {
    if (!prompt().trim()) return toast(t("Describe the task first"));
    if (!project()) return toast(t("Pick a project"));
    if (err()) return toast(err()!);
    const m = models.find((x) => refKey(x.ref) === model())?.ref ?? null;
    const base = { name: name().trim(), prompt: prompt().trim(), project: project(), envId: env(), model: m, approvals: appr(), role: role() || undefined, schedule: schedule() };
    if (task) app.scheduler.update(task.id, base);
    else app.scheduler.add(base);
    toast(task ? t("Task saved") : t("Task scheduled"));
    props.onDone();
  };

  return (
    <div class="envf pform">
      <span>{t("prompt")}</span>
      <textarea class="sin" rows={3} aria-label={t("task prompt")} value={prompt()} onInput={(e) => setPrompt(e.currentTarget.value)} placeholder={t("What should the agent do? e.g. Run the tests and fix flaky ones")} />
      <span>{t("name")}</span>
      <input class="sin" aria-label={t("task name")} value={name()} onInput={(e) => setName(e.currentTarget.value)} placeholder={t("optional; the prompt is used when empty")} />
      <span>{t("project")}</span>
      <Select
        aria-label={t("task project")}
        value={project()}
        onChange={setProject}
        options={projects().length ? projects().map((p) => ({ value: p, label: folderName(p) })) : [{ value: "", label: t("open a folder first") }]}
      />
      <span>{t("environment")}</span>
      <Select aria-label={t("task environment")} value={env()} onChange={setEnv} options={app.settings().environments.map((e) => ({ value: e.id, label: e.builtin ? t(e.name) : e.name }))} />
      <span>{t("model")}</span>
      <Select aria-label={t("task model")} value={model()} onChange={setModel} options={[{ value: "", label: t("the app's model") }, ...models.map((m) => ({ value: refKey(m.ref), label: m.label }))]} />
      <span>{t("role")}</span>
      <Select aria-label={t("task role")} value={role()} onChange={setRole} options={[{ value: "", label: t("the default role") }, ...app.power.roles().map((r) => ({ value: r.id, label: roleName(r) }))]} />
      <span>{t("approvals")}</span>
      <div class="seg" role="group" aria-label={t("task approvals")}>
        <For each={[...APPROVALS]}>
          {(a) => (
            <button aria-pressed={appr() === a} onClick={() => setAppr(a)}>
              {t(a)}
            </button>
          )}
        </For>
      </div>
      <span>{t("schedule")}</span>
      <div>
        <div class="seg" role="group" aria-label={t("schedule kind")}>
          <For each={["once", "daily", "weekdays", "weekly", "cron"] as const}>
            {(k) => (
              <button aria-pressed={kind() === k} onClick={() => setKind(k)}>
                {t(k)}
              </button>
            )}
          </For>
        </div>
        <div class="row" style={{ display: "flex", gap: "8px", "margin-top": "8px", "align-items": "center", "flex-wrap": "wrap" }}>
          <Show when={kind() === "weekly"}>
            <Select aria-label={t("day of week")} value={String(day())} onChange={(v) => setDay(Number(v))} options={days().map((d, i) => ({ value: String(i), label: d }))} />
          </Show>
          <Show when={kind() === "daily" || kind() === "weekdays" || kind() === "weekly"}>
            <input class="sin" aria-label={t("time of day")} value={time()} onInput={(e) => setTime(e.currentTarget.value)} style={{ width: "80px" }} placeholder="09:00" />
          </Show>
          <Show when={kind() === "once"}>
            <span class="dtf" role="group" aria-label={t("date and time")}>
              <input class="sin d8" aria-label={t("date")} inputmode="numeric" placeholder={datePattern()} value={atDate()} aria-invalid={!!atDate().trim() && badDate()} onInput={(e) => setAtDate(e.currentTarget.value)} />
              <input class="sin t5" aria-label={t("time of day")} inputmode="numeric" placeholder="09:00" value={atTime()} aria-invalid={!!atTime().trim() && badTime()} onInput={(e) => setAtTime(e.currentTarget.value)} />
            </span>
          </Show>
          <Show when={kind() === "cron"}>
            <input class="sin" aria-label={t("cron expression")} value={cron()} onInput={(e) => setCron(e.currentTarget.value)} placeholder={t("minute hour day month weekday")} style={{ "font-family": "var(--mono)" }} />
          </Show>
          <span class="pst" classList={{ bad: !!err() }}>
            {err() ?? describe(schedule())}
          </span>
        </div>
      </div>
      <span />
      <div class="acts">
        <button class="btn pri" disabled={!!err()} onClick={save}>
          {task ? t("save") : t("add task")}
        </button>
        <button class="btn" onClick={props.onDone}>
          {t("cancel")}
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
      <h2>{t("Scheduled tasks")}</h2>
      <p class="sub">
        {(() => {
          // {tag} stays in the text so the tag can be drawn in italics.
          const [a, b] = t(
            "Each run starts as a normal session tagged {tag}. Tasks run only while NovaCode runs: nothing is added to your system's scheduler. A run that comes due while NovaCode is closed shows as missed, with run now.",
          ).split("{tag}");
          return (
            <>
              {a}
              <i>{t("scheduled")}</i>
              {b}
            </>
          );
        })()}
      </p>
      <div class="tbl">
        <For each={sch.tasks()} fallback={<div class="noresult">{t("No scheduled tasks yet.")}</div>}>
          {(task) => (
            <>
              <div class="tr2 prow">
                <span class="a1">
                  {task.name || task.prompt}
                  <small>
                    {describe(task.schedule)} · {folderName(task.project)} · {app.modelName(task.model)} · {t(task.approvals)}
                  </small>
                </span>
                <span class="rmeta">
                  <Show when={task.missed}>
                    <span class="missed">{t("missed {when}", { when: when(task.missed!, now()) })}</span>
                    <br />
                  </Show>
                  {t("next {when}", { when: task.enabled && task.nextRun ? when(task.nextRun, now()) : "—" })}
                  <br />
                  {t("last")}{" "}
                  <Show when={task.lastRun} fallback={t("never")}>
                    <button
                      class="lnk2"
                      data-tip={t("open the session it started")}
                      onClick={() => {
                        const id = task.lastSession;
                        if (!id || !app.sessions.meta(id)) return toast(t("That session is gone"));
                        app.actions.closeSettings();
                        void app.sessions.open(id);
                      }}
                    >
                      {when(task.lastRun!, now())}
                    </button>
                  </Show>
                </span>
                <span class="racts">
                  <button class={task.missed ? "btn pri" : "btn"} onClick={() => void sch.runNow(task.id)}>
                    {t("run now")}
                  </button>
                  <button class="btn" onClick={() => setForm(form() === task.id ? null : task.id)}>
                    {t("edit")}
                  </button>
                  <button class="btn danger" onClick={() => (sch.remove(task.id), toast(t("Task deleted")))}>
                    {t("delete")}
                  </button>
                  <button class="tg" role="switch" aria-checked={task.enabled} aria-label={t("enable {name}", { name: task.name || task.prompt })} onClick={() => sch.setEnabled(task.id, !task.enabled)} />
                </span>
              </div>
              <Show when={form() === task.id}>
                <TaskForm app={app} task={task} onDone={() => setForm(null)} />
              </Show>
            </>
          )}
        </For>
      </div>
      <Show when={form() === "new"} fallback={<div class="acts" style={{ "margin-top": "10px" }}><button class="btn" onClick={() => setForm("new")}>{t("add task")}</button></div>}>
        <TaskForm app={app} onDone={() => setForm(null)} />
      </Show>
    </>
  );
}
