// Sessions in other projects keep running while one project is open. When one of them
// finishes or fails, the project it belongs to is marked until it is opened again.

export interface SessionState {
  id: string;
  project: string;
  /** The session list state: "working", "waiting", "done", "failed", … */
  state: string;
  /** A run of a multi-run: its parent session tells about the end. */
  run?: boolean;
}

const busy = (s: string) => s === "working" || s === "waiting";

/**
 * The sessions outside `open` that went from working to done or failed since `prev`.
 * `prev` is updated to `now`.
 */
export function finishedElsewhere(prev: Map<string, string>, now: SessionState[], open: string | null): SessionState[] {
  const out: SessionState[] = [];
  for (const s of now) {
    const before = prev.get(s.id);
    if (before && busy(before) && (s.state === "done" || s.state === "failed") && s.project !== open && !s.run) out.push(s);
  }
  prev.clear();
  for (const s of now) prev.set(s.id, s.state);
  return out;
}
