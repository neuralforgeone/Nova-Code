// Agent settings: providers (no keys, ever: those live in the OS keychain),
// the picked model, effort, approvals and the auto-compact threshold.

import { APPROVALS, EFFORTS, type Approvals, type Effort, type ProviderKind, type ProviderRef } from "../../sidecar/protocol.ts";
import { cleanList } from "../../sidecar/cmdlist.ts";
import { DEFAULT_POWER, sanitizePower, type PowerSettings } from "./powercfg";
import { isChatModel, knownWindow } from "../../sidecar/modelinfo.ts";

export interface ModelEntry {
  id: string;
  name: string;
  /** Context window in tokens, as detected when the models were loaded. */
  window?: number;
  /** Shown in the model picker. */
  on: boolean;
}

export interface ProviderConfig {
  /** Stable id; also names the keychain entry. */
  id: string;
  /** Catalog entry it came from ("anthropic", "lmstudio", "custom"...). */
  preset: string;
  kind: ProviderKind;
  name: string;
  baseUrl?: string;
  /** A key is in the keychain (the key itself is never here). */
  hasKey: boolean;
  models: ModelEntry[];
}

/** The models a subagent can run on (the Claude engine). */
export const SUBAGENT_MODELS = ["haiku", "sonnet", "opus"] as const;
export type SubagentModel = (typeof SUBAGENT_MODELS)[number];

export interface ModelRef {
  provider: string;
  id: string;
}

export interface AgentSettings {
  providers: ProviderConfig[];
  model: ModelRef | null;
  effort: Effort;
  approvals: Approvals;
  /** Auto-compact when the context passes this share of the window. */
  compactAt: number;
  /** Spend cap per session in US dollars; 0: no cap. */
  spendCap: number;
  /** The model subagents run on when they name none; null: the main model. */
  subagentModel: SubagentModel | null;
  memory: MemorySettings;
  /** "Always in this project" approvals, per project root. */
  projectAllow: Record<string, { edits: boolean; commands: string[] }>;
  /** The model last picked in each project, per project root; its new sessions start with it. */
  projectModels: Record<string, ModelRef>;
  /** Roles, skills, MCP servers, hooks and trusted repo files. */
  power: PowerSettings;
  /** Settings › Agent: AGENTS.md / NOVA.md and the global instructions. */
  instructions: InstructionSettings;
  /** Settings › Agent: always allowed and never allowed commands. */
  commands: { allow: string[]; deny: string[]; denyVersion?: number };
  /** Settings › Agent: the turn limit new session goals start with. */
  goalLimit: number;
  /** Settings › Agent: in full auto, file tools may reach files outside the project folder (Claude models). */
  outsideFolder: boolean;
  /** Settings › Memory: send project map facts with messages. */
  projectMap: boolean;
}

/** load NOVA.md, AGENTS.md and CLAUDE.md · ask once per project · ignore */
export type InstructionsMode = "load" | "ask" | "ignore";
export const INSTRUCTION_MODES: readonly InstructionsMode[] = ["load", "ask", "ignore"];

export interface InstructionSettings {
  mode: InstructionsMode;
  /** Added to every session in every project. */
  global: string;
  /** Per project root: the hash of the files' exact text and the answer to it. A changed file asks again. */
  trust: Record<string, { hash: string; load: boolean }>;
}

export const DEFAULT_INSTRUCTIONS: Readonly<InstructionSettings> = Object.freeze({ mode: "ask", global: "", trust: {} });
export const DEFAULT_COMMANDS = Object.freeze({
  allow: [] as string[],
  deny: [
    "git push --force",
    "git push -f",
    "git push +*",
    "rm -rf",
    "Remove-Item -r -fo",
    "ri -r -fo",
    "del -r -fo",
    "erase -r -fo",
    "rd -r -fo",
    "rmdir -r -fo",
    "rd /s",
    "rmdir /s",
    "del /s",
    "curl | sh",
    "curl | bash",
    "wget | sh",
    "wget | bash",
    "irm | iex",
    "iwr | iex",
    "Invoke-RestMethod | Invoke-Expression",
    "Invoke-WebRequest | Invoke-Expression",
    "iex (irm",
    "iex (iwr",
  ],
});
/** The list before the PowerShell and cmd spellings were added: a stored copy of it is upgraded. */
const OLD_DENY = ["git push --force", "rm -rf", "curl | sh"];
/** Version of DEFAULT_COMMANDS.deny: a saved list below it gets the defaults it lacks, once. */
const DENY_VERSION = 2;
export const GOAL_TURNS = { min: 1, max: 100, default: 10 } as const;

