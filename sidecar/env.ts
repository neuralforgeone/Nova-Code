// Where a session's agent runs commands and file tools: the local shell (local,
// worktree), the devcontainer CLI with files on disk (container), or the system
// `ssh` with keys from the user's ssh agent (NovaCode never stores SSH keys).

import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import type { Emit } from "./engine.ts";
import { newId } from "./engine.ts";
import type { EnvSpec } from "./protocol.ts";
import { MAX_FILE, NOT_UTF8, localFs, runTool, ToolError, tooLarge, type Fs, type ReadOpts } from "./tools.ts";

export interface ExecResult {
  code: number | null;
  out: string;
  err: string;
}
export type Exec = (exe: string, args: string[], o: { cwd?: string; env?: NodeJS.ProcessEnv; input?: string; signal?: AbortSignal }) => Promise<ExecResult>;

export const realExec: Exec = (exe, args, o) =>
  new Promise((resolve) => {
    const child = spawn(exe, args, { cwd: o.cwd, env: o.env, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    let err = "";
    // As strings, so a character split across two chunks is joined first.
    child.stdout.setEncoding("utf8").on("data", (s: string) => (out += s));
    child.stderr.setEncoding("utf8").on("data", (s: string) => (err += s));
    const stop = () => child.kill();
    o.signal?.addEventListener("abort", stop, { once: true });
    child.on("error", (e) => resolve({ code: null, out, err: err + e.message }));
    child.on("close", (code) => {
      o.signal?.removeEventListener("abort", stop);
      resolve({ code, out, err });
    });
    // It may end before it has read its input: its exit code says so.
    child.stdin.on("error", () => {});
    child.stdin.end(o.input ?? "");
  });

/** POSIX single-quote quoting for remote shells. */
export const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/** Commands get the sidecar's environment without its own variables. */
export const commandEnv = (): NodeJS.ProcessEnv => {
  const own = ["NOVA_DATA_DIR", "NOVA_DEV", "NODEFAULTCURRENTDIRECTORYINEXEPATH"];
  return Object.fromEntries(Object.entries(process.env).filter(([k]) => !own.includes(k.toUpperCase())));
};

/** For MCP servers, which start in the project folder: cmd must not take an npx.cmd lying there for the real one. */
export const notFromHere: Record<string, string> = process.platform === "win32" ? { NoDefaultCurrentDirectoryInExePath: "1" } : {};

/** Plain variables and secrets for an environment. */
export function envVars(e: EnvSpec | undefined): Record<string, string> {
  if (!e) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(e.vars ?? {})) if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) out[k] = String(v);
  for (const [k, v] of Object.entries(e.secretValues ?? {})) if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) out[k] = String(v);
  return out;
}

/** `export K='v'` lines, read by the remote shell from stdin so values never reach the command line. */
export const exportScript = (vars: Record<string, string>) =>
  Object.entries(vars)
    .map(([k, v]) => `export ${k}=${q(v)}`)
    .join("\n");

export function onPath(name: string, env = process.env): string | null {
  const exts = process.platform === "win32" ? ["", ".cmd", ".exe", ".bat"] : [""];
  for (const d of (env.PATH ?? env.Path ?? "").split(path.delimiter)) {
    if (!d) continue;
    for (const x of exts) if (existsSync(path.join(d, name + x))) return path.join(d, name + x);
  }
  return null;
}

