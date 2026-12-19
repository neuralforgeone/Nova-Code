// What a session gets from Settings › Agents, Skills, MCP and Hooks, plus the
// skills list and MCP checks. Repo files (.nova/mcp.json, .nova/hooks.json, AGENTS.md,
// NOVA.md) load only after the user trusted their exact text; a change asks again.

import { createSignal } from "solid-js";
import type { AgentCommand, AgentEvent, Envelope, HookSpec, Instructions, McpServerSpec, RoleSpec, SkillRef } from "../../sidecar/protocol.ts";
import type { AgentSettings, InstructionSettings } from "./agentcfg";
import { t } from "./i18n";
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
  repoConfig(project: string, kind: "mcp" | "hooks" | "agents" | "nova" | "claude"): Promise<string | null>;
  runBranchDelete(repo: string, branch: string): Promise<void>;
  /** git clone into parent/name (the repository's name when omitted); resolves with the new folder. */
  projectClone(url: string, parent: string, name?: string): Promise<string>;
  /** The bundled sample project, copied to Documents/NovaCode (made once). */
  sampleProject(): Promise<string>;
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
  projectClone: (url, parent, name) => invoke("project_clone", { url, parent, name }),
  sampleProject: () => invoke("sample_project"),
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
  /** Trusted AGENTS.md / NOVA.md and the global text; absent when there is neither. */
  instructions?: Instructions;
  commands: { allow: string[]; deny: string[] };
}

/** A project's AGENTS.md and NOVA.md as read now, and the hash trust is given to. */
export interface InstructionFiles {
  files: { name: string; text: string }[];
  hash: string;
}

/** What a session does with a project's instruction files. */
export type InstructionsState = "load" | "skip" | "ask";

/** A project folder's last name ("nova-api"). */
const baseName = (p: string) => p.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || p;

/** "AGENTS.md", "AGENTS.md and NOVA.md" (English, for stored notes). */
export const fileNames = (f: InstructionFiles) => f.files.map((x) => x.name).join(" and ");

/** The decision for these files: the mode, then the stored answer to this exact text. */
export function instructionsState(s: InstructionSettings, project: string, f: InstructionFiles): InstructionsState {
  if (s.mode === "ignore") return "skip";
  if (s.mode === "load") return "load";
  const d = s.trust[project];
  return d?.hash === f.hash ? (d.load ? "load" : "skip") : "ask";
}

/** The first lines of each file, for the trust prompt. */
const preview = (f: InstructionFiles) =>
  f.files
    .map((x) => {
      const lines = x.text.trim().split(/\r?\n/);
      const head = lines.slice(0, 8).join("\n").slice(0, 500);
      return `${x.name}:\n${head}${lines.length > 8 || head.length >= 500 ? "\n…" : ""}`;
    })
    .join("\n\n");

export interface PowerDeps {
  api: PowerApi;
  agentApi: { send(cmd: Envelope<AgentCommand>): Promise<void> };
  agent: () => AgentSettings;
  setAgent: (a: AgentSettings) => void;
  ask: (title: string, body: string, options: { id: string; label: string; primary?: boolean; danger?: boolean }[]) => Promise<string>;
  /** Tells the user about an instruction file that could not be loaded. */
  toast?: (text: string) => void;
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

  const [instr, setInstr] = createSignal<Record<string, InstructionFiles | null>>({});
  /** Trust prompts on screen, by project|hash: runs starting together share one. */
  const asking = new Map<string, Promise<InstructionsState>>();

  /** Projects whose unreadable instruction file the user was already told about, this app run. */
  const toldSkipped = new Set<string>();

