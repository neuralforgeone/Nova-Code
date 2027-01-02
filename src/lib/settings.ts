// Persisted settings. The schema and its sanitizing live here; where the bytes go
// is a backend: the Tauri store in the app, localStorage in a plain browser, and
// memory in tests.

import { DEFAULT_GIT, sanitizeGit, type GitSettings } from "./gitcfg";
import { sanitizePrefs, type Prefs } from "./prefs";
import { DEFAULT_BROWSER, sanitizeBrowser, type BrowserSettings } from "./browsercfg";
import { DEFAULT_AGENT, DEFAULT_MEMORY, sanitizeAgent, type AgentSettings } from "./agentcfg";
import { BUILTIN_ENVS, sanitizeEnvs, type EnvConfig } from "./envcfg";
import { DEFAULT_LAYOUT, sanitizeLayout, type LayoutState } from "./layout";
import { sanitizeSessions, type Sessions } from "./restore";
import { DEFAULT_ACCENT, DEFAULT_LOOK, sanitizeAccent, sanitizeLook, type Accent, type Look } from "./theme";

export const SIDEBAR_VIEWS = ["sessions", "explorer", "changes"] as const;
export const BOTTOM_TABS = ["terminal", "devserver", "agents", "status"] as const;
export type SidebarView = (typeof SIDEBAR_VIEWS)[number];
export type BottomTab = (typeof BOTTOM_TABS)[number];
export const DIFF_LAYOUTS = ["unified", "split"] as const;
export type DiffLayout = (typeof DIFF_LAYOUTS)[number];

/** How many recent projects the title-bar switcher remembers. */
export const MAX_RECENTS = 10;
export const SCROLLBACK = { min: 500, max: 100_000, default: 5000 } as const;

export interface TerminalSettings {
  /** Lines kept above the screen in each terminal. */
  scrollback: number;
  /** Shell id from the detected list ("pwsh", "bash" ...); null picks the best one found. */
  shell: string | null;
  /** The user's terminal font, tried before the built-in fallback chain; "" for the default. */
  fontFamily: string;
}

export interface Settings {
  look: Look;
  accent: Accent;
  layout: LayoutState;
  sidebarView: SidebarView;
  bottomTab: BottomTab;
  /** Absolute folder paths, most recent first. The first one reopens on launch. */
  recentProjects: string[];
  /** Folders the user opened although their repository starts programs (lib/repogate.ts). */
  trustedRepos: string[];
  /** Fingerprint (origin URL and root commits) per recent project, so a moved folder keeps its settings. */
  projectPrints: Record<string, string>;
  terminal: TerminalSettings;
  diffLayout: DiffLayout;
  /** Open editor tabs per recent project, restored when the project opens. */
  sessions: Sessions;
  /** Providers, model, effort, approvals, compaction. Never a key. */
  agent: AgentSettings;
  /** Settings › Environments. Secret values are never here, only their names. */
  environments: EnvConfig[];
  /** The environment new sessions use. */
  defaultEnv: string;
  /** Settings › Git & GitHub. Never a token. */
  git: GitSettings;
  browser: BrowserSettings;
  /** Language, motion, boot animation, density, onboarding, editor, notifications, crash reports, updates. */
  prefs: Prefs;
}

export const DEFAULT_SETTINGS: Readonly<Settings> = Object.freeze({
  look: DEFAULT_LOOK,
  accent: DEFAULT_ACCENT,
  layout: { ...DEFAULT_LAYOUT },
  sidebarView: "sessions",
  bottomTab: "terminal",
  recentProjects: [],
  trustedRepos: [],
  projectPrints: {},
  terminal: { scrollback: SCROLLBACK.default, shell: null, fontFamily: "" },
  diffLayout: "unified",
  sessions: {},
  agent: { ...DEFAULT_AGENT, providers: [], memory: { ...DEFAULT_MEMORY, projects: {} }, projectAllow: {}, projectModels: {} },
  environments: BUILTIN_ENVS.map((e) => ({ ...e })),
  defaultEnv: "worktree",
  git: { ...DEFAULT_GIT },
  browser: { ...DEFAULT_BROWSER, sites: {} },
  prefs: sanitizePrefs({}),
});

const oneOf = <T extends string>(list: readonly T[], v: unknown, d: T): T =>
  (list as readonly unknown[]).includes(v) ? (v as T) : d;

/** Fingerprints of the recent projects only. */
function sanitizePrints(v: unknown, recents: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  if (!v || typeof v !== "object" || Array.isArray(v)) return out;
  for (const [k, p] of Object.entries(v)) if (recents.includes(k) && typeof p === "string" && p.length <= 4096) out[k] = p;
  return out;
}

