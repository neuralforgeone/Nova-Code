// The event protocol between the agent sidecar and the UI, used by both agent paths.
// The Rust core forwards each event unchanged as one JSON line, routed by `sid`.
// API keys travel only in `start` and `listModels`, filled in by the core.

/** What the status line shows. `ask`, `approve` and `pick` wait on the user. */
export type StatusKind =
  | "think"
  | "read"
  | "search"
  | "write"
  | "edit"
  | "run"
  | "skill"
  | "agent"
  | "agentread"
  | "browse"
  /** A message waits for the project map. */
  | "map"
  | "setup"
  | "reply"
  | "ask"
  | "approve"
  | "pick"
  /** UI only: a multi-run's runs are going (the compare view). */
  | "multi"
  /** Waiting on the user for something the UI names in `target` (take over, a busy browser). */
  | "hold";

export type Approvals = "ask" | "auto edits" | "full auto";
export const APPROVALS: readonly Approvals[] = ["ask", "auto edits", "full auto"];

export type Effort = "low" | "medium" | "high" | "xhigh" | "max";
export const EFFORTS: readonly Effort[] = ["low", "medium", "high", "xhigh", "max"];

/** Step kinds in the chat. `map`: files the project map sent. */
export type StepKind = "read" | "grep" | "glob" | "edit" | "write" | "run" | "skill" | "agent" | "browse" | "setup" | "hook" | "mcp" | "map";

/** One unified-diff line: sign, old line number, new line number, text. */
export type DiffLine = ["+" | "-" | " " | "@", number | null, number | null, string];

export interface Match {
  path: string;
  line: number;
  text: string;
}

/** What a finished step carries, so its row can expand. */
export type StepDetail =
  /** `pics`: picture files under app data `chats/images/`. */
  | { kind: "read"; path: string; start: number; lines: string[]; total: number; pics?: string[] }
  | { kind: "grep"; pattern: string; matches: Match[]; truncated: boolean }
  | { kind: "glob"; pattern: string; paths: string[]; truncated: boolean }
  | {
      kind: "diff";
      path: string;
      lines: DiffLine[];
      added: number;
      removed: number;
      created: boolean;
      /** A write over a file the tools cannot show: its size and why it cannot be shown. */
      replaces?: { bytes: number; why: "binary" | "large" | "encoding" | "unreadable" };
    }
  | { kind: "run"; command: string; output: string; code: number | null }
  | { kind: "text"; text: string; pics?: string[] };

/** One line of a subagent's own work: its text, or a tool step and its result. A line with a known id replaces it. */
export type SubLine =
  | { id: string; k: "text"; text: string }
  | { id: string; k: "step"; kind: StepKind; target: string; state: "run" | "ok" | "fail"; meta: string };

export interface QuestionOption {
  label: string;
  description?: string;
  recommended?: boolean;
  /** Preview of the option: ASCII art, or Markdown with a code block. */
  preview?: string;
}

/** A preview without empty lines around it. */
export const previewOf = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.replace(/\r\n/g, "\n").replace(/^(?:[ \t]*\n)+|\s+$/g, "").slice(0, 20_000) : undefined);

/** A question's answer: the options ticked (a list, labels may hold commas) and the user's own words. */
export interface Answer {
  picks: string[];
  text: string;
}

/** The answer as the model reads it. A label with a comma is quoted, so it stays one pick. */
export function answerText(a: Answer): string {
  const picks = a.picks.map((p) => (p.includes(",") ? JSON.stringify(p) : p));
  return [...picks, a.text].filter(Boolean).join(", ");
}

/** An answer from an engine caller: a plain string is a text-only answer. */
export function asAnswer(a: Answer | string | null): Answer | null {
  return typeof a === "string" ? { picks: [], text: a } : a;
}

