// Environments (Settings › Environments): where a session runs and how it
// gets ready. Secret variables are listed by name only; their values live in
// the OS keychain (Rust: env_secret_*), never in settings or files.

import type { EnvType } from "../../sidecar/protocol.ts";

export interface EnvConfig {
  id: string;
  name: string;
  type: EnvType;
  setup: string;
  /** The dev-server command ("npm run dev"), started per session from the browser. */
  dev?: string;
  /** Plain variables. */
  vars: Record<string, string>;
  /** Names of secret variables (values in the keychain). */
  secrets: string[];
  /** Dev container: devcontainer.json path, relative to the project. */
  container?: string;
  /** SSH: host from the user's ssh config, and the project folder on it. */
  ssh?: { host: string; folder: string };
  /** Built-in environments cannot be deleted. */
  builtin?: boolean;
}

export const ENV_TYPES: Record<EnvType, [string, string]> = {
  local: ["This folder", "runs in the project folder directly · no isolation"],
  worktree: ["Worktree", "isolated copy of the repo · best for parallel sessions"],
  container: ["Dev container", "built from .devcontainer · same tools as CI"],
  ssh: ["SSH host", "runs on another machine over SSH"],
};

export const BUILTIN_ENVS: readonly EnvConfig[] = [
  { id: "local", name: "This folder", type: "local", setup: "", vars: {}, secrets: [], builtin: true },
  { id: "worktree", name: "Worktree", type: "worktree", setup: "", vars: {}, secrets: [], builtin: true },
];

const ID = /^[a-z0-9_-]{1,64}$/i;
const VAR = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const TYPES = Object.keys(ENV_TYPES) as EnvType[];

export function sanitizeEnv(v: unknown): EnvConfig | null {
  if (!v || typeof v !== "object") return null;
  const r = v as Record<string, unknown>;
  if (typeof r.id !== "string" || !ID.test(r.id) || !TYPES.includes(r.type as EnvType)) return null;
  const vars: Record<string, string> = {};
  if (r.vars && typeof r.vars === "object")
    for (const [k, val] of Object.entries(r.vars as Record<string, unknown>)) if (VAR.test(k) && typeof val === "string") vars[k] = val.slice(0, 4000);
  const secrets = Array.isArray(r.secrets) ? [...new Set(r.secrets.filter((s): s is string => typeof s === "string" && VAR.test(s)))] : [];
  // A secret name never doubles as a plain variable (its value would land in settings).
  for (const s of secrets) delete vars[s];
  const ssh = r.ssh && typeof r.ssh === "object" ? (r.ssh as Record<string, unknown>) : null;
  return {
    id: r.id,
    name: typeof r.name === "string" && r.name.trim() ? r.name.trim().slice(0, 80) : r.id,
    type: r.type as EnvType,
    setup: typeof r.setup === "string" ? r.setup.slice(0, 4000) : "",
    dev: typeof r.dev === "string" && r.dev.trim() && !r.dev.includes("\n") ? r.dev.trim().slice(0, 400) : undefined,
    vars,
    secrets,
    container: typeof r.container === "string" && r.container ? r.container : undefined,
    ssh: ssh && typeof ssh.host === "string" && /^[A-Za-z0-9_.@-]+$/.test(ssh.host) ? { host: ssh.host, folder: typeof ssh.folder === "string" ? ssh.folder : "" } : undefined,
    builtin: r.id === "local" || r.id === "worktree" ? true : undefined,
  };
}

export function sanitizeEnvs(v: unknown): EnvConfig[] {
  const out: EnvConfig[] = [];
  if (Array.isArray(v))
    for (const e of v) {
      const s = sanitizeEnv(e);
      if (s && !out.some((x) => x.id === s.id)) out.push(s);
    }
  // The two built-ins always exist, first.
  for (const b of [...BUILTIN_ENVS].reverse()) if (!out.some((x) => x.id === b.id)) out.unshift({ ...b });
  return out;
}

/** Secret-looking names (key, token, password, secret) suggested as secrets. */
export const looksSecret = (name: string) => /KEY|TOKEN|SECRET|PASSWORD|PASSWD|PRIVATE|CREDENTIAL/i.test(name);

export function newEnvId(name: string, taken: readonly EnvConfig[]): string {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "env";
  if (!taken.some((e) => e.id === base)) return base;
  for (let i = 2; ; i++) if (!taken.some((e) => e.id === `${base}-${i}`)) return `${base}-${i}`;
}

/** Shows a variable list without secret values: `API_TOKEN=•••• (keychain)`. */
export const describeVars = (e: EnvConfig) => [...Object.keys(e.vars).map((k) => `${k}=${e.vars[k]}`), ...e.secrets.map((k) => `${k}=•••• (keychain)`)];
