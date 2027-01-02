// NovaCode's own tool loop for every model the Agent SDK does not drive:
// OpenAI-compatible endpoints, Ollama, and the scripted demo model. It runs the
// same tools and emits the same events as the SDK path.

import { CONTINUE_OVERFLOW, Interrupted, Waiters, carryIntro, errorKind, errorText, estTokens, fitCarry, isContextError, isNarration, newId, sleep, withAttachments, type Emit, type Engine } from "./engine.ts";
import { redactSecrets } from "./redact.ts";
import { Policy, type ToolClass } from "./policy.ts";
import type { CommandLists } from "./cmdlist.ts";
import { DESKTOP_PROMPT, SHOW_PROMPT, instructionsPrompt } from "./instructions.ts";
import { makeEnvironment, type Environment } from "./env.ts";
import { MEMORY_TOOL, memoryPrompt, type MemoryStore } from "./memory.ts";
import { noteFiles, notesRow, type Guide } from "./guide.ts";
import { MAP_TOOL } from "./maptool.ts";
import { BROWSER_PROMPT, BROWSER_TOOLS, BROWSER_TOOL_NAMES, BrowserBridge, stepLabel, toolText, type BrowserAnswer } from "./browsertools.ts";
import { PICTURES, imagesOf, keepPicture, picturesMeta } from "./images.ts";
import { answerText, asAnswer, previewOf, type Answer, type Approvals, type Attachment, type Decision, type Effort, type HookSpec, type ImageRef, type Instructions, type McpServerSpec, type ProjectAllow, type RoleSpec, type SkillRef, type StatusKind, type StepDetail, type StepKind } from "./protocol.ts";
import { runHooks, withHookContext } from "./hooks.ts";
import { McpHub } from "./mcp.ts";
import { SKILL_TOOL, loadSkill, skillCommand, skillsPrompt } from "./skills.ts";
import { COMMENT_TOOL, lineOf, powerPrompt } from "./power.ts";
import { narrows, roleNote } from "./told.ts";
import { USAGE_PROMPT, USAGE_TOOL, sessionLimits, usageText } from "./limits.ts";
import {
  TOOL_SPECS,
  ToolError,
  commit,
  diffDetail,
  editResult,
  globTool,
  grepTool,
  planEdit,
  planWrite,
  sizeText,
  readTool,
  runTool,
  type ToolResult,
} from "./tools.ts";

/** A tool definition in JSON Schema, as every native adapter sends it. */
export interface ToolSpec {
  readonly name: string;
  readonly description: string;
  readonly parameters: unknown;
}

export interface ToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
  /** Set by an adapter when the arguments came incomplete: "length" when the reply hit
   * the output token limit, "json" when they were not valid JSON. Such a call is not run. */
  broken?: "length" | "json";
}

export type Msg =
  | { role: "system"; content: string }
  /** `images` are references; adapters read the bytes when they build the request. */
  | { role: "user"; content: string; images?: ImageRef[] }
  | { role: "assistant"; content: string; toolCalls?: ToolCall[] }
  | { role: "tool"; toolCallId: string; name: string; content: string };

export type Chunk =
  | { type: "text"; delta: string }
  | { type: "thinking"; delta: string }
  | { type: "tool_call"; call: ToolCall }
  | { type: "usage"; input: number; output: number }
  /** Why the reply ended, when the provider says ("stop", "length", "tool_calls"). */
  | { type: "finish"; reason: string };

/** Sent when a reply ends with no text and no tool call, or is cut at the output limit. */
export const CONTINUE_EMPTY = "Your last reply was empty. Continue the task: call the next tool, or give your final answer if the task is done.";
export const CONTINUE_CUT = "Your last reply was cut off at the output limit. Continue exactly where it stopped.";
type UserMsg = Extract<Msg, { role: "user" }>;
const SHOTS_NOTE = "The screenshot from browser_screenshot, so you can see the page:";
const SHOTS_GONE = "(An earlier screenshot was here; it was left out to save context.)";
const SHOTS_KEPT = 2;
const CONTINUE_COMPACTED = "The conversation was compacted during this task to stay within the model's context window. Continue the task from the summary; do not redo finished steps.";
/** How often one turn sends those before it gives up. */
const MAX_CONTINUES = 2;

export interface ModelRequest {
  model: string;
  messages: Msg[];
  tools: readonly ToolSpec[];
  effort: Effort;
  signal: AbortSignal;
  /** The session's context window in tokens; Ollama sizes its context (num_ctx) to it. */
  window?: number;
}

const capWindow = (window: number, cap?: number) => (cap && window > cap ? cap : window);

/** The system prompt for these options (the browser section when the tools are on). */
const systemFor = (o: { root: string; model?: string; provider?: { id: string; name?: string }; window?: number; browser?: boolean; role?: RoleSpec; skills?: SkillRef[]; instructions?: Instructions }) => {
  // Skills are sized to the window, so they are built here rather than in powerPrompt.
  const extra = [powerPrompt({ role: o.role }), skillsPrompt(o.skills, o.window), instructionsPrompt(o.instructions)].filter(Boolean).join("\n\n");
  return SYSTEM_PROMPT(o.root) + runsOn(o) + (o.browser && o.role?.tools.browser !== false ? "\n\n" + BROWSER_PROMPT : "") + "\n\n" + USAGE_PROMPT + (extra ? "\n\n" + extra : "");
};

/** One provider's chat call. Adapters stream chunks; the loop does the rest. */
export interface ChatModel {
  stream(req: ModelRequest): AsyncIterable<Chunk>;
}

export interface NativeOptions {
  model: string;
  /** Which provider runs the model; the system prompt names it. */
  provider?: { id: string; name?: string };
  /** Provider secrets kept out of error text (see redact). */
  secrets?: string[];
  /** The most context the provider takes: the window is held to it. */
  windowCap?: number;
  window: number;
  effort: Effort;
  approvals: Approvals;
  root: string;
  /** NovaCode's session id, for hooks (session_id). */
  sessionId?: string;
  compactAt: number;
  /** Waits before each new try of a model call that failed in a transient way. */
  retryDelaysMs?: number[];
  history?: Msg[];
  /** The thread from another engine, as text (see StartOptions.carry). */
  carry?: string;
  /** Environment for commands (already scrubbed of secrets). */
  env: NodeJS.ProcessEnv;
  maxSteps?: number;
  /** Where commands and file tools run (worktree, container, SSH). Local when absent. */
  environment?: Environment;
  /** Memory store and switches; absent when memory is off for this session. */
  memory?: { store: MemoryStore; read: boolean; write: boolean };
  /** The project map tool and file notes. Missing when off. */
  guide?: Guide;
  /** "Always in this project" answers. */
  allow?: ProjectAllow;
  /** Run the environment's setup steps before the first turn. */
  envFirstRun?: boolean;
  /** The built-in browser tools (Settings › Browser). */
  browser?: boolean;
  /** The environment's dev-server command, for the approval card. */
  devCommand?: string;
  /** Settings › Agents: the role; its limits are enforced in runCall. */
  role?: RoleSpec;
  skills?: SkillRef[];
  mcp?: McpServerSpec[];
  hooks?: HookSpec[];
  /** Trusted AGENTS.md / NOVA.md and the global instructions, from the UI. */
  instructions?: Instructions;
  /** Settings › Agent: always and never allowed commands. */
  commands?: CommandLists;
}