export interface Usage {
  /** Tokens in the prompt of the latest model call (what fills the context). */
  context: number;
  /** The model's context window in tokens. */
  window: number;
  /** Output tokens of this turn so far. */
  output: number;
  /** Prompt tokens of the latest model call that came from the prompt cache. */
  cached?: number;
}

/** One part of what fills the context, as the Claude engine reports it. */
export interface ContextPart { name: string; tokens: number }

export type AgentEvent =
  | { t: "ready"; version: string }
  | { t: "status"; kind: StatusKind; target?: string }
  /** Assistant text. `id` names one text block; deltas append to it. */
  | { t: "text"; id: string; delta: string }
  /** The text block ended. `narration` marks a short line between steps. */
  | { t: "text_end"; id: string; narration: boolean }
  /** The engine started working on its own (a background task finished after the turn ended): a run begins with no message. */
  | { t: "woke" }
  /** A steer message reached the running agent, at this point of the turn. */
  | { t: "steered"; id: string; text: string }
  /** A steer message no running turn could take: the UI sends it as a queued follow-up. */
  | { t: "unsteered"; id: string }
  | { t: "thinking"; id: string; ms: number; summary: string }
  /** `prompt`: an agent step's task, as the main agent wrote it for the subagent. */
  | { t: "step"; id: string; kind: StepKind; target: string; parent?: string; prompt?: string }
  /** `reconnect`: a failed MCP connect step's server id, so the thread can offer to connect it again. */
  | { t: "step_end"; id: string; ok: boolean; meta: string; detail?: StepDetail; reconnect?: string }
  /** A line of the subagent that the agent step `parent` started. */
  | { t: "sub"; parent: string; line: SubLine }
  | { t: "approval"; id: string; tool: "edit" | "command" | "mcp"; title: string; detail?: StepDetail }
  | { t: "approval_end"; id: string; decision: Decision }
  /** `multi`: several options may be picked; the picks come back as a list. */
  | { t: "question"; id: string; question: string; options: QuestionOption[]; multi?: boolean }
  | { t: "question_end"; id: string; answer: string | null }
  | { t: "usage"; usage: Usage }
  | { t: "compacted"; before: number; after: number; auto: boolean }
  /** Opaque resume state (native history or an SDK session id) for the chat file. */
  | { t: "checkpoint"; state: unknown }
  | { t: "done"; reason: "end" | "interrupted" | "error" }
  | { t: "error"; kind: "model" | "auth" | "rate" | "offline" | "provider" | "internal"; message: string }
  | { t: "models"; provider: string; models: ModelInfo[]; error?: string }
  /** The answer to a `draft` command: text, or why there is none. */
  | { t: "draft"; id: string; text?: string; error?: string }
  /** The agent wants the browser: the UI runs it and answers with `browser_result`. */
  | { t: "browser_call"; id: string; op: BrowserOp; args: Record<string, unknown> }
  /** UI only: a screenshot card in the thread (the file is under app data shots/). */
  | { t: "shot"; id: string; file: string; caption: string; url?: string }
  /** UI only: asks to open a site. `expired`: nobody waits for the answer. */
  | { t: "site"; id: string; origin: string; decision?: "once" | "always" | "block"; expired?: boolean }
  | { t: "log"; level: "info" | "warn"; message: string }
  /** The user picked "always in this project": the UI stores it per project. */
  | { t: "remember"; tool: "edit" | "command"; command?: string }
  /** A Review-role comment on a line of the session's diff. */
  | { t: "comment"; id: string; path: string; line: number; body: string }
  /** The answer to `mcp_probe`: connected with its tools, or the error. */
  | { t: "mcp_status"; id: string; ok: boolean; error?: string; tools: { name: string; description: string }[] }
  /** Answer to `map`. */
  | { t: "map"; id: string; data?: MapData; error?: string }
  /** The answer to `map_pick`. */
  | ({ t: "map_pick"; id: string } & MapPick)
  /** The environment's first-start steps finished; they do not run again. */
  | { t: "env_ready" }
  /** The agent (or /remember) saved a memory. */
  | { t: "memory"; name: string; scope: "global" | "project"; updated: boolean }
  /** What the turn that just ended cost, in US dollars (Claude engine only). */
  | { t: "cost"; usd: number }
  /** What fills the context now, largest first (Claude engine only). */
  | { t: "context_parts"; parts: ContextPart[] };

