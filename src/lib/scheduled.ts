// Scheduled tasks (the sidebar's Scheduled page): a prompt that starts as a
// normal session, tagged "scheduled", on a schedule. Tasks run only while
// NovaCode runs: there are no OS scheduler entries. A run that came due while
// the app was closed shows as "missed" with "run now"; it never starts by
// itself later. One scheduler per app, in the main window.

import { createSignal } from "solid-js";
import { APPROVALS, type Approvals } from "../../sidecar/protocol.ts";
import type { ModelRef } from "./agentcfg";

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

const DAYS = ["Sundays", "Mondays", "Tuesdays", "Wednesdays", "Thursdays", "Fridays", "Saturdays"];
const TIME = /^([01]?\d|2[0-3]):([0-5]\d)$/;

export const validTime = (t: string) => TIME.test(t.trim());
const hm = (t: string): [number, number] => {
  const m = TIME.exec(t.trim());
  return m ? [+m[1], +m[2]] : [9, 0];
};

// ---- cron: minute hour day-of-month month day-of-week ----

export interface Cron {
  min: Set<number>;
  hour: Set<number>;
  dom: Set<number>;
  mon: Set<number>;
  dow: Set<number>;
  domAll: boolean;
  dowAll: boolean;
}

function field(s: string, lo: number, hi: number, name: string): { set: Set<number>; all: boolean } {
  const set = new Set<number>();
  const all = s === "*" || s === "?";
  for (const part of s.split(",")) {
    const m = /^(\*|\?|\d+)(?:-(\d+))?(?:\/(\d+))?$/.exec(part.trim());
    if (!m) throw new Error(`bad ${name} "${part}"`);
    const step = m[3] ? +m[3] : 1;
    if (step < 1) throw new Error(`bad ${name} step`);
    let a = m[1] === "*" || m[1] === "?" ? lo : +m[1];
    let b = m[2] ? +m[2] : m[1] === "*" || m[1] === "?" ? hi : m[3] ? hi : a;
    if (name === "day of week") {
      if (a === 7) a = 0;
      if (b === 7 && a !== 0) b = 6;
    }
    if (a < lo || b > hi || a > b) throw new Error(`${name} out of range: ${part}`);
    for (let x = a; x <= b; x += step) set.add(x);
    if (name === "day of week" && m[2] && +m[2] === 7) set.add(0);
  }
  return { set, all };
}

/** Parses a five-field cron expression; throws with what is wrong. */
export function parseCron(expr: string): Cron {
  const f = expr.trim().split(/\s+/);
  if (f.length !== 5) throw new Error("A cron schedule has five fields: minute hour day month weekday");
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

export function describe(s: Schedule): string {
  if (s.kind === "once") return `once, ${new Date(s.at).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}`;
  if (s.kind === "daily") return `every day ${s.time}`;
  if (s.kind === "weekdays") return `weekdays ${s.time}`;
  if (s.kind === "weekly") return `${DAYS[s.day] ?? "Mondays"} ${s.time}`;
  return `cron ${s.expr}`;
}

/** Short local time for "next" and "last": "today 14:00", "Fri 09:00", "28 Nov 02:00". */
export function when(t: number, now: number): string {
  const d = new Date(t);
  const n = new Date(now);
  const time = d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(d) - day(n)) / 86_400_000);
  if (diff === 0) return `today ${time}`;
  if (diff === 1) return `tomorrow ${time}`;
  if (diff === -1) return `yesterday ${time}`;
  if (Math.abs(diff) < 7) return `${d.toLocaleDateString(undefined, { weekday: "short" })} ${time}`;
  return `${d.toLocaleDateString(undefined, { day: "numeric", month: "short" })} ${time}`;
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

  async function runTask(t: Task) {
    const now = d.now();
    const sid = await d.run(t).catch((e) => {
      d.toast?.(`The scheduled task could not start: ${e instanceof Error ? e.message : e}`);
      return null;
    });
    const once = t.schedule.kind === "once";
    put(t.id, { lastRun: now, ...(sid ? { lastSession: sid } : {}), missed: undefined, nextRun: once ? null : nextRun(t.schedule, now), ...(once ? { enabled: false } : {}) });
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