/** One line naming the provider and the exact model id, so the agent can say what it runs on. */
export const runsOn = (o: { model?: string; provider?: { id: string; name?: string } }) =>
  o.model && o.provider ? `\nYou are running on ${o.provider.name || o.provider.id}, model ${o.model}.` : "";

export const SYSTEM_PROMPT = (root: string) =>
  [
    "You are NovaCode, a coding agent working in the user's project folder.",
    `The project folder is ${root}. Use paths relative to it; you cannot read or write outside it.`,
    "Work in small steps: read before you edit, keep edits minimal, and run the project's tests after changing code.",
    "Before each group of tool calls, write one short sentence saying what you are about to do.",
    "Use ask_user only when a decision is genuinely the user's. Finish with a short summary of what changed.",
    SHOW_PROMPT,
    DESKTOP_PROMPT,
  ].join("\n");

const CLASS: Record<string, ToolClass> = {
  read_file: "read",
  grep: "read",
  glob: "read",
  edit_file: "edit",
  write_file: "edit",
  run_command: "command",
  ask_user: "question",
  memory_save: "other",
  [SKILL_TOOL.name]: "skill",
  [COMMENT_TOOL.name]: "comment",
};

/** The approval-layer class of a native tool call. */
export function nativeClass(name: string): ToolClass {
  if (name.startsWith("mcp__")) return "mcp";
  if (BROWSER_TOOL_NAMES.has(name)) return "browser";
  return CLASS[name] ?? "other";
}

const STEP: Record<string, { kind: StepKind; status: StatusKind }> = {
  read_file: { kind: "read", status: "read" },
  grep: { kind: "grep", status: "search" },
  glob: { kind: "glob", status: "search" },
  edit_file: { kind: "edit", status: "edit" },
  write_file: { kind: "write", status: "write" },
  run_command: { kind: "run", status: "run" },
};

const str = (v: unknown) => (typeof v === "string" ? v : v == null ? "" : String(v));

/** A dropped connection or a busy server: worth another try while none of the reply was shown. */
export const isTransient = (e: unknown) =>
  !isContextError(e) &&
  errorKind(e) !== "model" &&
  (errorKind(e) === "offline" ||
    /\bHTTP (429|500|502|503|504|529)\b|overloaded|failed to generate|internal (server )?error|server_error|temporarily unavailable|try again later/i.test(String((e as Error)?.message ?? e)));

/** Time limit of the project_map tool. */
const MAP_LIMIT = 30_000;

/** Waits before each new try of a model call that failed in a transient way. */
export const RETRY_DELAYS_MS = [2_000, 6_000];

export class NativeEngine implements Engine {
  private history: Msg[];
  private policy: Policy;
  private ctl: AbortController | null = null;
  private approvals = new Waiters<Decision>();
  private answers = new Waiters<Answer | null>();
  private lastContext = 0;
  /** Part of the current model call's reply is on screen, so it cannot be tried again. */
  private replyShown = false;
  private o: NativeOptions;
  private model: ChatModel;
  private emit: Emit;

  constructor(model: ChatModel, options: NativeOptions, emit: Emit) {
    const o = { ...options, window: capWindow(options.window, options.windowCap) };
    this.model = model;
    this.o = o;
    this.emit = emit;
    this.policy = new Policy(o.approvals, o.allow, o.role, o.commands);
    this.history = o.history?.length ? [...o.history] : [{ role: "system", content: systemFor(o) }];
    this.startDue = !o.history?.length;
    // A resumed history gets a fresh system message: the memory index (and the
    // switches) are this start's, never the ones saved with an older run.
    if (this.history[0]?.role === "system") this.history[0] = { role: "system", content: systemFor(o) };
    if (!o.history?.length && o.carry) {
      this.history.push({ role: "user", content: carryIntro(o.carry) }, { role: "assistant", content: "Understood. I will continue from there." });
      this.lastContext = estTokens(JSON.stringify(this.history));
    }
  }

  private get environment(): Environment {
    return this.o.environment ?? (this._local ??= makeEnvironment(this.o.root, undefined, this.o.env));
  }
  private _local?: Environment;
  private get fs() {
    return this.environment.fs;
  }

  /** The tools the model sees: what the role allows (runCall refuses the rest anyway). */
  toolList(): readonly ToolSpec[] {
    const ok = (name: string) => !this.policy.limit(nativeClass(name), name);
    const base: ToolSpec[] = [...TOOL_SPECS].filter((t) => ok(t.name));
    if (this.o.memory?.write) base.push(MEMORY_TOOL);
    if (this.o.guide) base.push(MAP_TOOL);
    base.push(USAGE_TOOL);
    // Starting the dev server runs a command: a role that may not is not offered it.
    if (this.o.browser && ok("browser_navigate")) base.push(...(BROWSER_TOOLS as unknown as ToolSpec[]).filter((t) => t.name !== "dev_server_start" || !this.policy.limit("command")));
    if (this.o.skills?.length) base.push(SKILL_TOOL as unknown as ToolSpec);
    if (this.o.role?.comments) base.push(COMMENT_TOOL as unknown as ToolSpec);
    for (const [full, t] of this.hub.tools) if (ok(full)) base.push({ name: full, description: `[${t.server}] ${t.tool.description}`.slice(0, 1000), parameters: t.tool.inputSchema });
    return base;
  }

  private hub = new McpHub();
  private powerReady = false;

  /** First turn only: connects the MCP servers. */
  private async initPower() {
    if (this.powerReady) return;
    this.powerReady = true;
    const servers = (this.o.mcp ?? []).filter((s) => this.policy.roleAllowsServer(s.id));
    if (servers.length) {
      await this.hub.connect(servers, this.o.env, this.o.root, (s, r) => this.connectStep(s, r));
      this.addMcpPolicy(servers);
    }
  }

  /** The user asked to connect a server again: a new connect step shows the result. */
  async mcpReconnect(server: string) {
    const s = (this.o.mcp ?? []).find((x) => x.id === server);
    if (!s || !this.policy.roleAllowsServer(s.id)) return;
    this.connectStep(s, await this.hub.reconnect(s, this.o.env, this.o.root));
    this.addMcpPolicy([s]);
  }

