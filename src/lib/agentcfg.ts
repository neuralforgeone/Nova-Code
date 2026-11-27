// Agent settings: providers (no keys, ever: those live in the OS keychain),
// the picked model, effort, approvals and the auto-compact threshold.

import { APPROVALS, EFFORTS, type Approvals, type Effort, type ProviderKind } from "../../sidecar/protocol.ts";
import { DEFAULT_POWER, sanitizePower, type PowerSettings } from "./powercfg";

export interface ModelEntry {
  id: string;
  name: string;
  /** Context window in tokens, when the provider says. */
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
  /** Memory switches. */
  memory: MemorySettings;
  /** "Always in this project" approvals, per project root. */
  projectAllow: Record<string, { edits: boolean; commands: string[] }>;
  /** M6: roles, skills, MCP servers, hooks and trusted repo files. */
  power: PowerSettings;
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
  memory: { ...DEFAULT_MEMORY, projects: {} },
  projectAllow: {},
  power: sanitizePower(DEFAULT_POWER),
});

export interface CatalogEntry {
  preset: string;
  name: string;
  desc: string;
  kind: ProviderKind;
  /** "key": API key; "local": no key; "custom": base URL and optional key. */
  auth: "key" | "local" | "url+key";
  baseUrl?: string;
  devOnly?: boolean;
}

/** Providers NovaCode can add. Anthropic runs on the Claude Agent SDK; the rest on NovaCode's own loop. */
export const CATALOG: readonly CatalogEntry[] = [
  { preset: "anthropic", name: "Anthropic", desc: "Claude models · API key", kind: "anthropic", auth: "key" },
  { preset: "muse", name: "Muse", desc: "local engine on this PC", kind: "muse", auth: "local" },
  { preset: "astra", name: "Astra", desc: "OpenAI-compatible · base URL and key", kind: "openai", auth: "url+key" },
  { preset: "openai", name: "OpenAI", desc: "API key", kind: "openai", auth: "key", baseUrl: "https://api.openai.com/v1" },
  { preset: "openrouter", name: "OpenRouter", desc: "many models, one key", kind: "openai", auth: "key", baseUrl: "https://openrouter.ai/api/v1" },
  { preset: "ollama", name: "Ollama", desc: "local · localhost:11434", kind: "ollama", auth: "local", baseUrl: "http://localhost:11434" },
  { preset: "lmstudio", name: "LM Studio", desc: "local · localhost:1234", kind: "openai", auth: "local", baseUrl: "http://localhost:1234/v1" },
  { preset: "custom", name: "Custom endpoint", desc: "OpenAI-compatible · base URL", kind: "openai", auth: "url+key" },
  { preset: "scripted", name: "Scripted demo", desc: "dev builds · no model, runs the nova-api demo", kind: "scripted", auth: "local", devOnly: true },
];

export const catalogEntry = (preset: string) => CATALOG.find((c) => c.preset === preset);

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
    name: typeof r.name === "string" && r.name.trim() ? r.name.trim().slice(0, 80) : String(r.id),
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
  const m = r.model as Record<string, unknown> | null | undefined;
  const model = m && typeof m.provider === "string" && typeof m.id === "string" ? { provider: m.provider, id: m.id } : null;
  const c = typeof r.compactAt === "number" && Number.isFinite(r.compactAt) ? r.compactAt : COMPACT.default;
  return {
    providers,
    model,
    effort: EFFORTS.includes(r.effort as Effort) ? (r.effort as Effort) : DEFAULT_AGENT.effort,
    approvals: APPROVALS.includes(r.approvals as Approvals) ? (r.approvals as Approvals) : DEFAULT_AGENT.approvals,
    compactAt: Math.min(COMPACT.max, Math.max(COMPACT.min, Math.round(c * 100) / 100)),
    memory: sanitizeMemory(r.memory),
    projectAllow: sanitizeAllow(r.projectAllow),
    power: sanitizePower(r.power),
  };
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
    const m = p.models.find((x) => x.on);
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

/** Context window to assume when the provider does not say. */
export const windowOf = (p: ProviderConfig, m: ModelEntry) =>
  m.window ?? (p.kind === "anthropic" ? 1_000_000 : p.kind === "ollama" ? 32_768 : p.kind === "scripted" ? 200_000 : 128_000);

function sanitizeMemory(v: unknown): MemorySettings {
  const r = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const projects: Record<string, "on" | "off"> = {};
  if (r.projects && typeof r.projects === "object")
    for (const [k, val] of Object.entries(r.projects as Record<string, unknown>)) if (val === "on" || val === "off") projects[k] = val;
  return { enabled: r.enabled !== false, write: r.write !== false, projects };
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
