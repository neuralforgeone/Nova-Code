// Settings for agent roles (Settings › Agents), skills switches, MCP servers,
// hooks and the trust store for repo files. Stored with the agent settings;
// never a secret value (MCP secrets live in the OS keychain).

import { APPROVALS, EFFORTS, HOOK_EVENTS, type Approvals, type Effort, type HookEvent, type HookSpec, type McpServerSpec, type McpToolCfg, type RoleSpec, type RoleTools } from "../../sidecar/protocol.ts";
import type { ModelRef } from "./agentcfg";
import { t } from "./i18n";

export interface RoleCfg {
  id: string;
  name: string;
  /** One line in the Agent menu. */
  desc: string;
  /** Added to the system prompt. */
  prompt: string;
  /** Defaults for a session in this role (null: the app's own setting). */
  model: ModelRef | null;
  effort: Effort | null;
  approvals: Approvals | null;
  tools: RoleTools;
  subagents: boolean;
  comments: boolean;
  builtin: boolean;
}

/** A project's changes to a role (Settings › Agents › this project). */
export type RoleOverride = Partial<Pick<RoleCfg, "prompt" | "model" | "effort" | "approvals" | "tools" | "subagents">>;

export interface McpCfg {
  id: string;
  name: string;
  type: "stdio" | "http";
  command: string;
  args: string[];
  url: string;
  env: Record<string, string>;
  /** Secret names (values in the keychain). */
  secrets: string[];
  enabled: boolean;
  /** Off: the server starts only in sessions that turn it on from + in the chat. */
  everySession: boolean;
  tools: Record<string, McpToolCfg>;
  /** null: every project; else this project's root. */
  project: string | null;
}

export interface HookCfg {
  id: string;
  event: HookEvent;
  matcher: string;
  command: string;
  timeout: number;
  enabled: boolean;
  /** null: every project; else this project's root. */
  project: string | null;
}

export interface PowerSettings {
  roles: RoleCfg[];
  defaultRole: string;
  roleProjects: Record<string, Record<string, RoleOverride>>;
  /** Skill folders switched off (by folder path). */
  skillsOff: string[];
  mcp: McpCfg[];
  hooks: HookCfg[];
  /** Repo files (.nova/mcp.json, .nova/hooks.json) the user trusted: their exact text's hash, per project. */
  trust: Record<string, { mcp?: string; hooks?: string }>;
  /** Per project: repo MCP servers' switches and tool settings, by server name. */
  repoMcp: Record<string, Record<string, { enabled: boolean; tools: Record<string, McpToolCfg> }>>;
}

const ALL: RoleTools = { read: true, edit: true, shell: true, browser: true, mcp: "all" };

export const BUILTIN_ROLES: readonly RoleCfg[] = Object.freeze([
  { id: "build", name: "Build", desc: "writes and edits code", prompt: "", model: null, effort: null, approvals: null, tools: { ...ALL }, subagents: true, comments: false, builtin: true },
  {
    id: "plan",
    name: "Plan",
    desc: "plans only, no edits",
    prompt: "Plan only. Read what you need, then write a short step-by-step plan: the files to change, what changes in each, and how to test it. Do not change anything.",
    model: null,
    effort: null,
    approvals: null,
    // No MCP servers by default: a server's tool may write files. Add servers here deliberately.
    tools: { read: true, edit: false, shell: false, browser: true, mcp: [] },
    subagents: false,
    comments: false,
    builtin: true,
  },
  {
    id: "review",
    name: "Review",
    desc: "read-only, comments on the diff",
    prompt: "Review the session's changes like a careful senior engineer: bugs first, then risky code, missing tests and unclear names. Comment on the exact line; do not rewrite the code.",
    model: null,
    effort: null,
    approvals: null,
    tools: { read: true, edit: false, shell: false, browser: false, mcp: [] },
    subagents: false,
    comments: true,
    builtin: true,
  },
  {
    id: "explore",
    name: "Explore",
    desc: "answers questions about the code",
    prompt: "Explore the code to answer the question. Say where things are with path:line references. Do not change anything.",
    model: null,
    effort: "medium",
    approvals: null,
    tools: { read: true, edit: false, shell: false, browser: true, mcp: [] },
    subagents: false,
    comments: false,
    builtin: true,
  },
]);

