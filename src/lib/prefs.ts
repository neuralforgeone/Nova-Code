// Preferences: language, motion, the boot animation, density, onboarding,
// the editor, notifications, crash reports and updates. Stored with the
// settings; never a secret (no endpoint here carries a key).

import type { Lang } from "./i18n";
import { sanitizeKeyOverrides, type KeyOverrides } from "./keybindings";

export type Motion = "system" | "reduce" | "full";
export type Density = "comfortable" | "compact";

export interface EditorPrefs {
  fontSize: number;
  tabSize: number;
  wordWrap: boolean;
  lineNumbers: boolean;
}

export interface Prefs {
  language: Lang;
  motion: Motion;
  /** Play the blueprint boot animation once per launch. */
  boot: boolean;
  density: Density;
  /** The first-run onboarding was finished or skipped. */
  onboarded: boolean;
  editor: EditorPrefs;
  notify: {
    /** Which events notify while NovaCode is in the background (a Windows notification, or the taskbar elsewhere). */
    needsYou: boolean;
    finished: boolean;
    failed: boolean;
    /** Flash the taskbar too. */
    attention: boolean;
    /** A short tone too. */
    sound: boolean;
  };
  /** Closing the window hides it to the tray; sessions keep running. */
  closeToTray: boolean;
  /** The one-time notification that NovaCode is still running in the tray was shown. */
  trayHintShown: boolean;
  /** Opt-in crash reports: off until the user turns them on; no endpoint ships. */
  crash: { enabled: boolean; endpoint: string };
  /** Auto-update: no endpoint ships; whoever ships the build sets theirs. */
  updates: { endpoint: string; channel: "stable" | "beta"; checkOnStart: boolean };
  /** Settings › Keyboard shortcuts: changes to the default keys (command id → combo, "" for none). */
  keys: KeyOverrides;
}

export const DEFAULT_PREFS: Readonly<Prefs> = Object.freeze({
  language: "en",
  motion: "system",
  boot: true,
  density: "comfortable",
  onboarded: false,
  editor: { fontSize: 13, tabSize: 4, wordWrap: false, lineNumbers: true },
  notify: { needsYou: true, finished: true, failed: true, attention: true, sound: false },
  closeToTray: true,
  trayHintShown: false,
  crash: { enabled: false, endpoint: "" },
  updates: { endpoint: "", channel: "stable", checkOnStart: true },
  keys: {},
}) as Prefs;

const rec = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const num = (v: unknown, lo: number, hi: number, d: number) => (typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : d);
const bool = (v: unknown, d: boolean) => (typeof v === "boolean" ? v : d);
/** An http(s) URL, or "" (anything else is dropped). */
export const cleanUrl = (v: unknown) => (typeof v === "string" && /^https?:\/\/[^\s]+$/i.test(v.trim()) ? v.trim().slice(0, 500) : "");

export function sanitizePrefs(raw: unknown): Prefs {
  const r = rec(raw);
  const e = rec(r.editor);
  const n = rec(r.notify);
  const c = rec(r.crash);
  const u = rec(r.updates);
  return {
    language: r.language === "tr" ? "tr" : "en",
    motion: r.motion === "reduce" || r.motion === "full" ? r.motion : "system",
    boot: bool(r.boot, true),
    density: r.density === "compact" ? "compact" : "comfortable",
    onboarded: r.onboarded === true,
    editor: { fontSize: num(e.fontSize, 10, 24, 13), tabSize: num(e.tabSize, 1, 8, 4), wordWrap: bool(e.wordWrap, false), lineNumbers: bool(e.lineNumbers, true) },
    notify: { needsYou: bool(n.needsYou, true), finished: bool(n.finished, true), failed: bool(n.failed, true), attention: bool(n.attention, true), sound: bool(n.sound, false) },
    closeToTray: bool(r.closeToTray, true),
    trayHintShown: r.trayHintShown === true,
    crash: { enabled: c.enabled === true, endpoint: cleanUrl(c.endpoint) },
    updates: { endpoint: cleanUrl(u.endpoint), channel: u.channel === "beta" ? "beta" : "stable", checkOnStart: bool(u.checkOnStart, true) },
    keys: sanitizeKeyOverrides(r.keys),
  };
}