  /** Reads the project's AGENTS.md, NOVA.md and CLAUDE.md from its repo root (never from a session worktree). */
  async function loadInstructions(project: string): Promise<InstructionFiles | null> {
    const skipped: string[] = [];
    const read = (kind: "agents" | "nova" | "claude") =>
      d.api.repoConfig(project, kind).catch((e: unknown) => {
        skipped.push(e instanceof Error ? e.message : String(e));
        return null;
      });
    const [a, n, c] = await Promise.all([read("agents"), read("nova"), read("claude")]);
    if (skipped.length && !toldSkipped.has(project)) {
      toldSkipped.add(project);
      d.toast?.(t("Not loaded: {why}", { why: skipped.join("; ") }));
    }
    const files = [
      { name: "AGENTS.md", text: a ?? "" },
      { name: "NOVA.md", text: n ?? "" },
      { name: "CLAUDE.md", text: c ?? "" },
    ].filter((f) => f.text.trim());
    const out = files.length ? { files, hash: await trustHash(files.map((f) => `${f.name}\n${f.text}`).join("\n\u0000\n")) } : null;
    setInstr({ ...instr(), [project]: out });
    return out;
  }

  /** Stores the answer for the files as they are now; a changed file asks again. */
  function trustInstructions(project: string, load: boolean, f = instr()[project]) {
    if (!f) return;
    const s = d.agent().instructions;
    d.setAgent({ ...d.agent(), instructions: { ...s, trust: { ...s.trust, [project]: { hash: f.hash, load } } } });
  }

  async function askInstructions(project: string, f: InstructionFiles, wait?: (t: string) => void, onOpen = false): Promise<InstructionsState> {
    const key = `${project}|instructions|${f.hash}`;
    if (declined.has(key)) return "skip";
    // Answered by another start while this one was reading the files.
    const now = instructionsState(d.agent().instructions, project, f);
    if (now !== "ask") return now;
    const busy = asking.get(key);
    if (busy) return busy;
    const p = (async (): Promise<InstructionsState> => {
      const files = f.files.map((x) => x.name).join(` ${t("and")} `);
      const name = baseName(project);
      const changed = !!d.agent().instructions.trust[project];
      wait?.(t("Waiting for you to trust or skip {files}", { files }));
      const title = changed ? t("Instructions changed in {name}", { name }) : t("Trust {name}?", { name });
      const why = t("Instructions can change what the agent does, so only trust projects you know.");
      const head = changed
        ? t("{files} changed since you last decided.", { files })
        : f.files.length > 1
          ? t("This project has {files} files with instructions for the agent.", { files })
          : t("This project has an {files} file with instructions for the agent.", { files });
      const choice = await d.ask(title, `${head} ${why}\n\n${preview(f)}`, [
        { id: "trust", label: t("Trust and load {files}", { files }), primary: true },
        { id: "skip", label: t("Open without instructions") },
      ]);
      if (choice === "trust" || choice === "skip") trustInstructions(project, choice === "trust", f);
      // Esc: not now. On open the first message asks again; at a start, asked again next time NovaCode starts.
      else if (!onOpen) declined.add(key);
      return choice === "trust" ? "load" : "skip";
    })();
    asking.set(key, p);
    try {
      return await p;
    } finally {
      asking.delete(key);
    }
  }

