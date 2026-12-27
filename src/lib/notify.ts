// Settings › Notifications: while NovaCode is in the background, a session that needs you,
// finishes or fails shows a system notification (Windows and macOS; a click opens it) and can
// flash the taskbar or bounce the Dock icon and play a tone. On Linux the flash is the signal.

export type NotifyKind = "needs" | "finished" | "failed";

export interface NotifyPrefs {
  needsYou: boolean;
  finished: boolean;
  failed: boolean;
  attention: boolean;
  sound: boolean;
}

/** One session as notifications see it. "needs" is only what the user has to act on (see `needsYou` in multirun.ts). */
export interface Snap {
  id: string;
  state: "needs" | "working" | "done" | "failed" | "other";
  /** A run of a multi-run: only "needs" notifies; the parent's "pick a run" covers the end. */
  run?: boolean;
}

/** A session list state ("working", "waiting", …) and whether it needs the user, as a Snap state. */
export function snapState(state: string, needs: boolean): Snap["state"] {
  if (needs) return "needs";
  if (state === "working" || state === "waiting") return "working";
  if (state === "done" || state === "failed") return state;
  return "other";
}

const prefKey = { needs: "needsYou", finished: "finished", failed: "failed" } as const;

export function createNotify(d: {
  prefs: () => NotifyPrefs;
  /** A system notification; true when one was shown. */
  show?: (kind: NotifyKind, id: string) => Promise<boolean>;
  /** True while NovaCode is not the focused window (default: the document's focus). */
  background?: () => boolean;
  attention?: () => void;
}) {
  let ctx: AudioContext | null = null;
  let prev: Map<string, Snap["state"]> | null = null;
  /** Sessions that were working or waiting since they last finished. */
  const active = new Set<string>();

  function beep() {
    try {
      ctx ??= new AudioContext();
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.frequency.value = 880;
      g.gain.setValueAtTime(0.0001, ctx.currentTime);
      g.gain.exponentialRampToValueAtTime(0.15, ctx.currentTime + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.25);
      o.connect(g).connect(ctx.destination);
      o.start();
      o.stop(ctx.currentTime + 0.3);
    } catch {
      /* no audio device */
    }
  }

  async function flash() {
    try {
      const { getCurrentWindow, UserAttentionType } = await import("@tauri-apps/api/window");
      await getCurrentWindow().requestUserAttention(UserAttentionType.Informational);
    } catch {
      /* not in the app window */
    }
  }

  const background = d.background ?? (() => typeof document !== "undefined" && (document.hidden || !document.hasFocus()));

  /** What changed since the last look. Only sessions seen before count, so a reload or restart never notifies. */
  function changes(snaps: Snap[]): { kind: NotifyKind; id: string }[] {
    const out: { kind: NotifyKind; id: string }[] = [];
    for (const s of snaps) {
      const was = prev?.get(s.id);
      if (s.state === "needs" || s.state === "working") active.add(s.id);
      if (was === undefined) continue;
      if (s.state === "needs" && was !== "needs") out.push({ kind: "needs", id: s.id });
      else if ((s.state === "done" || s.state === "failed") && was !== s.state && active.has(s.id)) {
        active.delete(s.id);
        if (!s.run) out.push({ kind: s.state === "done" ? "finished" : "failed", id: s.id });
      }
    }
    prev = new Map(snaps.map((s) => [s.id, s.state]));
    for (const id of active) if (!prev.has(id)) active.delete(id);
    return out;
  }

  function signal(list: { kind: NotifyKind; id: string }[]) {
    const p = d.prefs();
    for (const e of list) void d.show?.(e.kind, e.id).catch(() => false);
    if (p.attention) (d.attention ?? flash)();
    if (p.sound) beep();
  }

  /** Call with every session now. Returns what notified (for tests). */
  function update(snaps: Snap[]): { kind: NotifyKind; id: string }[] {
    const p = d.prefs();
    const on = changes(snaps).filter((e) => p[prefKey[e.kind]]);
    if (!on.length || !background()) return [];
    signal(on);
    return on;
  }

  /** Dev check: notifies for a session now, focused or not, after `ms`. */
  function fire(kind: NotifyKind, id: string, ms = 0) {
    setTimeout(() => signal([{ kind, id }]), ms);
  }

  return { update, beep, fire };
}

export type Notify = ReturnType<typeof createNotify>;

/** Rust side (src-tauri/src/toasts.rs): false where there is no system notification. */
export async function systemNotify(session: string, title: string, body: string): Promise<boolean> {
  const { invoke, isTauri } = await import("@tauri-apps/api/core");
  if (!isTauri()) return false;
  return invoke<boolean>("notify_show", { session, title, body });
}

/** A notification was clicked: `cb` gets the session id. */
export async function onNotifyOpen(cb: (id: string) => void): Promise<() => void> {
  const { isTauri } = await import("@tauri-apps/api/core");
  if (!isTauri()) return () => {};
  const { listen } = await import("@tauri-apps/api/event");
  return listen<string>("nova-open-session", (e) => typeof e.payload === "string" && cb(e.payload));
}
