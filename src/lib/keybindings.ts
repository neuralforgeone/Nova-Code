// Keybinding registry: maps key combos to command ids.
// Combos are written lowercase, modifiers first in a fixed order: "ctrl+shift+k".
// On macOS, ⌘ counts as ctrl so one table serves every OS. The ⌃ key itself stays with the
// shell and with text editing (⌃K, ⌃A, ⌃E), except in tab combos: macOS keeps ⌘⇥.

import { isMac } from "./os";

const MOD_ORDER = ["ctrl", "alt", "shift"] as const;

export interface KeyLike {
  key: string;
  code?: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

/** "Ctrl+K", "ctrl k", "cmd+k" all become "ctrl+k". */
export function normalizeCombo(combo: string): string {
  const parts = combo
    .toLowerCase()
    .split(/[+\s]+/)
    .filter(Boolean)
    .map((p) => (p === "cmd" || p === "meta" || p === "mod" || p === "control" ? "ctrl" : p === "option" ? "alt" : p));
  const mods = MOD_ORDER.filter((m) => parts.includes(m));
  const keys = parts.filter((p) => !(MOD_ORDER as readonly string[]).includes(p));
  return [...mods, ...keys].join("+");
}

/** The key without modifiers. On macOS, option types a character ("ç" for c), so the physical key counts. */
export function plainKey(e: KeyLike, mac: boolean): string {
  if (mac && e.altKey) {
    const m = /^(?:Key([A-Z])|Digit(\d)|Bracket(Left|Right))$/.exec(e.code ?? "");
    if (m) return m[1]?.toLowerCase() ?? m[2] ?? (m[3] === "Left" ? "[" : "]");
  }
  return e.key.toLowerCase();
}

export function comboFromEvent(e: KeyLike, mac: boolean): string | null {
  const key = plainKey(e, mac);
  if (key === "control" || key === "meta" || key === "alt" || key === "shift") return null;
  const ctrl = mac ? e.metaKey || (e.ctrlKey && key === "tab") : e.ctrlKey;
  // Named first, so no binding and no new shortcut (see usable) ever has it.
  const macCtrl = mac && e.ctrlKey && key !== "tab";
  const mods = [macCtrl && "⌃", ctrl && "ctrl", e.altKey && "alt", e.shiftKey && "shift"].filter(Boolean) as string[];
  // "+" would read as a separator once normalized.
  return [...mods, key === " " ? "space" : key === "+" ? "plus" : key].join("+");
}

/**
 * What a key press in a terminal does besides reaching the shell. ctrl c copies when text is
 * selected (ctrl shift c always); otherwise it is ^C. On macOS ⌘ copies and pastes, and every
 * ⌃ key is the shell's.
 */
export function terminalKey(e: KeyLike, mac: boolean, selected: boolean): "copy" | "paste" | null {
  if (!(mac ? e.metaKey : e.ctrlKey || e.metaKey)) return null;
  const k = e.key.toLowerCase();
  if (k === "c" && (e.shiftKey || selected)) return "copy";
  return k === "v" ? "paste" : null;
}

/** How a combo reads in the UI: "ctrl k", or "⌘K" on macOS. */
export function displayCombo(combo: string, mac = isMac()): string {
  const c = normalizeCombo(combo);
  if (!mac) return c.replace(/\+/g, " ");
  const parts = c.split("+");
  const key = parts.pop() ?? "";
  const has = (m: string) => parts.includes(m);
  // macOS keeps ⌘⇥ for switching apps, so tab combos are reached with ⌃.
  const tab = key === "tab";
  const mods = [has("ctrl") && tab && "⌃", has("alt") && "⌥", has("shift") && "⇧", has("ctrl") && !tab && "⌘"].filter(Boolean).join("");
  return mods + (tab ? "⇥" : key === "enter" ? "↩" : key === "plus" ? "+" : key.length === 1 ? key.toUpperCase() : key);
}

/** Lets the UI redraw shortcut hints when the table changes (a Solid signal in the app). */
export interface KeyWatch {
  track(): void;
  changed(): void;
}

export class KeybindingRegistry {
  private map = new Map<string, string>();
  private watch?: KeyWatch;
  /** True while Settings › Keyboard shortcuts waits for new keys: nothing runs. */
  suspended = false;

  constructor(watch?: KeyWatch) {
    this.watch = watch;
  }

  bind(combo: string, commandId: string): void {
    this.map.set(normalizeCombo(combo), commandId);
    this.watch?.changed();
  }

  unbind(combo: string): void {
    this.map.delete(normalizeCombo(combo));
    this.watch?.changed();
  }

  /** Replaces the whole table (the defaults with the user's changes on top). */
  load(list: [string, string][]): void {
    this.map.clear();
    for (const [c, id] of list) this.map.set(normalizeCombo(c), id);
    this.watch?.changed();
  }

  lookup(combo: string): string | undefined {
    this.watch?.track();
    return this.map.get(normalizeCombo(combo));
  }

  /** First combo bound to a command, for showing hints next to it. */
  comboFor(commandId: string): string | undefined {
    this.watch?.track();
    for (const [c, id] of this.map) if (id === commandId) return c;
    return undefined;
  }

  list(): [combo: string, commandId: string][] {
    this.watch?.track();
    return [...this.map];
  }