function sanitizeRecents(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  for (const p of v) {
    if (typeof p === "string" && p.trim() && !out.includes(p)) out.push(p);
    if (out.length >= MAX_RECENTS) break;
  }
  return out;
}

function sanitizeTerminal(v: unknown): TerminalSettings {
  const r = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const n = typeof r.scrollback === "number" && Number.isFinite(r.scrollback) ? Math.round(r.scrollback) : SCROLLBACK.default;
  return {
    scrollback: Math.min(SCROLLBACK.max, Math.max(SCROLLBACK.min, n)),
    shell: typeof r.shell === "string" && r.shell ? r.shell : null,
    fontFamily: typeof r.fontFamily === "string" ? r.fontFamily.trim().slice(0, 200) : "",
  };
}

/** Puts `path` first in the recent list, without duplicates, capped at MAX_RECENTS. */
export function pushRecent(list: readonly string[], path: string): string[] {
  const key = (p: string) => p.replace(/[\\/]+$/, "").toLowerCase();
  const same = (a: string) => key(a) === key(path);
  return [path, ...list.filter((p) => !same(p))].slice(0, MAX_RECENTS);
}

/** Anything read from disk becomes a valid Settings. Unknown keys are dropped. */
export function sanitizeSettings(raw: unknown): Settings {
  const r = (raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  const recentProjects = sanitizeRecents(r.recentProjects);
  return {
    look: sanitizeLook(r.look),
    accent: sanitizeAccent(r.accent),
    layout: sanitizeLayout(r.layout),
    sidebarView: oneOf(SIDEBAR_VIEWS, r.sidebarView, DEFAULT_SETTINGS.sidebarView),
    bottomTab: oneOf(BOTTOM_TABS, r.bottomTab, DEFAULT_SETTINGS.bottomTab),
    recentProjects,
    trustedRepos: (Array.isArray(r.trustedRepos) ? r.trustedRepos : []).filter((p): p is string => typeof p === "string" && !!p).slice(-200),
    projectPrints: sanitizePrints(r.projectPrints, recentProjects),
    terminal: sanitizeTerminal(r.terminal),
    diffLayout: oneOf(DIFF_LAYOUTS, r.diffLayout, DEFAULT_SETTINGS.diffLayout),
    sessions: sanitizeSessions(r.sessions, recentProjects),
    agent: sanitizeAgent(r.agent),
    environments: sanitizeEnvs(r.environments),
    defaultEnv: typeof r.defaultEnv === "string" && sanitizeEnvs(r.environments).some((e) => e.id === r.defaultEnv) ? r.defaultEnv : "worktree",
    git: sanitizeGit(r.git),
    browser: sanitizeBrowser(r.browser),
    prefs: sanitizePrefs(r.prefs),
  };
}

/** What the user is told after a load: the file came back from its backup, or started over, or cannot be read. */
export type SettingsNotice = { kind: "restored"; kept?: string | null } | { kind: "reset"; kept?: string | null } | { kind: "unreadable"; why: string };

export interface SettingsBackend {
  /** Returns whatever is stored (maybe nothing, maybe garbage). Throws when the file exists but cannot be read. */
  load(): Promise<unknown>;
  save(s: Settings): Promise<void>;
  /** Set by load when it repaired the file. */
  notice?: SettingsNotice | null;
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
  /** Set when the load repaired the file or could not read it (saves are then off). */
  readonly notice: SettingsNotice | null;
}

/** Loads, sanitizes, and returns a store that saves changes after `debounceMs`. */
export async function openSettings(backend: SettingsBackend, debounceMs = 250): Promise<SettingsStore> {
  // A file that exists but cannot be read is never replaced by defaults: saves stay off.
  let notice: SettingsNotice | null = null;
  let raw: unknown;
  try {
    raw = await backend.load();
    notice = backend.notice ?? null;
  } catch (e) {
    notice = { kind: "unreadable", why: e instanceof Error ? e.message : String(e) };
  }
  const canSave = notice?.kind !== "unreadable";
  let current = sanitizeSettings(raw);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let dirty = false;
  let listeners: ((s: SaveState) => void)[] = [];
  const emit = (s: SaveState) => listeners.forEach((l) => l(s));

  const write = async () => {
    if (timer) clearTimeout(timer);
    timer = undefined;
    if (!dirty) return;
    if (!canSave) {
      emit("error");
      return;
    }
    dirty = false;
    for (const wait of [0, 150, 600]) {
      if (wait) await new Promise((r) => setTimeout(r, wait));
      try {
        await backend.save(current);
        return emit("saved");
      } catch (e) {
        console.error("novacode: could not save settings", e);
      }
    }
    // Another program still holds the file: the change is kept and tried again.
    dirty = true;
    timer ??= setTimeout(write, 5000);
    emit("error");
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
    notice,
  };
}
