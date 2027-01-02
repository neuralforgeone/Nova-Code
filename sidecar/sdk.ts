// The Anthropic path: the Claude Agent SDK runs the loop and its tools. NovaCode
// supplies approvals, the project-folder guard (a PreToolUse hook), the key, and an
// isolated config folder so no other login on this machine is ever used.

import { randomUUID, type UUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { CanUseTool, HookCallback, McpServerStatus, Options, Query, SDKMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { CONTINUE_OVERFLOW, Interrupted, Waiters, carryIntro, compactPct, errorKind, fitCarry, isContextError, newId, secretsOf, withAttachments, type Emit, type Engine } from "./engine.ts";
import { redactSecrets } from "./redact.ts";
import { estimateCost, type CallUsage } from "./price.ts";
import { Policy, type ToolClass } from "./policy.ts";
import { answerText, asAnswer, previewOf, type Answer, type Approvals, type Attachment, type ContextPart, type Decision, type Effort, type ImageRef, type StartOptions, type StepDetail } from "./protocol.ts";
import { anthropicContent, imageNote, imagesOf, keepPicture, readImage, type ImageLoader } from "./images.ts";
import { SdkMapper } from "./sdkmap.ts";
import { commandEnv, envVars, makeEnvironment, notFromHere } from "./env.ts";
import { MEMORY_TOOL, MEMORY_TYPES, memoryFor, memoryPrompt } from "./memory.ts";
import { noteFiles, notesRow, type Guide } from "./guide.ts";
import { MAP_TOOL } from "./maptool.ts";
import { BROWSER_PROMPT, BROWSER_TOOLS, BrowserBridge, toolText, type BrowserAnswer } from "./browsertools.ts";
import { z } from "zod";
import { diffDetail, projectPath, ToolError } from "./tools.ts";
import { runHooks, withHookContext } from "./hooks.ts";
import { ANTHROPIC_WINDOW } from "./adapters.ts";
import { SKILL_TOOL, loadSkill, skillCommand, skillsPrompt } from "./skills.ts";
import { COMMENT_TOOL, lineOf, powerPrompt } from "./power.ts";
import { narrows, readTold, roleNote, setupNote, toldOf, type Setup, type Told } from "./told.ts";
import { USAGE_PROMPT, USAGE_TOOL, sessionLimits, usageText, type Limits } from "./limits.ts";
import { DESKTOP_PROMPT, SHOW_PROMPT, instructionsPrompt } from "./instructions.ts";
import type { McpServerSpec, RoleSpec } from "./protocol.ts";

/** Built-in tools NovaCode allows. No web tools: the agent browses only through NovaCode's browser tools. */
export const SDK_TOOLSET = ["Read", "Edit", "Write", "Glob", "Grep", "Bash", ...(process.platform === "win32" ? ["PowerShell"] : []), "AskUserQuestion", "Agent", "TaskStop", "TodoWrite"];

const FILE_FIELDS: Record<string, string> = { Read: "file_path", Edit: "file_path", Write: "file_path", NotebookEdit: "notebook_path", Glob: "path", Grep: "path" };

export function classOf(tool: string): ToolClass {
  if (tool === "Edit" || tool === "Write" || tool === "NotebookEdit") return "edit";
  if (tool === "Bash" || tool === "PowerShell") return "command";
  if (tool === "AskUserQuestion") return "question";
  // Starting the dev server runs a command from the repo: approved like Bash.
  if (tool === "mcp__nova__dev_server_start") return "command";
  // Browser tools are gated by site permissions and take over in the UI, not by approvals.
  if (tool.startsWith("mcp__nova__browser_")) return "browser";
  if (tool === `mcp__nova__${SKILL_TOOL.name}`) return "skill";
  if (tool === `mcp__nova__${COMMENT_TOOL.name}`) return "comment";
  if (tool === "mcp__nova__memory_save" || tool === `mcp__nova__${MAP_TOOL.name}` || tool === `mcp__nova__${USAGE_TOOL.name}`) return "other";
  if (tool.startsWith("mcp__")) return "mcp";
  // TaskStop ends a subagent, as Agent starts one: same role gate, no prompt (stopping is not a new action).
  if (tool === "Agent" || tool === "TaskStop") return "subagent";
  if (tool === "Read" || tool === "Glob" || tool === "Grep" || tool === "TodoWrite") return "read";
  return "other";
}

/** The SDK's MCP server config for one of the user's servers (secrets from the keychain). */
export function sdkServer(s: McpServerSpec): Record<string, unknown> {
  const vars = { ...s.env, ...(s.secretValues ?? {}) };
  return s.type === "http" ? { type: "http", url: s.url ?? "", headers: vars } : { type: "stdio", command: s.command ?? "", args: s.args ?? [], env: { ...envVarsBase(), ...notFromHere, ...vars } };
}
const envVarsBase = (): Record<string, string> => Object.fromEntries(Object.entries(commandEnv()).filter((e): e is [string, string] => typeof e[1] === "string"));

/** Starting the dev server runs a command: a role that may not is not offered it. */
const browserToolsFor = (r: RoleSpec | undefined) => BROWSER_TOOLS.filter((t) => t.name !== "dev_server_start" || r?.tools.shell !== false);

/**
 * What a session's SDK options hold besides the engine wiring, as plain data
 * (unit-tested: this path cannot run without an API key): the built-in tools
 * the role allows, the user's MCP servers, switched-off tools and the prompt.
 */
export function sdkPlan(o: Pick<StartOptions, "role" | "skills" | "mcp" | "browser" | "memory" | "instructions"> & { window?: number }, memWrite: boolean, map = false) {
  const r = o.role;
  const tools = SDK_TOOLSET.filter((t) => {
    if (!r) return true;
    const c = classOf(t);
    if (c === "edit") return r.tools.edit;
    if (c === "command") return r.tools.shell;
    if (c === "subagent") return r.subagents;
    if (t === "Read" || t === "Glob" || t === "Grep") return r.tools.read;
    return true;
  });
  const browser = !!o.browser && r?.tools.browser !== false;
  const allowedServer = (id: string) => !r || r.tools.mcp === "all" || r.tools.mcp.includes(id);
  const servers = (o.mcp ?? []).filter((s) => allowedServer(s.id) && s.id !== "nova");
  const disallowed = servers.flatMap((s) => Object.entries(s.tools).filter(([, c]) => !c.on).map(([t]) => `mcp__${s.id}__${t}`));
  const novaAllowed = [
    ...(memWrite ? [`mcp__nova__${MEMORY_TOOL.name}`] : []),
    ...(map ? [`mcp__nova__${MAP_TOOL.name}`] : []),
    ...(browser ? browserToolsFor(r).map((t) => `mcp__nova__${t.name}`) : []),
    ...(o.skills?.length ? [`mcp__nova__${SKILL_TOOL.name}`] : []),
    ...(r?.comments ? [`mcp__nova__${COMMENT_TOOL.name}`] : []),
    `mcp__nova__${USAGE_TOOL.name}`,
  ];
  return { tools, browser, servers, disallowed, novaAllowed, prompt: [powerPrompt({ role: o.role }), skillsPrompt(o.skills, o.window), instructionsPrompt(o.instructions)].filter(Boolean).join("\n\n") };
}

/** The guard: a file tool's path must stay in the project folder. */
export function guardPath(root: string, tool: string, input: Record<string, unknown>): string | null {
  const f = FILE_FIELDS[tool];
  if (!f) return null;
  const p = input[f];
  const pattern = tool === "Glob" && typeof input.pattern === "string" ? input.pattern : "";
  try {
    if (p !== undefined && p !== null && p !== "") projectPath(root, String(p));
    // A glob alternative that is absolute, climbs with ".." or is drive-relative can reach files outside the folder.
    for (const alt of pattern.split(/[{},]/)) {
      if (/^[a-zA-Z]:(?![\\/])/.test(alt)) throw new ToolError(`${pattern} is outside the project folder`);
      if (path.isAbsolute(alt) || alt.split(/[\\/:]/).includes("..")) projectPath(root, alt);
    }
    return null;
  } catch (e) {
    return e instanceof ToolError ? e.message : String(e);
  }
}

/** The engine's own end-of-turn signal: it comes after the background subagents settle. */
const isIdle = (m: SDKMessage) => {
  const s = m as unknown as { type: string; subtype?: string; state?: string };
  return s.type === "system" && s.subtype === "session_state_changed" && s.state === "idle";
};

/** The main agent's own model output (not a subagent's, not a system notice). */
const selfStarted = (m: SDKMessage) => {
  const s = m as unknown as { type: string; parent_tool_use_id?: string | null };
  return (s.type === "stream_event" || s.type === "assistant") && !s.parent_tool_use_id;
};

/** Replaces the SDK engine's product name in messages shown to the user. */
export const unbrand = (s: string) => s.replace(/Claude Code/g, "the agent engine");

/** The environment for the SDK's process: nothing inherited that could log in. */
export function sdkEnv(base: NodeJS.ProcessEnv, key: string, configDir: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(base)) {
    if (v === undefined) continue;
    if (/^(ANTHROPIC_|CLAUDE_|AWS_|GOOGLE_|AZURE_|OPENAI_|VERTEX|BEDROCK)/i.test(k)) continue;
    if (/(TOKEN|SECRET|API_?KEY|PASSWORD)/i.test(k)) continue;
    env[k] = v;
  }
  env.ANTHROPIC_API_KEY = key;
  env.CLAUDE_CONFIG_DIR = configDir;
  env.CLAUDE_AGENT_SDK_CLIENT_APP = "novacode/0.1.0";
  return env;
}

/** The SDK user message for a turn: plain text, or image blocks and the text. */
export function sdkUserMessage(text: string, images: ImageRef[] = [], load: ImageLoader = readImage): SDKUserMessage {
  const content = images.length ? anthropicContent(text, images, load) : text;
  return { type: "user", message: { role: "user", content }, parent_tool_use_id: null, origin: { kind: "human" } } as SDKUserMessage;
}

/** A queue the SDK reads user messages from (streaming input mode). */
class Inbox implements AsyncIterable<SDKUserMessage> {
  private items: SDKUserMessage[] = [];
  private wake: (() => void) | null = null;
  private closed = false;
  push(text: string, images: ImageRef[] = [], uuid?: UUID) {
    this.items.push({ ...sdkUserMessage(text, images), ...(uuid ? { uuid } : {}) });
    this.wake?.();
  }
  /** Takes a message out before the CLI reads it; false when it was already read. */
  withdraw(uuid: string): boolean {
    const n = this.items.length;
    this.items = this.items.filter((m) => m.uuid !== uuid);
    return this.items.length < n;
  }
  close() {
    this.closed = true;
    this.wake?.();
  }
  async *[Symbol.asyncIterator]() {
    while (true) {
      while (this.items.length) yield this.items.shift()!;
      if (this.closed) return;
      await new Promise<void>((r) => (this.wake = r));
      this.wake = null;
    }
  }
}

export class SdkEngine implements Engine {
  private o: StartOptions;
  private emit: Emit;
  private policy: Policy;
  private q: Query | null = null;
  private inbox: Inbox | null = null;
  private mapper: SdkMapper;
  private session: string | null;
  private turn: { done: () => void; ctl: AbortController } | null = null;
  private approvals = new Waiters<Decision>();
  private answers = new Waiters<Answer | null>();
  private restart = false;
  private context = 0;
  private turnFailed = false;
  private envReady = false;

  /** This start's role, skills, instructions and switches, and what the conversation was told of them (told.ts). */
  private setup: Setup | null = null;
  private told: Told | null = null;
  private noteTold() {
    if (!this.setup || !this.session) return;
    const now = toldOf(this.setup);
    if (JSON.stringify(now) === JSON.stringify(this.told)) return;
    this.told = now;
    this.emit({ t: "checkpoint", state: { sdk: this.session, told: now } });
  }

  /** NovaCode's session id, for hooks (session_id): the same as the native engine sends. */
  private sessionId: string;
  /** The project map tool and file notes. Missing when off. */
  private guide?: Guide;

  constructor(o: StartOptions, emit: Emit, sessionId = "", guide?: Guide) {
    this.o = o;
    this.sessionId = sessionId;
    this.guide = guide;
    this.spent = o.spentUsd ?? 0;
    this.capStep = o.spendCap ?? 0;
    if (this.capStep > 0 && this.spent >= this.capStep) this.o.spendCap = (Math.floor(this.spent / this.capStep) + 1) * this.capStep;
    // SDK error text names the engine it bundles; NovaCode never shows that name.
    const secrets = secretsOf(o.provider);
    this.emit = (e) => emit(e.t === "error" || e.t === "log" ? { ...e, message: redactSecrets(unbrand(e.message), secrets) } : e);
    this.policy = new Policy(o.approvals, o.allow, o.role, o.commands);
    const r = o.resume as { sdk?: string; told?: unknown } | undefined;
    this.session = r?.sdk ?? null;
    this.told = this.session ? readTold(r?.told) : null;
    this.startDue = !this.session;
    if (!this.session && o.carry) this.carry = o.carry;
    this.mapper = new SdkMapper({
      root: o.root,
      window: o.window,
      keep: (data64) => keepPicture(sessionId, data64),
      readNow: (rel) => {
        try {
          // An absolute path is a file outside the project (full auto with Settings › Agent allowing it).
          return readFileSync(path.resolve(o.root, rel), "utf8").replace(/^﻿/, "").replace(/\r\n/g, "\n");
        } catch {
          return "";
        }
      },
    });
  }

  /**
   * The project-folder guard for file tools. Settings › Agent can let full auto reach files
   * outside the project; role limits and the never-allowed commands still apply.
   */
  private folderGuard(tool: string, input: Record<string, unknown>): string | null {
    const full = this.policy.mode === "full auto";
    if (this.o.outside && full) return null;
    const bad = guardPath(this.o.root, tool, input);
    return bad && full ? `${bad}. The user can allow this with Settings › Agent › "Files outside the project in full auto"; tell them if you need it.` : bad;
  }

  /** Tool calls NovaCode already approved in the PreToolUse hook. */
  private cleared = new Set<string>();

  /**
   * NovaCode's approval for an edit or a command. Runs in the PreToolUse hook,
   * which the SDK calls for every tool call, including ones its own rules
   * would approve (read-only shell commands, edits in acceptEdits mode), so
   * "ask" and "auto edits" never let the SDK decide a command by itself.
   */
  async approveCall(tool: string, input: Record<string, unknown>, signal: AbortSignal): Promise<{ ok: boolean; reason?: string; stopped?: boolean }> {
    const bad = this.folderGuard(tool, input);
    if (bad) return { ok: false, reason: bad };
    const cls = classOf(tool);
    const why = this.limit(tool, input);
    if (why) return { ok: false, reason: `Refused by NovaCode: ${why}` };
    const cmd = cls === "command" ? String(input.command ?? "") : cls === "mcp" ? tool : undefined;
    // A dev server already serving this folder is reused without asking.
    if (tool === "mcp__nova__dev_server_start" && (await this.bridge.call("dev_server_start", { check: true }, signal)).ok) return { ok: true };
    if (!this.policy.needsApproval(cls, cmd)) return { ok: true };
    const id = newId("ap");
    let title = `NovaCode wants to use ${tool}`;
    let detail: StepDetail | undefined;
    if (cls === "mcp") {
      const [, server, name] = /^mcp__([^_]+(?:_[^_]+)*?)__(.+)$/.exec(tool) ?? [, "", tool];
      title = `NovaCode wants to use \`${name}\` from the ${server} MCP server`;
      detail = { kind: "text", text: JSON.stringify(input, null, 2).slice(0, 4000) };
    } else if (cls === "command") {
      title = `NovaCode wants to run \`${cmd}\``;
      detail = { kind: "run", command: cmd ?? "", output: "", code: null };
    } else if (cls === "edit") {
      const p = String(input.file_path ?? input.notebook_path ?? "");
      const rel = projectPath(this.o.root, p).rel;
      let before = "";
      try {
        before = readFileSync(path.join(this.o.root, rel), "utf8").replace(/\r\n/g, "\n");
      } catch {
        /* new file */
      }
      const after = tool === "Write" ? String(input.content ?? "") : tool === "Edit" ? before.split(String(input.old_string ?? "")).join(String(input.new_string ?? "")) : before;
      detail = diffDetail(rel, before, after, !before && tool === "Write");
      title = `NovaCode wants to ${!before && tool === "Write" ? "create" : "edit"} \`${rel}\``;
    }
    this.emit({ t: "status", kind: "approve", target: title.replace(/^NovaCode wants to /, "").replace(/`/g, "") });
    this.emit({ t: "approval", id, tool: cls === "command" ? "command" : cls === "mcp" ? "mcp" : "edit", title, detail });
    let d: Decision;
    try {
      d = await this.approvals.wait(id, signal);
    } catch {
      this.emit({ t: "approval_end", id, decision: "deny" });
      return { ok: false, reason: "Stopped by the user.", stopped: true };
    }
    this.emit({ t: "approval_end", id, decision: d });
    if (d === "deny") return { ok: false, reason: "The user denied this. Do not retry it; ask what they want instead." };
    if (this.policy.remember(d, cls, cmd)) this.emit({ t: "remember", tool: cls === "command" ? "command" : "edit", command: cmd });
    return { ok: true };
  }

  /**
   * Role limits, switched-off MCP tools and never-allowed commands: why this
   * tool call is refused, or null.
   */
  limit(tool: string, input?: Record<string, unknown>): string | null {
    const cls = classOf(tool);
    if (cls === "mcp") {
      const m = /^mcp__(.+?)__(.+)$/.exec(tool);
      const spec = (this.o.mcp ?? []).find((s) => s.id === m?.[1]);
      if (spec && m) this.policy.addMcpTool(tool, spec.id, spec.tools[m[2]] ?? { on: true, approval: "ask" });
    }
    // Stopping a subagent starts nothing: after a switch to a role without them it still must work.
    if (tool === "TaskStop") return null;
    const role = this.policy.limit(cls, tool) ?? (tool === "mcp__nova__dev_server_start" ? this.policy.limit("command") : null);
    if (role) return role;
    const cmd = tool === "mcp__nova__dev_server_start" ? (this.o.env?.dev ?? "") : cls === "command" ? String(input?.command ?? "") : "";
    return cmd ? this.policy.blocked(cmd) : null;
  }

  private hookCtx(signal?: AbortSignal) {
    return { root: this.o.root, env: commandEnv(), emit: this.emit, signal, session: this.sessionId };
  }

  /** PostToolUse: after-tool hooks see the result. */
  postToolUse: HookCallback = async (input, _id, opts) => {
    if (input.hook_event_name !== "PostToolUse") return {};
    if (this.o.hooks?.length) {
      const res = (input as { tool_response?: unknown }).tool_response;
      await runHooks(this.o.hooks, "after_tool", { tool: input.tool_name, input: input.tool_input, result: (typeof res === "string" ? res : JSON.stringify(res ?? "")).slice(0, 20_000) }, this.hookCtx(this.turn?.ctl.signal ?? opts.signal));
    }
    const cls = classOf(input.tool_name);
    const file = this.guide && (input.tool_name === "Read" || cls === "edit") ? (input.tool_input as Record<string, unknown> | undefined)?.[FILE_FIELDS[input.tool_name]] : undefined;
    const notes = file ? await this.guide!.opened(String(file), input.agent_id ?? "") : null;
    if (notes?.count && !input.agent_id) for (const e of notesRow(notes)) this.emit(e);
    // After a tool step, waiting steer messages go to the main agent, never to a subagent.
    const note = [notes?.text, ...(input.agent_id ? [] : [this.roleNote, this.takeSteers()])].filter(Boolean).join("\n\n");
    if (!input.agent_id) this.roleNote = "";
    return note ? { hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: note } } : {};
  };

  /** The role switched to during this turn, told to the model with its next tool result. */
  private roleNote = "";
  /** True from the start of a turn until its done event. */
  private turnOn = false;
  /** Steer messages waiting for the next tool step of the running turn. */
  private steers: { id: string; text: string }[] = [];
  /**
   * Steer messages with images, pushed into the input stream: the CLI folds a queued user message
   * into the running turn between tool rounds, and the assistant frames then list its uuid.
   */
  private pushed = new Map<string, { id: string; text: string }>();
  steer(id: string, text: string, images: ImageRef[] = []) {
    const t = text.trim();
    if (!this.turnOn || (!t && !images.length)) return false;
    if (images.length) {
      if (!this.inbox) return false;
      const uuid = randomUUID();
      this.pushed.set(uuid, { id, text: t });
      this.inbox.push(t, images, uuid);
    } else this.steers.push({ id, text: t });
    for (const x of this.mapper.foreground()) this.background(x);
    if (!images.length && this.held) this.flushSteers();
    return true;
  }
  /** The CLI took these messages into the turn: they are delivered now. */
  private ackFolded(uuids: string[]) {
    for (const u of uuids) {
      const s = this.pushed.get(u);
      if (!s) continue;
      this.pushed.delete(u);
      this.emit({ t: "steered", id: s.id, text: s.text });
    }
  }
  /** Foreground subagent calls already asked to background, by tool_use id (each is asked once). */
  private requested = new Set<string>();
  /** Backgrounded by a steer before their task id was known: Stop stops them when it is. */
  private lateStop = new Set<string>();
  /** Messages sent to the engine while the turn was held and not yet answered: the turn ends only when none are left. */
  private awaiting = 0;
  /** Moves a foreground subagent to the background, so the main agent's next step comes without waiting for it. */
  private background(toolUseId: string) {
    const q = this.q;
    if (!q || this.requested.has(toolUseId)) return;
    this.requested.add(toolUseId);
    let asked: Promise<boolean>;
    try {
      asked = q.backgroundTasks(toolUseId);
    } catch {
      return;
    }
    void asked.then((ok) => {
      if (ok) this.mapper.markBackground(toolUseId);
    }, () => {});
  }
  /** While the turn is held there is no tool step to hand steers to: they go to the engine as one user message now. */
  private flushSteers() {
    if (!this.inbox) return;
    const note = this.takeSteers();
    if (!note) return;
    this.inbox.push(note);
    this.awaiting++;
  }
  unsteer(id: string): boolean {
    const pushed = [...this.pushed].find(([, s]) => s.id === id);
    if (pushed) {
      if (!this.inbox?.withdraw(pushed[0])) return false;
      this.pushed.delete(pushed[0]);
      return true;
    }
    const n = this.steers.length;
    this.steers = this.steers.filter((s) => s.id !== id);
    return this.steers.length < n;
  }
  /** The waiting steer messages as one note for the model; each is reported as delivered. */
  private takeSteers(): string {
    if (!this.turnOn || !this.steers.length) return "";
    const all = this.steers.splice(0);
    for (const s of all) this.emit({ t: "steered", id: s.id, text: s.text });
    return "The user sent this message while you were working. Read it and take it into account before you go on:\n\n" + all.map((s) => s.text).join("\n\n");
  }
  /**
   * Ends the turn: steer messages that never reached the model are dropped (the UI sends them next).
   * A pushed image steer is withdrawn; only one the withdrawal did not take out counts as delivered.
   */
  private finish(reason: "end" | "interrupted" | "error") {
    this.turnOn = false;
    this.roleNote = "";
    this.steers = [];
    for (const [u, s] of this.pushed) if (!this.inbox?.withdraw(u)) this.emit({ t: "steered", id: s.id, text: s.text });
    this.pushed.clear();
    this.emit({ t: "done", reason });
  }

  /** The SDK's prompt callback: questions, and anything the hook left to it. */
  private canUseTool: CanUseTool = async (tool, input, opts) => {
    const signal = this.turn?.ctl.signal ?? opts.signal;
    const bad = this.folderGuard(tool, input);
    if (bad) return { behavior: "deny", message: bad };
    if (classOf(tool) === "question") return this.askQuestions(input, signal);
    if (this.cleared.delete(opts.toolUseID)) return { behavior: "allow", updatedInput: input };
    const r = await this.approveCall(tool, input, signal);
    return r.ok ? { behavior: "allow", updatedInput: input } : { behavior: "deny", message: r.reason ?? "denied", interrupt: r.stopped };
  };

  private async askQuestions(input: Record<string, unknown>, signal: AbortSignal) {
    const qs = Array.isArray(input.questions) ? (input.questions as { question: string; options?: { label: string; description?: string; preview?: string }[]; multiSelect?: boolean }[]) : [];
    const answers: Record<string, string> = {};
    for (const q of qs) {
      const id = newId("q");
      this.emit({ t: "status", kind: "ask", target: q.question });
      this.emit({ t: "question", id, question: q.question, options: (q.options ?? []).map((o, i) => ({ label: o.label, description: o.description, recommended: i === 0 && /recommend/i.test(o.description ?? o.label), preview: previewOf(o.preview) })), ...(q.multiSelect ? { multi: true } : {}) });
      let a: Answer | null;
      try {
        a = await this.answers.wait(id, signal);
      } catch {
        this.emit({ t: "question_end", id, answer: null });
        return { behavior: "deny" as const, message: "Stopped by the user.", interrupt: true };
      }
      this.emit({ t: "question_end", id, answer: a === null ? null : answerText(a) });
      answers[q.question] = a === null ? "The user declined to answer; pick the most common choice and say so." : answerText(a);
    }
    this.emit({ t: "status", kind: "think" });
    return { behavior: "allow" as const, updatedInput: { ...input, answers } };
  }

  /** PreToolUse: runs for every tool call. Folder guard, then NovaCode's approvals. */
  preToolUse: HookCallback = async (input, _id, opts) => {
    if (input.hook_event_name !== "PreToolUse") return {};
    const ti = (input.tool_input ?? {}) as Record<string, unknown>;
    const deny = (reason: string) => ({ hookSpecificOutput: { hookEventName: "PreToolUse" as const, permissionDecision: "deny" as const, permissionDecisionReason: reason } });
    const bad = this.folderGuard(input.tool_name, ti);
    if (bad) return deny(bad);
    const cls = classOf(input.tool_name);
    // Role limits first, for every tool: no approval mode or "always" answer gets past them.
    const why = this.limit(input.tool_name, ti);
    if (why) return deny(`Refused by NovaCode: ${why}`);
    if (await this.capReached(this.turn?.ctl.signal ?? opts.signal)) {
      this.interrupt();
      return deny("Stopped by the user.");
    }
    if (cls !== "question" && this.o.hooks?.length) {
      const h = await runHooks(this.o.hooks, "before_tool", { tool: input.tool_name, input: ti }, this.hookCtx(this.turn?.ctl.signal ?? opts.signal));
      if (h.blocked) return deny(`A before-tool hook blocked this call: ${h.blocked}`);
      // Stopped while they ran: the hooks after it were skipped, so the call is not cleared.
      if ((this.turn?.ctl.signal ?? opts.signal).aborted) return deny("Stopped by the user.");
    }
    if (cls === "edit") {
      const p = String(ti.file_path ?? ti.notebook_path ?? "");
      if (p) this.mapper.noteBefore(input.tool_use_id, p);
    }
    const updatedInput = cls === "subagent" && this.o.subagentModel && !ti.model ? { ...ti, model: this.o.subagentModel } : undefined;
    if (cls !== "edit" && cls !== "command" && cls !== "mcp") {
      // Reads, subagents and questions follow the normal flow; the model rides on its decision.
      return updatedInput ? { hookSpecificOutput: { hookEventName: "PreToolUse" as const, updatedInput } } : {};
    }
    const r = await this.approveCall(input.tool_name, ti, this.turn?.ctl.signal ?? opts.signal);
    if (!r.ok) return deny(r.reason ?? "denied");
    this.cleared.add(input.tool_use_id);
    return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow", permissionDecisionReason: "approved in NovaCode" } };
  };

  private async open() {
    const key = this.o.provider.key;
    if (!key) throw new Error("No API key is stored for Anthropic. Add one in Settings › Providers.");
    const { query, createSdkMcpServer, tool } = await import("@anthropic-ai/claude-agent-sdk");
    const mem = memoryFor(this.o);
    const memIndex = mem ? memoryPrompt(mem.read ? await mem.store.index(undefined, { files: !this.guide }).catch(() => "") : "", mem.write) : "";
    // Memory and browser tools run in this process; the SDK sees them as MCP tools.
    const memTools = mem?.write
      ? [
            tool(
              MEMORY_TOOL.name,
              MEMORY_TOOL.description,
              { scope: z.enum(["project", "global"]), type: z.enum(MEMORY_TYPES), name: z.string(), description: z.string(), body: z.string(), files: z.array(z.string()).optional() },
              async (args) => {
                try {
                  const r = await mem.store.save(args.scope, { ...args, files: noteFiles(this.o.root, args.files) });
                  this.emit({ t: "memory", name: args.name, scope: r.scope, updated: r.updated });
                  return { content: [{ type: "text", text: `${r.updated ? "Updated" : "Saved"} memory "${args.name}" (${r.scope}).` }] };
                } catch (e) {
                  return { content: [{ type: "text", text: `Error: ${(e as Error).message}` }], isError: true };
                }
              },
            ),
        ]
      : [];
    const shape: Record<string, Record<string, z.ZodTypeAny>> = {
      dev_server_start: {},
      browser_navigate: { url: z.string() },
      browser_snapshot: {},
      browser_click: { ref: z.string() },
      browser_type: { ref: z.string().optional(), text: z.string(), submit: z.boolean().optional() },
      browser_press: { key: z.string() },
      browser_resize: { width: z.number(), height: z.number().optional() },
      browser_scroll: { direction: z.enum(["up", "down"]) },
      browser_wait_for: { text: z.string(), timeout_ms: z.number().optional() },
      browser_screenshot: { caption: z.string() },
      browser_console: {},
    };
    const browserTools = this.o.browser
      ? browserToolsFor(this.o.role).map((t) =>
          tool(t.name, t.description, shape[t.name], async (args) => {
            const r = await this.bridge.call(t.name as never, args as Record<string, unknown>, this.browserSignal.signal);
            // A screenshot goes back as a picture the model sees, not only as text.
            const shot = r.image ? readImage(r.image) : null;
            const text = r.image && !shot ? `${toolText(r)}\n${imageNote(r.image, "missing")}` : toolText(r);
            const content = [{ type: "text" as const, text }, ...(shot && r.image ? [{ type: "image" as const, data: shot, mimeType: r.image.mime }] : [])];
            return { content, ...(r.ok ? {} : { isError: true }) };
          }),
        )
      : [];
    const guide = this.guide;
    const mapTools = guide
      ? [
          tool(MAP_TOOL.name, MAP_TOOL.description, { about: z.string() }, async (args) => {
            const r = await guide.answer(args.about);
            return { content: [{ type: "text", text: r.text }], ...(r.ok ? {} : { isError: true }) };
          }),
        ]
      : [];
    const plan = sdkPlan(this.o, !!mem?.write, !!guide);
    this.setup = { role: this.o.role, skills: this.o.skills, instructions: instructionsPrompt(this.o.instructions), browser: plan.browser ? BROWSER_PROMPT : "", memory: memIndex };
    // A new conversation's first request carries this prompt; a resumed one keeps the prompt it has.
    if (!this.session) this.told = toldOf(this.setup);
    const skillTools = this.o.skills?.length
      ? [
          tool(SKILL_TOOL.name, SKILL_TOOL.description, { name: z.string(), reason: z.string(), file: z.string().optional() }, async (args) => {
            const r = await loadSkill(this.o.skills, args.name, args.file, this.o.window);
            return { content: [{ type: "text", text: r.text }], ...(r.ok ? {} : { isError: true }) };
          }),
        ]
      : [];
    const commentTools = this.o.role?.comments
      ? [
          tool(COMMENT_TOOL.name, COMMENT_TOOL.description, { path: z.string(), line: z.number(), body: z.string() }, async (args) => {
            this.emit({ t: "comment", id: newId("cm"), path: args.path, line: lineOf(args.line), body: args.body });
            return { content: [{ type: "text", text: "Comment added to the diff." }] };
          }),
        ]
      : [];
    const usageTools = [
      tool(USAGE_TOOL.name, USAGE_TOOL.description, {}, async () => ({ content: [{ type: "text" as const, text: usageText(sessionLimits(this.spend())) }] })),
    ];
    const novaTools = [...memTools, ...mapTools, ...(plan.browser ? browserTools : []), ...skillTools, ...commentTools, ...usageTools];
    const nova = novaTools.length ? createSdkMcpServer({ name: "nova", version: "0.1.0", tools: novaTools }) : null;
    const novaAllowed = plan.novaAllowed;
    const external = Object.fromEntries(plan.servers.map((s) => [s.id, sdkServer(s)]));

    const configDir = path.join(process.env.NOVA_DATA_DIR ?? path.join(this.o.root, ".novacode"), "claude");
    this.inbox = new Inbox();
    const options: Options = {
      model: this.o.model,
      effort: this.o.effort,
      cwd: this.o.root,
      permissionMode: "default",
      tools: plan.tools,
      // The SDK offers previews only when this is set.
      toolConfig: { askUserQuestion: { previewFormat: "markdown" } },
      ...(plan.disallowed.length ? { disallowedTools: plan.disallowed } : {}),
      settingSources: [],
      // The engine compacts between steps of a long turn, at NovaCode's compactAt. The percentage
      // is of the CLI's auto-compact window, whose default is tuned per model and CLI version, not
      // taken from NovaCode's window, so the window is set too.
      settings: { autoCompactEnabled: true },
      env: {
        ...sdkEnv(process.env, key, configDir),
        ...envVars(this.o.env),
        CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: String(compactPct(this.o.compactAt)),
        CLAUDE_CODE_AUTO_COMPACT_WINDOW: String(this.compactWindow()),
      },
      ...(nova || plan.servers.length ? { mcpServers: { ...(nova ? { nova } : {}), ...external } as Options["mcpServers"], allowedTools: novaAllowed } : {}),
      includePartialMessages: true,
      canUseTool: this.canUseTool,
      // No timeout worth hitting: the hook waits for the user's approval.
      hooks: { PreToolUse: [{ hooks: [this.preToolUse], timeout: 86_400 }], PostToolUse: [{ hooks: [this.postToolUse], timeout: 900 }] },
      systemPrompt: {
        type: "preset",
        preset: "claude_code",
        append:
          "You are running inside NovaCode, a desktop coding workspace, and you call yourself NovaCode. Before each group of tool calls, write one short sentence saying what you are about to do. If a message from the user changes the task of a subagent running in the background, stop it with TaskStop and start it again with a corrected brief." +
          (memIndex ? "\n\n" + memIndex : "") +
          (plan.browser ? "\n\n" + BROWSER_PROMPT : "") +
          "\n\n" + USAGE_PROMPT +
          "\n\n" + SHOW_PROMPT +
          "\n\n" + DESKTOP_PROMPT +
          (plan.prompt ? "\n\n" + plan.prompt : ""),
      },
      stderr: (s) => this.emit({ t: "log", level: "warn", message: s.trim().slice(0, 500) }),
      ...(this.session ? { resume: this.session } : {}),
    };
    this.costSeen = 0;
    this.estimated = 0;
    this.priced.clear();
    this.q = query({ prompt: this.inbox, options });
    void this.pump(this.q);
  }

  /** This turn was stopped because the network is down; later errors from the engine are the same failure. */
  private offline = false;

  /**
   * Offline, the engine retries for minutes before it gives up. After the second
   * connection failure (no HTTP answer at all) the turn ends with a clear error;
   * HTTP errors (overloaded, 5xx) keep their retries.
   */
  private offlineStop(m: SDKMessage, q: Query): boolean {
    const r = m as unknown as { type: string; subtype?: string; attempt?: number; error_status?: number | null };
    if (r.type !== "system" || r.subtype !== "api_retry" || r.error_status !== null || (r.attempt ?? 0) < 2 || !this.turn || this.offline) return false;
    this.offline = true;
    this.turnFailed = true;
    this.emit({ t: "error", kind: "offline", message: "Could not reach Anthropic: the connection failed twice. Check your internet connection, then send the message again." });
    void q.interrupt().catch(() => {});
    return true;
  }

  private async pump(q: Query) {
    this.engineState = null;
    try {
      for await (const m of q as AsyncIterable<SDKMessage>) {
        if (this.offlineStop(m, q)) continue;
        if (m.type === "assistant") this.ackFolded(m.user_message_uuids ?? []);
        if (m.type === "assistant") this.noteEstimate(m);
        if (m.type === "system" && m.subtype === "init" && !this.mcpReported) {
          this.mcpReported = true;
          void this.reportMcp(q);
        }
        const st = m as unknown as { type: string; subtype?: string; state?: string };
        if (st.type === "system" && st.subtype === "session_state_changed" && st.state) this.engineState = st.state;
        if (!this.turnOn && !this.turn && selfStarted(m)) this.wake();
        for (let e of this.mapper.map(m)) {
          if (e.t === "checkpoint") e = { ...e, state: { ...(e.state as object), told: this.told } };
          if (e.t === "usage") this.context = e.usage.context;
          if (e.t === "compacted") {
            this.startDue = true;
            // The engine wrote its prompt anew, from this start's options.
            this.noteTold();
          }
          if (e.t === "error") {
            // A stopped turn ends in a non-success result; that is not an error.
            if (this.turn?.ctl.signal.aborted || this.offline) continue;
            // The prompt no longer fits: send() compacts and goes on once, without showing it.
            if (this.catchOverflow && isContextError(e.message)) {
              this.overflowed = e.message;
              continue;
            }
            this.turnFailed = true;
          }
          this.emit(e);
        }
        if (this.mapper.sessionId) this.session = this.mapper.sessionId;
        for (const a of this.mapper.background()) if (a.task && this.lateStop.delete(a.id)) void q.stopTask(a.task).catch(() => {});
        const bg = this.mapper.background();
        if (bg.length) this.hadBackground = true;
        if (m.type === "result") {
          this.noteCost(m.total_cost_usd);
          this.awaiting = Math.max(0, this.awaiting - 1);
          // Background subagents still at work: the engine goes on with their results, so the turn does too.
          // After background work the engine may still owe an answer to a subagent that just finished;
          // when it reports its state, only idle ends the turn.
          const owes = this.hadBackground && this.engineState !== null && this.engineState !== "idle";
          // A steer with images the CLI has not taken yet keeps the turn open, while the engine still works.
          const busy = this.engineState !== null && this.engineState !== "idle";
          if ((bg.length || owes || (this.pushed.size && busy)) && this.turn && !this.turn.ctl.signal.aborted) {
            this.held = true;
            if (bg.length) this.emit({ t: "status", kind: "agent", target: bg.map((a) => a.name).join(", ") });
            this.flushSteers();
          } else this.endTurn();
        } else if (this.held && isIdle(m) && this.awaiting === 0) this.endTurn();
      }
    } catch (e) {
      if (!this.turn?.ctl.signal.aborted) this.emit({ t: "error", kind: errorKind(e), message: (e as Error).message ?? String(e) });
    } finally {
      if (this.q === q) {
        this.q = null;
        this.inbox = null;
        this.endTurn();
      }
    }
  }

  /** The query's running cost at its last result: the SDK reports the total, so a turn costs the change. */
  private costSeen = 0;
  /** What the session has spent, in US dollars: from the start, plus each turn. */
  private spent: number;
  /** The cap amount as last set; each "Keep going" adds one more. */
  private capStep: number;
  /** The running turn's estimated cost so far, counted into spent until the turn's result replaces it. */
  private estimated = 0;
  /** API calls already priced in this query: one call can arrive as several assistant messages. */
  private priced = new Set<string>();

  /** The session's spend so far and its cap (0 or absent: none), for the usage tool and the turn note. */
  spend(): Limits["cost"] {
    return { usd: this.spent, capUsd: this.o.spendCap };
  }

  /** The MCP connect steps were shown for this session (once, at its first start). */
  private mcpReported = false;

  /** The MCP servers the SDK could not connect, each as a failed connect step. */
  private async reportMcp(q: Query) {
    let all: McpServerStatus[];
    try {
      all = await q.mcpServerStatus();
    } catch {
      return;
    }
    const ours = new Set(sdkPlan(this.o, false).servers.map((s) => s.id));
    for (const s of all) if (s.status === "failed" && ours.has(s.name)) this.mcpStep(s.name, s);
  }

  /** The user asked to connect a server again: the running query does it, and a step shows the new status. */
  async mcpReconnect(server: string) {
    const q = this.q;
    if (!q || !sdkPlan(this.o, false).servers.some((s) => s.id === server)) return;
    let status: { status: string; error?: string };
    try {
      await q.reconnectMcpServer(server);
      status = (await q.mcpServerStatus()).find((s) => s.name === server) ?? { status: "failed", error: "The server is not listed." };
    } catch (e) {
      status = { status: "failed", error: (e as Error).message };
    }
    this.mcpStep(server, status);
  }

  /** A connect step for an MCP server: ok when connected, else failed with the SDK's error and a reconnect. */
  private mcpStep(server: string, s: { status: string; error?: string }) {
    const ok = s.status === "connected";
    const id = newId("mc");
    this.emit({ t: "step", id, kind: "mcp", target: `connect ${this.o.mcp?.find((x) => x.id === server)?.name ?? server}` });
    const text = ok ? "connected" : redactSecrets(unbrand(s.error || s.status), secretsOf(this.o.provider));
    this.emit({ t: "step_end", id, ok, meta: ok ? "connected" : "error", detail: { kind: "text", text }, ...(ok ? {} : { reconnect: server }) });
  }

  /** Counts a call's estimated cost as it arrives, so the cap can pause the next tool step mid-turn. */
  private noteEstimate(m: SDKMessage) {
    const msg = (m as unknown as { message?: { id?: string; model?: string; usage?: CallUsage } }).message;
    if (!msg?.usage || (msg.id && this.priced.has(msg.id))) return;
    if (msg.id) this.priced.add(msg.id);
    const usd = estimateCost(msg.model ?? this.o.model, msg.usage);
    if (usd <= 0) return;
    this.estimated += usd;
    this.spent += usd;
    this.emit({ t: "cost", usd });
  }

  /** The turn's result: the SDK's total replaces the turn's estimate. */
  private noteCost(total: number | undefined) {
    if (typeof total !== "number") return;
    const usd = total - this.costSeen;
    this.costSeen = total;
    const est = this.estimated;
    this.estimated = 0;
    // The turn's cost is the SDK's figure; what was counted as estimate is corrected by the difference.
    const fix = usd - est;
    if (fix !== 0 && (usd > 0 || est > 0)) {
      this.spent += fix;
      this.emit({ t: "cost", usd: fix });
    }
  }

  /**
   * Asks before a tool step or a turn once the session has spent its cap. True when the user
   * chose Stop (or Stop was pressed); Keep going raises the cap by one more cap amount.
   */
  private async capReached(signal: AbortSignal): Promise<boolean> {
    const cap = this.o.spendCap ?? 0;
    if (!(cap > 0) || this.spent < cap) return false;
    const id = newId("q");
    const question = `This session has spent $${this.spent.toFixed(2)} of its $${cap.toFixed(2)} cap. Keep going?`;
    this.emit({ t: "status", kind: "ask", target: question });
    this.emit({ t: "question", id, question, options: [{ label: "Keep going" }, { label: "Stop" }] });
    let a: Answer | null;
    try {
      a = await this.answers.wait(id, signal);
    } catch {
      a = null;
    }
    const text = a === null ? null : answerText(a);
    this.emit({ t: "question_end", id, answer: text });
    if (text !== "Keep going") return true;
    this.o.spendCap = cap + this.capStep;
    this.emit({ t: "status", kind: "think" });
    return false;
  }

  /** A result came while background subagents ran; the turn ends with a later result or when the engine goes idle. */
  private held = false;
  /** This turn started background subagents. */
  private hadBackground = false;
  /** The engine's last reported session state ("running", "idle", "requires_action"); null until it reports one. */
  private engineState: string | null = null;

  private endTurn() {
    this.held = false;
    this.hadBackground = false;
    this.awaiting = 0;
    this.turn?.done();
  }

  /**
   * The engine answers on its own after the turn ended (a background command or subagent
   * finished): open a turn for it, so the app shows the run, steer messages reach it and
   * it ends with a done like any other.
   */
  private wake() {
    const ctl = new AbortController();
    this.turnOn = true;
    this.steers = [];
    this.turnFailed = false;
    this.offline = false;
    this.held = false;
    this.hadBackground = false;
    this.overflowed = null;
    this.catchOverflow = true;
    this.turn = {
      ctl,
      done: () => {
        this.turn = null;
        this.catchOverflow = false;
        // A turn the engine started by itself that no longer fits is compacted and goes on once too.
        if (this.overflowed && !ctl.signal.aborted)
          void this.afterOverflow().then(
            (r) => this.finish(r),
            (e) => (this.emit({ t: "error", kind: errorKind(e), message: (e as Error).message ?? String(e) }), this.finish("error")),
          );
        else this.finish(ctl.signal.aborted ? "interrupted" : this.turnFailed ? "error" : "end");
      },
    };
    this.emit({ t: "woke" });
  }

  /** A setting the running CLI cannot take: it is closed, and the next turn opens it again. */
  private closeForRestart() {
    if (!this.restart || !this.q) return;
    this.inbox?.close();
    this.q.close?.();
    this.q = null;
    this.restart = false;
  }

  /**
   * Opens the CLI if it is not open (again after a restart), under a placeholder turn so Stop
   * works meanwhile. True when Stop was pressed: nothing should be sent then.
   */
  private async openStoppable(): Promise<boolean> {
    this.closeForRestart();
    if (this.q) return false;
    const ctl = new AbortController();
    this.turn = { done: () => {}, ctl };
    await this.open().finally(() => (this.turn = null));
    return ctl.signal.aborted;
  }

  private async runTurn(text: string, images: ImageRef[] = []) {
    if (await this.openStoppable()) return true;
    const ctl = new AbortController();
    this.held = false;
    this.hadBackground = false;
    const finished = new Promise<void>((done) => (this.turn = { done, ctl }));
    this.emit({ t: "status", kind: "think" });
    this.inbox!.push(text, images);
    await finished;
    this.turn = null;
    return ctl.signal.aborted;
  }

  /** The other engine's thread, sent with the first message (then dropped). */
  private carry: string | null = null;

  /** Prefixes the carried-over thread to the first message, trimmed to fit. */
  private withCarry(text: string): string {
    if (!this.carry) return text;
    const budget = Math.floor((this.o.window || 200_000) * this.o.compactAt * 0.5);
    const out = `${carryIntro(fitCarry(this.carry, budget))}\n\n---\n\n${text}`;
    this.carry = null;
    return out;
  }

  /**
   * Session-start hooks are due: a new conversation, or one a compaction summarized (the
   * summary may leave out what they printed). A resumed conversation already has it.
   */
  private startDue = true;
  /** What they printed, sent with the next message. */
  private startContext = "";

  async send(text: string, atts: Attachment[]) {
    this.turnOn = true;
    this.steers = [];
    let reason: "end" | "interrupted" | "error" = "end";
    this.turnFailed = false;
    this.offline = false;
    // Same order as NovaCode's own loop: session start once, then prompt submit.
    // Stop works while they run: they get the turn's signal.
    const hooksCtl = new AbortController();
    this.turn = { done: () => {}, ctl: hooksCtl };
    if (this.startDue) {
      this.startDue = false;
      this.startContext = (await runHooks(this.o.hooks, "session_start", {}, this.hookCtx(hooksCtl.signal))).context ?? "";
      // Cut short by Stop: they run again with the next message.
      if (hooksCtl.signal.aborted) this.startDue = true;
    }
    const pre = hooksCtl.signal.aborted ? {} : await runHooks(this.o.hooks, "prompt_submit", { prompt: text }, this.hookCtx(hooksCtl.signal));
    this.turn = null;
    if (hooksCtl.signal.aborted) {
      this.finish("interrupted");
      return;
    }
    if (pre.blocked) {
      this.emit({ t: "error", kind: "internal", message: `A prompt-submit hook blocked this message: ${pre.blocked}` });
      this.finish("error");
      return;
    }
    const capCtl = new AbortController();
    this.turn = { done: () => {}, ctl: capCtl };
    const capped = await this.capReached(capCtl.signal);
    this.turn = null;
    if (capped) {
      this.finish("interrupted");
      return;
    }
    if (this.o.env?.firstRun && !this.envReady) {
      const ctl = new AbortController();
      this.turn = { done: () => {}, ctl };
      try {
        await makeEnvironment(this.o.root, this.o.env, commandEnv()).prepare(this.emit, ctl.signal);
        this.envReady = true;
        this.emit({ t: "env_ready" });
      } catch (e) {
        if (!ctl.signal.aborted) this.emit({ t: "error", kind: "provider", message: `Setting up the environment failed: ${(e as Error).message}` });
        this.turn = null;
        this.finish(ctl.signal.aborted ? "interrupted" : "error");
        return;
      }
      this.turn = null;
    }
    try {
      // Opened before the carried-over thread and the hooks' context are used up, so a Stop
      // while the CLI starts keeps them for the next message.
      let stopped = await this.openStoppable();
      const setup = this.setup ? setupNote(this.setup, this.told) : "";
      const hooked = withHookContext([setup, withAttachments(skillCommand(text, this.o.skills), atts)].filter(Boolean).join("\n\n"), [
        { event: "session_start", text: this.startContext },
        { event: "prompt_submit", text: pre.context },
      ]);
      if (!stopped) {
        this.startContext = "";
        this.noteTold();
        this.overflowed = null;
        this.catchOverflow = true;
        stopped = await this.runTurn(this.withCarry(hooked), imagesOf(atts)).finally(() => (this.catchOverflow = false));
      }
      if (stopped) reason = "interrupted";
      else if (this.overflowed) reason = await this.afterOverflow();
      else if (this.turnFailed) reason = "error";
      await this.refreshUsage();
    } catch (e) {
      reason = "error";
      this.emit({ t: "error", kind: errorKind(e), message: (e as Error).message ?? String(e) });
    }
    if (reason === "end" && this.o.window && this.context / this.o.window >= this.o.compactAt) reason = await this.runCompact().catch(() => "end" as const);
    const stopCtl = new AbortController();
    this.turn = { done: () => {}, ctl: stopCtl };
    await runHooks(this.o.hooks, "stop", { result: reason }, this.hookCtx(stopCtl.signal)).catch(() => ({}));
    this.turn = null;
    this.finish(stopCtl.signal.aborted ? "interrupted" : reason);
  }

  /** The provider's "prompt is too long" for this turn, held back while send() compacts and tries once more. */
  private overflowed: string | null = null;
  /** Only the user's turn holds an overflow back; the compact and the one more try show their errors as they are. */
  private catchOverflow = false;

  private async afterOverflow(): Promise<"end" | "interrupted" | "error"> {
    const said = this.overflowed;
    this.overflowed = null;
    this.turnFailed = false;
    // A /compact that overflows too is said once, below.
    this.catchOverflow = true;
    const stopped = await this.runTurn("/compact").finally(() => (this.catchOverflow = false));
    await this.refreshUsage();
    if (stopped) return "interrupted";
    if (this.overflowed) {
      this.overflowed = null;
      this.emit({ t: "error", kind: "provider", message: `The conversation does not fit this model's context window, and compacting it failed. The provider said: ${said}` });
      return "error";
    }
    if (this.turnFailed) return "error";
    if (await this.runTurn(CONTINUE_OVERFLOW)) return "interrupted";
    return this.turnFailed ? "error" : "end";
  }

  private async refreshUsage() {
    try {
      const u = (await this.q?.getContextUsage()) as unknown as { total_tokens?: number; raw_max_tokens?: number; categories?: { name: string; tokens: number; kind: string }[] } | undefined;
      if (u?.total_tokens) {
        this.context = u.total_tokens;
        if (u.raw_max_tokens) this.o.window = u.raw_max_tokens;
        this.emit({ t: "usage", usage: { context: this.context, window: this.o.window, output: 0 } });
      }
      if (u?.categories) {
        const parts: ContextPart[] = u.categories.filter((c) => c.kind === "used" && c.tokens > 0).map((c) => ({ name: c.name, tokens: c.tokens })).sort((a, b) => b.tokens - a.tokens);
        this.emit({ t: "context_parts", parts });
      }
    } catch {
      /* older CLI: the per-message usage already went out */
    }
  }

  async compact(auto: boolean) {
    void auto; // the SDK reports manual vs auto in its compact_boundary
    await this.runCompact();
  }

  /** Runs /compact as a turn: "interrupted" when Stop was pressed, "error" when it failed. */
  private async runCompact(): Promise<"end" | "interrupted" | "error"> {
    if (!this.q && !this.session) return "end";
    this.turnFailed = false;
    const stopped = await this.runTurn("/compact");
    const failed = this.turnFailed;
    await this.refreshUsage();
    return stopped ? "interrupted" : failed ? "error" : "end";
  }

  private bridge = new BrowserBridge((e) => this.emit(e));
  private browserSignal = new AbortController();
  browserResult(id: string, a: BrowserAnswer) {
    this.bridge.resolve(id, a);
  }

  interrupt() {
    this.turn?.ctl.abort();
    void this.q?.interrupt().catch(() => {});
    // Stop ends the background subagents too; each one's task_notification closes its step.
    // One a steer just backgrounded may not have its task id yet: the pump stops it when the id arrives.
    for (const a of this.mapper.background()) {
      if (a.task) void this.q?.stopTask(a.task).catch(() => {});
      else if (this.requested.has(a.id)) this.lateStop.add(a.id);
    }
    if (this.held) this.endTurn();
  }
  approve(id: string, d: Decision) {
    this.approvals.resolve(id, d);
  }
  answer(id: string, a: Answer | string | null) {
    this.answers.resolve(id, asAnswer(a));
  }
  /**
   * The auto-compact window the CLI is given: the model's window, at least its known Claude window
   * (a model whose window was never detected falls back to 128K). Claude Code caps the window at
   * the model's context window (code.claude.com/docs/en/settings-reference, autoCompactWindow).
   */
  private compactWindow() {
    return Math.max(this.o.window, ANTHROPIC_WINDOW(this.o.model));
  }

  set(o: { model?: string; window?: number; effort?: Effort; approvals?: Approvals; compactAt?: number; spendCap?: number; subagentModel?: "haiku" | "sonnet" | "opus" | null; role?: RoleSpec }) {
    const window = this.compactWindow();
    if (o.approvals) this.policy.mode = o.approvals;
    if (o.role) {
      this.policy.switchRole(o.role);
      this.roleNote = this.turnOn && narrows(this.o.role, o.role) ? roleNote(o.role) : "";
    }
    if (o.subagentModel !== undefined) this.o.subagentModel = o.subagentModel;
    if (o.spendCap !== undefined && o.spendCap !== this.o.spendCap) {
      this.o.spendCap = o.spendCap;
      this.capStep = o.spendCap;
    }
    if (o.compactAt && o.compactAt !== this.o.compactAt) {
      this.o.compactAt = o.compactAt;
      this.restart = true; // the engine reads its compact threshold at start; resume picks the thread up
    }
    if (o.window) this.o.window = o.window;
    if (o.model && o.model !== this.o.model) {
      this.o.model = o.model;
      void this.q?.setModel(o.model).catch(() => (this.restart = true));
    }
    if (o.effort && o.effort !== this.o.effort) {
      this.o.effort = o.effort;
      this.restart = true; // effort is fixed per process; resume picks the thread up
    }
    if (this.compactWindow() !== window) this.restart = true; // read at start too
  }
  clear() {
    this.close();
    this.session = null;
    this.told = null;
    this.startDue = true;
    this.policy.reset();
    this.emit({ t: "checkpoint", state: { sdk: null } });
  }
  close() {
    this.interrupt();
    this.inbox?.close();
    this.q?.close?.();
    this.q = null;
    this.endTurn();
  }
}

export { Interrupted };

/**
 * One answer with no tools, for review and ship drafts. Same isolation as a
 * session: the stored key only, an empty config folder, no settings files.
 */
export async function sdkDraft(provider: { key?: string }, model: string, system: string, user: string, signal: AbortSignal): Promise<string> {
  if (!provider.key) throw new Error("No API key is stored for this provider.");
  const { query } = await import("@anthropic-ai/claude-agent-sdk");
  const configDir = path.join(process.env.NOVA_DATA_DIR ?? path.join(process.cwd(), ".novacode"), "claude");
  const ac = new AbortController();
  signal.addEventListener("abort", () => ac.abort(), { once: true });
  const q = query({
    prompt: user,
    options: {
      model,
      // A draft is a few lines: the lowest effort, as on the other providers (draft.ts).
      effort: "low",
      tools: [],
      maxTurns: 1,
      settingSources: [],
      permissionMode: "default",
      canUseTool: async () => ({ behavior: "deny", message: "No tools for drafts." }),
      env: sdkEnv(process.env, provider.key, configDir),
      systemPrompt: system,
      abortController: ac,
    },
  });
  let text = "";
  for await (const m of q as AsyncIterable<SDKMessage>) {
    if (m.type === "result") {
      if (m.subtype === "success") text = m.result;
      else throw new Error(unbrand("The model could not write the draft."));
    }
  }
  return text.trim();
}