  /** A connect step in the thread; a failed one offers to reconnect the server. */
  private connectStep(s: McpServerSpec, r: { ok: boolean; text: string }) {
    const id = newId("mc");
    this.emit({ t: "step", id, kind: "mcp", target: `connect ${s.name}` });
    this.emit({ t: "step_end", id, ok: r.ok, meta: r.ok ? r.text : "error", detail: { kind: "text", text: r.text }, ...(r.ok ? {} : { reconnect: s.id }) });
  }

  private addMcpPolicy(servers: McpServerSpec[]) {
    for (const [full, t] of this.hub.tools) {
      const spec = servers.find((s) => s.id === t.server);
      if (spec) this.policy.addMcpTool(full, t.server, spec.tools[t.tool.name] ?? { on: true, approval: "ask" });
    }
  }

  /**
   * Session-start hooks are due: a new conversation, or one a compaction summarized (the
   * summary may leave out what they printed). A resumed history already has it.
   */
  private startDue: boolean;
  /** What session-start hooks printed, sent with the next message. */
  private startContext = "";

  private hookCtx(signal?: AbortSignal) {
    return { root: this.o.root, env: this.o.env, emit: this.emit, signal, session: this.o.sessionId };
  }

  private bridge = new BrowserBridge((e) => this.emit(e));
  browserResult(id: string, a: BrowserAnswer) {
    this.bridge.resolve(id, a);
  }

