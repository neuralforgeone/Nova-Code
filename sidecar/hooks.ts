// Hooks (Settings › Hooks): commands that run around the agent's work. The UI
// only sends hooks that may run: global hooks the user turned on, and repo
// hooks (.nova/hooks.json) whose exact commands the user trusted.

import { spawn } from "node:child_process";
import path from "node:path";
import { newId, type Emit } from "./engine.ts";
import type { HookEvent, HookSpec } from "./protocol.ts";
import { killTree, shellFor } from "./tools.ts";

/** Claude Code's name for each hook point. */
const CLAUDE_EVENT: Record<HookEvent, string> = {
  session_start: "SessionStart",
  prompt_submit: "UserPromptSubmit",
  before_tool: "PreToolUse",
  after_tool: "PostToolUse",
  stop: "Stop",
};
/** NovaCode's tool names and Claude Code's. */
const CLAUDE_TOOL: Record<string, string> = {
  run_command: "Bash",
  edit_file: "Edit",
  write_file: "Write",
  read_file: "Read",
  grep: "Grep",
  glob: "Glob",
  ask_user: "AskUserQuestion",
};
const NATIVE_TOOL: Record<string, string> = { ...Object.fromEntries(Object.entries(CLAUDE_TOOL).map(([n, c]) => [c, n])), PowerShell: "run_command" };

type Input = Record<string, unknown>;
const FILE_TOOLS = new Set(["edit_file", "write_file", "read_file"]);

/** NovaCode's input for a tool, in Claude Code's keys: absolute file_path, timeout in ms, -i. */
function claudeInput(tool: string, a: Input, root: string): Input {
  const out: Input = { ...a };
  if (FILE_TOOLS.has(tool) && typeof a.path === "string") {
    delete out.path;
    out.file_path = path.resolve(root, a.path);
  }
  if (tool === "grep") {
    if (typeof a.path === "string" && a.path) out.path = path.resolve(root, a.path);
    if ("ignore_case" in a) {
      delete out.ignore_case;
      out["-i"] = a.ignore_case === true;
    }
  }
  if (tool === "run_command" && typeof a.timeout_s === "number") {
    delete out.timeout_s;
    out.timeout = a.timeout_s * 1000;
  }
  return out;
}

/** Claude Code's input in NovaCode's keys: path relative to the project where it is inside. */
function nativeInput(tool: string, a: Input, root: string): Input {
  const out: Input = { ...a };
  const rel = (p: string) => {
    const r = path.relative(root, path.resolve(root, p));
    return r && !r.startsWith("..") && !path.isAbsolute(r) ? r.split(path.sep).join("/") : p;
  };
  if (FILE_TOOLS.has(tool) && typeof a.file_path === "string") {
    delete out.file_path;
    out.path = rel(a.file_path);
  }
  if (tool === "grep") {
    if (typeof a.path === "string" && a.path) out.path = rel(a.path);
    if ("-i" in a) {
      delete out["-i"];
      out.ignore_case = a["-i"] === true;
    }
  }
  if (tool === "run_command" && typeof a.timeout === "number") {
    delete out.timeout;
    out.timeout_s = Math.round(a.timeout / 1000);
  }
  return out;
}

/**
 * What a hook reads on stdin: NovaCode's fields (event, root, tool, input,
 * result, prompt) and Claude Code's (hook_event_name, session_id, cwd,
 * tool_name, tool_input, tool_response, prompt), the same whichever engine
 * runs. A hook written for Claude Code works unchanged.
 */
export function hookPayload(event: HookEvent, p: { tool?: string; input?: unknown; result?: string; prompt?: string }, root: string, session = ""): Input {
  const out: Input = { event, root, hook_event_name: CLAUDE_EVENT[event], session_id: session, cwd: root };
  if (event === "session_start") out.source = "startup";
  if (event === "stop") out.stop_hook_active = false;
  if (p.prompt !== undefined) out.prompt = p.prompt;
  if (p.tool !== undefined) {
    const input = (p.input && typeof p.input === "object" ? p.input : {}) as Input;
    const fromClaude = p.tool in NATIVE_TOOL;
    const native = fromClaude ? NATIVE_TOOL[p.tool] : p.tool;
    out.tool = native;
    out.input = fromClaude ? nativeInput(native, input, root) : input;
    out.tool_name = fromClaude ? p.tool : (CLAUDE_TOOL[native] ?? p.tool);
    out.tool_input = fromClaude ? input : claudeInput(native, input, root);
  }
  if (p.result !== undefined) {
    out.result = p.result;
    if (event === "after_tool") out.tool_response = p.result;
  }
  return out;
}