/** Onboarding and Providers: why a local engine with no models cannot be used yet, or null. */
export function noModelsText(preset: string, models: number): string | null {
  if (models > 0) return null;
  if (preset === "muse") return "Muse is installed but has no models set up. Set one up in Muse, or pick another option.";
  if (preset === "ollama") return "Ollama is running but has no models. Pull one with “ollama pull”, or pick another option.";
  if (preset === "lmstudio") return "LM Studio is running but has no models loaded. Load one in LM Studio, or pick another option.";
  return null;
}

export interface MemorySettings {
  /** Master switch: "Use memory". */
  enabled: boolean;
  /** "Let the agent save new memories" (memory is read-only when off). */
  write: boolean;
  /** Per-project override, by project root. */
  projects: Record<string, "on" | "off">;
}

export const DEFAULT_MEMORY: Readonly<MemorySettings> = Object.freeze({ enabled: true, write: true, projects: {} });

/** What a session gets: null when memory is off for it (master, project or session switch). */
export function memoryFor(m: MemorySettings, project: string, sessionOff: boolean): { project: string; read: boolean; write: boolean } | null {
  // The project override wins over the master switch, both ways; the session switch wins over both.
  const on = m.projects[project] === "on" ? true : m.projects[project] === "off" ? false : m.enabled;
  if (sessionOff || !on) return null;
  return { project, read: true, write: m.write };
}

export const COMPACT = { min: 0.5, max: 0.98, default: 0.85 } as const;

export const DEFAULT_AGENT: Readonly<AgentSettings> = Object.freeze({
  providers: [],
  model: null,
  effort: "high",
  approvals: "ask",
  compactAt: COMPACT.default,
  spendCap: 0,
  subagentModel: null,
  memory: { ...DEFAULT_MEMORY, projects: {} },
  projectAllow: {},
  projectModels: {},
  power: sanitizePower(DEFAULT_POWER),
  instructions: { ...DEFAULT_INSTRUCTIONS, trust: {} },
  commands: { allow: [], deny: [...DEFAULT_COMMANDS.deny], denyVersion: DENY_VERSION },
  goalLimit: GOAL_TURNS.default,
  outsideFolder: true,
  projectMap: true,
});

export interface CatalogEntry {
  preset: string;
  name: string;
  /** English UI text; it is also the i18n key, so show it as t(desc). */
  desc: string;
  kind: ProviderKind;
  /** "key": API key; "local": no key; "custom": base URL and optional key. */
  auth: "key" | "local" | "url+key";
  baseUrl?: string;
  devOnly?: boolean;
  /** The API takes `reasoning_effort` (Meta's Model API); the effort setting is sent as that. */
  reasoning?: boolean;
}

/** Providers NovaCode can add. Anthropic runs on the Claude Agent SDK; the rest on NovaCode's own loop. */
export const CATALOG: readonly CatalogEntry[] = [
  { preset: "anthropic", name: "Anthropic", desc: "Claude models · API key", kind: "anthropic", auth: "key" },
  { preset: "meta", name: "Meta", desc: "Muse Spark models · API key", kind: "openai", auth: "key", baseUrl: "https://api.meta.ai/v1", reasoning: true },
  { preset: "muse", name: "Muse app", desc: "Meta's Muse engine on this computer", kind: "muse", auth: "local" },
  { preset: "openai", name: "OpenAI", desc: "API key", kind: "openai", auth: "key", baseUrl: "https://api.openai.com/v1" },
  { preset: "openrouter", name: "OpenRouter", desc: "many models, one key", kind: "openai", auth: "key", baseUrl: "https://openrouter.ai/api/v1" },
  { preset: "ollama", name: "Ollama", desc: "local · localhost:11434", kind: "ollama", auth: "local", baseUrl: "http://localhost:11434" },
  { preset: "lmstudio", name: "LM Studio", desc: "local · localhost:1234", kind: "openai", auth: "local", baseUrl: "http://localhost:1234/v1" },
  { preset: "custom", name: "Custom endpoint", desc: "OpenAI-compatible · base URL", kind: "openai", auth: "url+key" },
  { preset: "scripted", name: "Scripted demo", desc: "no model · runs a real task on the sample project", kind: "scripted", auth: "local" },
];

/** In the model pickers: switched on and able to chat (image, voice and embedding models are not). */
export const offered = (m: ModelEntry) => m.on && isChatModel(m.id);

export const catalogEntry = (preset: string) => CATALOG.find((c) => c.preset === preset);

/** What the sidecar gets to reach a provider (the key is added by the Rust core). */
export const providerRef = (p: ProviderConfig): ProviderRef => ({ id: p.id, name: p.name, kind: p.kind, baseUrl: p.baseUrl, ...(catalogEntry(p.preset)?.reasoning ? { reasoning: true } : {}) });