/** once · always for this session · always in this project · deny */
export type Decision = "once" | "always" | "project" | "deny";

export type EnvType = "local" | "worktree" | "container" | "ssh";

/** Where a session runs and how it gets ready (Settings › Environments). */
export interface EnvSpec {
  id: string;
  name: string;
  type: EnvType;
  /** Setup script, run once when the session first starts. */
  setup?: string;
  /** The dev-server command, when the environment names one. */
  dev?: string;
  /** Plain variables for commands and terminals. */
  vars: Record<string, string>;
  /** Names of secret variables; their values live in the OS keychain. */
  secrets: string[];
  /** Filled in by the Rust core from the keychain; never set by the UI. */
  secretValues?: Record<string, string>;
  /** Dev container: the devcontainer.json path, relative to the session folder. */
  container?: string;
  /** SSH host (from the user's ssh config) and the folder on it. */
  ssh?: { host: string; folder: string };
  /** True until the setup steps have run once for this session. */
  firstRun: boolean;
}

/** Memory for this session; null when off (master switch, project or session). */
export interface MemoryOpts {
  /** The project's repo root: names the project memory folder. */
  project: string;
  /** Load the memory index at the start. */
  read: boolean;
  /** Let the agent save new memories. */
  write: boolean;
}

/** Approvals the user gave "always in this project". */
export interface ProjectAllow {
  edits: boolean;
  commands: string[];
}

export interface ModelInfo {
  id: string;
  name: string;
  /** Context window in tokens, when the provider says. */
  window?: number;
}

/** Which adapter a provider uses. */
export type ProviderKind = "anthropic" | "openai" | "ollama" | "muse" | "scripted";

export interface ProviderRef {
  id: string;
  /** The provider's name as the user sees it ("Meta"); the native system prompt names it. */
  name?: string;
  kind: ProviderKind;
  baseUrl?: string;
  /** Filled in by the Rust core from the keychain; never set by the UI. */
  key?: string;
  /** Send the effort setting as `reasoning_effort` (OpenAI-compatible APIs that take it, e.g. Meta's). */
  reasoning?: boolean;
}

export interface Attachment {
  /** The file's project path; for an image, its name as shown. */
  path: string;
  /** The file's text; "" for an image. */
  text: string;
  /**
   * An image, by reference: `file` is `<sid>/<n>.<ext>` under app data
   * `chats/images/`, read by the sidecar when it builds a request. Never
   * base64 here, so it stays out of the chat file and token estimates.
   */
  image?: ImageRef;
}

export interface ImageRef {
  file: string;
  mime: string;
  name: string;
  /** "shots": a browser screenshot (app data shots/); otherwise an attached image (chats/images/). */
  dir?: "shots";
}