/** The name a role shows: the names the app gives (built-in, "New role", "<name> copy") are stored in English and translated here. */
export function roleLabel(r: Pick<RoleCfg, "name" | "builtin">): string {
  if (r.builtin) return t(r.name);
  if (r.name === "New role") return t(r.name);
  const stem = r.name.endsWith(" copy") ? r.name.slice(0, -" copy".length) : null;
  const base = stem && BUILTIN_ROLES.find((b) => b.name === stem);
  return base ? t("{role} copy", { role: t(base.name) }) : r.name;
}

export const DEFAULT_POWER: Readonly<PowerSettings> = Object.freeze({
  roles: BUILTIN_ROLES.map((r) => ({ ...r, tools: { ...r.tools } })),
  defaultRole: "build",
  roleProjects: {},
  skillsOff: [],
  mcp: [],
  hooks: [],
  trust: {},
  repoMcp: {},
});

const ID = /^[a-z0-9][a-z0-9_-]{0,47}$/;
const s = (v: unknown, max = 4000) => (typeof v === "string" ? v.slice(0, max) : "");
const rec = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const strMap = (v: unknown): Record<string, string> => Object.fromEntries(Object.entries(rec(v)).filter(([k, x]) => typeof x === "string" && /^[A-Za-z_][\w-]{0,127}$/.test(k)) as [string, string][]);
const strList = (v: unknown, max = 200) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(0, max) : []);

function sanitizeTools(v: unknown, def: RoleTools): RoleTools {
  const r = rec(v);
  const b = (k: keyof Omit<RoleTools, "mcp">) => (typeof r[k] === "boolean" ? (r[k] as boolean) : def[k]);
  return { read: b("read"), edit: b("edit"), shell: b("shell"), browser: b("browser"), mcp: r.mcp === "all" ? "all" : Array.isArray(r.mcp) ? strList(r.mcp, 100) : def.mcp };
}

function sanitizeModel(v: unknown): ModelRef | null {
  const r = rec(v);
  return typeof r.provider === "string" && typeof r.id === "string" ? { provider: r.provider, id: r.id } : null;
}

function sanitizeRole(v: unknown): RoleCfg | null {
  const r = rec(v);
  const id = s(r.id, 48);
  if (!ID.test(id)) return null;
  const base = BUILTIN_ROLES.find((b) => b.id === id);
  return {
    id,
    name: s(r.name, 40).trim() || base?.name || id,
    desc: s(r.desc, 120),
    prompt: s(r.prompt, 8000),
    model: sanitizeModel(r.model),
    effort: EFFORTS.includes(r.effort as Effort) ? (r.effort as Effort) : null,
    approvals: APPROVALS.includes(r.approvals as Approvals) ? (r.approvals as Approvals) : null,
    tools: sanitizeTools(r.tools, base?.tools ?? ALL),
    subagents: typeof r.subagents === "boolean" ? r.subagents : (base?.subagents ?? false),
    comments: typeof r.comments === "boolean" ? r.comments : (base?.comments ?? false),
    builtin: !!base,
  };
}
const lockedRole = (r: RoleCfg | null) => (r ? locked(r) : r);

function sanitizeToolCfgs(v: unknown): Record<string, McpToolCfg> {
  const out: Record<string, McpToolCfg> = {};
  for (const [k, x] of Object.entries(rec(v)).slice(0, 500)) {
    const r = rec(x);
    out[k.slice(0, 128)] = { on: r.on !== false, approval: r.approval === "auto" ? "auto" : "ask" };
  }
  return out;
}

function sanitizeMcp(v: unknown): McpCfg | null {
  const r = rec(v);
  const id = s(r.id, 48);
  if (!ID.test(id) || id === "nova") return null;
  const type = r.type === "http" ? "http" : "stdio";
  return {
    id,
    name: s(r.name, 60).trim() || id,
    type,
    command: s(r.command, 1000),
    args: strList(r.args, 64).map((a) => a.slice(0, 2000)),
    url: s(r.url, 2000),
    env: strMap(r.env),
    secrets: strList(r.secrets, 50).filter((n) => /^[A-Za-z_][\w-]{0,127}$/.test(n)),
    enabled: r.enabled !== false,
    everySession: r.everySession !== false,
    tools: sanitizeToolCfgs(r.tools),
    project: typeof r.project === "string" && r.project ? r.project : null,
  };
}

