// Keybinding registry: maps key combos to command ids.
// Combos are written lowercase, modifiers first in a fixed order: "ctrl+shift+k".
// On macOS, ⌘ counts as ctrl so one table serves every OS.

const MOD_ORDER = ["ctrl", "alt", "shift"] as const;

export interface KeyLike {
  key: string;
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

export function comboFromEvent(e: KeyLike, mac: boolean): string | null {
  const key = e.key.toLowerCase();
  if (key === "control" || key === "meta" || key === "alt" || key === "shift") return null;
  const ctrl = mac ? e.metaKey || e.ctrlKey : e.ctrlKey;
  const mods = [ctrl && "ctrl", e.altKey && "alt", e.shiftKey && "shift"].filter(Boolean) as string[];
  return [...mods, key === " " ? "space" : key].join("+");
}

/** How a combo reads in the UI, matching the mockup: "ctrl k". */
export function displayCombo(combo: string): string {
  return normalizeCombo(combo).replace(/\+/g, " ");
}

export class KeybindingRegistry {
  private map = new Map<string, string>();

  bind(combo: string, commandId: string): void {
    this.map.set(normalizeCombo(combo), commandId);
  }

  unbind(combo: string): void {
    this.map.delete(normalizeCombo(combo));
  }

  lookup(combo: string): string | undefined {
    return this.map.get(normalizeCombo(combo));
  }

  /** First combo bound to a command, for showing hints next to it. */
  comboFor(commandId: string): string | undefined {
    for (const [c, id] of this.map) if (id === commandId) return c;
    return undefined;
  }

  list(): [combo: string, commandId: string][] {
    return [...this.map];
  }

  /**
   * Resolves a key event to a command id. Only combos with ctrl or alt count,
   * so typing in a text field never triggers a binding.
   */
  match(e: KeyLike, mac: boolean): string | undefined {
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
  ["alt+]", "walkthrough.next"],
  ["alt+[", "walkthrough.prev"],
];