export interface StartOptions {
  provider: ProviderRef;
  model: string;
  window: number;
  effort: Effort;
  approvals: Approvals;
  /** Absolute project folder. File tools never leave it, except in full auto with `outside`. */
  root: string;
  /** Auto-compact when the context passes this share (0.5 to 0.98). */
  compactAt: number;
  /** Resume state from an earlier `checkpoint`. */
  resume?: unknown;
  /**
   * The thread so far as plain text, when the chat moves to an engine that
   * cannot resume the earlier one's state (another provider). The engine
   * starts from it, compacting first when it would not fit.
   */
  carry?: string;
  /** Settings › Browser: the agent may use the built-in browser this session. */
  browser?: boolean;
  /** Settings › Agents: the role and its limits, enforced in the approval layer. */
  role?: RoleSpec;
  /** Settings › Skills: enabled skills (names and descriptions go in the prompt). */
  skills?: SkillRef[];
  /** Settings › MCP: enabled, trusted servers. */
  mcp?: McpServerSpec[];
  /** Settings › Hooks: enabled, trusted hooks. */
  hooks?: HookSpec[];
  env?: EnvSpec;
  memory?: MemoryOpts | null;
  /** Settings › Memory: send project map facts with messages. `project` is the repo root. */
  map?: { project: string } | null;
  allow?: ProjectAllow;
  /**
   * AGENTS.md and NOVA.md from the repo root (only after the user trusted
   * their exact text) and Settings › Agent global instructions. The UI reads
   * the files; the sidecar never reads them from disk.
   */
  instructions?: Instructions;
  /** Settings › Agent: always and never allowed commands. */
  commands?: { allow: string[]; deny: string[] };
  /** Settings › Agent: in full auto, file tools may leave `root` (the Claude engine only). */
  outside?: boolean;
  /** Spend cap per session in US dollars; 0 or absent: none. */
  spendCap?: number;
  /** What the session has spent so far, in US dollars, so a restart keeps the total. */
  spentUsd?: number;
  /** Model for subagents that do not name one: "haiku", "sonnet" or "opus"; null: the main model. */
  subagentModel?: "haiku" | "sonnet" | "opus" | null;
}

/** Data for the Map tab. Links and notes use indexes into `files`. */
export interface MapData {
  files: { path: string; lines: number; /** One line about the file, or "". */ say: string; uses: number[] }[];
  notes: MapNote[];
  /** The project has more files than the map holds. */
  cut: boolean;
}

/** A project memory. No `files`: the whole project. */
export interface MapNote {
  /** The memory's file name. */
  file: string;
  name: string;
  description: string;
  type: "user" | "feedback" | "project" | "reference";
  body: string;
  /** Paths and patterns as written. */
  files: string[];
  /** Files they match. */
  on: number[];
  /** Matched files that changed since. */
  changed: number[];
}

/** What the map would send with a message. All empty: nothing. */
export interface MapPick {
  files: string[];
  more: number;
  notes: number;
  tokens: number;
}

/** The user's changes to the map's files for a message. */
export interface MapEdit {
  /** Send nothing from the map. */
  off?: boolean;
  /** Paths left out. */
  without: string[];
  /** Paths added by the user. */
  with: string[];
}

/** A message while it is typed. */
export interface MapAsk {
  text: string;
  /** Attached files. */
  attached: string[];
  edit?: MapEdit;
  /** The repo root. */
  project: string;
  root: string;
  memory?: StartOptions["memory"];
}

/** Whether a session has the map. SSH sessions and the demo model do not. */
export const mapOn = (o: StartOptions): boolean => !!o.map && o.env?.type !== "ssh" && o.provider.kind !== "scripted";

export interface Instructions {
  files: { name: string; text: string }[];
  global: string;
}