  /**
   * The instructions a session's start gets: trusted files and the global
   * text. Untrusted files are asked about when `interactive`, else (a
   * scheduled run) skipped with a note.
   */
  async function startInstructions(project: string, interactive: boolean, note?: (t: string) => void, wait?: (t: string) => void): Promise<Instructions | undefined> {
    const s = d.agent().instructions;
    const f = s.mode === "ignore" ? null : await loadInstructions(project);
    let st: InstructionsState = f ? instructionsState(s, project, f) : "skip";
    if (f && st === "ask") {
      if (interactive) st = await askInstructions(project, f, wait);
      else {
        // Stored in English, shown in the UI language (lib/notes.ts threadNote).
        note?.(`Skipped this project's ${fileNames(f)}: not trusted yet. Trust it in Settings › Agent.`);
        st = "skip";
      }
    }
    const files = f && st === "load" ? f.files : [];
    const global = d.agent().instructions.global.trim();
    return files.length || global ? { files, global } : undefined;
  }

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
      wait?.(t("Waiting for you to trust or skip .nova/{kind}.json", { kind }));
      const title =
        kind === "mcp"
          ? before
            ? t("Changed MCP servers in this project")
            : t("New MCP servers in this project")
          : before
            ? t("Changed hooks in this project")
            : t("New hooks in this project");
      const vars = { kind, commands: trustText(kind, file) };
      const body = before
        ? t(".nova/{kind}.json changed since you trusted it. Nothing in it runs until you trust it:\n\n{commands}", vars)
        : t(".nova/{kind}.json asks NovaCode to run these commands. Nothing in it runs until you trust it:\n\n{commands}", vars);
      const choice = await d.ask(title, body, [
        { id: "no", label: t("not now"), primary: true },
        { id: "trust", label: t("trust and run") },
      ]);
      if (choice === "trust") trust(project, kind, true);
      else declined.add(key);
    }
  }

  /**
   * What a session's start gets. Untrusted repo files are left out: asked
   * about first when `interactive`, else (a scheduled run) skipped with a note.
   */
  async function startPower(project: string, roleId: string | undefined, interactive: boolean, note?: (t: string) => void, wait?: (t: string) => void, on?: readonly string[]): Promise<StartPower> {
    const [f, list] = await Promise.all([loadRepo(project), loadSkills(project)]);
    if (interactive) await askTrust(project, f, wait);
    else
      for (const kind of ["mcp", "hooks"] as const)
        if (f[kind] && !trusted(project, kind, f))
          // Stored in English, shown in the UI language (lib/notes.ts threadNote).
          note?.(kind === "mcp" ? "Skipped this project's .nova/mcp.json: it is not trusted yet. Trust it in Settings › MCP." : "Skipped this project's .nova/hooks.json: it is not trusted yet. Trust it in Settings › Hooks.");
    const instructions = await startInstructions(project, interactive, note, wait);
    const p = power();
    const role = roleSpec(effectiveRole(p, roleId, project));
    const off = new Set(p.skillsOff);
    const c = d.agent().commands;
    return {
      role,
      skills: list.filter((s) => !off.has(s.dir)).map((s) => ({ name: s.name, description: s.description, dir: s.dir, scope: s.scope })),
      mcp: mcpFor(p, project, f.mcp ? { servers: f.mcp.servers, trusted: trusted(project, "mcp", f) } : null, role, on),
      hooks: hooksFor(p, project, f.hooks ? { hooks: f.hooks.hooks, trusted: trusted(project, "hooks", f) } : null),
      ...(instructions ? { instructions } : {}),
      commands: { allow: [...c.allow], deny: [...c.deny] },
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
      setStatus({ ...status(), [id]: !e ? { state: "error", error: t("No answer within 30 s.") } : e.ok ? { state: "connected", tools: e.tools } : { state: "error", error: e.error ?? t("failed") } });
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

  /**
   * The user opened a project: asks about its AGENTS.md / NOVA.md now when
   * the mode is "ask once per project" and this exact text has no answer.
   * Only for an open the user did; unattended starts never come here.
   */
  async function askOnOpen(project: string): Promise<void> {
    if (d.agent().instructions.mode !== "ask") return;
    const f = await loadInstructions(project);
    if (f && instructionsState(d.agent().instructions, project, f) === "ask") await askInstructions(project, f, undefined, true);
  }

  /** Settings and onboarding: what new sessions in `project` do with its files now. */
  const instructionsNow = (project: string): InstructionsState | null => {
    const f = instr()[project];
    return f ? instructionsState(d.agent().instructions, project, f) : null;
  };

  return {
    repo,
    loadRepo,
    trusted,
    trust,
    skills,
    loadSkills,
    startPower,
    probe,
    status,
    onEvent,
    specOf,
    repoSpec,
    roles,
    role,
    power,
    setPower,
    api: d.api,
    instr,
    loadInstructions,
    askOnOpen,
    trustInstructions,
    instructionsNow,
  };
}

export type Power = ReturnType<typeof createPower>;
