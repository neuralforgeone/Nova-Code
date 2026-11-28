// Scheduled tasks: a prompt that starts as a normal session on a schedule. They run
// only while NovaCode runs (no OS scheduler); a run that came due while it was closed
// shows as "missed" and never starts by itself. One scheduler, in the main window.

import { createSignal } from "solid-js";
import { APPROVALS, type Approvals } from "../../sidecar/protocol.ts";
import type { ModelRef } from "./agentcfg";
import { fmtDate, lang, locale, t } from "./i18n";
import { errText } from "./errtext";

export type Schedule =
  | { kind: "once"; at: number }
  | { kind: "daily"; time: string }
  | { kind: "weekdays"; time: string }
  | { kind: "weekly"; day: number; time: string }
  | { kind: "cron"; expr: string };

export interface Task {
  id: string;
  name: string;
  prompt: string;
  project: string;
  envId: string;
  model: ModelRef | null;
  approvals: Approvals;
  role?: string;
  schedule: Schedule;
  enabled: boolean;
  createdAt: number;
  lastRun?: number;
  lastSession?: string;
  /** When it runs next (ms), or null (a once task that ran, or disabled). */
  nextRun: number | null;
  /** A run that came due while NovaCode was closed. */
  missed?: number;
}

/** "Mondays" for a weekly task, in the UI language. */
const daysWord = (d: number): string =>
  [t("Sundays"), t("Mondays"), t("Tuesdays"), t("Wednesdays"), t("Thursdays"), t("Fridays"), t("Saturdays")][d] ?? t("Mondays");
const TIME = /^([01]?\d|2[0-3]):([0-5]\d)$/;

export const validTime = (t: string) => TIME.test(t.trim());
const hm = (t: string): [number, number] => {
  const m = TIME.exec(t.trim());
  return m ? [+m[1], +m[2]] : [9, 0];
};

// Cron fields: minute, hour, day of month, month, day of week.

export interface Cron {
  min: Set<number>;
  hour: Set<number>;
  dom: Set<number>;
  mon: Set<number>;
  dow: Set<number>;
  domAll: boolean;
  dowAll: boolean;
}

/** A cron field's name in the UI language (the English name is compared in code). */
function fieldWord(name: string): string {
  if (name === "minute") return t("minute");
  if (name === "hour") return t("hour");
  if (name === "day of month") return t("day of month");
  if (name === "month") return t("month");
  if (name === "day of week") return t("day of week");
  return name;
}

function field(s: string, lo: number, hi: number, name: string): { set: Set<number>; all: boolean } {
  const set = new Set<number>();
  const all = s === "*" || s === "?";
  for (const part of s.split(",")) {
    const m = /^(\*|\?|\d+)(?:-(\d+))?(?:\/(\d+))?$/.exec(part.trim());
    if (!m) throw new Error(t("bad {field} \"{part}\"", { field: fieldWord(name), part }));
    const step = m[3] ? +m[3] : 1;
    if (step < 1) throw new Error(t("bad {field} step", { field: fieldWord(name) }));
    let a = m[1] === "*" || m[1] === "?" ? lo : +m[1];
    let b = m[2] ? +m[2] : m[1] === "*" || m[1] === "?" ? hi : m[3] ? hi : a;
    if (name === "day of week") {
      if (a === 7) a = 0;
      if (b === 7 && a !== 0) b = 6;
    }
    if (a < lo || b > hi || a > b) throw new Error(t("{field} out of range: {part}", { field: fieldWord(name), part }));
    for (let x = a; x <= b; x += step) set.add(x);
    if (name === "day of week" && m[2] && +m[2] === 7) set.add(0);
  }
  return { set, all };
}

/** Parses a five-field cron expression; throws with what is wrong. */
export function parseCron(expr: string): Cron {
  const f = expr.trim().split(/\s+/);
  if (f.length !== 5) throw new Error(t("A cron schedule has five fields: minute hour day month weekday"));
  const min = field(f[0], 0, 59, "minute");
  const hour = field(f[1], 0, 23, "hour");
  const dom = field(f[2], 1, 31, "day of month");
  const mon = field(f[3], 1, 12, "month");
  const dow = field(f[4], 0, 7, "day of week");
  return { min: min.set, hour: hour.set, dom: dom.set, mon: mon.set, dow: dow.set, domAll: dom.all, dowAll: dow.all };
}