export type AgentCommand =
  | ({ c: "start" } & StartOptions)
  /** `about`: words the map looks for when they differ from `text`. "" turns it off. */
  | { c: "send"; text: string; attachments: Attachment[]; about?: string; map?: MapEdit }
  /** A message typed while a run is going: the running agent reads it at its next safe point (after a tool step). */
  | { c: "steer"; id: string; text: string; images?: ImageRef[] }
  /** Takes back a steer message that has not reached the agent yet. */
  | { c: "unsteer"; id: string }
  | { c: "interrupt" }
  | { c: "approve"; id: string; decision: Decision }
  | { c: "answer"; id: string; answer: Answer | null }
  /** `role`: its limits apply to the running turn at once; what it adds waits for the next `start`. */
  | { c: "set"; model?: string; window?: number; effort?: Effort; approvals?: Approvals; compactAt?: number; spendCap?: number; subagentModel?: "haiku" | "sonnet" | "opus" | null; role?: RoleSpec }
  | { c: "compact" }
  | { c: "clear" }
  | { c: "close" }
  | { c: "listModels"; provider: ProviderRef }
  /** "Remember this" from the chat: saves a memory without a model turn. */
  | { c: "remember"; text: string }
  /** The UI's answer to a `browser_call`. */
  | { c: "browser_result"; id: string; ok: boolean; text: string; page?: { origin: string; text: string }; image?: ImageRef }
  /** Settings › MCP: connect to one server, list its tools, disconnect. */
  | { c: "mcp_probe"; id: string; server: McpServerSpec; root: string }
  /** Asks for the map of a folder. `project` is the repo root. */
  | { c: "map"; id: string; project: string; root: string }
  /** Asks what the map would send. Sends nothing. */
  | ({ c: "map_pick"; id: string } & MapAsk)
  | { c: "mcp_reconnect"; server: string }
  /** The plan's limit windows (see limits.ts); the usage_limits tool and the turn note read them. */
  | { c: "limits"; windows: { name: string; usedPct: number; resetsAt?: string }[] }
  /** A commit message, pull request or walkthrough: one model call, outside the thread. */
  | { c: "draft"; id: string; provider: ProviderRef; model: string; kind: "commit" | "pr" | "walkthrough" | "title"; input: { diff: string; commits?: string[]; thread?: string; branch?: string; base?: string } };

/** What a role may use. Plan and Review cannot edit or run commands. */
export interface RoleTools {
  read: boolean;
  edit: boolean;
  shell: boolean;
  browser: boolean;
  /** MCP servers by id: every enabled one, or only these. */
  mcp: "all" | string[];
}

export interface RoleSpec {
  id: string;
  name: string;
  /** Added to the system prompt. */
  prompt: string;
  tools: RoleTools;
  /** May start subagents (the SDK path's Agent tool; the native loop has none). */
  subagents: boolean;
  /** Gets the comment_on_diff tool (the Review role). */
  comments: boolean;
}

export interface SkillRef {
  name: string;
  description: string;
  /** The skill's folder; SKILL.md is read from it when the agent loads the skill. */
  dir: string;
  scope: "global" | "project";
}

export interface McpToolCfg {
  on: boolean;
  approval: "ask" | "auto";
}

export interface McpServerSpec {
  id: string;
  name: string;
  type: "stdio" | "http";
  command?: string;
  args?: string[];
  url?: string;
  /** Plain environment variables (stdio) or headers (http). */
  env: Record<string, string>;
  /** Names of secret variables or headers; values live in the OS keychain. */
  secrets: string[];
  /** Filled in by the Rust core from the keychain; never set by the UI. */
  secretValues?: Record<string, string>;
  /** Per-tool switches and approvals; tools not listed are on and ask. */
  tools: Record<string, McpToolCfg>;
}

export type HookEvent = "session_start" | "before_tool" | "after_tool" | "prompt_submit" | "stop";
export const HOOK_EVENTS: readonly HookEvent[] = ["session_start", "before_tool", "after_tool", "prompt_submit", "stop"];

export interface HookSpec {
  id: string;
  event: HookEvent;
  /** Tool events: a tool-name pattern (* matches any run of characters; empty matches all). */
  matcher: string;
  command: string;
  /** Seconds. */
  timeout: number;
  source: "global" | "project";
}

/** A line on the wire: every event and command names its chat session. */
export type Envelope<T> = T & { sid: string };

export type BrowserOp =
  | "dev_server_start"
  | "browser_navigate"
  | "browser_snapshot"
  | "browser_click"
  | "browser_type"
  | "browser_press"
  | "browser_resize"
  | "browser_scroll"
  | "browser_wait_for"
  | "browser_screenshot"
  | "browser_console";

export const isWaiting = (k: StatusKind) => k === "ask" || k === "approve" || k === "pick" || k === "hold";
