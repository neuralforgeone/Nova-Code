// The M6 store: what a session gets from Settings › Agents, Skills, MCP and
// Hooks, the trust prompt for a project's repo files, the skills list and the
// MCP status checks. Repo files (.nova/mcp.json, .nova/hooks.json) never run
// until the user trusted their exact text; a changed file asks again.

import { createSignal } from "solid-js";
import type { AgentCommand, AgentEvent, Envelope, HookSpec, McpServerSpec, RoleSpec, SkillRef } from "../../sidecar/protocol.ts";
import type { AgentSettings } from "./agentcfg";
import { effectiveRole, hooksFor, mcpFor, parseRepoHooks, parseRepoMcp, repoServerId, roleSpec, trustHash, type McpCfg, type PowerSettings, type RepoHook, type RepoMcp, type RoleCfg } from "./powercfg";

export interface SkillInfo {
  name: string;
  description: string;
  dir: string;
  scope: "global" | "project";
}

export interface PowerApi {
  skillsList(project: string | null): Promise<SkillInfo[]>;
  skillsRead(project: string | null, dir: string): Promise<string>;
  skillsImport(src: string): Promise<string>;
  skillsDir(): Promise<string>;
  repoConfig(project: string, kind: "mcp" | "hooks"): Promise<string | null>;
  runBranchDelete(repo: string, branch: string): Promise<void>;
}

async function invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(cmd, args);
}

export const tauriPowerApi: PowerApi = {
  skillsList: (project) => invoke("skills_list", { project }),
  skillsRead: (project, dir) => invoke("skills_read", { project, dir }),
  skillsImport: (src) => invoke("skills_import", { src }),
  skillsDir: () => invoke("skills_dir"),
  repoConfig: (project, kind) => invoke("repo_config", { project, kind }),
  runBranchDelete: (repo, branch) => invoke("run_branch_delete", { repo, branch }),
};

export interface RepoFiles {
  mcp: { text: string; hash: string; servers: RepoMcp[]; error?: string } | null;
  hooks: { text: string; hash: string; hooks: RepoHook[]; error?: string } | null;
}

export type McpStatus = { state: "checking" } | { state: "connected"; tools: { name: string; description: string }[] } | { state: "error"; error: string };

export interface StartPower {
  role: RoleSpec;
  skills: SkillRef[];
  mcp: McpServerSpec[];
  hooks: HookSpec[];
}

export interface PowerDeps {
  api: PowerApi;
  agentApi: { send(cmd: Envelope<AgentCommand>): Promise<void> };
  agent: () => AgentSettings;
  setAgent: (a: AgentSettings) => void;
  ask: (title: string, body: string, options: { id: string; label: string; primary?: boolean; danger?: boolean }[]) => Promise<string>;
}

/** The exact commands a repo file would run, for the trust prompt. */
export function trustText(kind: "mcp" | "hooks", f: NonNullable<RepoFiles["mcp"]> | NonNullable<RepoFiles["hooks"]>): string {
  if (kind === "mcp") return (f as NonNullable<RepoFiles["mcp"]>).servers.map((s) => `${s.name}: ${s.type === "http" ? s.url : [s.command, ...s.args].join(" ")}`).join("\n");
  return (f as NonNullable<RepoFiles["hooks"]>).hooks.map((h) => `${h.event}${h.matcher ? ` (${h.matcher})` : ""}: ${h.command}`).join("\n");
}