export function cronError(expr: string): string | null {
  try {
    parseCron(expr);
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

/** The first minute after `from` the cron matches (local time), within about a year. */
export function cronNext(c: Cron, from: number): number | null {
  const d = new Date(from);
  d.setSeconds(0, 0);
  d.setMinutes(d.getMinutes() + 1);
  const end = from + 400 * 86_400_000;
  while (d.getTime() < end) {
    if (!c.mon.has(d.getMonth() + 1)) {
      d.setMonth(d.getMonth() + 1, 1);
      d.setHours(0, 0, 0, 0);
      continue;
    }
    // Standard cron: when both day fields are set, either one matching is enough.
    const domOk = c.dom.has(d.getDate());
    const dowOk = c.dow.has(d.getDay());
    const dayOk = c.domAll && c.dowAll ? true : c.domAll ? dowOk : c.dowAll ? domOk : domOk || dowOk;
    if (!dayOk) {
      d.setDate(d.getDate() + 1);
      d.setHours(0, 0, 0, 0);
      continue;
    }
    if (!c.hour.has(d.getHours())) {
      d.setHours(d.getHours() + 1, 0, 0, 0);
      continue;
    }
    if (!c.min.has(d.getMinutes())) {
      d.setMinutes(d.getMinutes() + 1, 0, 0);
      continue;
    }
    return d.getTime();
  }
  return null;
}

/** When `s` comes due next after `from` (local time), or null. */
export function nextRun(s: Schedule, from: number): number | null {
  if (s.kind === "once") return s.at > from ? s.at : null;
  if (s.kind === "cron") {
    try {
      return cronNext(parseCron(s.expr), from);
    } catch {
      return null;
    }
  }
  const [h, m] = hm(s.time);
  const d = new Date(from);
  d.setHours(h, m, 0, 0);
  for (let i = 0; i < 8; i++) {
    const ok = d.getTime() > from && (s.kind === "daily" || (s.kind === "weekdays" && d.getDay() >= 1 && d.getDay() <= 5) || (s.kind === "weekly" && d.getDay() === s.day));
    if (ok) return d.getTime();
    d.setDate(d.getDate() + 1);
    d.setHours(h, m, 0, 0);
  }
  return null;
}

/** Day and month names inside a sentence: lowercase in Turkish ("her pazartesi"), as written in English. */
const inSentence = (x: string) => (lang() === "en" ? x : x.toLocaleLowerCase(locale()));
const dayName = (d: number) =>
  inSentence([t("Sunday"), t("Monday"), t("Tuesday"), t("Wednesday"), t("Thursday"), t("Friday"), t("Saturday")][d] ?? "");
const monthName = (m: number) =>
  inSentence(["", t("January"), t("February"), t("March"), t("April"), t("May"), t("June"), t("July"), t("August"), t("September"), t("October"), t("November"), t("December")][m] ?? "");
const two = (n: number) => String(n).padStart(2, "0");
const listWords = (xs: string[]) => (xs.length <= 1 ? (xs[0] ?? "") : t("{list} and {last}", { list: xs.slice(0, -1).join(", "), last: xs.at(-1)! }));
/** 24-hour times in every language ("09:00", never "9:00 AM"). */
const H23: Intl.DateTimeFormatOptions = { hour: "2-digit", minute: "2-digit", hourCycle: "h23" };

/** A cron schedule in plain words ("every Monday at 09:00"), or why it does not parse. */
export function cronWords(expr: string): string {
  let c: Cron;
  try {
    c = parseCron(expr);
  } catch (e) {
    return t("does not parse: {error}", { error: e instanceof Error ? e.message : String(e) });
  }
  const f = expr.trim().split(/\s+/);
  const mins = [...c.min].sort((a, b) => a - b);
  const hours = [...c.hour].sort((a, b) => a - b);
  let time: string;
  // "every …" times stand alone; "at …" ones get "every day" in front.
  let alone = true;
  if (mins.length === 60 && hours.length === 24) time = t("every minute");
  else if (hours.length === 24 && /^\*\/\d+$/.test(f[0])) time = t("every {n} minutes", { n: f[0].slice(2) });
  else if (hours.length === 24) time = t("every hour at :{mins}", { mins: listWords(mins.map(two)) });
  else if (mins.length === 60) time = t("every minute of {hours}", { hours: listWords(hours.map((h) => `${two(h)}:00`)) });
  else {
    alone = false;
    if (mins.length * hours.length <= 6) time = t("at {times}", { times: listWords(hours.flatMap((h) => mins.map((m) => `${two(h)}:${two(m)}`))) });
    else time = t("at minute {mins} of hours {hours}", { mins: listWords(mins.map(String)), hours: listWords(hours.map(String)) });
  }
  const dows = [...c.dow].sort((a, b) => a - b);
  let day = "";
  if (!c.dowAll) day = dows.join() === "1,2,3,4,5" ? t("on weekdays") : dows.join() === "0,6" ? t("on weekends") : t("every {days}", { days: listWords(dows.map(dayName)) });
  if (!c.domAll) {
    const dom = t("on day {days} of the month", { days: listWords([...c.dom].sort((a, b) => a - b).map(String)) });
    day = day ? t("{a} or {b}", { a: day, b: dom }) : dom;
  }
  if (c.mon.size < 12) {
    const months = listWords([...c.mon].sort((a, b) => a - b).map(monthName));
    day = day ? t("{day} in {months}", { day, months }) : t("in {months}", { months });
  }
  const out = day ? t("{day} {time}", { day, time }) : alone ? time : t("every day {time}", { time });
  return out.replace(/^every (\w+day) every/, "every $1,");
}

export function describe(s: Schedule): string {
  if (s.kind === "once") return t("once, {date}", { date: fmtDate(s.at, { day: "numeric", month: "short", ...H23 }) });
  if (s.kind === "daily") return t("every day {time}", { time: s.time });
  if (s.kind === "weekdays") return t("weekdays {time}", { time: s.time });
  if (s.kind === "weekly") return t("{day} {time}", { day: daysWord(s.day), time: s.time });
  return t("cron {expr} · {words}", { expr: s.expr, words: cronWords(s.expr) });
}

/** Short local time for "next" and "last": "today 14:00", "Fri 09:00", "28 Nov 02:00". */
export function when(at: number, now: number): string {
  const d = new Date(at);
  const n = new Date(now);
  const time = fmtDate(d, H23);
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(d) - day(n)) / 86_400_000);
  if (diff === 0) return t("today {time}", { time });
  if (diff === 1) return t("tomorrow {time}", { time });
  if (diff === -1) return t("yesterday {time}", { time });
  if (Math.abs(diff) < 7) return t("{day} {time}", { day: fmtDate(d, { weekday: "short" }), time });
  return t("{day} {time}", { day: fmtDate(d, { day: "numeric", month: "short" }), time });
}