/** Commands and files over SSH (BatchMode: no password prompts). Paths are POSIX under the remote folder. */
export function sshFs(host: string, folder: string, exec: Exec = realExec): Fs {
  const ssh = (cmd: string, input?: string) => exec("ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=15", host, cmd], { input });
  const abs = (rel: string) => path.posix.join(folder, rel);
  const read = async (rel: string, o?: ReadOpts) => {
    const f = q(abs(rel));
    const max = o?.maxBytes ?? MAX_FILE;
    const r = await ssh(`test "$(wc -c < ${f} || echo 0)" -le ${max} || exit 27; cat -- ${f}`);
    if (r.code === 27) throw new ToolError(tooLarge(max));
    if (r.code !== 0) throw new ToolError(/No such file/i.test(r.err) ? "file not found" : `could not read over SSH: ${r.err.trim() || `exit ${r.code}`}`);
    if (r.out.slice(0, 8000).includes("\0")) throw new ToolError("binary file");
    // The output arrives decoded already: a replacement character means bytes that were not UTF-8.
    if (o?.strict && r.out.includes(String.fromCharCode(0xfffd))) throw new ToolError(NOT_UTF8);
    return r.out;
  };
  return {
    read,
    size: async (rel) => {
      const r = await ssh(`wc -c < ${q(abs(rel))}`);
      return r.code === 0 && /^\s*\d+\s*$/.test(r.out) ? Number(r.out.trim()) : null;
    },
    tryRead: async (rel, o) => {
      try {
        return await read(rel, o);
      } catch (e) {
        if (e instanceof ToolError && e.message === "file not found") return null;
        throw e;
      }
    },
    write: async (rel, raw) => {
      const p = abs(rel);
      const r = await ssh(`mkdir -p ${q(path.posix.dirname(p))} && cat > ${q(p)}`, raw);
      if (r.code !== 0) throw new ToolError(`could not write over SSH: ${r.err.trim() || `exit ${r.code}`}`);
    },
    readMany: async (rels) => {
      const mark = `nova-${randomUUID()}`;
      const r = await ssh(
        `cd ${q(folder)} || exit 1; while IFS= read -r f; do if test "$(wc -c < "$f" 2>/dev/null || echo ${MAX_FILE + 1})" -le ${MAX_FILE}; then printf '\\n%s %s\\n' ${mark} "$f"; cat -- "$f"; fi; done; exit 0`,
        rels.map((f) => `${f}\n`).join(""),
      );
      if (r.code !== 0) throw new ToolError(`could not read over SSH: ${r.err.trim() || `exit ${r.code}`}`);
      const found = new Map(
        r.out
          .split(`\n${mark} `)
          .slice(1)
          .map((s) => [s.slice(0, s.indexOf("\n")), s.slice(s.indexOf("\n") + 1)] as const),
      );
      return rels.map((f) => found.get(f) ?? null).map((s) => (s?.slice(0, 8000).includes("\0") ? null : s));
    },
    list: async () => {
      const r = await ssh(`cd ${q(folder)} && (git ls-files -co --exclude-standard 2>/dev/null || find . -type f -not -path './.git/*' | sed 's|^\\./||')`);
      if (r.code !== 0) throw new ToolError(`could not list files over SSH: ${r.err.trim()}`);
      return r.out.split("\n").map((l) => l.trim()).filter(Boolean).slice(0, 20_000);
    },
  };
}

export interface Environment {
  type: EnvSpec["type"];
  fs: Fs;
  /** Command environment (base plus the environment's variables). */
  env: NodeJS.ProcessEnv;
  /** How a command starts; undefined runs it in the local shell. */
  spec?: (cmd: string) => { exe: string; args: string[]; input?: string };
  /** Runs the first-start steps, showing each in the trace. */
  prepare(emit: Emit, signal: AbortSignal): Promise<void>;
}