  /** One browser tool call: the UI runs it; page text comes back marked untrusted. */
  private async runBrowser(call: ToolCall, signal: AbortSignal): Promise<string> {
    if (!this.o.browser) return "The browser is turned off for this session (Settings › Browser).";
    const a = (call.args ?? {}) as Record<string, unknown>;
    const id = newId("st");
    const target = stepLabel(call.name, a);
    this.emit({ t: "status", kind: "browse", target });
    this.emit({ t: "step", id, kind: "browse", target });
    // Starting the dev server runs a command from the repo: it is approved like run_command.
    if (call.name === "dev_server_start") {
      // One already serving this folder (started from the palette or another session) is reused: no card.
      const up = await this.bridge.call("dev_server_start", { check: true }, signal);
      if (up.ok) {
        this.emit({ t: "step_end", id, ok: true, meta: (up.text.split("\n")[0] ?? "").slice(0, 60), detail: { kind: "text", text: toolText(up).slice(0, 4000) } });
        return toolText(up);
      }
      const cmd = this.o.devCommand ?? "";
      if (this.policy.needsApproval("command", cmd || "dev server")) {
        const d = await this.askApproval("command", `NovaCode wants to start the dev server${cmd ? `: \`${cmd}\`` : " (the command detected from the project)"}`, { kind: "run", command: cmd || "dev server", output: "", code: null }, signal);
        this.emit({ t: "status", kind: "browse", target });
        if (d === "deny") return this.denied(id, "The user did not let the dev server start. Do not start it; ask them to start it or carry on without it.");
        if (this.policy.remember(d, "command", cmd || "dev server")) this.emit({ t: "remember", tool: "command", command: cmd || "dev server" });
      }
    }
    const r = await this.bridge.call(call.name as never, a, signal);
    this.emit({ t: "step_end", id, ok: r.ok, meta: r.ok ? (r.text.split("\n")[0] ?? "").slice(0, 60) : "failed", detail: { kind: "text", text: toolText(r).slice(0, 4000) } });
    if (r.image) this.shots.push(r.image);
    return toolText(r);
  }

  /** Screenshots taken in this step, for the message after its tool results. */
  private shots: ImageRef[] = [];

  /**
   * Tool results are text only, so the screenshots of a step go in as a user message after
   * them. Only the newest SHOTS_KEPT pictures stay in the history; older ones become a line.
   */
  private addShots() {
    if (!this.shots.length) return;
    const all = this.shots.splice(0);
    const fresh = all.slice(-SHOTS_KEPT);
    // More screenshots in one step than are kept: the model is told the earlier ones are left out.
    if (all.length > fresh.length) this.history.push({ role: "user", content: SHOTS_GONE });
    let room = SHOTS_KEPT - fresh.length;
    for (let i = this.history.length - 1; i >= 0; i--) {
      const m = this.history[i];
      if (m.role !== "user" || m.content !== SHOTS_NOTE || !m.images) continue;
      if (room >= m.images.length) room -= m.images.length;
      else if (room > 0) {
        this.history[i] = { ...m, images: m.images.slice(-room) };
        room = 0;
      } else this.history[i] = { role: "user", content: SHOTS_GONE };
    }
    this.history.push({ role: "user", content: SHOTS_NOTE, images: fresh });
  }

  /** Loads the memory index into the system prompt, once per engine. */
  private async loadMemory() {
    const m = this.o.memory;
    if (!m || this.memoryLoaded) return;
    this.memoryLoaded = true;
    const sys = this.history[0];
    // The section memoryPrompt writes, not any "## Memory" heading (an AGENTS.md may have one).
    if (sys?.role !== "system" || /\n\n## Memory\n(What you remembered from earlier sessions:|No memories saved yet\.)/.test(sys.content)) return;
    const idx = m.read ? await m.store.index(undefined, { files: !this.o.guide }).catch(() => "") : "";
    sys.content += "\n\n" + memoryPrompt(idx, m.write);
  }
  private memoryLoaded = false;
  /** The memory section loadMemory added to the system message, or "". */
  private memorySection(): string {
    const sys = this.history[0];
    if (sys?.role !== "system") return "";
    const mem = /\n\n## Memory\n(What you remembered from earlier sessions:|No memories saved yet\.)/.exec(sys.content);
    return mem ? sys.content.slice(mem.index) : "";
  }

  private async saveMemory(call: ToolCall): Promise<string> {
    const m = this.o.memory;
    if (!m?.write) return "Memory is read-only in this session.";
    const a = call.args ?? {};
    try {
      const scope = a.scope === "global" ? "global" : "project";
      const r = await m.store.save(scope, { name: str(a.name), description: str(a.description), type: str(a.type), body: str(a.body), files: noteFiles(this.o.root, a.files) });
      this.emit({ t: "memory", name: str(a.name), scope: r.scope, updated: r.updated });
      return `${r.updated ? "Updated" : "Saved"} memory "${str(a.name)}" (${r.scope}).`;
    } catch (e) {
      return `Error: ${(e as Error).message}`;
    }
  }

  get messages(): readonly Msg[] {
    return this.history;
  }

  set(o: { model?: string; window?: number; effort?: Effort; approvals?: Approvals; compactAt?: number; role?: RoleSpec }) {
    // The system message names the model and sizes the skills list to the window: keep
    // both true after a switch, and keep the memory section loaded into it.
    const model = !!o.model && o.model !== this.o.model;
    const window = !!o.window && o.window !== this.o.window;
    if (o.window) this.o.window = capWindow(o.window, this.o.windowCap);
    if (o.model) this.o.model = o.model;
    if ((model || window) && this.history[0]?.role === "system") this.history[0] = { role: "system", content: systemFor(this.o) + this.memorySection() };
    if (o.effort) this.o.effort = o.effort;
    if (o.compactAt) this.o.compactAt = o.compactAt;
    if (o.approvals) this.policy.mode = o.approvals;
    if (o.role) {
      this.policy.switchRole(o.role);
      this.roleNote = this.turnOn && narrows(this.o.role, o.role) ? roleNote(o.role) : "";
    }
  }
  /** The role switched to during this turn, told to the model before its next call. */
  private roleNote = "";
  /** File notes for the next model call. */
  private fileNotes: string[] = [];

  interrupt() {
    this.ctl?.abort();
  }

  /** True from the start of a turn until its done event. */
  private turnOn = false;
  /** Steer messages waiting for the next safe point of the running turn. */
  private steers: { id: string; text: string }[] = [];
  steer(id: string, text: string) {
    // Between turns there is nothing to steer: the UI sends a leftover as the next turn.
    if (!this.turnOn || !text.trim()) return false;
    this.steers.push({ id, text: text.trim() });
    return true;
  }
  unsteer(id: string): boolean {
    const n = this.steers.length;
    this.steers = this.steers.filter((s) => s.id !== id);
    return this.steers.length < n;
  }
  /** Before a model call, after the tool results: waiting steer messages join the conversation as user messages. */
  private drainSteers() {
    if (this.roleNote) this.history.push({ role: "user", content: this.roleNote });
    this.roleNote = "";
    for (const content of this.fileNotes.splice(0)) this.history.push({ role: "user", content });
    for (const s of this.steers.splice(0)) {
      this.history.push({ role: "user", content: s.text });
      this.emit({ t: "steered", id: s.id, text: s.text });
    }
  }
  /** Ends the turn: steer messages that never reached the agent are dropped (the UI sends them next). */
  private finish(reason: "end" | "interrupted" | "error") {
    this.turnOn = false;
    this.steers = [];
    this.roleNote = "";
    this.emit({ t: "done", reason });
  }
  approve(id: string, d: Decision) {
    this.approvals.resolve(id, d);
  }
  answer(id: string, a: Answer | string | null) {
    this.answers.resolve(id, asAnswer(a));
  }
  clear() {
    this.history = [{ role: "system", content: systemFor(this.o) }];
    // A fresh conversation reads the memories again (they may have changed since).
    this.memoryLoaded = false;
    this.fileNotes = [];
    this.startDue = true;
    this.policy.reset();
    this.lastContext = 0;
    this.checkpoint();
  }
  close() {
    this.interrupt();
    this.hub.close();
  }

  private checkpoint() {
    this.emit({ t: "checkpoint", state: { native: this.history } });
  }

  private usage(output: number) {
    this.emit({ t: "usage", usage: { context: this.lastContext, window: this.o.window, output } });
  }

  /** True once the environment's first-start steps have run. */
  private ready = false;

  async send(text: string, attachments: Attachment[]) {
    this.turnOn = true;
    this.steers = [];
    await this.loadMemory();
    if (!this.ready && this.o.environment && this.o.envFirstRun) {
      const ctl = (this.ctl = new AbortController());
      try {
        await this.o.environment.prepare(this.emit, ctl.signal);
        this.ready = true;
        this.emit({ t: "env_ready" });
      } catch (e) {
        this.ctl = null;
        if (!ctl.signal.aborted) this.emit({ t: "error", kind: "provider", message: `Setting up the environment failed: ${(e as Error).message}` });
        this.finish(ctl.signal.aborted ? "interrupted" : "error");
        return;
      }
      this.ctl = null;
    }
    this.ready = true;
    let promptContext = "";
    {
      const ctl = (this.ctl = new AbortController());
      await this.initPower().catch((e) => this.emit({ t: "log", level: "warn", message: `setup failed: ${e}` }));
      if (this.startDue) {
        this.startDue = false;
        this.startContext = (await runHooks(this.o.hooks, "session_start", {}, this.hookCtx(ctl.signal))).context ?? "";
        // Cut short by Stop: they run again with the next message.
        if (ctl.signal.aborted) this.startDue = true;
      }
      const h = await runHooks(this.o.hooks, "prompt_submit", { prompt: text }, this.hookCtx(ctl.signal));
      promptContext = h.context ?? "";
      this.ctl = null;
      if (h.blocked || ctl.signal.aborted) {
        if (h.blocked) this.emit({ t: "error", kind: "internal", message: `A prompt-submit hook blocked this message: ${h.blocked}` });
        this.finish(ctl.signal.aborted ? "interrupted" : "error");
        return;
      }
    }
    // A carried-over thread that would not leave room for the turn is compacted first.
    if (this.o.window && this.lastContext / this.o.window >= this.o.compactAt) {
      let stopped = false;
      await this.compact(true).catch((e) => {
        if (e instanceof Interrupted) stopped = true;
        else this.emit({ t: "log", level: "warn", message: `compact before the turn failed: ${e}` });
      });
      if (stopped) {
        this.finish("interrupted");
        return;
      }
    }
    const ctl = (this.ctl = new AbortController());
    const images = imagesOf(attachments);
    const userContent = withHookContext(withAttachments(skillCommand(text, this.o.skills), attachments), [
      { event: "session_start", text: this.startContext },
      { event: "prompt_submit", text: promptContext },
    ]);
    this.startContext = "";
    const request: UserMsg = { role: "user", content: userContent, ...(images.length ? { images } : {}) };
    this.history.push(request);
    this.midRunFailed = false;
    this.midRunAt = -1;
    this.shots = [];
    let output = 0;
    let reason: "end" | "interrupted" | "error" = "end";
    try {
      const max = this.o.maxSteps ?? 60;
      let continues = 0;
      for (let step = 0; step < max; step++) {
        if (step > 0) await this.compactMidRun(ctl.signal, request, step);
        this.drainSteers();
        const r = await this.callModelRetrying(ctl.signal, output).catch((e) => this.retryAfterOverflow(e, ctl.signal, output));
        output = r.output;
        // A reply with nothing in it (reasoning only, or nothing) or one cut at the output
        // limit is not the end of the task: ask the model to go on instead of finishing.
        const stalled = r.calls.length ? null : r.finish === "length" ? "cut" : !r.text.trim() ? "empty" : null;
        if (r.text.trim() || r.calls.length) this.history.push({ role: "assistant", content: r.text, toolCalls: r.calls.length ? r.calls : undefined });
        if (stalled && continues < MAX_CONTINUES && step < max - 1) {
          continues++;
          this.emit({ t: "log", level: "warn", message: `the model's reply was ${stalled === "empty" ? "empty" : "cut off"}; asked it to continue (${continues} of ${MAX_CONTINUES})` });
          this.history.push({ role: "user", content: stalled === "empty" ? CONTINUE_EMPTY : CONTINUE_CUT });
          continue;
        }
        if (stalled === "cut") this.emit({ t: "log", level: "warn", message: `the model's reply is still cut off at the output limit after ${MAX_CONTINUES} continues; the reply may be incomplete` });
        if (stalled === "empty") throw new Error(`The model stopped without a reply ${MAX_CONTINUES + 1} times in a row, so the task may not be finished. Send a message to let it continue.`);
        if (!r.calls.length) break;
        for (const call of r.calls) {
          const content = await this.runCall(call, ctl.signal);
          this.history.push({ role: "tool", toolCallId: call.id, name: call.name, content });
        }
        this.addShots();
        this.checkpoint();
        if (step === max - 1) this.emit({ t: "log", level: "warn", message: `stopped after ${max} steps` });
      }
    } catch (e) {
      if (e instanceof Interrupted || ctl.signal.aborted) {
        reason = "interrupted";
        this.closeOpenCalls();
      } else {
        reason = "error";
        this.emit({ t: "error", kind: errorKind(e), message: redactSecrets(errorText(e), this.o.secrets ?? []) });
        this.closeOpenCalls();
      }
    } finally {
      this.ctl = null;
    }
    this.checkpoint();
    this.usage(output);
    if (reason === "end" && !this.midRunFailed && this.o.window && this.lastContext / this.o.window >= this.o.compactAt) {
      await this.compact(true).catch((e) => {
        if (!(e instanceof Interrupted)) this.emit({ t: "log", level: "warn", message: `auto-compact failed: ${e}` });
      });
    }
    this.ctl = ctl;
    await runHooks(this.o.hooks, "stop", { result: reason }, this.hookCtx(ctl.signal)).catch(() => ({}));
    this.ctl = null;
    this.finish(reason);
  }

  /** A turn cut short leaves tool calls without results; models reject that. */
  private closeOpenCalls() {
    for (let i = this.history.length - 1; i >= 0; i--) {
      const m = this.history[i];
      if (m.role === "assistant" && m.toolCalls) {
        // Only the results after this message answer it: an older history may reuse ids.
        const answered = new Set(this.history.slice(i + 1).flatMap((x) => (x.role === "tool" ? [x.toolCallId] : [])));
        for (const c of m.toolCalls)
          if (!answered.has(c.id)) this.history.push({ role: "tool", toolCallId: c.id, name: c.name, content: "Stopped by the user before this ran." });
        break;
      }
      if (m.role === "user") break;
    }
  }

  /** A compaction failed during this turn, or could not bring the context under compactAt: it is not tried again until the next turn. */
  private midRunFailed = false;
  /** The step of this turn's last mid-run compaction. */
  private midRunAt = -1;

  /**
   * Between two steps of a turn: past compactAt, the history is summarized and the turn goes on
   * from the summary, with the turn's own request (and its images) again when it is small.
   */
  private async compactMidRun(signal: AbortSignal, request: UserMsg, step: number) {
    if (this.midRunFailed || !this.o.window || this.lastContext / this.o.window < this.o.compactAt) return;
    // Still past compactAt right after a compaction: summarizing again would only wear the summary down.
    if (this.midRunAt === step - 1) {
      this.midRunFailed = true;
      this.emit({ t: "log", level: "warn", message: "compacting did not bring the context under the auto-compact threshold; not compacting again this turn" });
      return;
    }
    this.midRunAt = step;
    try {
      if (!(await this.summarize(true, signal))) return;
    } catch (e) {
      if (e instanceof Interrupted || signal.aborted) throw new Interrupted();
      this.midRunFailed = true;
      this.emit({ t: "error", kind: "internal", message: `Could not compact the conversation during the run (${redactSecrets(errorText(e), this.o.secrets ?? [])}). The run goes on, but it may hit the context limit.` });
      return;
    }
    const again = estTokens(request.content) < this.o.window * 0.25;
    this.history.push(
      again
        ? { role: "user", content: `${CONTINUE_COMPACTED}\n\nThe request this turn started with:\n${request.content}`, ...(request.images ? { images: request.images } : {}) }
        : { role: "user", content: CONTINUE_COMPACTED },
    );
  }

  /**
   * A model call the provider refused because the prompt is longer than its context:
   * compact the conversation and make the call once more. Any other error, or a second
   * refusal, ends the turn.
   */
  private async retryAfterOverflow(e: unknown, signal: AbortSignal, output: number) {
    // "Too many tokens" is also how some servers word a rate limit: compacting would not help.
    const kind = errorKind(e);
    if (!isContextError(e) || kind === "rate" || kind === "auth" || kind === "model" || signal.aborted) throw e;
    const said = (e as Error).message ?? String(e);
    const tooLong = (why: string) =>
      new Error(`The conversation does not fit this model's context window${why}. Start a new thread, attach less, or pick a model with a larger window. The provider said: ${said}`);
    if (this.history.filter((m) => m.role !== "system").length < 2) throw tooLong("");
    // The last count is from before the call that overflowed.
    this.lastContext = Math.max(this.lastContext, estTokens(JSON.stringify(this.history)));
    try {
      await this.compact(true, signal);
    } catch (c) {
      if (c instanceof Interrupted || signal.aborted) throw new Interrupted();
      throw tooLong(`, and compacting it failed (${(c as Error).message ?? c})`);
    }
    this.history.push({ role: "user", content: CONTINUE_OVERFLOW });
    try {
      return await this.callModel(signal, output);
    } catch (again) {
      if (isContextError(again) && !signal.aborted) throw tooLong(", even after compacting it");
      throw again;
    }
  }

  /**
   * A model call that tries again after a dropped connection or a busy server, as long as
   * none of its reply is on screen yet. The last error says how many tries it took.
   */
  private async callModelRetrying(signal: AbortSignal, output: number) {
    const delays = this.o.retryDelaysMs ?? RETRY_DELAYS_MS;
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.callModel(signal, output);
      } catch (e) {
        if (signal.aborted || e instanceof Interrupted) throw e;
        if (this.replyShown || !isTransient(e)) throw e;
        if (attempt >= delays.length) throw new Error(`${errorText(e)}. Tried ${attempt + 1} times.`);
        this.emit({ t: "status", kind: "think", target: `the provider did not answer (${errorText(e)}), trying again ${attempt + 1} of ${delays.length}` });
        await sleep((e as { retryAfterMs?: number }).retryAfterMs ?? delays[attempt], signal);
        if (signal.aborted) throw new Interrupted();
      }
    }
  }

  /** Every tool call id in the history. */
  private callIds() {
    const ids = new Set<string>();
    for (const m of this.history) if (m.role === "assistant") for (const c of m.toolCalls ?? []) ids.add(c.id);
    return ids;
  }

  private async callModel(signal: AbortSignal, outSoFar: number) {
    this.emit({ t: "status", kind: "think" });
    this.replyShown = false;
    let text = "";
    let textId: string | null = null;
    let thinking = "";
    let thinkStart = 0;
    let thinkId: string | null = null;
    const calls: ToolCall[] = [];
    let output = outSoFar;
    let lastTick = 0;
    const used = this.callIds();
    let sawUsage = false;
    let finish: string | null = null;
    const endThinking = () => {
      if (thinkId) {
        this.replyShown = true;
        this.emit({ t: "thinking", id: thinkId, ms: Date.now() - thinkStart, summary: thinking.trim() });
        thinkId = null;
      }
    };
    const tools = this.toolList();
    for await (const ch of this.model.stream({
      model: this.o.model,
      messages: this.history,
      tools,
      effort: this.o.effort,
      signal,
      window: this.o.window,
    })) {
      if (signal.aborted) throw new Interrupted();
      if (ch.type === "thinking") {
        if (!thinkId) {
          thinkId = newId("th");
          thinkStart = Date.now();
        }
        thinking += ch.delta;
        output += estTokens(ch.delta);
      } else if (ch.type === "text") {
        endThinking();
        if (!textId) {
          textId = newId("tx");
          this.emit({ t: "status", kind: "reply" });
        }
        text += ch.delta;
        output += estTokens(ch.delta);
        this.replyShown = true;
        this.emit({ t: "text", id: textId, delta: ch.delta });
      } else if (ch.type === "tool_call") {
        endThinking();
        // Ollama numbers calls from 1 in every reply and some servers send no id: each
        // id must be unique in the history or a result can pair with the wrong call.
        let id = ch.call.id;
        if (!id || used.has(id) || calls.some((c) => c.id === id)) id = newId("call_");
        calls.push(id === ch.call.id ? ch.call : { ...ch.call, id });
      } else if (ch.type === "usage") {
        if (ch.input > 0) {
          this.lastContext = ch.input;
          sawUsage = true;
        }
        output = outSoFar + ch.output;
      } else if (ch.type === "finish") {
        finish = ch.reason;
      }
      const now = Date.now();
      if (now - lastTick > 250) {
        lastTick = now;
        this.usage(output);
      }
    }
    endThinking();
    if (signal.aborted) throw new Interrupted();
    if (textId) this.emit({ t: "text_end", id: textId, narration: isNarration(text, calls.length > 0) });
    // A provider that sends no prompt count (some ignore stream_options) gets an estimate
    // of this call's prompt, so the meter and auto-compact still follow the history.
    if (!sawUsage) this.lastContext = estTokens(JSON.stringify(this.history)) + estTokens(JSON.stringify(tools));
    this.usage(output);
    return { text, calls, output, finish };
  }

  /**
   * The gate every tool call passes: role limits and switched-off MCP tools
   * first (no approval mode gets past them), then before-tool hooks, then
   * the call with its approvals, then after-tool hooks.
   */
  private async runCall(call: ToolCall, signal: AbortSignal): Promise<string> {
    const cls = nativeClass(call.name);
    // Incomplete arguments are never run: a cut write_file would write half a file.
    if (call.broken) {
      const id = newId("st");
      this.emit({ t: "step", id, kind: STEP[call.name]?.kind ?? (cls === "browser" ? "browse" : cls === "mcp" ? "mcp" : "skill"), target: call.name });
      const cut = call.broken === "length";
      const why = cut
        ? "Your reply reached the output token limit while you were writing this call's arguments, so they were cut off and the call was not run. Make the call again with less in it, for example write a large file in several smaller edits."
        : "This call's arguments were not valid JSON, so it was not run. Make the call again with valid JSON arguments.";
      this.emit({ t: "step_end", id, ok: false, meta: cut ? "cut off by the token limit" : "invalid arguments", detail: { kind: "text", text: why } });
      return why;
    }
    const why = this.policy.limit(cls, call.name) ?? (call.name === "dev_server_start" ? this.policy.limit("command") : null);
    if (why) {
      const refusing = this.policy.refusing(cls) ?? (call.name === "dev_server_start" ? this.policy.refusing("command") : undefined);
      const id = newId("st");
      const a = call.args ?? {};
      const kind: StepKind = STEP[call.name]?.kind ?? (cls === "browser" ? "browse" : cls === "mcp" ? "mcp" : "skill");
      this.emit({ t: "step", id, kind, target: str(a.command ?? a.path ?? a.pattern ?? a.url ?? call.name) || call.name });
      this.emit({ t: "step_end", id, ok: false, meta: refusing ? `not allowed in ${refusing.name}` : "switched off", detail: { kind: "text", text: why } });
      return `Refused by NovaCode: ${why}`;
    }
    // Never-allowed commands: refused in every approval mode, after any "always" answer.
    const cmd = call.name === "run_command" ? str(call.args?.command) : call.name === "dev_server_start" ? (this.o.devCommand ?? "") : "";
    const no = cmd ? this.policy.blocked(cmd) : null;
    if (no) {
      const id = newId("st");
      this.emit({ t: "step", id, kind: call.name === "run_command" ? "run" : "browse", target: cmd });
      this.emit({ t: "step_end", id, ok: false, meta: "never allowed", detail: { kind: "text", text: no } });
      return `Blocked by NovaCode: ${no}`;
    }
    if (cls !== "question" && this.o.hooks?.length) {
      const h = await runHooks(this.o.hooks, "before_tool", { tool: call.name, input: call.args }, this.hookCtx(signal));
      if (signal.aborted) throw new Interrupted();
      if (h.blocked) return `A before-tool hook blocked this call: ${h.blocked}`;
    }
    const out = await this.runTool(call, signal);
    if (this.o.guide && (call.name === "read_file" || cls === "edit")) {
      const notes = await this.o.guide.opened(str(call.args?.path));
      if (notes.count) {
        this.fileNotes.push(notes.text);
        for (const e of notesRow(notes)) this.emit(e);
      }
    }
    if (cls !== "question" && this.o.hooks?.length) await runHooks(this.o.hooks, "after_tool", { tool: call.name, input: call.args, result: out.slice(0, 20_000) }, this.hookCtx(signal));
    return out;
  }

  private async runMcp(call: ToolCall, signal: AbortSignal): Promise<string> {
    const t = this.hub.tools.get(call.name);
    if (!t) return `Unknown MCP tool ${call.name}.`;
    const id = newId("st");
    const server = this.o.mcp?.find((x) => x.id === t.server)?.name ?? t.server;
    const target = `${server} · ${t.tool.name}`;
    this.emit({ t: "status", kind: "run", target });
    this.emit({ t: "step", id, kind: "mcp", target });
    const args = (call.args ?? {}) as Record<string, unknown>;
    if (this.policy.needsApproval("mcp", call.name)) {
      const d = await this.askApproval("mcp", `NovaCode wants to use \`${t.tool.name}\` from the ${server} MCP server`, { kind: "text", text: JSON.stringify(args, null, 2).slice(0, 4000) }, signal);
      this.emit({ t: "status", kind: "run", target });
      if (d === "deny") return this.denied(id, "The user denied this MCP tool call. Do not retry it; carry on without it or ask.");
      this.policy.remember(d, "mcp", call.name);
    }
    try {
      const r = await t.client.callTool(t.tool.name, args, signal);
      const pics = r.isError ? [] : r.pictures.slice(0, PICTURES).flatMap((p) => keepPicture(this.o.sessionId ?? "", p) ?? []);
      this.emit({ t: "step_end", id, ok: !r.isError, meta: pics.length ? picturesMeta(pics.length) : (r.text.split("\n")[0] ?? "").slice(0, 60) || (r.isError ? "error" : "ok"), detail: { kind: "text", ...(pics.length ? { text: r.text.replace(/^\[image content\]$/gm, "").trim().slice(0, 8000), pics } : { text: r.text.slice(0, 8000) }) } });
      return r.isError ? `Error from the MCP tool: ${r.text}` : r.text || "(no output)";
    } catch (e) {
      if (signal.aborted) {
        this.emit({ t: "step_end", id, ok: false, meta: "stopped" });
        throw new Interrupted();
      }
      const msg = (e as Error).message;
      this.emit({ t: "step_end", id, ok: false, meta: "failed", detail: { kind: "text", text: msg } });
      return `Error: ${msg}`;
    }
  }

  /** Runs one tool call with approvals; returns what goes back to the model. */
  private async runTool(call: ToolCall, signal: AbortSignal): Promise<string> {
    const a = call.args ?? {};
    const root = this.o.root;
    if (call.name === "ask_user") return this.ask(call, signal);
    if (call.name === MEMORY_TOOL.name) return this.saveMemory(call);
    if (BROWSER_TOOL_NAMES.has(call.name)) return this.runBrowser(call, signal);
    if (call.name.startsWith("mcp__")) return this.runMcp(call, signal);
    if (call.name === SKILL_TOOL.name) {
      const id = newId("st");
      const reason = str(a.reason);
      const file = str(a.file).trim();
      const target = file ? `${str(a.name)} · ${file}` : str(a.name);
      this.emit({ t: "status", kind: "skill", target });
      this.emit({ t: "step", id, kind: "skill", target });
      const r = await loadSkill(this.o.skills, str(a.name), file || undefined, this.o.window);
      this.emit({ t: "step_end", id, ok: r.ok, meta: r.ok ? (reason.length > 60 ? reason.slice(0, 58) + "…" : reason || "loaded") : "not found", detail: { kind: "text", text: r.ok ? `Why: ${reason || "(no reason given)"}\nFrom: ${r.skill!.dir} (${r.skill!.scope})` : r.text } });
      return r.text;
    }
    if (call.name === COMMENT_TOOL.name) {
      this.emit({ t: "comment", id: newId("cm"), path: str(a.path), line: lineOf(a.line), body: str(a.body) });
      return "Comment added to the diff.";
    }
    if (call.name === MAP_TOOL.name) {
      if (!this.o.guide) return "The project map is off for this session.";
      const about = this.o.guide.place(str(a.about).trim());
      const id = newId("st");
      this.emit({ t: "status", kind: "map" });
      this.emit({ t: "step", id, kind: "map", target: about || "." });
      // The first read can be slow, so Stop must work meanwhile.
      const r = (await Promise.race([this.o.guide.answer(about), sleep(MAP_LIMIT, signal)])) ?? { text: "Error: the project map is not ready yet. Search the project instead.", ok: false };
      if (signal.aborted) {
        this.emit({ t: "step_end", id, ok: false, meta: "stopped" });
        throw new Interrupted();
      }
      this.emit({ t: "step_end", id, ok: r.ok, meta: r.ok ? `about ${estTokens(r.text)} tokens` : "failed", detail: { kind: "text", text: r.text } });
      return r.text;
    }
    if (call.name === USAGE_TOOL.name) {
      const id = newId("st");
      this.emit({ t: "step", id, kind: "skill", target: "usage" });
      const text = usageText(sessionLimits());
      this.emit({ t: "step_end", id, ok: true, meta: "checked", detail: { kind: "text", text } });
      return text;
    }
    const meta = STEP[call.name];
    if (!meta) return `Unknown tool ${call.name}. Use one of: ${TOOL_SPECS.map((t) => t.name).join(", ")}.`;
    const target = call.name === "run_command" ? str(a.command) : call.name === "grep" || call.name === "glob" ? str(a.pattern) : str(a.path);
    const id = newId("st");
    this.emit({ t: "status", kind: meta.status, target });
    this.emit({ t: "step", id, kind: meta.kind, target });
    let res: ToolResult;
    try {
      const cls = CLASS[call.name];
      if (call.name === "edit_file" || call.name === "write_file") {
        const make = async () =>
          call.name === "edit_file"
            ? { ...(await planEdit(root, a as never, this.fs)), created: false }
            : await planWrite(root, a as never, this.fs);
        let plan = await make();
        const replaces = "replaces" in plan ? plan.replaces : undefined;
        let detail = diffDetail(plan.rel, plan.before, plan.after, plan.created, replaces);
        if (this.policy.needsApproval(cls)) {
          const what = replaces ? `replace \`${plan.rel}\` (an existing ${sizeText(replaces.bytes)} file it cannot show)` : `${plan.created ? "create" : "edit"} \`${plan.rel}\``;
          const d = await this.askApproval("edit", `NovaCode wants to ${what}`, detail, signal);
          this.emit({ t: "status", kind: meta.status, target });
          if (d === "deny") return this.denied(id, "Denied by the user. Do not retry this change; ask what they want instead.");
          if (this.policy.remember(d, cls)) this.emit({ t: "remember", tool: "edit" });
          // The card can wait for hours: the edit goes into the file as it is now.
          const now = await make();
          if (now.before !== plan.before || now.created !== plan.created) {
            if (call.name === "write_file") throw new ToolError("the file changed while this waited for approval; read it again before you write it");
            plan = now;
            detail = diffDetail(plan.rel, plan.before, plan.after, false);
          }
        }
        await commit(plan, this.fs);
        res = editResult(plan.rel, detail, plan.created ? "Created" : replaces ? `Replaced an existing ${sizeText(replaces.bytes)} file:` : call.name === "edit_file" ? "Edited" : "Wrote");
      } else if (call.name === "run_command") {
        const cmd = str(a.command);
        if (this.policy.needsApproval(cls, cmd)) {
          const d = await this.askApproval("command", `NovaCode wants to run \`${cmd}\``, { kind: "run", command: cmd, output: "", code: null }, signal);
          this.emit({ t: "status", kind: "run", target });
          if (d === "deny") return this.denied(id, "The user denied this command. Do not run it; carry on without it or ask.");
          if (this.policy.remember(d, cls, cmd)) this.emit({ t: "remember", tool: "command", command: cmd });
        }
        res = await runTool(root, { command: cmd, timeout_s: a.timeout_s as number | undefined }, signal, this.environment.env, undefined, this.environment.spec);
        if (signal.aborted) {
          this.emit({ t: "step_end", id, ok: false, meta: "stopped", detail: res.detail });
          throw new Interrupted();
        }
      } else if (call.name === "read_file") res = await readTool(root, a as never, this.fs);
      else if (call.name === "grep") res = await grepTool(root, a as never, this.fs);
      else res = await globTool(root, a as never, this.fs);
    } catch (e) {
      if (e instanceof Interrupted) {
        this.emit({ t: "step_end", id, ok: false, meta: "stopped" });
        throw e;
      }
      const msg = e instanceof ToolError ? e.message : `failed: ${(e as Error).message ?? e}`;
      this.emit({ t: "step_end", id, ok: false, meta: msg.length > 60 ? msg.slice(0, 58) + "…" : msg, detail: { kind: "text", text: msg } });
      return `Error: ${msg}`;
    }
    this.emit({ t: "step_end", id, ok: res.ok, meta: res.meta, detail: res.detail });
    return res.content;
  }

  private denied(stepId: string, msg: string) {
    this.emit({ t: "step_end", id: stepId, ok: false, meta: "denied by you" });
    return msg;
  }

  private async askApproval(tool: "edit" | "command" | "mcp", title: string, detail: StepDetail, signal: AbortSignal) {
    const id = newId("ap");
    this.emit({ t: "status", kind: "approve", target: title.replace(/^NovaCode wants to /, "").replace(/`/g, "") });
    this.emit({ t: "approval", id, tool, title, detail });
    try {
      const d = await this.approvals.wait(id, signal);
      this.emit({ t: "approval_end", id, decision: d });
      return d;
    } catch (e) {
      this.emit({ t: "approval_end", id, decision: "deny" });
      throw e;
    }
  }

  private async ask(call: ToolCall, signal: AbortSignal): Promise<string> {
    const a = call.args ?? {};
    const id = newId("q");
    const question = str(a.question) || "Which way should I go?";
    const options = Array.isArray(a.options)
      ? (a.options as unknown[]).slice(0, 6).map((o) =>
          typeof o === "string" ? { label: o } : { label: str((o as Record<string, unknown>).label), description: str((o as Record<string, unknown>).description) || undefined, recommended: !!(o as Record<string, unknown>).recommended, preview: previewOf((o as Record<string, unknown>).preview) },
        )
      : [];
    this.emit({ t: "status", kind: "ask", target: question });
    this.emit({ t: "question", id, question, options });
    let ans: Answer | null;
    try {
      ans = await this.answers.wait(id, signal);
    } catch (e) {
      this.emit({ t: "question_end", id, answer: null });
      throw e;
    }
    this.emit({ t: "question_end", id, answer: ans === null ? null : answerText(ans) });
    this.emit({ t: "status", kind: "think" });
    return ans === null ? "The user declined to answer. Pick the most common choice and say which one you picked." : `The user answered: ${answerText(ans)}`;
  }

  /** Replaces older turns with a model-written summary. Inside a turn, `turn` is the turn's
   * signal: Stop then stops both, and the turn keeps its own controller. */
  async compact(auto: boolean, turn?: AbortSignal): Promise<void> {
    await this.summarize(auto, turn);
  }

  /** compact(), saying whether the history was replaced (false: too short to summarize). */
  private async summarize(auto: boolean, turn?: AbortSignal): Promise<boolean> {
    const before = this.lastContext || estTokens(JSON.stringify(this.history));
    const body = this.history.filter((m) => m.role !== "system");
    if (body.length < 2) {
      this.emit({ t: "compacted", before, after: before, auto });
      return false;
    }
    const own = turn ? null : new AbortController();
    if (own) this.ctl = own;
    const signal = turn ?? own!.signal;
    this.emit({ t: "status", kind: "think", target: "compacting the conversation" });
    const lines = body.map((m) =>
      m.role === "tool"
        ? `[tool ${m.name}] ${m.content.slice(0, 1500)}`
        : m.role === "assistant"
          ? `[assistant] ${m.content}${m.toolCalls ? " " + m.toolCalls.map((c) => `${c.name}(${JSON.stringify(c.args).slice(0, 300)})`).join(" ") : ""}`
          : `[${m.role}] ${m.content.slice(0, 4000)}${m.role === "user" && m.images?.length ? ` (attached images: ${m.images.map((i) => i.name).join(", ")})` : ""}`,
    );
    // The summary request must fit the window itself: the first entry (the task, or the last
    // summary) stays, and the oldest of the rest go first.
    const budget = Math.floor((this.o.window || 200_000) * 0.6) - estTokens(lines[0]);
    const transcript = `${lines[0]}\n${fitCarry(lines.slice(1).join("\n"), Math.max(1000, budget))}`;
    let summary = "";
    try {
      for await (const ch of this.model.stream({
        model: this.o.model,
        effort: this.o.effort,
        signal,
        window: this.o.window,
        tools: [],
        messages: [
          { role: "system", content: "You summarize coding sessions so work can continue with less context." },
          {
            role: "user",
            content: `Summarize this session for yourself: the task, decisions, files changed, commands run and their results, and what is left. Be concise.\n\n${transcript}`,
          },
        ],
      })) {
        if (ch.type === "text") summary += ch.delta;
      }
    } catch (e) {
      if (signal.aborted) throw new Interrupted();
      throw e;
    } finally {
      if (own) this.ctl = null;
    }
    if (signal.aborted) throw new Interrupted();
    // An empty reply (a cut stream, reasoning only) would replace the whole history with nothing.
    if (!summary.trim()) throw new Error("the model sent an empty summary, so the conversation was kept as it was");
    this.history = [
      { role: "system", content: systemFor(this.o) + this.memorySection() },
      { role: "user", content: `Summary of the conversation so far (older turns were compacted):\n${summary.trim()}` },
      { role: "assistant", content: "Understood. I will continue from this summary." },
    ];
    this.lastContext = estTokens(JSON.stringify(this.history));
    this.startDue = true;
    this.emit({ t: "compacted", before, after: this.lastContext, auto });
    this.usage(0);
    this.checkpoint();
    return true;
  }
}