function restoreSchedule(v: unknown): Schedule | null {
  const r = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const t = typeof r.time === "string" && validTime(r.time) ? r.time : null;
  if (r.kind === "once" && typeof r.at === "number") return { kind: "once", at: r.at };
  if ((r.kind === "daily" || r.kind === "weekdays") && t) return { kind: r.kind, time: t };
  if (r.kind === "weekly" && t && typeof r.day === "number" && r.day >= 0 && r.day <= 6) return { kind: "weekly", day: r.day, time: t };
  if (r.kind === "cron" && typeof r.expr === "string" && !cronError(r.expr)) return { kind: "cron", expr: r.expr };
  return null;
}

export function restoreTasks(raw: unknown): Task[] {
  const arr = raw && typeof raw === "object" && Array.isArray((raw as { tasks?: unknown }).tasks) ? (raw as { tasks: unknown[] }).tasks : [];
  const out: Task[] = [];
  for (const x of arr.slice(0, 200)) {
    const r = (x && typeof x === "object" ? x : {}) as Record<string, unknown>;
    const schedule = restoreSchedule(r.schedule);
    if (typeof r.id !== "string" || typeof r.prompt !== "string" || !r.prompt.trim() || typeof r.project !== "string" || !schedule) continue;
    const m = r.model as Record<string, unknown> | null;
    out.push({
      id: r.id,
      name: typeof r.name === "string" ? r.name.slice(0, 80) : "",
      prompt: r.prompt.slice(0, 20_000),
      project: r.project,
      envId: typeof r.envId === "string" ? r.envId : "worktree",
      model: m && typeof m.provider === "string" && typeof m.id === "string" ? { provider: m.provider, id: m.id } : null,
      approvals: APPROVALS.includes(r.approvals as Approvals) ? (r.approvals as Approvals) : "ask",
      ...(typeof r.role === "string" ? { role: r.role } : {}),
      schedule,
      enabled: r.enabled !== false,
      createdAt: Number(r.createdAt) || Date.now(),
      ...(typeof r.lastRun === "number" ? { lastRun: r.lastRun } : {}),
      ...(typeof r.lastSession === "string" ? { lastSession: r.lastSession } : {}),
      nextRun: typeof r.nextRun === "number" ? r.nextRun : null,
      ...(typeof r.missed === "number" ? { missed: r.missed } : {}),
    });
  }
  return out;
}

