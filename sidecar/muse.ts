// Muse adapter: MSP (newline-delimited JSON-RPC 2.0) over the stdio of
// `muse serve`, which NovaCode spawns (there is no port to attach to). Muse runs
// its own tools, mapped here onto NovaCode's events. Open questions: docs/dev/agent.md.

import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import { CONTINUE_OVERFLOW, Interrupted, Waiters, carryIntro, fitCarry, isContextError, newId, withAttachments, type Emit, type Engine } from "./engine.ts";
import { notesRow, type Guide } from "./guide.ts";
import { commandEnv } from "./env.ts";
import { memoryFor, memoryPrompt } from "./memory.ts";
import { callOf, diffOf, endOf, inRoot, type MuseCall, type MuseItem } from "./musecalls.ts";
import { novaServer } from "./novatools.ts";
import { Policy, type ToolClass } from "./policy.ts";
import { DESKTOP_PROMPT, SHOW_PROMPT, instructionsPrompt } from "./instructions.ts";
import { rolePrompt } from "./power.ts";
import { narrows, readTold, roleNote, setupNote, toldOf, type Setup, type Told } from "./told.ts";
import { answerText, asAnswer, type Answer, type Approvals, type Attachment, type Decision, type Effort, type ImageRef, type ModelInfo, type RoleSpec, type StartOptions } from "./protocol.ts";
import { killTree, leaves } from "./tools.ts";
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
    // Muse may end while something is written to it: "exit" below says so.
    this.child.stdin!.on("error", () => {});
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

  /** What Muse granted of `requestedCapabilities`. */
  granted: string[] = [];

  async initialize() {
    const r = await this.request<{ grantedCapabilities?: string[] } | undefined>("initialize", { clientInfo: { name: "novacode", title: "NovaCode", version: "0.1.0" }, capabilities: { userInputDialogs: true, requestedCapabilities: ["sessionMcp"] } }, 20_000);
    this.granted = r?.grantedCapabilities ?? [];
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

/** One of the answers Muse offers for an approval. */
interface Choice {
  choiceId: string;
  decision: string;
  scope?: string;
  acceptsFeedback?: boolean;
}

/** `approval/request`: what Muse wants to do and may not without an answer. */
interface Ask {
  approvalId?: string;
  availableChoices?: Choice[];
  /** Names the part that is asked about; goes back with the answer. */
  currentRequirementId?: unknown;
  protectedWrite?: boolean;
  rawArgs?: string;
  toolName?: string;
  subject?: { kind: string; command?: string; path?: string; access?: string; host?: string; port?: number; target?: string };
}

interface MuseQuestion {
  id: string;
  question: string;
  options?: { label: string; description?: string; preview?: { content: string } }[];
  selection?: { mode?: string };
}

/** A card's end without an answer: Muse settled the request by itself. */
const GONE = Symbol("gone");

/** NovaCode's own tools, which change nothing outside its data. */
const OWN_TOOL = /^mcp__nova__(project_map|memory_save)$/;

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

  private guide: Guide | undefined;

  constructor(o: StartOptions, emit: Emit, guide?: Guide) {
    this.o = o;
    this.emit = emit;
    this.guide = guide;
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
    this.instructions = [this.setup.memory, SHOW_PROMPT, DESKTOP_PROMPT, rolePrompt(this.o.role), this.setup.instructions].filter(Boolean).join("\n\n");
    if (this.o.carry) this.carry = this.o.carry;
  }

  private remembered = false;
  /** Reads the memories once, before the first message of this engine. */
  private async remember(canSave: boolean) {
    if (this.remembered) return;
    this.remembered = true;
    const mem = memoryFor(this.o);
    if (!mem) return;
    const index = mem.read ? await mem.store.index(undefined, { files: !this.guide }).catch(() => "") : "";
    this.setup.memory = memoryPrompt(index, mem.write && canSave);
    if (!this.sessionId) this.primeNewSession();
    else this.instructions = setupNote(this.setup, this.told) || null;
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
      const own = c.granted.includes("sessionMcp") ? novaServer(this.o) : null;
      await this.remember(!!own);
      const base = { permissionProfile: ":ask-me", config: { mcpServers: own ? { nova: own } : {} }, modelId: this.o.model };
      if (this.sessionId) {
        r = await c.request<typeof r>("session/resume", { commandId: uuidv7(), sessionId: this.sessionId, excludeItems: true, ...base }).catch((e) => {
          // A new session starts instead: said, so the lost history is not a silent surprise.
          this.emit({ t: "log", level: "warn", message: `Muse could not resume the session (${(e as Error).message}); starting a new one.` });
          this.primeNewSession();
          return undefined;
        });
        // A resumed session keeps the mode it had, which may let Muse run everything.
        if (r?.session) await c.request("session/setApprovalMode", { commandId: uuidv7(), sessionId: this.sessionId, mode: this.museMode(this.policy.mode) });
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
    const item = (p.item ?? {}) as MuseItem;
    if (method === "item/started" || method === "item/updated" || method === "item/completed") {
      const iid = item.itemId ?? "";
      const done = method === "item/completed";
      if (item.kind === "toolCall" || item.kind === "userShell") {
        const call = callOf(item, this.o.root);
        if (method === "item/started") {
          this.emit({ t: "status", kind: call.status, target: call.target });
          this.emit({ t: "step", id: iid, kind: call.kind, target: call.target });
        }
        if (done) {
          const end = endOf(call, item, this.o.root);
          this.emit({ t: "step_end", id: iid, ...end });
          if (end.ok) this.after(item.tool ?? "", call, item.visibleOutput ?? "");
        }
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
      void this.decide(p as Ask);
      return;
    }
    // Decided or answered without NovaCode, or timed out: the card closes.
    if (method === "approval/resolved" || method === "userInput/settled") {
      const key = String(p.approvalId ?? p.userInputId ?? "");
      const card = this.cards.get(key);
      if (card) {
        this.settled.add(key);
        this.approvals.resolve(card, "deny");
        this.answers.resolve(card, null);
      }
      return;
    }
    if (method === "userInput/request" && id !== undefined) {
      this.c?.reply(id, {});
      void this.userInput(p);
    }
  }

  /** After a step: what NovaCode shows or adds for it. */
  private after(tool: string, call: MuseCall, output: string) {
    if (tool === "mcp__nova__memory_save") {
      const scope = call.args.scope === "project" ? "project" : "global";
      this.emit({ t: "memory", name: String(call.args.name ?? ""), scope, updated: output.includes("Updated") });
    }
    // Notes about a file it opened go to the running turn, as for the other engines.
    if (call.file && this.guide)
      void this.guide.opened(call.file).then((n) => {
        if (!n.count || !this.turnDone) return;
        for (const e of notesRow(n)) this.emit(e);
        this.steerNote(n.text);
      });
  }

  /** The card that waits for this approval or question, and those settled without it. */
  private cards = new Map<string, string>();
  private settled = new Set<string>();
  /** Approvals allowed once. Muse asks again for each part of a command line. */
  private allowed = new Set<string>();

  /** Shows a card and waits for its answer. GONE: settled without NovaCode. */
  private async ask<T>(key: string, id: string, answers: Waiters<T>, no: T): Promise<T | typeof GONE> {
    this.cards.set(key, id);
    this.open.add(id);
    const a = await answers.wait(id, this.ctl?.signal ?? new AbortController().signal).catch(() => no);
    this.open.delete(id);
    this.cards.delete(key);
    return this.settled.delete(key) ? GONE : a;
  }

  /** Muse asks; NovaCode's policy and approval card decide. */
  private async decide(p: Ask) {
    const key = String(p.approvalId ?? "");
    const subject = p.subject ?? { kind: "tool" };
    const call = callOf({ tool: p.toolName, args: p.rawArgs }, this.o.root);
    const command = subject.kind === "shell" ? (subject.command ?? call.command ?? "") : subject.kind === "tool" ? (call.command ?? "") : "";
    const file = subject.kind === "fileAccess" && subject.path ? inRoot(this.o.root, subject.path) : subject.kind === "tool" ? call.file : undefined;
    const reads = subject.kind === "fileAccess" ? subject.access === "read" : call.kind === "read" || call.kind === "grep";
    const cls: ToolClass = command || subject.kind === "shell" ? "command" : file !== undefined ? (reads ? "read" : "edit") : "command";
    const where = subject.host ? `${subject.host}${subject.port ? `:${subject.port}` : ""}` : "";
    const title = command ? `NovaCode wants to run \`${command}\`` : file ? `NovaCode wants to ${reads ? "read" : "edit"} \`${file}\`` : where ? `NovaCode wants to connect to \`${where}\`` : `NovaCode wants to use ${p.toolName || subject.target || subject.kind}`;
    const full = this.policy.mode === "full auto";
    const outside = !!file && leaves(path.relative(this.o.root, path.resolve(this.o.root, file)));
    const known = subject.kind === "shell" || subject.kind === "network" || file !== undefined || OWN_TOOL.test(p.toolName ?? "");

    // What NovaCode refuses by itself, and the reason the model hears.
    let why: string | null = this.policy.limit(cls);
    let meta = why ? `not allowed in ${this.policy.refusing(cls)?.name ?? "this role"}` : "";
    if (!why && (why = (command && this.policy.blocked(command)) || null)) meta = "never allowed";
    if (!why && outside && full && !this.o.outside) {
      why = `${file} is outside the project folder. The user can allow this with Settings › Agent › "Files outside the project in full auto"; tell them if you need it.`;
      meta = "outside the project";
    }
    let d: Decision = "once";
    if (OWN_TOOL.test(p.toolName ?? "") || this.allowed.has(key)) why = null;
    else if (why) {
      const id = newId("st");
      this.emit({ t: "step", id, kind: cls === "command" ? "run" : reads ? "read" : "edit", target: command || file || title });
      this.emit({ t: "step_end", id, ok: false, meta, detail: { kind: "text", text: why } });
      d = "deny";
    } else if (p.protectedWrite || !known || (outside && !full) || this.policy.needsApproval(cls, command || title)) {
      const id = newId("ap");
      const diff = cls === "edit" ? diffOf(call, this.o.root) : null;
      this.emit({ t: "status", kind: "approve", target: title });
      this.emit({ t: "approval", id, tool: cls === "command" ? "command" : "edit", title, ...(diff ? { detail: diff } : {}) });
      const a = await this.ask(key, id, this.approvals, "deny" as Decision);
      this.emit({ t: "approval_end", id, decision: a === GONE ? "deny" : a });
      if (a === GONE) return;
      d = a;
      if (d === "deny") why = "The user denied this. Do not retry it; carry on without it or ask what they want instead.";
      // "Always" stays with NovaCode, so Muse goes on asking and the never-allowed list goes on counting.
      else if (!outside && !p.protectedWrite) this.policy.remember(d, cls, command || title);
    }
    const choices = p.availableChoices ?? [];
    const yes = d === "deny" ? undefined : (choices.find((c) => c.decision === "approved" && c.scope === "once") ?? choices.find((c) => c.decision === "approved"));
    const pick = yes ?? choices.find((c) => c.decision === "denied" && c.scope === "once") ?? choices.find((c) => /^(denied|abort)/.test(c.decision));
    if (yes) this.allowed.add(key);
    try {
      await this.c?.request("approval/decide", { commandId: uuidv7(), sessionId: this.sessionId, approvalId: p.approvalId, requirementId: p.currentRequirementId, choiceId: pick?.choiceId, ...(!yes && why && pick?.acceptsFeedback ? { feedback: why.slice(0, 2000) } : {}) });
    } catch (e) {
      // Muse still waits for an answer it does not take: the turn would never end.
      this.emit({ t: "error", kind: "provider", message: `Muse did not take the answer to its approval (${(e as Error).message}), so the run was stopped.` });
      this.interrupt();
    }
  }

  /** Muse's questions, one card after the other; the answers go back together. */
  private async userInput(p: { userInputId?: string; questions?: MuseQuestion[] }) {
    const key = String(p.userInputId ?? "");
    const to = { commandId: uuidv7(), sessionId: this.sessionId, userInputId: p.userInputId };
    const answers: object[] = [];
    for (const q of p.questions ?? []) {
      const id = newId("q");
      const multi = q.selection?.mode === "multiple";
      this.emit({ t: "status", kind: "ask", target: q.question });
      this.emit({ t: "question", id, question: q.question, options: (q.options ?? []).map((o) => ({ label: o.label, ...(o.description ? { description: o.description } : {}), ...(o.preview?.content ? { preview: o.preview.content } : {}) })), ...(multi ? { multi: true } : {}) });
      const a = await this.ask<Answer | null>(key, id, this.answers, null);
      this.emit({ t: "question_end", id, answer: a === GONE || a === null ? null : answerText(a) });
      if (a === GONE) return;
      if (a === null) return void (await this.c?.request("userInput/cancel", to).catch(() => {}));
      answers.push({ questionId: q.id, ...(a.picks.length ? (multi ? { selectedLabels: a.picks } : { selectedLabel: a.picks[0] }) : {}), ...(a.text ? { freeText: a.text.slice(0, 500) } : {}) });
    }
    this.emit({ t: "status", kind: "think" });
    await this.c?.request("userInput/answer", { ...to, answers }).catch((e) => this.emit({ t: "log", level: "warn", message: `Muse question: ${(e as Error).message}` }));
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
    // Not taken: the next message starts Muse again, with the right mode.
    if (o.approvals || o.role) void this.c?.request("session/setApprovalMode", { commandId: uuidv7(), sessionId: this.sessionId, mode: this.museMode(this.policy.mode) }).catch(() => (this.reopen = true));
    if (o.model) {
      this.o.model = o.model;
      // Not switched in place: the next send starts Muse again, resuming the session on this model.
      void this.c?.request("session/setModel", { commandId: uuidv7(), sessionId: this.sessionId, model: { modelId: o.model } }).catch(() => (this.reopen = true));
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