function sanitizeHook(v: unknown): HookCfg | null {
  const r = rec(v);
  const id = s(r.id, 48);
  const command = s(r.command, 4000).trim();
  if (!ID.test(id) || !command || !HOOK_EVENTS.includes(r.event as HookEvent)) return null;
  const t = Number(r.timeout);
  return { id, event: r.event as HookEvent, matcher: s(r.matcher, 200), command, timeout: Number.isFinite(t) && t > 0 ? Math.min(600, Math.round(t)) : 30, enabled: r.enabled === true, project: typeof r.project === "string" && r.project ? r.project : null };
}

export function sanitizePower(raw: unknown): PowerSettings {
  const r = rec(raw);
  const roles: RoleCfg[] = [];
  for (const x of Array.isArray(r.roles) ? r.roles.slice(0, 50) : []) {
    const role = lockedRole(sanitizeRole(x));
    if (role && !roles.some((y) => y.id === role.id)) roles.push(role);
  }
  // Built-in roles are always there (they can be edited, not deleted).
  for (const b of BUILTIN_ROLES) if (!roles.some((x) => x.id === b.id)) roles.splice(BUILTIN_ROLES.indexOf(b), 0, { ...b, tools: { ...b.tools } });
  const roleProjects: PowerSettings["roleProjects"] = {};
  for (const [p, m] of Object.entries(rec(r.roleProjects))) {
    const o: Record<string, RoleOverride> = {};
    for (const [id, x] of Object.entries(rec(m))) {
      const v = rec(x);
      const ov: RoleOverride = {};
      if (typeof v.prompt === "string") ov.prompt = v.prompt.slice(0, 8000);
      if ("model" in v) ov.model = sanitizeModel(v.model);
      if ("effort" in v) ov.effort = EFFORTS.includes(v.effort as Effort) ? (v.effort as Effort) : null;
      if ("approvals" in v) ov.approvals = APPROVALS.includes(v.approvals as Approvals) ? (v.approvals as Approvals) : null;
      if (v.tools) ov.tools = sanitizeTools(v.tools, roles.find((x) => x.id === id)?.tools ?? ALL);
      if (typeof v.subagents === "boolean") ov.subagents = v.subagents;
      o[id] = ov;
    }
    roleProjects[p] = o;
  }
  const mcp: McpCfg[] = [];
  for (const x of Array.isArray(r.mcp) ? r.mcp.slice(0, 50) : []) {
    const m = sanitizeMcp(x);
    if (m && !mcp.some((y) => y.id === m.id)) mcp.push(m);
  }
  const hooks: HookCfg[] = [];
  for (const x of Array.isArray(r.hooks) ? r.hooks.slice(0, 100) : []) {
    const h = sanitizeHook(x);
    if (h && !hooks.some((y) => y.id === h.id)) hooks.push(h);
  }
  const trust: PowerSettings["trust"] = {};
  for (const [p, x] of Object.entries(rec(r.trust))) {
    const v = rec(x);
    trust[p] = { ...(typeof v.mcp === "string" ? { mcp: v.mcp } : {}), ...(typeof v.hooks === "string" ? { hooks: v.hooks } : {}) };
  }
  const repoMcp: PowerSettings["repoMcp"] = {};
  for (const [p, x] of Object.entries(rec(r.repoMcp))) {
    const o: Record<string, { enabled: boolean; tools: Record<string, McpToolCfg> }> = {};
    for (const [n, y] of Object.entries(rec(x))) o[n] = { enabled: rec(y).enabled !== false, tools: sanitizeToolCfgs(rec(y).tools) };
    repoMcp[p] = o;
  }
  const defaultRole = typeof r.defaultRole === "string" && roles.some((x) => x.id === r.defaultRole) ? r.defaultRole : "build";
  return { roles, defaultRole, roleProjects, skillsOff: strList(r.skillsOff, 500), mcp, hooks, trust, repoMcp };
}

/** The role as it applies in `project`: the project's override on top. */
export function effectiveRole(p: PowerSettings, id: string | undefined, project: string): RoleCfg {
  const base = p.roles.find((r) => r.id === (id ?? p.defaultRole)) ?? p.roles.find((r) => r.id === p.defaultRole) ?? p.roles[0];
  const ov = p.roleProjects[project]?.[base.id];
  if (!ov) return locked(base);
  return locked({ ...base, ...ov, prompt: ov.prompt !== undefined ? [base.prompt, ov.prompt].filter((x) => x.trim()).join("\n\n") : base.prompt, tools: ov.tools ?? base.tools });
}