export interface SchedulerDeps {
  now: () => number;
  load(): Promise<string | null>;
  save(data: string): Promise<void>;
  /** Starts the task as a new session; resolves with its id. */
  run(t: Task): Promise<string | null>;
  toast?(t: string): void;
}

/** How late a due run may start: past this, it counts as missed (the app was closed or asleep). */
export const GRACE = 2 * 60_000;

export function createScheduler(d: SchedulerDeps) {
  const [tasks, setTasksRaw] = createSignal<Task[]>([]);
  let timer: ReturnType<typeof setInterval> | undefined;
  let busy = false;

  const setTasks = (t: Task[]) => {
    setTasksRaw(t);
    void d.save(JSON.stringify({ v: 1, tasks: t })).catch((e) => console.error("novacode: could not save scheduled tasks", e));
  };
  const put = (id: string, p: Partial<Task>) => setTasks(tasks().map((t) => (t.id === id ? { ...t, ...p } : t)));

  /** Loads the tasks; runs that came due while NovaCode was closed become "missed". */
  async function load() {
    let raw: unknown = null;
    try {
      const s = await d.load();
      raw = s ? JSON.parse(s) : null;
    } catch {
      /* unreadable: start empty */
    }
    const now = d.now();
    setTasks(
      restoreTasks(raw).map((t) => {
        if (!t.enabled) return t;
        if (t.nextRun !== null && t.nextRun < now - GRACE) return { ...t, missed: t.nextRun, nextRun: nextRun(t.schedule, now) };
        return { ...t, nextRun: t.nextRun ?? nextRun(t.schedule, now) };
      }),
    );
  }

  async function runTask(task: Task) {
    const now = d.now();
    const sid = await d.run(task).catch((e) => {
      d.toast?.(t("The scheduled task could not start: {error}", { error: errText(e) }));
      return null;
    });
    const once = task.schedule.kind === "once";
    put(task.id, { lastRun: now, ...(sid ? { lastSession: sid } : {}), missed: undefined, nextRun: once ? null : nextRun(task.schedule, now), ...(once ? { enabled: false } : {}) });
  }

  /** Runs what is due. Called every 15 s while the app runs. */
  async function tick() {
    if (busy) return;
    busy = true;
    try {
      const now = d.now();
      for (const t of tasks()) {
        if (!t.enabled || t.nextRun === null || t.nextRun > now) continue;
        if (now - t.nextRun > GRACE) put(t.id, { missed: t.nextRun, nextRun: nextRun(t.schedule, now) });
        else await runTask(t);
      }
    } finally {
      busy = false;
    }
  }

  function add(t: Omit<Task, "id" | "createdAt" | "nextRun" | "enabled"> & { enabled?: boolean }): Task {
    const now = d.now();
    const task: Task = { ...t, id: `t${now.toString(36)}${Math.random().toString(36).slice(2, 5)}`, createdAt: now, enabled: t.enabled ?? true, nextRun: nextRun(t.schedule, now) };
    setTasks([...tasks(), task]);
    return task;
  }

  function update(id: string, p: Partial<Omit<Task, "id">>) {
    const cur = tasks().find((t) => t.id === id);
    if (!cur) return;
    const next = { ...cur, ...p };
    put(id, { ...p, nextRun: next.enabled ? nextRun(next.schedule, d.now()) : null });
  }

  return {
    tasks,
    load,
    tick,
    add,
    update,
    remove: (id: string) => setTasks(tasks().filter((t) => t.id !== id)),
    setEnabled: (id: string, on: boolean) => update(id, { enabled: on, ...(on ? {} : { missed: undefined }) }),
    runNow: async (id: string) => {
      const t = tasks().find((x) => x.id === id);
      if (t) await runTask(t);
    },
    dismissMissed: (id: string) => put(id, { missed: undefined }),
    start() {
      clearInterval(timer);
      timer = setInterval(() => void tick(), 15_000);
      void tick();
    },
    stop: () => clearInterval(timer),
  };
}

export type Scheduler = ReturnType<typeof createScheduler>;