export function createPower(d: PowerDeps) {
  const [repo, setRepo] = createSignal<Record<string, RepoFiles>>({});
  const [skills, setSkills] = createSignal<Record<string, SkillInfo[]>>({});
  const [status, setStatus] = createSignal<Record<string, McpStatus>>({});
  /** Repo files the user said "not now" to, this app run (project|kind|hash). */
  const declined = new Set<string>();
  const probes = new Map<string, (e: Extract<AgentEvent, { t: "mcp_status" }>) => void>();

  const power = () => d.agent().power;
  const setPower = (p: Partial<PowerSettings>) => d.setAgent({ ...d.agent(), power: { ...power(), ...p } });

  async function loadRepo(project: string): Promise<RepoFiles> {
    const [m, h] = await Promise.all([d.api.repoConfig(project, "mcp").catch(() => null), d.api.repoConfig(project, "hooks").catch(() => null)]);
    const files: RepoFiles = {
      mcp: m === null ? null : { text: m, hash: await trustHash(m), ...parseRepoMcp(m) },
      hooks: h === null ? null : { text: h, hash: await trustHash(h), ...parseRepoHooks(h) },
    };
    setRepo({ ...repo(), [project]: files });
    return files;
  }

  const trusted = (project: string, kind: "mcp" | "hooks", f = repo()[project]) => {
    const file = f?.[kind];
    return !!file && power().trust[project]?.[kind] === file.hash;
  };

  function trust(project: string, kind: "mcp" | "hooks", on: boolean) {
    const file = repo()[project]?.[kind];
    if (!file) return;
    const cur = { ...(power().trust[project] ?? {}) };
    if (on) cur[kind] = file.hash;
    else delete cur[kind];
    setPower({ trust: { ...power().trust, [project]: cur } });
  }

  async function loadSkills(project: string | null): Promise<SkillInfo[]> {
    const list = await d.api.skillsList(project).catch(() => [] as SkillInfo[]);
    setSkills({ ...skills(), [project ?? ""]: list });
    return list;
  }

  /** Asks to trust repo files that changed or were never trusted (interactive starts only). */
  async function askTrust(project: string, f: RepoFiles, wait?: (t: string) => void) {
    for (const kind of ["mcp", "hooks"] as const) {
      const file = f[kind];
      if (!file || trusted(project, kind, f) || file.error) continue;
      const items = kind === "mcp" ? (file as NonNullable<RepoFiles["mcp"]>).servers.length : (file as NonNullable<RepoFiles["hooks"]>).hooks.length;
      if (!items) continue;
      const key = `${project}|${kind}|${file.hash}`;
      if (declined.has(key)) continue;
      const before = power().trust[project]?.[kind];
      const what = kind === "mcp" ? "MCP servers" : "hooks";
      wait?.(`Waiting for you to trust or skip .nova/${kind}.json`);
      const choice = await d.ask(
        `${before ? "Changed" : "New"} ${what} in this project`,
        `.nova/${kind}.json ${before ? "changed since you trusted it" : "asks NovaCode to run these commands"}. Nothing in it runs until you trust it:\n\n${trustText(kind, file)}`,
        [
          { id: "no", label: "not now", primary: true },
          { id: "trust", label: "trust and run" },
        ],
      );
      if (choice === "trust") trust(project, kind, true);
      else declined.add(key);
    }
  }

  /**
   * What a session's start gets. Untrusted repo files are left out: asked
   * about first when `interactive`, else (a scheduled run) skipped with a note.
   */
  async function startPower(project: string, roleId: string | undefined, interactive: boolean, note?: (t: string) => void, wait?: (t: string) => void): Promise<StartPower> {
    const [f, list] = await Promise.all([loadRepo(project), loadSkills(project)]);
    if (interactive) await askTrust(project, f, wait);
    else
      for (const kind of ["mcp", "hooks"] as const)
        if (f[kind] && !trusted(project, kind, f)) note?.(`Skipped this project's .nova/${kind}.json: it is not trusted yet. Trust it in Settings › ${kind === "mcp" ? "MCP" : "Hooks"}.`);
    const p = power();
    const role = roleSpec(effectiveRole(p, roleId, project));
    const off = new Set(p.skillsOff);
    return {
      role,
      skills: list.filter((s) => !off.has(s.dir)).map((s) => ({ name: s.name, description: s.description, dir: s.dir, scope: s.scope })),
      mcp: mcpFor(p, project, f.mcp ? { servers: f.mcp.servers, trusted: trusted(project, "mcp", f) } : null, role),
      hooks: hooksFor(p, project, f.hooks ? { hooks: f.hooks.hooks, trusted: trusted(project, "hooks", f) } : null),
    };
  }

  /** Settings › MCP: connects to a server, lists its tools, disconnects. */
  async function probe(id: string, spec: McpServerSpec, root: string) {
    setStatus({ ...status(), [id]: { state: "checking" } });
    const pid = `pr${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
    const done = new Promise<Extract<AgentEvent, { t: "mcp_status" }>>((r) => probes.set(pid, r));
    try {
      await d.agentApi.send({ sid: "power", c: "mcp_probe", id: pid, server: spec, root });
      const timeout = new Promise<null>((r) => setTimeout(() => r(null), 30_000));
      const e = await Promise.race([done, timeout]);
      setStatus({ ...status(), [id]: !e ? { state: "error", error: "No answer within 30 s." } : e.ok ? { state: "connected", tools: e.tools } : { state: "error", error: e.error ?? "failed" } });
    } catch (e) {
      setStatus({ ...status(), [id]: { state: "error", error: e instanceof Error ? e.message : String(e) } });
    } finally {
      probes.delete(pid);
    }
  }

  /** Agent events for the "power" sid (probe answers). True when handled. */
  function onEvent(e: Envelope<AgentEvent>): boolean {
    if (e.sid !== "power") return false;
    if (e.t === "mcp_status") probes.get(e.id)?.(e);
    return true;
  }

  const specOf = (m: McpCfg): McpServerSpec => ({ id: m.id, name: m.name, type: m.type, command: m.command, args: m.args, url: m.url, env: m.env, secrets: m.secrets, tools: m.tools });
  const repoSpec = (r: RepoMcp): McpServerSpec => ({ id: repoServerId(r.name), name: r.name, type: r.type, command: r.command, args: r.args, url: r.url, env: r.env, secrets: [], tools: {} });

  const roles = () => power().roles;
  const role = (id: string | undefined, project: string): RoleCfg => effectiveRole(power(), id, project);

  return { repo, loadRepo, trusted, trust, skills, loadSkills, startPower, probe, status, onEvent, specOf, repoSpec, roles, role, power, setPower, api: d.api };
}

export type Power = ReturnType<typeof createPower>;