/** The per-project overrides without a deleted role's, so a new role with the same id starts clean. */
export function roleProjectsWithout(roleProjects: PowerSettings["roleProjects"], id: string): PowerSettings["roleProjects"] {
  return Object.fromEntries(Object.entries(roleProjects).map(([p, m]) => [p, Object.fromEntries(Object.entries(m).filter(([k]) => k !== id))]));
}

/** Plan never edits and Review is read-only, whatever was saved or overridden. */
export function locked(r: RoleCfg): RoleCfg {
  if (r.id === "plan") return { ...r, tools: { ...r.tools, edit: false, shell: false } };
  if (r.id === "review") return { ...r, tools: { ...r.tools, edit: false, shell: false }, comments: true };
  return r;
}
export const LOCKED: Record<string, string> = { plan: "Plan never edits files or runs commands (NovaCode refuses those calls).", review: "Review is read-only: no edits, no commands. It comments on the diff." };

export const roleSpec = (r: RoleCfg): RoleSpec => ({ id: r.id, name: r.name, prompt: r.prompt, tools: { ...r.tools }, subagents: r.subagents, comments: r.comments });

/** Does the role `b` allow something `a` does not? Then it waits for the running turn to end. */
export const widens = (a: RoleSpec | null, b: RoleSpec): boolean => !!a && ((["read", "edit", "shell", "browser"] as const).some((k) => b.tools[k] && !a.tools[k]) || (b.subagents && !a.subagents));

/** A short id for a new item that is not taken yet. */
export function newCfgId(base: string, taken: readonly { id: string }[]): string {
  const b = base.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "item";
  if (!taken.some((x) => x.id === b) && b !== "nova") return b;
  for (let i = 2; ; i++) if (!taken.some((x) => x.id === `${b}-${i}`)) return `${b}-${i}`;
}

export interface RepoMcp {
  name: string;
  type: "stdio" | "http";
  command: string;
  args: string[];
  url: string;
  env: Record<string, string>;
}

export interface RepoHook {
  event: HookEvent;
  matcher: string;
  command: string;
  timeout: number;
}

/**
 * Parses .nova/mcp.json in NovaCode's shape ({ "servers": [ { name, ... } ] }),
 * Claude Code's and Cursor's ({ "mcpServers": { name: { ... } } }) or VS Code's
 * ({ "servers": { name: { ... } } }). An HTTP server's headers go where NovaCode
 * keeps them (env); "sse" and "streamable-http" count as http. ${VAR} references
 * stay as written and are filled in when the server starts.
 */
export function parseRepoMcp(text: string): { servers: RepoMcp[]; error?: string } {
  let j: Record<string, unknown>;
  try {
    j = rec(JSON.parse(text.replace(/^\uFEFF/, "")));
  } catch (e) {
    return { servers: [], error: `.nova/mcp.json is not valid JSON: ${e instanceof Error ? e.message : e}` };
  }
  const named = (o: unknown) => Object.entries(rec(o)).map(([name, v]) => ({ ...rec(v), name }));
  const list: Record<string, unknown>[] = Array.isArray(j.servers) ? j.servers.map(rec) : j.servers ? named(j.servers) : named(j.mcpServers);
  const servers = list
    .slice(0, 30)
    .map((r): RepoMcp => {
      const name = s(r.name, 60).trim();
      const http = r.type === "http" || r.type === "sse" || r.type === "streamable-http" || (!r.command && !!r.url);
      return { name, type: http ? "http" : "stdio", command: s(r.command, 1000), args: strList(r.args, 64), url: s(r.url, 2000), env: http ? { ...strMap(r.env), ...strMap(r.headers) } : strMap(r.env) };
    })
    .filter((x) => ID.test(x.name.toLowerCase().replace(/[^a-z0-9_-]/g, "-")) && (x.type === "http" ? !!x.url : !!x.command));
  if (!servers.length)
    return {
      servers,
      error: list.length
        ? ".nova/mcp.json lists servers, but none has a usable name and a command (or a URL)."
        : '.nova/mcp.json has no servers. Use { "servers": [ { "name", "command", "args" } ] } or { "mcpServers": { "name": { "command", "args" } } }.',
    };
  return { servers };
}

