// The agent's route through the files in the last turn that touched any.

import type { StepDetail, StepKind } from "../../sidecar/protocol.ts";
import type { Item } from "./thread";
import { linesOf, relative, sessionFiles, type SessionFiles } from "./mapsession";

export interface Stop {
  /** "read", "grep", "glob", "edit", "write" or "run". */
  kind: StepKind;
  target: string;
  /** Project path, or null for other files. */
  path: string | null;
  state: "run" | "ok" | "fail";
  /** Number of steps in this stop. */
  times: number;
  /** Lines added and removed. */
  lines: [added: number, removed: number];
}

export interface Route {
  stops: Stop[];
  /** File states before this route. */
  before: SessionFiles;
  /** Whether it is the newest turn. */
  newest: boolean;
}

/** A tool step of the agent or a subagent. */
type Done = { kind: StepKind; target: string; state: Stop["state"]; meta: string; detail?: StepDetail };

/** Kinds that are stops. */
const KINDS: readonly StepKind[] = ["read", "grep", "glob", "edit", "write", "run"];
const FILE_KINDS: readonly StepKind[] = ["read", "edit", "write"];

/** Same kinds in a row become one stop. */
const groupOf = (kind: StepKind): string => (kind === "edit" || kind === "write" ? "change" : kind === "grep" || kind === "glob" ? "search" : kind);

/** User messages and goal turns start a turn. Steer messages do not. */
const begins = (it: Item) => (it.k === "user" && !it.steered) || it.k === "goalturn";

/** Whether two steps belong together. Failed steps stay separate. */
function joins(a: Stop, b: Stop): boolean {
  const g = groupOf(b.kind);
  if (a.state !== b.state || groupOf(a.kind) !== g) return false;
  return g === "search" || g === "run" || (b.path !== null && a.path === b.path);
}

/** Stops of one turn. */
function stopsOf(steps: readonly Done[], rel: (p: string) => string | null): Stop[] {
  const out: Stop[] = [];
  for (const s of steps) {
    if (!KINDS.includes(s.kind)) continue;
    const path = FILE_KINDS.includes(s.kind) ? rel(s.target) : null;
    const changed = (s.kind === "edit" || s.kind === "write") && s.state === "ok";
    const next: Stop = { kind: s.kind, target: s.target, path, state: s.state, times: 1, lines: changed ? linesOf(s.detail, s.meta) : [0, 0] };
    const prev = out[out.length - 1];
    if (prev && joins(prev, next)) out[out.length - 1] = { ...next, times: prev.times + 1, lines: [prev.lines[0] + next.lines[0], prev.lines[1] + next.lines[1]] };
    else out.push(next);
  }
  return out;
}

/** Stops of the last turn that touched files. */
export function routeOf(items: readonly Item[], root: string): Route {
  const rel = relative(root);
  // Turns: where each starts, and its steps.
  const turns: { at: number; steps: Done[] }[] = [];
  items.forEach((it, i) => {
    if (!turns.length || begins(it)) turns.push({ at: i, steps: [] });
    if (it.k !== "step") return;
    const steps = turns[turns.length - 1].steps;
    steps.push(it);
    for (const l of it.log ?? []) if (l.k === "step") steps.push(l);
  });

  const isFile = (s: Done) => FILE_KINDS.includes(s.kind) && rel(s.target) !== null;
  let k = turns.length - 1;
  while (k >= 0 && !turns[k].steps.some(isFile)) k--;
  if (k < 0) return { stops: [], before: sessionFiles(items, root), newest: false };

  const from = turns[k].at;
  const to = k + 1 < turns.length ? turns[k + 1].at : items.length;
  const before = sessionFiles(items.slice(0, from), root);
  // Files from the map count as told before the first stop.
  for (const p of sessionFiles(items.slice(from, to), root).told) before.told.add(p);
  return { stops: stopsOf(turns[k].steps, rel), before, newest: k === turns.length - 1 };
}

/** File states after the first `n` stops. */
export function filesAfter(r: Route, n: number): SessionFiles {
  const told = new Set(r.before.told);
  const opened = new Set(r.before.opened);
  const changed = new Map(r.before.changed);
  let last = r.before.last;
  for (const s of r.stops.slice(0, n)) {
    if (s.path === null) continue;
    last = s.path;
    if (s.state !== "ok") continue;
    opened.add(s.path);
    if (s.kind !== "edit" && s.kind !== "write") continue;
    const [a, b] = changed.get(s.path) ?? [0, 0];
    changed.set(s.path, [a + s.lines[0], b + s.lines[1]]);
  }
  return { told, opened, changed, last };
}

/** Files of a route in order, without repeats in a row. */
export function walked(stops: readonly Stop[]): string[] {
  const out: string[] = [];
  for (const s of stops) if (s.path !== null && s.path !== out[out.length - 1]) out.push(s.path);
  return out;
}