/** Builds the environment a session runs in. `root` is the session folder (remote for SSH). */
export function makeEnvironment(root: string, spec: EnvSpec | undefined, base: NodeJS.ProcessEnv, exec: Exec = realExec, which = onPath): Environment {
  const vars = envVars(spec);
  const env = { ...base, ...vars };
  const type = spec?.type ?? "local";
  let run: Environment["spec"];
  let fs: Fs = localFs(root);
  const steps: { label: string; go: (signal: AbortSignal) => Promise<string> }[] = [];

  // The workspace folder is mounted into the container, so file tools stay on disk.
  if (type === "container") {
    const cli = which("devcontainer");
    const config = spec?.container;
    const remoteEnv = Object.entries(vars).flatMap(([k, v]) => ["--remote-env", `${k}=${v}`]);
    run = (cmd) => ({ exe: cli ?? "devcontainer", args: ["exec", "--workspace-folder", root, ...remoteEnv, "sh", "-lc", cmd] });
    steps.push({
      label: `container from ${config || ".devcontainer"}`,
      go: async (signal) => {
        if (!cli) throw new Error(which("docker") ? "Docker is installed, but the devcontainer CLI is not. Install @devcontainers/cli to use dev containers." : "Dev containers need Docker and the devcontainer CLI; neither was found on this computer.");
        const r = await exec(cli, ["up", "--workspace-folder", root, ...(config ? ["--config", path.join(root, config)] : [])], { cwd: root, env, signal });
        if (r.code !== 0) throw new Error(`devcontainer up failed: ${(r.err || r.out).trim().slice(-400)}`);
        return "ready";
      },
    });
  } else if (type === "ssh") {
    const host = spec?.ssh?.host ?? "";
    const folder = spec?.ssh?.folder ?? root;
    if (!/^[A-Za-z0-9_.@-]+$/.test(host)) throw new Error(`not an SSH host name: ${host}`);
    fs = sshFs(host, folder, exec);
    const script = exportScript(vars);
    run = (cmd) => ({
      exe: "ssh",
      args: ["-o", "BatchMode=yes", "-o", "ConnectTimeout=15", host, `cd ${q(folder)} && { set -a; . /dev/stdin; set +a; } && ${cmd}`],
      input: script + "\n",
    });
    steps.push({
      label: `${host} over SSH`,
      go: async (signal) => {
        const t0 = Date.now();
        const r = await exec("ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=15", host, `test -d ${q(folder)} && echo ok`], { signal });
        if (r.code !== 0 || !r.out.includes("ok")) throw new Error(`could not reach ${host} with your SSH keys, or ${folder} is missing there: ${r.err.trim().slice(-300)}`);
        return `${Date.now() - t0} ms`;
      },
    });
  }

  return {
    type,
    fs,
    env,
    spec: run,
    async prepare(emit, signal) {
      const step = async (kind: "setup", target: string, go: () => Promise<{ ok: boolean; meta: string; detail?: import("./protocol.ts").StepDetail }>) => {
        const id = newId("env");
        emit({ t: "status", kind: "setup", target });
        emit({ t: "step", id, kind, target });
        try {
          const r = await go();
          emit({ t: "step_end", id, ok: r.ok, meta: r.meta, detail: r.detail });
          if (!r.ok) throw new Error(`setup failed: ${target}`);
        } catch (e) {
          emit({ t: "step_end", id, ok: false, meta: "failed", detail: { kind: "text", text: (e as Error).message } });
          throw e;
        }
      };
      for (const s of steps) await step("setup", s.label, async () => ({ ok: true, meta: await s.go(signal) }));
      const setup = spec?.setup?.trim();
      if (setup) {
        await step("setup", setup, async () => {
          const r = await runTool(root, { command: setup, timeout_s: 1800 }, signal, env, undefined, run);
          return { ok: r.ok, meta: r.meta === "done" ? "ready" : r.meta, detail: r.detail };
        });
      }
      const n = Object.keys(vars).length;
      if (n) {
        const secrets = Object.keys(spec?.secretValues ?? {}).length;
        const id = newId("env");
        emit({ t: "step", id, kind: "setup", target: `${n} variable${n === 1 ? "" : "s"} loaded` });
        emit({
          t: "step_end",
          id,
          ok: true,
          meta: secrets ? "secrets from keychain" : "done",
          detail: { kind: "text", text: `Variables: ${Object.keys(vars).join(", ")}. Secret values come from the OS keychain and are never shown.` },
        });
      }
    },
  };
}