  /**
   * Resolves a key event to a command id. Only combos with ctrl or alt count,
   * so typing in a text field never triggers a binding.
   */
  match(e: KeyLike, mac: boolean): string | undefined {
    if (this.suspended) return undefined;
    const c = comboFromEvent(e, mac);
    if (!c || !(c.startsWith("ctrl+") || c.startsWith("alt+"))) return undefined;
    return this.map.get(c);
  }
}

export const DEFAULT_BINDINGS: [string, string][] = [
  ["ctrl+k", "palette.open"],
  ["ctrl+b", "view.toggleSidebar"],
  ["ctrl+j", "view.toggleBottom"],
  ["ctrl+,", "settings.open"],
  ["ctrl+o", "project.open"],
  ["ctrl+s", "file.save"],
  ["ctrl+w", "editor.closeTab"],
  ["ctrl+g", "editor.gotoLine"],
  ["ctrl+tab", "editor.nextTab"],
  ["ctrl+shift+tab", "editor.prevTab"],
  ["ctrl+shift+f", "search.findInFiles"],
  ["ctrl+shift+e", "sidebar.explorer"],
  ["ctrl+shift+g", "sidebar.changes"],
  ["ctrl+n", "session.new"],
  ["ctrl+shift+m", "mini.open"],
  ["alt+m", "map.open"],
  ["ctrl+shift+b", "browser.open"],
  ["alt+]", "walkthrough.next"],
  ["alt+[", "walkthrough.prev"],
];

/** The user's changes to the defaults: command id → combo, "" for none. */
export type KeyOverrides = Record<string, string>;

/** Combos left to the text box and the editor: copy, paste, undo, select all, find. */
export const RESERVED = new Set(["ctrl+c", "ctrl+v", "ctrl+x", "ctrl+z", "ctrl+y", "ctrl+a", "ctrl+shift+z", "ctrl+f"]);

/** Only ctrl or alt combos ever run a command (see match). */
export const usable = (combo: string) => /^(ctrl|alt)\+/.test(combo) && !/^(ctrl|alt|shift)(\+(ctrl|alt|shift))*$/.test(combo);

export const defaultCombo = (id: string, defaults: [string, string][] = DEFAULT_BINDINGS) => defaults.find(([, x]) => x === id)?.[0] ?? "";

/** The table in use: the defaults, minus changed commands, plus their new combos. */
export function effectiveBindings(over: KeyOverrides, defaults: [string, string][] = DEFAULT_BINDINGS): [string, string][] {
  const map = new Map<string, string>();
  for (const [c, id] of defaults) if (!(id in over)) map.set(normalizeCombo(c), id);
  for (const [id, c] of Object.entries(over)) if (c) map.set(normalizeCombo(c), id);
  return [...map];
}

/** One row per command: every command with a default, then any the user bound. */
export function keyRows(over: KeyOverrides, defaults: [string, string][] = DEFAULT_BINDINGS): { id: string; combo: string; changed: boolean }[] {
  const ids = [...new Set([...defaults.map(([, id]) => id), ...Object.keys(over)])];
  const eff = effectiveBindings(over, defaults);
  return ids.map((id) => {
    const combo = eff.find(([, x]) => x === id)?.[0] ?? "";
    return { id, combo, changed: combo !== normalizeCombo(defaultCombo(id, defaults)) };
  });
}

/**
 * Gives `combo` to `id`. A command that had it loses it (`took`, for the
 * toast). A command set back to its default keeps no override.
 */
export function assignCombo(over: KeyOverrides, id: string, combo: string, defaults: [string, string][] = DEFAULT_BINDINGS): { over: KeyOverrides; took?: string } {
  const c = normalizeCombo(combo);
  const took = c ? effectiveBindings(over, defaults).find(([k, x]) => k === c && x !== id)?.[1] : undefined;
  const next: KeyOverrides = { ...over };
  if (took) next[took] = "";
  if (normalizeCombo(defaultCombo(id, defaults)) === c) delete next[id];
  else next[id] = c;
  // A command whose override now equals its default needs none.
  for (const [k, v] of Object.entries(next)) if (v && normalizeCombo(defaultCombo(k, defaults)) === v) delete next[k];
  return { over: next, took };
}

/** Back to the default keys, taking them from whoever has them now. */
export const resetCombo = (over: KeyOverrides, id: string, defaults: [string, string][] = DEFAULT_BINDINGS) => assignCombo(over, id, defaultCombo(id, defaults), defaults);

/** What a key press means while a row waits for keys. */
export type CaptureStep = { kind: "cancel" } | { kind: "wait" } | { kind: "bad"; why: "plain" | "reserved"; combo: string } | { kind: "done"; combo: string };

export function captureStep(e: KeyLike, mac: boolean): CaptureStep {
  const c = comboFromEvent(e, mac);
  if (!c) return { kind: "wait" }; // a modifier on its own: keep waiting
  if (c === "escape") return { kind: "cancel" };
  if (!usable(c)) return { kind: "bad", why: "plain", combo: c };
  if (RESERVED.has(c)) return { kind: "bad", why: "reserved", combo: c };
  return { kind: "done", combo: c };
}

/** Saved overrides, cleaned: known-looking ids, usable combos or "". */
export function sanitizeKeyOverrides(raw: unknown): KeyOverrides {
  const out: KeyOverrides = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [id, v] of Object.entries(raw as Record<string, unknown>).slice(0, 200)) {
    if (!/^[\w.:-]{1,80}$/.test(id) || typeof v !== "string") continue;
    const c = normalizeCombo(v);
    if (!c) out[id] = "";
    else if (usable(c) && !RESERVED.has(c)) out[id] = c;
  }
  return out;
}