/**
 * Claude Code hooks are written for a POSIX shell, where $CLAUDE_PROJECT_DIR is
 * the environment variable. PowerShell reads it as its own (empty) variable, so
 * those references are filled in before the command runs.
 */
export function withProjectDir(command: string, root: string, platform = process.platform): string {
  if (platform !== "win32") return command;
  return command.replace(/\$\{CLAUDE_PROJECT_DIR\}|\$CLAUDE_PROJECT_DIR\b/g, () => root);
}

/**
 * A hook command as PowerShell runs it. A quoted program path first needs the
 * call operator (`"C:\node.exe" x.js` is a string in PowerShell). Windows
 * PowerShell 5.1 has no && or ||, so those become `if ($?)` blocks.
 */
export function forPowerShell(command: string, root: string, exe: string): string {
  let c = withProjectDir(command, root, "win32").trim();
  if (/^["']/.test(c)) c = `& ${c}`;
  if (!/^powershell(\.exe)?$/i.test(path.basename(exe))) return c;
  const parts: { op: string; text: string }[] = [];
  let quote = "";
  let start = 0;
  let op = "";
  for (let i = 0; i < c.length; i++) {
    const ch = c[i];
    if (quote) {
      if (ch === quote) quote = "";
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if ((ch === "&" || ch === "|") && c[i + 1] === ch) {
      parts.push({ op, text: c.slice(start, i).trim() });
      op = ch + ch;
      start = i + 2;
      i++;
    }
  }
  parts.push({ op, text: c.slice(start).trim() });
  if (parts.length === 1) return c;
  let out = parts[parts.length - 1].text;
  for (let k = parts.length - 1; k > 0; k--) {
    const test = parts[k].op === "&&" ? "$?" : "-not $?";
    out = `${parts[k - 1].text}; if (${test}) { ${out} }`;
  }
  return out;
}

/** A block decision a Claude Code hook printed as JSON on exit 0. */
function jsonBlock(out: string): string | null {
  const s = out.trim();
  if (!s.startsWith("{")) return null;
  try {
    const j = JSON.parse(s) as { decision?: unknown; reason?: unknown; hookSpecificOutput?: { permissionDecision?: unknown; permissionDecisionReason?: unknown } };
    if (j.hookSpecificOutput?.permissionDecision === "deny") return String(j.hookSpecificOutput.permissionDecisionReason ?? "") || "A hook denied this.";
    if (j.decision === "block") return String(j.reason ?? "") || "A hook blocked this.";
  } catch {
    // Plain output.
  }
  return null;
}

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
  /** session_start and prompt_submit: what the hooks printed for the model, at most CONTEXT_CAP characters. */
  context?: string;
}

const CAP = 20_000;
export const CONTEXT_CAP = 10_000;

/**
 * What a successful hook adds to the model's context. JSON in Claude Code's shape
 * gives hookSpecificOutput.additionalContext; other JSON (control fields only)
 * gives nothing; anything else is taken as plain text.
 */
export function hookContext(out: string): string {
  const s = out.trim();
  if (!s) return "";
  if (s.startsWith("{")) {
    try {
      const j = JSON.parse(s) as { hookSpecificOutput?: { additionalContext?: unknown } };
      const c = j?.hookSpecificOutput?.additionalContext;
      return typeof c === "string" ? c.trim() : "";
    } catch {
      // Not JSON after all: plain text.
    }
  }
  return s;
}

/** The user's message with hook context in front of it, as the model sees it. */
export function withHookContext(text: string, parts: { event: HookEvent; text?: string }[]): string {
  const blocks = parts.filter((p) => p.text).map((p) => `<hook-context event="${p.event}">\n${p.text}\n</hook-context>`);
  return blocks.length ? `${blocks.join("\n\n")}\n\n${text}` : text;
}

/**
 * Runs one hook command in the session folder with the session's command
 * environment and one JSON object on stdin (event, tool, input, result, root).
 * Resolves with its exit code and output.
 */
export function runHook(h: HookSpec, payload: unknown, root: string, env: NodeJS.ProcessEnv, signal?: AbortSignal): Promise<{ code: number | null; out: string; err: string; timedOut: boolean }> {
  const sh = shellFor(process.platform, env);
  return new Promise((resolve) => {
    let out = "";
    let err = "";
    let timedOut = false;
    let child;
    try {
      // PowerShell -Command reports 1 for any failure; pass the native exit code (2 blocks) through.
      const cmd = process.platform === "win32" ? `${forPowerShell(h.command, root, sh.exe)}
if ($LASTEXITCODE) { exit $LASTEXITCODE }` : h.command;
      child = spawn(sh.exe, sh.args(cmd), { cwd: root, env: { ...env, CLAUDE_PROJECT_DIR: root, NO_COLOR: "1", TERM: "dumb" }, windowsHide: true, detached: process.platform !== "win32" });
    } catch (e) {
      resolve({ code: null, out: "", err: (e as Error).message, timedOut: false });
      return;
    }
    // A background process the hook started can hold its output open after the shell
    // exits: finish shortly after the exit, and soon after a kill, never on "close" alone.
    let done = false;
    let drain: NodeJS.Timeout | undefined;
    let giveUp: NodeJS.Timeout | undefined;
    const finish = (code: number | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      clearTimeout(drain);
      clearTimeout(giveUp);
      signal?.removeEventListener("abort", stop);
      resolve({ code: timedOut ? null : code, out: out.trim(), err: err.trim(), timedOut });
    };
    const kill = () => {
      if (child.pid) killTree(child.pid);
      giveUp ??= setTimeout(() => finish(null), 5000);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, Math.max(1, Math.min(600, h.timeout || 30)) * 1000);
    const stop = () => kill();
    signal?.addEventListener("abort", stop, { once: true });
    // Stopped before this hook began: an aborted signal never fires "abort" again.
    if (signal?.aborted) kill();
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (d: string) => (out = (out + d).slice(-CAP)));
    child.stderr?.on("data", (d: string) => (err = (err + d).slice(-CAP)));
    child.on("error", (e) => {
      err += e.message;
      finish(null);
    });
    child.on("exit", (code) => {
      drain ??= setTimeout(() => finish(code), 500);
    });
    child.on("close", (code) => finish(code));
    child.stdin?.on("error", () => {});
    child.stdin?.end(JSON.stringify(payload));
  });
}

/**
 * Runs every hook for `event` (and tool, for tool events) in order, each as a
 * hook step in the thread. Events: session_start (before an engine's first
 * turn), prompt_submit (before each message goes to the model), before_tool
 * (after role limits), after_tool (with the result) and stop (after a turn).
 *
 * Exit code 2 from a prompt_submit or before_tool hook blocks, with the hook's
 * stderr (else stdout) as the reason the agent sees. Any other non-zero exit
 * shows as a failed step and does not block. The first block stops the rest.
 * What session_start and prompt_submit hooks print on exit 0 comes back as
 * `context` for the engine to put in front of the user's message.
 */
export async function runHooks(
  hooks: readonly HookSpec[] | undefined,
  event: HookEvent,
  payload: { tool?: string; input?: unknown; result?: string; prompt?: string },
  ctx: { root: string; env: NodeJS.ProcessEnv; emit: Emit; signal?: AbortSignal; parent?: string; session?: string },
): Promise<HookOutcome> {
  const list = (hooks ?? []).filter((h) => h.event === event && (event === "before_tool" || event === "after_tool" ? hookMatches(h.matcher, payload.tool ?? "") : true));
  const injects = event === "session_start" || event === "prompt_submit";
  const context: string[] = [];
  for (const h of list) {
    // Stop pressed: the hooks after it do not run.
    if (ctx.signal?.aborted) break;
    const id = newId("hk");
    const label = `${event.replace("_", " ")}${payload.tool ? ` · ${payload.tool}` : ""}: ${h.command}`;
    ctx.emit({ t: "step", id, kind: "hook", target: label, ...(ctx.parent ? { parent: ctx.parent } : {}) });
    const r = await runHook(h, hookPayload(event, payload, ctx.root, ctx.session), ctx.root, ctx.env, ctx.signal);
    const text = [r.out, r.err].filter(Boolean).join("\n");
    const canBlock = event === "before_tool" || event === "prompt_submit";
    const json = canBlock && r.code === 0 ? jsonBlock(r.out) : null;
    const blocks = canBlock && (r.code === 2 || json !== null);
    const meta = r.timedOut ? `timed out after ${h.timeout} s` : blocks ? "blocked" : r.code === 0 ? (r.out.split("\n")[0] ?? "").slice(0, 60) || "ok" : `exit ${r.code ?? "?"}`;
    ctx.emit({ t: "step_end", id, ok: r.code === 0, meta, detail: { kind: "run", command: h.command, output: text, code: r.code } });
    if (blocks) return { blocked: (json ?? (r.err || r.out || "A hook blocked this.")).slice(0, 2000) };
    if (injects && r.code === 0) {
      const c = hookContext(r.out);
      if (c) context.push(c);
    }
  }
  const all = context.join("\n\n");
  return all ? { context: all.length > CONTEXT_CAP ? all.slice(0, CONTEXT_CAP) + "\n…(cut)" : all } : {};
}