/** Parses .nova/hooks.json: { "hooks": [ { event, matcher?, command, timeout? } ] }. */
export function parseRepoHooks(text: string): { hooks: RepoHook[]; error?: string } {
  try {
    const j = rec(JSON.parse(text));
    const hooks = (Array.isArray(j.hooks) ? j.hooks : [])
      .slice(0, 50)
      .map((x) => {
        const r = rec(x);
        const t = Number(r.timeout);
        return { event: r.event as HookEvent, matcher: s(r.matcher, 200), command: s(r.command, 4000).trim(), timeout: Number.isFinite(t) && t > 0 ? Math.min(600, t) : 30 };
      })
      .filter((h) => HOOK_EVENTS.includes(h.event) && h.command);
    return { hooks };
  } catch (e) {
    return { hooks: [], error: `.nova/hooks.json is not valid JSON: ${e instanceof Error ? e.message : e}` };
  }
}

/** SHA-256 of a repo file's exact text: what "trust" is given to. */
export async function trustHash(text: string): Promise<string> {
  const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
}

export const repoServerId = (name: string) => `repo-${name.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").slice(0, 40)}`;

/** Authorization header value for a pasted access token; a value that already names its scheme is kept. */
export function bearerValue(token: string): string {
  const v = token.trim();
  return /^(bearer|basic|token)\s+\S/i.test(v) ? v : `Bearer ${v}`;
}

const TOKEN_PAGES: [RegExp, string][] = [
  [/^https:\/\/mcp\.supabase\.com\//i, "https://supabase.com/dashboard/account/tokens"],
  [/^https:\/\/api\.githubcopilot\.com\/mcp/i, "https://github.com/settings/personal-access-tokens"],
];

/** Where a known MCP host hands out access tokens, or null. */
export const tokenPage = (url: string): string | null => TOKEN_PAGES.find(([re]) => re.test(url.trim()))?.[1] ?? null;

const roleAllows = (role: { tools: RoleTools }, id: string) => role.tools.mcp === "all" || role.tools.mcp.includes(id);

/** The servers a session in `project` can turn on from + in the chat: enabled, not started in every session, allowed by the role. */
export function onDemandMcp(p: PowerSettings, project: string, role: { tools: RoleTools }): McpCfg[] {
  return p.mcp.filter((m) => m.enabled && !m.everySession && (m.project === null || m.project === project) && roleAllows(role, m.id));
}

/** The MCP servers a session in `project` gets: enabled global and project ones, plus trusted repo ones. `on`: the on-demand servers this session turned on. */
export function mcpFor(p: PowerSettings, project: string, repo: { servers: RepoMcp[]; trusted: boolean } | null, role: RoleSpec, on: readonly string[] = []): McpServerSpec[] {
  const ok = (id: string) => roleAllows(role, id);
  const mine = p.mcp.filter((m) => m.enabled && (m.project === null || m.project === project) && ok(m.id) && (m.everySession || on.includes(m.id))).map((m): McpServerSpec => ({ id: m.id, name: m.name, type: m.type, command: m.command, args: m.args, url: m.url, env: m.env, secrets: m.secrets, tools: m.tools }));
  const fromRepo =
    repo?.trusted
      ? repo.servers
          .map((r) => ({ r, id: repoServerId(r.name), st: p.repoMcp[project]?.[r.name] }))
          .filter((x) => x.st?.enabled !== false && ok(x.id))
          .map((x): McpServerSpec => ({ id: x.id, name: x.r.name, type: x.r.type, command: x.r.command, args: x.r.args, url: x.r.url, env: x.r.env, secrets: [], tools: x.st?.tools ?? {} }))
      : [];
  return [...mine, ...fromRepo];
}

/** The hooks a session in `project` runs: enabled global and project ones, plus trusted repo ones. */
export function hooksFor(p: PowerSettings, project: string, repo: { hooks: RepoHook[]; trusted: boolean } | null): HookSpec[] {
  const mine = p.hooks.filter((h) => h.enabled && (h.project === null || h.project === project)).map((h): HookSpec => ({ id: h.id, event: h.event, matcher: h.matcher, command: h.command, timeout: h.timeout, source: h.project ? "project" : "global" }));
  const fromRepo = repo?.trusted ? repo.hooks.map((h, i): HookSpec => ({ id: `repo-${i}`, event: h.event, matcher: h.matcher, command: h.command, timeout: h.timeout, source: "project" })) : [];
  return [...mine, ...fromRepo];
}