const KINDS: readonly ProviderKind[] = ["anthropic", "openai", "ollama", "muse", "scripted"];
const ID = /^[a-z0-9_-]{1,64}$/i;

function sanitizeModels(v: unknown): ModelEntry[] {
  if (!Array.isArray(v)) return [];
  const seen = new Set<string>();
  const out: ModelEntry[] = [];
  for (const m of v.slice(0, 2000)) {
    if (!m || typeof m !== "object") continue;
    const r = m as Record<string, unknown>;
    if (typeof r.id !== "string" || !r.id || seen.has(r.id)) continue;
    seen.add(r.id);
    out.push({
      id: r.id.slice(0, 200),
      name: typeof r.name === "string" && r.name ? r.name.slice(0, 200) : r.id,
      window: typeof r.window === "number" && r.window > 0 ? Math.round(r.window) : undefined,
      on: r.on !== false,
    });
  }
  return out;
}

function sanitizeProvider(v: unknown): ProviderConfig | null {
  if (!v || typeof v !== "object") return null;
  const r = v as Record<string, unknown>;
  if (typeof r.id !== "string" || !ID.test(r.id)) return null;
  if (!KINDS.includes(r.kind as ProviderKind)) return null;
  const url = typeof r.baseUrl === "string" && /^https?:\/\/\S+$/i.test(r.baseUrl.trim()) ? r.baseUrl.trim() : undefined;
  return {
    id: r.id,
    preset: typeof r.preset === "string" ? r.preset : String(r.kind),
    kind: r.kind as ProviderKind,
    // Cards saved before the local engine's tile was renamed still say "Muse".
    name: r.preset === "muse" && r.name === "Muse" ? "Muse app" : typeof r.name === "string" && r.name.trim() ? r.name.trim().slice(0, 80) : String(r.id),
    baseUrl: url,
    hasKey: r.hasKey === true,
    models: sanitizeModels(r.models),
  };
}

export function sanitizeAgent(raw: unknown): AgentSettings {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const providers: ProviderConfig[] = [];
  if (Array.isArray(r.providers))
    for (const p of r.providers) {
      const s = sanitizeProvider(p);
      if (s && !providers.some((x) => x.id === s.id)) providers.push(s);
    }
  const model = sanitizeModelRef(r.model);
  const c = typeof r.compactAt === "number" && Number.isFinite(r.compactAt) ? r.compactAt : COMPACT.default;
  return {
    providers,
    model,
    effort: EFFORTS.includes(r.effort as Effort) ? (r.effort as Effort) : DEFAULT_AGENT.effort,
    approvals: APPROVALS.includes(r.approvals as Approvals) ? (r.approvals as Approvals) : DEFAULT_AGENT.approvals,
    compactAt: Math.min(COMPACT.max, Math.max(COMPACT.min, Math.round(c * 100) / 100)),
    spendCap: typeof r.spendCap === "number" && Number.isFinite(r.spendCap) && r.spendCap > 0 ? Math.round(r.spendCap * 100) / 100 : 0,
    subagentModel: SUBAGENT_MODELS.includes(r.subagentModel as SubagentModel) ? (r.subagentModel as SubagentModel) : null,
    memory: sanitizeMemory(r.memory),
    projectAllow: sanitizeAllow(r.projectAllow),
    projectModels: sanitizeProjectModels(r.projectModels),
    power: sanitizePower(r.power),
    instructions: sanitizeInstructions(r.instructions),
    commands: sanitizeCommands(r.commands),
    goalLimit: typeof r.goalLimit === "number" && Number.isFinite(r.goalLimit) ? Math.min(GOAL_TURNS.max, Math.max(GOAL_TURNS.min, Math.round(r.goalLimit))) : GOAL_TURNS.default,
    // Never set: the default. Anything but a real true (a broken file) is off.
    outsideFolder: r.outsideFolder === undefined ? DEFAULT_AGENT.outsideFolder : r.outsideFolder === true,
    projectMap: r.projectMap === undefined ? DEFAULT_AGENT.projectMap : r.projectMap === true,
  };
}

function sanitizeInstructions(v: unknown): InstructionSettings {
  const r = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const trust: InstructionSettings["trust"] = {};
  for (const [k, x] of Object.entries(r.trust && typeof r.trust === "object" ? (r.trust as Record<string, unknown>) : {})) {
    const t = (x && typeof x === "object" ? x : {}) as Record<string, unknown>;
    if (typeof t.hash === "string" && /^[0-9a-f]{64}$/.test(t.hash)) trust[k] = { hash: t.hash, load: t.load === true };
  }
  return {
    mode: INSTRUCTION_MODES.includes(r.mode as InstructionsMode) ? (r.mode as InstructionsMode) : DEFAULT_INSTRUCTIONS.mode,
    global: typeof r.global === "string" ? r.global.slice(0, 20_000) : "",
    trust,
  };
}

