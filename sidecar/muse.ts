// Muse adapter: MSP (newline-delimited JSON-RPC 2.0) over the stdio of
// `muse serve`, which NovaCode spawns (there is no port to attach to). Muse runs
// its own tools, mapped here onto NovaCode's events. Open questions: docs/dev/agent.md.

import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import { CONTINUE_OVERFLOW, Interrupted, Waiters, carryIntro, fitCarry, isContextError, newId, withAttachments, type Emit, type Engine } from "./engine.ts";
import { commandEnv } from "./env.ts";
import { Policy, type ToolClass } from "./policy.ts";
import { DESKTOP_PROMPT, SHOW_PROMPT, instructionsPrompt } from "./instructions.ts";
import { rolePrompt } from "./power.ts";
import { narrows, readTold, roleNote, setupNote, toldOf, type Setup, type Told } from "./told.ts";
import { answerText, asAnswer, type Answer, type Approvals, type Attachment, type Decision, type Effort, type ImageRef, type ModelInfo, type RoleSpec, type StartOptions, type StepKind } from "./protocol.ts";
import { killTree } from "./tools.ts";
import { knownWindow, takesMax } from "./modelinfo.ts";
import { imagesOf, museContent } from "./images.ts";
import { takesImages } from "./vision.ts";

/** UUID v7 (MSP requires v7 command ids). */
export function uuidv7(now = Date.now()): string {
  const b = randomBytes(16);
  b.writeUIntBE(now, 0, 6);
  b[6] = (b[6] & 0x0f) | 0x70;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = b.toString("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** The newest installed Muse engine binary, or null. */
export function findMuse(env = process.env): string | null {
  const local = env.LOCALAPPDATA ? path.join(env.LOCALAPPDATA, "Programs", "muse") : null;
  if (local && existsSync(local)) {
    const bins = readdirSync(local)
      .filter((f) => /^muse-bin-.*\.exe$/i.test(f))
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    if (bins.length) return path.join(local, bins[bins.length - 1]);
  }
  for (const dir of (env.PATH ?? env.Path ?? "").split(path.delimiter)) {
    for (const n of process.platform === "win32" ? ["muse.exe"] : ["muse"]) {
      const p = path.join(dir, n);
      if (dir && existsSync(p)) return p;
    }
  }
  return null;
}

type Handler = (method: string, params: Record<string, unknown>, id?: number | string) => void;

/** A JSON-RPC 2.0 client over a child's stdio. */
export class MspClient {
  private child: ChildProcess;
  private seq = 0;
  private pending = new Map<number, { res: (v: unknown) => void; rej: (e: Error) => void }>();
  private buf = "";
  // Decodes across chunk boundaries: a multi-byte character split between chunks is kept whole.
  private out = new StringDecoder("utf8");
  private err = new StringDecoder("utf8");
  onMessage: Handler = () => {};
  onExit: (code: number | null) => void = () => {};
  stderr = "";
  private gone: string | null = null;

  constructor(exe: string, args: string[], cwd: string) {
    this.child = spawn(exe, args, { cwd, stdio: ["pipe", "pipe", "pipe"], windowsHide: true, env: { ...commandEnv(), GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" } });
    this.child.stdout!.on("data", (d: Buffer) => this.feed(this.out.write(d)));
    // The last of what Muse printed on stderr: the reason when it exits on its own.
    this.child.stderr!.on("data", (d: Buffer) => void (this.stderr = (this.stderr + this.err.write(d)).slice(-4000)));
    this.child.on("exit", (c) => {
      this.gone = exitText(c, this.stderr);
      for (const p of this.pending.values()) p.rej(new Error(this.gone));
      this.pending.clear();
      this.onExit(c);
    });
    this.child.on("error", (e) => {
      for (const p of this.pending.values()) p.rej(e);
      this.pending.clear();
    });
  }

  private feed(s: string) {
    this.buf += s;
    let i;
    while ((i = this.buf.indexOf("\n")) >= 0) {
      const line = this.buf.slice(0, i).trim();
      this.buf = this.buf.slice(i + 1);
      if (!line) continue;
      let m: { id?: number | string; method?: string; params?: Record<string, unknown>; result?: unknown; error?: { code: number; message: string } };
      try {
        m = JSON.parse(line);
      } catch {
        continue;
      }
      if (m.method) this.onMessage(m.method, m.params ?? {}, m.id);
      else if (typeof m.id === "number" && this.pending.has(m.id)) {
        const p = this.pending.get(m.id)!;
        this.pending.delete(m.id);
        if (m.error) p.rej(Object.assign(new Error(m.error.message), { code: m.error.code }));
        else p.res(m.result);
      }
    }
  }

  private write(o: unknown) {
    this.child.stdin!.write(JSON.stringify(o) + "\n");
  }

  request<T = unknown>(method: string, params: Record<string, unknown>, timeoutMs = 60_000): Promise<T> {
    // Muse has exited: nothing will answer, so fail now with why instead of after the timeout.
    if (this.gone) return Promise.reject(new Error(this.gone));
    const id = ++this.seq;
    return new Promise<T>((res, rej) => {
      const t = setTimeout(() => {
        this.pending.delete(id);
        rej(new Error(`Muse did not answer ${method}`));
      }, timeoutMs);
      this.pending.set(id, { res: (v) => (clearTimeout(t), res(v as T)), rej: (e) => (clearTimeout(t), rej(e)) });
      this.write({ jsonrpc: "2.0", id, method, params });
    });
  }
  notify(method: string, params: Record<string, unknown> = {}) {
    this.write({ jsonrpc: "2.0", method, params });
  }
  reply(id: number | string, result: unknown) {
    this.write({ jsonrpc: "2.0", id, result });
  }

  async initialize() {
    await this.request("initialize", { clientInfo: { name: "novacode", title: "NovaCode", version: "0.1.0" }, capabilities: { userInputDialogs: true } }, 20_000);
    this.notify("initialized");
  }

  kill() {
    if (this.child.pid) killTree(this.child.pid);
  }
}

type MuseModelList = { models?: { modelId: string; displayLabel?: string; contextLimit?: number }[] };

/** model/list as NovaCode's model entries; Muse reports each window as contextLimit. */
export const museModels = (r: MuseModelList): ModelInfo[] => (r.models ?? []).map((m) => ({ id: m.modelId, name: m.displayLabel ?? m.modelId, window: m.contextLimit ?? knownWindow(m.modelId) }));

export async function listMuseModels(): Promise<ModelInfo[]> {
  const exe = findMuse();
  if (!exe) throw new Error("Muse is not installed on this computer.");
  const c = new MspClient(exe, ["serve", "--no-session-log", "--disable-request-user-input"], process.cwd());
  try {
    await c.initialize();
    return museModels(await c.request<MuseModelList>("model/list", {}, 20_000));
  } finally {
    c.kill();
  }
}

const TOOL_KIND = (tool: string): { kind: StepKind; status: "read" | "search" | "edit" | "write" | "run" } => {
  const t = tool.toLowerCase();
  if (/read|view|open|cat/.test(t)) return { kind: "read", status: "read" };
  if (/grep|search|find|glob|list/.test(t)) return { kind: "grep", status: "search" };
  if (/write|create/.test(t)) return { kind: "write", status: "write" };
  if (/edit|patch|apply|replace/.test(t)) return { kind: "edit", status: "edit" };
  return { kind: "run", status: "run" };
};

const APPROVAL_MODE: Record<Approvals, string> = { ask: "promptUnmatched", "auto edits": "promptUnmatched", "full auto": "allowAll" };

export class MuseEngine implements Engine {
  private o: StartOptions;
  private emit: Emit;
  private c: MspClient | null = null;
  private sessionId: string | null;
  private turnId: string | null = null;
  private ackedTurnId: string | null = null;
  private starting = false;
  private reopen = false;
  private stopTimer: ReturnType<typeof setTimeout> | undefined;
  private turnDone: (() => void) | null = null;
  private ctl: AbortController | null = null;
  private approvals = new Waiters<Decision>();
  private answers = new Waiters<Answer | null>();
  private policy: Policy;
  private texts = new Map<string, string>();
  /** Approval and question cards waiting for an answer, by id. */
  private open = new Set<string>();

  constructor(o: StartOptions, emit: Emit) {
    this.o = o;
    this.emit = emit;
    this.policy = new Policy(o.approvals, undefined, o.role, o.commands);
    const r = o.resume as { muse?: string; told?: unknown } | undefined;
    this.sessionId = r?.muse ?? null;
    this.setup = { role: o.role, instructions: instructionsPrompt(o.instructions), browser: "", memory: "" };
    this.told = readTold(r?.told);
    if (!this.sessionId) this.primeNewSession();
    else this.instructions = setupNote(this.setup, this.told) || null;
  }

  /** The role and instructions of this start, and what the Muse session was told of them (told.ts). */
  private setup: Setup;
  private told: Told | null = null;

  private instructions: string | null = null;

  /** Muse takes no system prompt: a new Muse session gets the instructions with its first message, and the carried thread. */
  private primeNewSession() {
    this.instructions = [SHOW_PROMPT, DESKTOP_PROMPT, rolePrompt(this.o.role), this.setup.instructions].filter(Boolean).join("\n\n");
    if (this.o.carry) this.carry = this.o.carry;
  }

  /**
   * Muse's approval mode. Full auto lets Muse run everything without asking, so with a
   * never-allowed list it asks NovaCode, which allows the rest. A role that may not edit or run
   * commands always asks: Muse runs its own tools, and the answer is where NovaCode refuses.
   */
  museMode(mode: Approvals): string {
    if (this.policy.limit("edit") || this.policy.limit("command")) return APPROVAL_MODE.ask;
    return mode === "full auto" && this.o.commands?.deny.length ? APPROVAL_MODE.ask : APPROVAL_MODE[mode];
  }

  private async ensure() {
    if (this.c) return this.c;
    const exe = findMuse();
    if (!exe) throw new Error("Muse is not installed on this computer.");
    const c = new MspClient(exe, ["serve", "--preset", "native-basic"], this.o.root);
    c.onMessage = (m, p, id) => this.onMessage(m, p, id);
    // A process already replaced (closed, then a new one started) ends nothing when it exits late.
    c.onExit = (code) => {
      if (!this.c || this.c === c) this.exited(exitText(code, c.stderr));
    };
    let r: { session?: { sessionId: string } } | undefined;
    try {
      await c.initialize();
      // Not waited for: until Muse lists the efforts, museEffort goes by the documented ids.
      void this.loadEfforts(c);
      const base = { permissionProfile: ":ask-me", config: { mcpServers: {} }, modelId: this.o.model };
      if (this.sessionId) {
        r = await c.request<typeof r>("session/resume", { commandId: uuidv7(), sessionId: this.sessionId, excludeItems: true, ...base }).catch((e) => {
          // A new session starts instead: said, so the lost history is not a silent surprise.
          this.emit({ t: "log", level: "warn", message: `Muse could not resume the session (${(e as Error).message}); starting a new one.` });
          this.primeNewSession();
          return undefined;
        });
      }
      if (!r?.session) r = await c.request<typeof r>("session/start", { commandId: uuidv7(), workspaceRoot: this.o.root, approvalMode: this.museMode(this.policy.mode), ...base });
      if (!r?.session?.sessionId) throw new Error("Muse did not start a session.");
    } catch (e) {
      // A Muse that did not start is not kept running: the next send starts a new one.
      c.kill();
      throw e;
    }
    this.sessionId = r.session.sessionId;
    this.emit({ t: "checkpoint", state: { muse: this.sessionId, told: this.told } });
    this.c = c;
    return c;
  }

  private onMessage(method: string, p: Record<string, unknown>, id?: number | string) {
    const item = (p.item ?? {}) as { itemId?: string; kind?: string; text?: string; tool?: string; args?: unknown; visibleOutput?: string; statusLine?: string; failureReason?: string };
    if (method === "item/started" || method === "item/updated" || method === "item/completed") {
      const iid = item.itemId ?? "";
      const done = method === "item/completed";
      if (item.kind === "toolCall" || item.kind === "userShell") {
        const tk = TOOL_KIND(item.tool ?? "");
        const target = item.statusLine ?? (typeof item.args === "object" ? JSON.stringify(item.args).slice(0, 120) : String(item.args ?? item.tool ?? ""));
        if (method === "item/started") {
          this.emit({ t: "status", kind: tk.status, target });
          this.emit({ t: "step", id: iid, kind: tk.kind, target });
        }
        if (done)
          this.emit({
            t: "step_end",
            id: iid,
            ok: !item.failureReason,
            meta: item.failureReason ? "failed" : "done",
            detail: tk.kind === "run" ? { kind: "run", command: target, output: item.visibleOutput ?? "", code: item.failureReason ? 1 : 0 } : { kind: "text", text: item.visibleOutput ?? item.failureReason ?? "" },
          });
      } else if (item.kind === "subagent") {
        if (method === "item/started") {
          this.emit({ t: "status", kind: "agent", target: item.statusLine ?? "subagent" });
          this.emit({ t: "step", id: iid, kind: "agent", target: item.statusLine ?? "subagent" });
        }
        if (done) this.emit({ t: "step_end", id: iid, ok: !item.failureReason, meta: "done", detail: { kind: "text", text: item.text ?? "" } });
      } else if (item.kind === "agentMessage" && done) {
        this.emit({ t: "text_end", id: iid, narration: false });
      } else if (item.kind === "reasoning" && done) {
        this.emit({ t: "thinking", id: iid, ms: 0, summary: item.text ?? "" });
      } else if (item.kind === "compaction") {
        const c = item as { outcome?: string; tokensBefore?: number; tokensAfter?: number; trigger?: string; reason?: string };
        if (method === "item/started") {
          // Muse's own auto-compact counts too: no second one is asked for while it runs.
          this.compacting = true;
          this.emit({ t: "status", kind: "think", target: "compacting the conversation" });
        }
        if (done) {
          if (c.outcome === "compacted") {
            const before = c.tokensBefore ?? this.context;
            this.context = c.tokensAfter ?? this.context;
            this.emit({ t: "compacted", before, after: this.context, auto: c.trigger === "auto" || this.autoAsked });
          } else if (c.outcome === "failed") this.emit({ t: "error", kind: "provider", message: `Muse could not compact the conversation${c.reason ? ` (${c.reason})` : ""}. The run goes on, but it may hit the context limit.` });
          this.compactionDone();
        }
      }
      return;
    }
    if (method === "session/contextUsage") {
      this.context = Number(p.usedTokens) || 0;
      if (typeof p.windowTokens === "number" && p.windowTokens > 0) this.o.window = p.windowTokens;
      this.emit({ t: "usage", usage: { context: this.context, window: this.o.window, output: 0 } });
      // Past compactAt during a turn: Muse compacts between the turn's steps (asked once per turn).
      if (this.turnDone && !this.compacting && !this.askedThisTurn && this.o.window && this.context / this.o.window >= this.o.compactAt) {
        this.askedThisTurn = true;
        void this.requestCompact(true);
      }
      return;
    }
    if (method === "item/delta") {
      const iid = String(p.itemId ?? "");
      const delta = String(p.delta ?? "");
      if (!p.field || p.field === "text") {
        if (!this.texts.has(iid)) this.emit({ t: "status", kind: "reply" });
        this.texts.set(iid, (this.texts.get(iid) ?? "") + delta);
        this.emit({ t: "text", id: iid, delta });
      }
      return;
    }
    if (method === "turn/completed") {
      // A completion of another turn (one whose start timed out, say) ends nothing here.
      if (p.turnId !== undefined && this.ackedTurnId && p.turnId !== this.ackedTurnId) return;
      if (p.error) {
        const err = p.error as { kind?: string; message?: string };
        this.turnError = String(err.message ?? p.error);
        this.overflow = err.kind === "contextOverflow" || isContextError(this.turnError);
      }
      this.turnDone?.();
      return;
    }
    if (method === "approval/request" && id !== undefined) {
      this.c?.reply(id, {});
      void this.decide(p);
      return;
    }
    if (method === "userInput/request" && id !== undefined) {
      this.c?.reply(id, {});
      void this.userInput(p);
    }
  }

  /** Muse asks; NovaCode's policy and approval card decide. */
  private async decide(p: Record<string, unknown>) {
    const choices = (Array.isArray(p.choices) ? p.choices : []) as { choiceId?: string; id?: string; label?: string }[];
    const idOf = (c: { choiceId?: string; id?: string }) => c.choiceId ?? c.id ?? "";
    const allow = choices.find((c) => /allow|approve|yes|once/i.test(idOf(c) + " " + (c.label ?? ""))) ?? choices[0];
    const deny = choices.find((c) => /deny|reject|no|decline/i.test(idOf(c) + " " + (c.label ?? ""))) ?? choices[choices.length - 1];
    const title = String(p.title ?? p.summary ?? p.description ?? "NovaCode wants to run a step");
    // The command, when Muse sends one; else the title stands in for it.
    const args = (p.args && typeof p.args === "object" ? p.args : {}) as Record<string, unknown>;
    const command = typeof p.command === "string" ? p.command : typeof args.command === "string" ? args.command : "";
    let d: Decision = "once";
    // Never-allowed commands: denied whatever the mode; checked on the title too, to err wide.
    const no = (command && this.policy.blocked(command)) || this.policy.blocked(title);
    // Muse does not always name the tool it asks for; then a role without either right refuses.
    const kind = typeof p.tool === "string" ? TOOL_KIND(p.tool).kind : null;
    const may: ToolClass[] = command ? ["command"] : kind === "edit" || kind === "write" ? ["edit"] : kind === "read" || kind === "grep" ? ["read"] : ["edit", "command"];
    const cls = may.find((c) => this.policy.limit(c));
    const refusing = cls && this.policy.refusing(cls);
    if (cls && refusing) {
      const id = newId("st");
      this.emit({ t: "step", id, kind: cls === "edit" ? "edit" : "run", target: command || title });
      this.emit({ t: "step_end", id, ok: false, meta: `not allowed in ${refusing.name}`, detail: { kind: "text", text: this.policy.limit(cls) ?? "" } });
      d = "deny";
    } else if (no) {
      const id = newId("st");
      this.emit({ t: "step", id, kind: "run", target: command || title });
      this.emit({ t: "step_end", id, ok: false, meta: "never allowed", detail: { kind: "text", text: no } });
      d = "deny";
    } else if (this.policy.needsApproval("command", command || title)) {
      const id = newId("ap");
      this.emit({ t: "status", kind: "approve", target: title });
      this.emit({ t: "approval", id, tool: "command", title });
      this.open.add(id);
      d = await this.approvals.wait(id, this.ctl?.signal ?? new AbortController().signal).catch(() => "deny" as Decision);
      this.open.delete(id);
      this.emit({ t: "approval_end", id, decision: d });
      this.policy.remember(d, "command", command || title);
    }
    await this.c
      ?.request("approval/decide", { sessionId: this.sessionId, approvalId: p.approvalId, requirementId: p.requirementId, choiceId: idOf((d === "deny" ? deny : allow) ?? {}) })
      .catch((e) => this.emit({ t: "log", level: "warn", message: `Muse approval: ${e}` }));
  }

  private async userInput(p: Record<string, unknown>) {
    const id = newId("q");
    const question = String(p.prompt ?? p.question ?? p.title ?? "Muse has a question");
    const options = (Array.isArray(p.options) ? p.options : []).map((o: unknown) => ({ label: typeof o === "string" ? o : String((o as { label?: string }).label ?? "") }));
    this.emit({ t: "status", kind: "ask", target: question });
    this.emit({ t: "question", id, question, options });
    this.open.add(id);
    const a = await this.answers.wait(id, this.ctl?.signal ?? new AbortController().signal).catch(() => null);
    this.open.delete(id);
    const text = a === null ? null : answerText(a);
    this.emit({ t: "question_end", id, answer: text });
    if (text === null) await this.c?.request("userInput/cancel", { sessionId: this.sessionId, requestId: p.requestId }).catch(() => {});
    else await this.c?.request("userInput/answer", { sessionId: this.sessionId, requestId: p.requestId, answer: text }).catch(() => {});
  }

  /** The other engine's thread, sent with the first message (then dropped). */
  private carry: string | null = null;

  /** Prefixes the carried-over thread to the first message, trimmed to fit. */
  private withCarry(text: string): string {
    text = this.withInstructions(text);
    if (!this.carry) return text;
    const budget = Math.floor((this.o.window || 200_000) * this.o.compactAt * 0.5);
    const out = `${carryIntro(fitCarry(this.carry, budget))}\n\n---\n\n${text}`;
    this.carry = null;
    return out;
  }

  /** The instructions before a new Muse session's first message (then dropped). */
  withInstructions(text: string): string {
    if (!this.instructions) return text;
    const out = `Follow these instructions for the whole session.\n\n${this.instructions}\n\n---\n\n${text}`;
    this.instructions = null;
    this.told = toldOf(this.setup);
    if (this.sessionId) this.emit({ t: "checkpoint", state: { muse: this.sessionId, told: this.told } });
    return out;
  }

  /** Tokens in Muse's context, from its session/contextUsage. */
  private context = 0;
  /** A compaction is running (one NovaCode asked for, or Muse's own) and its item has not completed yet. */
  private compacting = false;
  /** Called when the running compaction's item completes (or Muse exits). */
  private onCompacted: (() => void)[] = [];
  private compactionDone() {
    this.compacting = false;
    for (const f of [...this.onCompacted]) f();
  }
  /** The session/compact NovaCode is waiting on; a second ask joins it. */
  private asking: Promise<void> | null = null;
  /** The provider error the last turn ended with, and whether it was a context overflow. */
  private turnError: string | null = null;
  private overflow = false;
  /** NovaCode asked for the running compaction itself (past compactAt or after an overflow). */
  private autoAsked = false;
  /** The mid-run compaction was asked for in this turn already: a failed one is not asked for again. */
  private askedThisTurn = false;

  /** The Muse process exited: the turn ends, and a compaction it was running died with it. */
  private exited(why: string) {
    this.c = null;
    // Exited during a turn the user did not stop: the turn fails and says why.
    if (this.turnDone && !this.ctl?.signal.aborted) this.turnError = why;
    for (const id of this.open) {
      this.approvals.resolve(id, "deny");
      this.answers.resolve(id, null);
    }
    this.turnDone?.();
    this.compactionDone();
  }

  /** Resolves when the running compaction's item completes, on Stop, or after 5 minutes. */
  private untilCompacted(): Promise<void> {
    const signal = this.ctl?.signal;
    return new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", stopped);
        this.onCompacted = this.onCompacted.filter((f) => f !== done);
        resolve();
      };
      // Given up on (it never came, or Stop was pressed): it must not block compacting for the rest of the session.
      const stopped = () => ((this.compacting = false), done());
      const timer = setTimeout(stopped, 300_000);
      signal?.addEventListener("abort", stopped, { once: true });
      this.onCompacted.push(done);
    });
  }

  /** Asks Muse to compact and waits for it; joins a compaction already running (NovaCode's or Muse's own). */
  private requestCompact(auto: boolean): Promise<void> {
    if (this.asking) return this.asking;
    if (this.compacting) return this.untilCompacted();
    const c = this.c;
    if (!c || !this.sessionId) return Promise.resolve();
    this.compacting = true;
    this.autoAsked = auto;
    const wait = this.untilCompacted();
    this.asking = c
      .request<{ status?: string }>("session/compact", { commandId: uuidv7(), sessionId: this.sessionId }, 20_000)
      .then((r) => {
        if (r?.status !== "noop") return wait;
        this.compactionDone();
      })
      .catch((e) => {
        this.compactionDone();
        this.emit({ t: "log", level: "warn", message: `Muse compact: ${(e as Error).message}` });
      })
      .finally(() => {
        this.asking = null;
        this.autoAsked = false;
      });
    return this.asking;
  }

  /** One Muse turn; resolves when it completes. */
  private async turn(c: MspClient, input: unknown[]) {
    const finished = new Promise<void>((r) => (this.turnDone = r));
    const commandId = uuidv7();
    this.turnId = null;
    this.ackedTurnId = null;
    this.turnError = null;
    this.overflow = false;
    this.starting = true;
    let ack: { turnId?: string } | undefined;
    try {
      ack = await c.request<{ turnId?: string }>("turn/start", { commandId, sessionId: this.sessionId, input, ifBusy: "queue", reasoningEffort: museEffort(this.o.effort, this.efforts, this.o.model) });
    } catch (e) {
      // The turn may be running in Muse without an answer: the next send starts Muse again.
      this.reopen = true;
      throw e;
    } finally {
      this.starting = false;
      clearTimeout(this.stopTimer);
      this.stopTimer = undefined;
    }
    this.ackedTurnId = ack?.turnId ?? null;
    this.turnId = ack?.turnId ?? commandId;
    // Stop pressed while the turn was being started: it is stopped now that it has an id.
    if (this.ctl?.signal.aborted) this.interrupt();
    await finished;
  }

  async send(text: string, atts: Attachment[]) {
    this.ctl = new AbortController();
    this.askedThisTurn = false;
    let reason: "end" | "interrupted" | "error" = "end";
    try {
      if (this.reopen && this.c) {
        const old = this.c;
        this.c = null;
        old.kill();
      }
      this.reopen = false;
      const c = await this.ensure();
      // Stopped while Muse was starting: nothing is sent.
      if (this.ctl.signal.aborted) throw new Interrupted();
      this.emit({ t: "status", kind: "think" });
      await this.turn(c, museContent(this.withCarry(withAttachments(text, atts)), imagesOf(atts), takesImages("muse", this.o.model)));
      // The prompt no longer fit: compact, then let the turn go on once more.
      if (this.overflow && !this.ctl.signal.aborted) {
        await this.requestCompact(true);
        if (!this.ctl.signal.aborted && this.c === c) await this.turn(c, [{ type: "text", text: CONTINUE_OVERFLOW }]);
      }
      if (this.ctl.signal.aborted) reason = "interrupted";
      else if (this.turnError) {
        reason = "error";
        this.emit({ t: "error", kind: "provider", message: this.turnError });
      }
    } catch (e) {
      if (this.ctl.signal.aborted) reason = "interrupted";
      else {
        reason = "error";
        this.emit({ t: "error", kind: "provider", message: (e as Error).message });
      }
    }
    this.turnDone = null;
    this.turnId = null;
    this.ackedTurnId = null;
    this.emit({ t: "done", reason });
  }

  interrupt() {
    this.ctl?.abort();
    const c = this.c;
    if (!c) return;
    // turn/start not answered yet: the turn is interrupted once it is, and Muse is stopped if it never is.
    if (this.starting) {
      this.stopTimer ??= setTimeout(() => c.kill(), 5000);
      return;
    }
    if (!this.turnId) return;
    void c.request("turn/interrupt", { commandId: uuidv7(), sessionId: this.sessionId, turnId: this.turnId }, 5000).catch(() => {
      c.kill();
    });
  }
  /** Tells the running turn about a role the user switched to; a turn that no longer takes it has ended. */
  private steerNote(text: string) {
    if (!this.c || !this.turnDone || !this.turnId) return;
    void this.c.request("turn/steer", { commandId: uuidv7(), sessionId: this.sessionId, expectedTurnId: this.turnId, input: museContent(text, [], false) }, 20_000).catch(() => {});
  }
  /** A message for the running turn: Muse's turn/steer, read at its next step. Refused (unsteered) when Muse does not take it. */
  steer(id: string, text: string, images: ImageRef[] = []): boolean {
    const c = this.c;
    const turnId = this.turnId;
    const t = text.trim();
    if (!c || !this.turnDone || !turnId || (!t && !images.length) || this.ctl?.signal.aborted) return false;
    const input = museContent(t, images, takesImages("muse", this.o.model));
    void c
      .request<{ status?: string }>("turn/steer", { commandId: uuidv7(), sessionId: this.sessionId, expectedTurnId: turnId, input }, 20_000)
      .then(
        (r) => this.emit(r?.status === "rejected" || r?.status === "superseded" ? { t: "unsteered", id } : { t: "steered", id, text: t }),
        () => this.emit({ t: "unsteered", id }),
      );
    return true;
  }
  approve(id: string, d: Decision) {
    this.approvals.resolve(id, d);
  }
  answer(id: string, a: Answer | string | null) {
    this.answers.resolve(id, asAnswer(a));
  }
  set(o: { model?: string; effort?: Effort; approvals?: Approvals; compactAt?: number; role?: RoleSpec }) {
    if (o.role) {
      this.policy.switchRole(o.role);
      if (narrows(this.o.role, o.role)) this.steerNote(roleNote(o.role));
    }
    if (o.effort) this.o.effort = o.effort;
    if (o.compactAt) this.o.compactAt = o.compactAt;
    if (o.approvals) this.policy.mode = o.approvals;
    if (o.approvals || o.role) void this.c?.request("session/setApprovalMode", { sessionId: this.sessionId, mode: this.museMode(this.policy.mode) }).catch(() => {});
    if (o.model) {
      this.o.model = o.model;
      // Not switched in place: the next send starts Muse again, resuming the session on this model.
      void this.c?.request("session/setModel", { sessionId: this.sessionId, model: { modelId: o.model } }).catch(() => (this.reopen = true));
      this.efforts = null;
      if (this.c) void this.loadEfforts(this.c);
    }
  }

  /** The efforts Muse lists for the session's model (model/list `variants`); null when it says nothing. */
  private efforts: string[] | null = null;
  private async loadEfforts(c: MspClient) {
    const r = await c.request<{ models?: { modelId: string; variants?: unknown }[] }>("model/list", {}, 20_000).catch(() => null);
    const v = r?.models?.find((m) => m.modelId === this.o.model)?.variants;
    this.efforts = Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : null;
  }
  async compact() {
    if (!this.sessionId) return;
    this.ctl = new AbortController();
    await this.ensure();
    await this.requestCompact(false);
  }
  clear() {
    this.close();
    this.sessionId = null;
    this.emit({ t: "checkpoint", state: { muse: null } });
  }
  close() {
    this.interrupt();
    this.c?.kill();
    this.c = null;
  }
}

const EFFORTS = ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"];

/** The effort to send: the one asked for when the model lists it, else the highest it lists below it.
 * Before Muse has listed them, "max" goes only to the models documented to take it. */
export function museEffort(want: string, listed: string[] | null, model = ""): string {
  if (!listed?.length) return want === "max" && !takesMax(model) ? "xhigh" : want;
  if (listed.includes(want)) return want;
  return EFFORTS.slice(0, EFFORTS.indexOf(want) + 1).reverse().find((v) => listed.includes(v)) ?? listed[0];
}

/** Why Muse exited: its exit code and the last lines it printed on stderr. */
function exitText(code: number | null, stderr: string): string {
  const tail = stderr.trim().split("\n").slice(-3).join(" ").slice(-300);
  return `The Muse engine stopped unexpectedly${code !== null ? ` (exit code ${code})` : ""}${tail ? `: ${tail}` : "."}`;
}
