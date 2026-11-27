// Persisted settings. The schema and its sanitizing live here; where the bytes go
// is a backend: the Tauri store in the app, localStorage in a plain browser, and
// memory in tests.

import { DEFAULT_LAYOUT, sanitizeLayout, type LayoutState } from "./layout";
import { DEFAULT_ACCENT, DEFAULT_LOOK, sanitizeAccent, sanitizeLook, type Accent, type Look } from "./theme";

export const SIDEBAR_VIEWS = ["sessions", "explorer", "changes"] as const;
export const BOTTOM_TABS = ["terminal", "agents", "status"] as const;
export type SidebarView = (typeof SIDEBAR_VIEWS)[number];
export type BottomTab = (typeof BOTTOM_TABS)[number];

export interface Settings {
  look: Look;
  accent: Accent;
  layout: LayoutState;
  sidebarView: SidebarView;
  bottomTab: BottomTab;
}

export const DEFAULT_SETTINGS: Readonly<Settings> = Object.freeze({
  look: DEFAULT_LOOK,
  accent: DEFAULT_ACCENT,
  layout: { ...DEFAULT_LAYOUT },
  sidebarView: "sessions",
  bottomTab: "terminal",
});

const oneOf = <T extends string>(list: readonly T[], v: unknown, d: T): T =>
  (list as readonly unknown[]).includes(v) ? (v as T) : d;

/** Anything read from disk becomes a valid Settings. Unknown keys are dropped. */
export function sanitizeSettings(raw: unknown): Settings {
  const r = (raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  return {
    look: sanitizeLook(r.look),
    accent: sanitizeAccent(r.accent),
    layout: sanitizeLayout(r.layout),
    sidebarView: oneOf(SIDEBAR_VIEWS, r.sidebarView, DEFAULT_SETTINGS.sidebarView),
    bottomTab: oneOf(BOTTOM_TABS, r.bottomTab, DEFAULT_SETTINGS.bottomTab),
  };
}

export interface SettingsBackend {
  /** Returns whatever is stored (maybe nothing, maybe garbage). */
  load(): Promise<unknown>;
  save(s: Settings): Promise<void>;
}

export function memoryBackend(initial?: unknown): SettingsBackend & { data: unknown } {
  const b = {
    data: initial as unknown,
    async load() {
      return b.data === undefined ? undefined : JSON.parse(JSON.stringify(b.data));
    },
    async save(s: Settings) {
      b.data = JSON.parse(JSON.stringify(s));
    },
  };
  return b;
}

export function localStorageBackend(key = "novacode.settings"): SettingsBackend {
  return {
    async load() {
      try {
        const v = localStorage.getItem(key);
        return v ? JSON.parse(v) : undefined;
      } catch {
        return undefined;
      }
    },
    async save(s) {
      localStorage.setItem(key, JSON.stringify(s));
    },
  };
}

export type SaveState = "saved" | "saving" | "error";

export interface SettingsStore {
  readonly current: Settings;
  /** Replaces the settings and schedules a save. */
  set(next: Settings): void;
  /** Writes any pending change now. Call before the window closes. */
  flush(): Promise<void>;
  onState(cb: (s: SaveState) => void): void;
}

/** Loads, sanitizes, and returns a store that saves changes after `debounceMs`. */
export async function openSettings(backend: SettingsBackend, debounceMs = 250): Promise<SettingsStore> {
  let current = sanitizeSettings(await backend.load().catch(() => undefined));
  let timer: ReturnType<typeof setTimeout> | undefined;
  let dirty = false;
  let listeners: ((s: SaveState) => void)[] = [];
  const emit = (s: SaveState) => listeners.forEach((l) => l(s));

  const write = async () => {
    if (timer) clearTimeout(timer);
    timer = undefined;
    if (!dirty) return;
    dirty = false;
    try {
      await backend.save(current);
      emit("saved");
    } catch (e) {
      console.error("novacode: could not save settings", e);
      emit("error");
    }
  };

  return {
    get current() {
      return current;
    },
    set(next) {
      current = sanitizeSettings(next);
      dirty = true;
      emit("saving");
      if (timer) clearTimeout(timer);
      timer = setTimeout(write, debounceMs);
    },
    flush: write,
    onState(cb) {
      listeners = [...listeners, cb];
    },
  };
}