/** Missing lists get the defaults; a list the user emptied stays empty. Defaults added later join an older list once. */
function sanitizeCommands(v: unknown): { allow: string[]; deny: string[]; denyVersion: number } {
  const r = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  let deny = Array.isArray(r.deny) ? cleanList(r.deny) : [...DEFAULT_COMMANDS.deny];
  if (deny.length === OLD_DENY.length && OLD_DENY.every((d) => deny.includes(d))) deny = [...DEFAULT_COMMANDS.deny];
  if (deny.length > 0 && (typeof r.denyVersion !== "number" || r.denyVersion < DENY_VERSION)) deny = [...deny, ...DEFAULT_COMMANDS.deny.filter((d) => !deny.includes(d))];
  return { allow: Array.isArray(r.allow) ? cleanList(r.allow) : [...DEFAULT_COMMANDS.allow], deny, denyVersion: DENY_VERSION };
}

/** The picked model if it still exists, else the best default: Opus 5.5, then the first model shown. */
export function resolveModel(a: AgentSettings): { provider: ProviderConfig; model: ModelEntry } | null {
  const find = (ref: ModelRef | null) => {
    if (!ref) return null;
    const p = a.providers.find((x) => x.id === ref.provider);
    const m = p?.models.find((x) => x.id === ref.id);
    return p && m ? { provider: p, model: m } : null;
  };
  const picked = find(a.model);
  if (picked) return picked;
  const opus = a.providers.find((p) => p.kind === "anthropic")?.models.find((m) => m.id === "claude-opus-5-5");
  if (opus) return find({ provider: a.providers.find((p) => p.kind === "anthropic")!.id, id: opus.id });
  for (const p of a.providers) {
    const m = p.models.find(offered);
    if (m) return { provider: p, model: m };
  }
  return null;
}

/** A short id for a new provider of this preset that is not taken yet. */
export function newProviderId(preset: string, taken: readonly ProviderConfig[]): string {
  const base = preset.replace(/[^a-z0-9_-]/gi, "").slice(0, 40) || "provider";
  if (!taken.some((p) => p.id === base) && preset !== "custom") return base;
  for (let i = 2; ; i++) if (!taken.some((p) => p.id === `${base}-${i}`)) return `${base}-${i}`;
}

/** The detected window: what the provider reported, else a documented value. undefined when nothing says. */
export const reportedWindow = (m: ModelEntry): number | undefined => m.window ?? knownWindow(m.id);

/**
 * The window the context ring and auto-compact use when nothing reports one: kept small, so
 * a model with a smaller window than assumed still compacts in time. A server on this
 * computer usually runs a small local model.
 */
export function fallbackWindow(p: ProviderConfig): number {
  let local = p.kind === "ollama";
  try {
    if (p.baseUrl) local ||= ["localhost", "127.0.0.1", "[::1]"].includes(new URL(p.baseUrl).hostname);
  } catch {
    /* a bad base URL: not local */
  }
  return local ? 32_768 : 128_000;
}

/** The window the engine works with: the detected one, else the fallback. */
export const windowOf = (p: ProviderConfig, m: ModelEntry) => reportedWindow(m) ?? fallbackWindow(p);

function sanitizeMemory(v: unknown): MemorySettings {
  const r = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const projects: Record<string, "on" | "off"> = {};
  if (r.projects && typeof r.projects === "object")
    for (const [k, val] of Object.entries(r.projects as Record<string, unknown>)) if (val === "on" || val === "off") projects[k] = val;
  return { enabled: r.enabled !== false, write: r.write !== false, projects };
}

function sanitizeModelRef(v: unknown): ModelRef | null {
  const m = v as Record<string, unknown> | null | undefined;
  return m && typeof m.provider === "string" && typeof m.id === "string" ? { provider: m.provider, id: m.id } : null;
}

function sanitizeProjectModels(v: unknown): Record<string, ModelRef> {
  const out: Record<string, ModelRef> = {};
  if (v && typeof v === "object")
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
      const m = sanitizeModelRef(val);
      if (m) out[k] = m;
    }
  return out;
}

function sanitizeAllow(v: unknown): Record<string, { edits: boolean; commands: string[] }> {
  const out: Record<string, { edits: boolean; commands: string[] }> = {};
  if (v && typeof v === "object")
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
      const r = (val && typeof val === "object" ? val : {}) as Record<string, unknown>;
      const commands = Array.isArray(r.commands) ? [...new Set(r.commands.filter((c): c is string => typeof c === "string" && !!c.trim()).map((c) => c.trim()))].slice(0, 200) : [];
      out[k] = { edits: r.edits === true, commands };
    }
  return out;
}
