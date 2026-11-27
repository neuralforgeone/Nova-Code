// Hooks (Settings › Hooks): commands that run around the agent's work.
//
//   session_start  before the first turn of an engine
//   prompt_submit  before each message goes to the model (can block)
//   before_tool    before a tool call, after role limits (can block)
//   after_tool     after a tool call, with its result
//   stop           after a turn ends
//
// A hook gets one JSON object on stdin (event, tool, input, result, root) and
// runs in the session folder with the session's command environment. Exit
// code 2 blocks the prompt or tool call; the hook's stderr (else stdout) is
// the reason the agent sees. Any other non-zero exit is shown as a failed
// hook step and does not block. Output is shown as a hook step either way.
//
// The UI only sends hooks that may run: global hooks the user turned on, and
// repo hooks (.nova/hooks.json) whose exact commands the user trusted.

import { spawn } from "node:child_process";
import { newId, type Emit } from "./engine.ts";
import type { HookEvent, HookSpec } from "./protocol.ts";
import { killTree, shellFor } from "./tools.ts";

/** The same tool under both engines' names: a matcher written for one fires on the other. */
const ALIASES: Record<string, string[]> = {
  edit_file: ["Edit", "NotebookEdit"],
  write_file: ["Write"],
  run_command: ["Bash", "PowerShell"],
  read_file: ["Read"],
  grep: ["Grep"],
  glob: ["Glob"],
  ask_user: ["AskUserQuestion"],
};
const namesOf = (name: string): string[] => {
  const out = [name];
  for (const [native, sdk] of Object.entries(ALIASES)) {
    if (name === native) out.push(...sdk);
    if (sdk.includes(name)) out.push(native);
  }
  // NovaCode's own tools on the SDK path: mcp__nova__load_skill is load_skill.
  if (name.startsWith("mcp__nova__")) out.push(name.slice(11));
  return out;
};

/** Does `matcher` match tool `name` (under either engine's name)? Empty or * matches all; * is a wildcard; | separates choices. */
export function hookMatches(matcher: string, name: string): boolean {
  const m = matcher.trim();
  if (!m || m === "*") return true;
  const names = namesOf(name);
  return m.split("|").some((part) => {
    const re = new RegExp("^" + part.trim().replace(/[.+?^${}()[\]\\]/g, "\\$&").replace(/\*/g, ".*") + "$", "i");
    return names.some((n) => re.test(n));
  });
}

export interface HookOutcome {
  /** Set when a hook exited with code 2: why the call is blocked. */
  blocked?: string;
}

const CAP = 20_000;

/** Runs one hook command; resolves with its exit code and output. */
export function runHook(h: HookSpec, payload: unknown, root: string, env: NodeJS.ProcessEnv, signal?: AbortSignal): Promise<{ code: number | null; out: string; err: string; timedOut: boolean }> {
  const sh = shellFor();
  return new Promise((resolve) => {
    let out = "";
    let err = "";
    let timedOut = false;
    let child;
    try {
      // PowerShell -Command reports 1 for any failure; pass the native exit code (2 blocks) through.
      const cmd = process.platform === "win32" ? `${h.command}
if ($LASTEXITCODE) { exit $LASTEXITCODE }` : h.command;
      child = spawn(sh.exe, sh.args(cmd), { cwd: root, env: { ...env, NO_COLOR: "1", TERM: "dumb" }, windowsHide: true, detached: process.platform !== "win32" });
    } catch (e) {
      resolve({ code: null, out: "", err: (e as Error).message, timedOut: false });
      return;
    }
    const timer = setTimeout(() => {
      timedOut = true;
      if (child.pid) killTree(child.pid);
    }, Math.max(1, Math.min(600, h.timeout || 30)) * 1000);
    const stop = () => child.pid && killTree(child.pid);
    signal?.addEventListener("abort", stop, { once: true });
    child.stdout?.on("data", (d: Buffer) => (out = (out + d.toString()).slice(-CAP)));
    child.stderr?.on("data", (d: Buffer) => (err = (err + d.toString()).slice(-CAP)));
    child.on("error", (e) => (err += e.message));
    child.on("close", (code) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
      resolve({ code: timedOut ? null : code, out: out.trim(), err: err.trim(), timedOut });
    });
    child.stdin?.on("error", () => {});
    child.stdin?.end(JSON.stringify(payload));
  });
}

/**
 * Runs every hook for `event` (and tool, for tool events) in order, each as a
 * hook step in the thread. The first block stops the rest.
 */
export async function runHooks(
  hooks: readonly HookSpec[] | undefined,
  event: HookEvent,
  payload: { tool?: string; input?: unknown; result?: string; prompt?: string },
  ctx: { root: string; env: NodeJS.ProcessEnv; emit: Emit; signal?: AbortSignal; parent?: string },
): Promise<HookOutcome> {
  const list = (hooks ?? []).filter((h) => h.event === event && (event === "before_tool" || event === "after_tool" ? hookMatches(h.matcher, payload.tool ?? "") : true));
  for (const h of list) {
    const id = newId("hk");
    const label = `${event.replace("_", " ")}${payload.tool ? ` · ${payload.tool}` : ""}: ${h.command}`;
    ctx.emit({ t: "step", id, kind: "hook", target: label, ...(ctx.parent ? { parent: ctx.parent } : {}) });
    const r = await runHook(h, { event, root: ctx.root, ...payload }, ctx.root, ctx.env, ctx.signal);
    const text = [r.out, r.err].filter(Boolean).join("\n");
    const blocks = r.code === 2 && (event === "before_tool" || event === "prompt_submit");
    const meta = r.timedOut ? `timed out after ${h.timeout} s` : blocks ? "blocked" : r.code === 0 ? (r.out.split("\n")[0] ?? "").slice(0, 60) || "ok" : `exit ${r.code ?? "?"}`;
    ctx.emit({ t: "step_end", id, ok: r.code === 0, meta, detail: { kind: "run", command: h.command, output: text, code: r.code } });
    if (blocks) return { blocked: (r.err || r.out || "A hook blocked this.").slice(0, 2000) };
  }
  return {};
}
