// The chat thread as data: a pure reducer from agent events to the items the
// chat draws, plus the status line state. Persisted per project (see chat.ts).

import type { AgentEvent, ContextPart, Decision, QuestionOption, StatusKind, StepDetail, StepKind, SubLine, Usage } from "../../sidecar/protocol.ts";
import { narrationShape } from "../../sidecar/narration.ts";

export type Item =
  /** `imgs`: attached images by file name under app data `chats/images/` (never their bytes). */
  | { k: "user"; id: string; text: string; atts: string[]; imgs?: { file: string; name: string }[]; /** Sent while the agent worked; it read it at this point of the turn. */ steered?: boolean }
  | {
      k: "text";
      id: string;
      text: string;
      /** Drawn as a narration line. While streaming: the text still fits the narration shape (once it stops fitting it is a reply for good). */
      narration: boolean;
      open: boolean;
      /** A short line that turned out to be the final reply: it switched to prose when it ended (drawn with a short fade). */
      settled?: boolean;
    }
  | { k: "think"; id: string; ms: number; summary: string }
  | { k: "step"; id: string; kind: StepKind; target: string; state: "run" | "ok" | "fail"; meta: string; detail?: StepDetail; /** An agent step: what its subagent wrote and did, the newest SUB_LOG lines. */ log?: SubLine[]; /** An agent step: the task the subagent was given. */ prompt?: string; /** A failed MCP connect step: the server to connect again. */ reconnect?: string }
  | { k: "approval"; id: string; tool: "edit" | "command" | "mcp"; title: string; detail?: StepDetail }
  | { k: "question"; id: string; question: string; options: QuestionOption[]; multi?: boolean; answer?: string | null; done: boolean; /** The run ended (NovaCode closed) before it was answered. */ expired?: boolean }
  | { k: "divider"; id: string; before: number; after: number; auto: boolean }
  | { k: "error"; id: string; kind: string; message: string }
  | { k: "note"; id: string; text: string }
  | { k: "memory"; id: string; name: string; scope: "global" | "project"; updated: boolean }
  | { k: "shot"; id: string; file: string; caption: string; url?: string }
  | { k: "site"; id: string; origin: string; decision?: "once" | "always" | "block"; expired?: boolean }
  /** A Review-role comment on a line of the diff. */
  | { k: "comment"; id: string; path: string; line: number; body: string }
  /** A turn NovaCode sent by itself toward the session goal (shown quietly, not as a user bubble). */
  | { k: "goalturn"; id: string; text: string }
  /** A file NovaCode drafted itself (/init's AGENTS.md): a diff card the user approves or discards. */
  | { k: "propose"; id: string; path: string; text: string; detail: StepDetail; state: "open" | "written" | "discarded"; error?: string };

export interface Status {
  kind: StatusKind;
  target: string;
  /** When this run started (performance.now() clock); kept across state changes. */
  since: number;
}

export interface ThreadState {
  items: Item[];
  running: boolean;
  status: Status | null;
  usage: Usage | null;
  /** Output tokens of the current run, for the status line. */
  tokens: number;
  /** Opaque resume state from the sidecar. */
  resume: unknown;
  /** The app closed while this run was going; the thread offers "continue". */
  interrupted?: boolean;
  /** What fills the context, largest first (the Claude engine); at most 6. */
  parts: ContextPart[];
}

export const emptyThread = (): ThreadState => ({ items: [], running: false, status: null, usage: null, tokens: 0, resume: undefined, parts: [] });

let seq = 0;
const uid = (p: string) => `${p}-${Date.now().toString(36)}-${(seq++).toString(36)}`;

/** A subagent's log keeps this many lines; older ones drop off the top. */
export const SUB_LOG = 300;

const replace = (items: Item[], id: string, f: (i: Item) => Item | null): Item[] => {
  const out: Item[] = [];
  for (const it of items) {
    if (it.id !== id) out.push(it);
    else {
      const n = f(it);
      if (n) out.push(n);
    }
  }
  return out;
};

/** The user sends a message: it shows at once and the run starts. */
export function userSends(s: ThreadState, text: string, atts: string[], now: number, imgs?: { file: string; name: string }[]): ThreadState {
  return { ...s, items: [...s.items, { k: "user", id: uid("u"), text, atts, ...(imgs?.length ? { imgs } : {}) }], running: true, status: { kind: "think", target: "", since: now }, tokens: 0 };
}

/** NovaCode sends a goal turn: a quiet row in the thread, and the run starts. */
export function quietSends(s: ThreadState, label: string, now: number): ThreadState {
  return { ...s, items: [...s.items, { k: "goalturn", id: uid("g"), text: label }], running: true, status: { kind: "think", target: "", since: now }, tokens: 0 };
}

export function addNote(s: ThreadState, text: string): ThreadState {
  return { ...s, items: [...s.items, { k: "note", id: uid("n"), text }] };
}

/** Applies one agent event. `now` is performance.now(), for the status timer. */
export function reduce(s: ThreadState, e: AgentEvent, now: number, imgs: { file: string; name: string }[] = []): ThreadState {
  switch (e.t) {
    case "status": {
      const since = s.status?.since ?? now;
      return { ...s, status: { kind: e.kind, target: e.target ?? "", since } };
    }
    case "text": {
      // A line is drawn in its final style while it streams: narration as long as it fits the shape.
      const grow = (i: Extract<Item, { k: "text" }>) => {
        const text = i.text + e.delta;
        return { ...i, text, narration: i.narration && (!i.open || narrationShape(text)) };
      };
      const last = s.items[s.items.length - 1];
      if (last?.k === "text" && last.id === e.id) return { ...s, items: [...s.items.slice(0, -1), grow(last)] };
      const found = s.items.find((i) => i.id === e.id);
      if (found) return { ...s, items: replace(s.items, e.id, (i) => (i.k === "text" ? grow(i) : i)) };
      return { ...s, items: [...s.items, { k: "text", id: e.id, text: e.delta, narration: narrationShape(e.delta), open: true }] };
    }
    case "text_end":
      return {
        ...s,
        // A narration line stays put. A short line with no step after it is the reply: it
        // becomes prose once, here. A reply never goes back to narration.
        items: replace(s.items, e.id, (i) => (i.k === "text" ? (i.text.trim() ? { ...i, narration: i.narration && e.narration, open: false, ...(i.narration && !e.narration ? { settled: true } : {}) } : null) : i)),
      };
    case "woke":
      return s.running ? s : { ...s, running: true, status: { kind: "think", target: "", since: now }, tokens: 0 };
    case "steered":
      if (s.items.some((i) => i.id === e.id)) return s;
      return { ...s, items: [...s.items, { k: "user", id: e.id, text: e.text, atts: [], ...(imgs.length ? { imgs } : {}), steered: true }] };
    case "thinking":
      if (!e.summary && e.ms < 500) return s;
      return { ...s, items: [...s.items, { k: "think", id: e.id, ms: e.ms, summary: e.summary }] };
    case "step":
      if (s.items.some((i) => i.id === e.id)) return s;
      return { ...s, items: [...s.items, { k: "step", id: e.id, kind: e.kind, target: e.target, state: "run", meta: "", ...(e.prompt ? { prompt: e.prompt } : {}) }] };
    case "step_end":
      return {
        ...s,
        items: replace(s.items, e.id, (i) => (i.k === "step" ? { ...i, state: e.ok ? "ok" : "fail", meta: e.meta, detail: e.detail ?? i.detail, ...(e.reconnect ? { reconnect: e.reconnect } : {}) } : i)),
      };
    case "sub":
      return {
        ...s,
        items: replace(s.items, e.parent, (i) => {
          if (i.k !== "step") return i;
          const log = i.log ?? [];
          const at = log.findIndex((l) => l.id === e.line.id);
          return { ...i, log: at >= 0 ? log.map((l, n) => (n === at ? e.line : l)) : [...log, e.line].slice(-SUB_LOG) };
        }),
      };
    case "approval":
      return { ...s, items: [...s.items, { k: "approval", id: e.id, tool: e.tool, title: e.title, detail: e.detail }] };
    case "approval_end":
      return { ...s, items: replace(s.items, e.id, () => null) };
    case "question":
      return { ...s, items: [...s.items, { k: "question", id: e.id, question: e.question, options: e.options, ...(e.multi ? { multi: true } : {}), done: false }] };
    case "question_end":
      return { ...s, items: replace(s.items, e.id, (i) => (i.k === "question" ? { ...i, answer: e.answer, done: true } : i)) };
    case "usage": {
      // A zero context means "not measured yet": keep the last real one. The cache count carries over the same way.
      const cached = e.usage.cached ?? s.usage?.cached;
      const withCache = (u: typeof e.usage) => (cached === undefined ? u : { ...u, cached });
      const usage = e.usage.context ? withCache(e.usage) : s.usage ? { ...s.usage, output: e.usage.output } : e.usage.window ? e.usage : s.usage;
      return { ...s, usage, tokens: Math.max(s.tokens, e.usage.output) };
    }
    case "compacted":
      return {
        ...s,
        items: [...s.items, { k: "divider", id: uid("c"), before: e.before, after: e.after, auto: e.auto }],
        usage: s.usage ? { ...s.usage, context: e.after } : s.usage,
      };
    case "memory":
      return { ...s, items: [...s.items, { k: "memory", id: uid("m"), name: e.name, scope: e.scope, updated: e.updated }] };
    case "shot":
      return { ...s, items: [...s.items, { k: "shot", id: e.id, file: e.file, caption: e.caption, url: e.url }] };
    case "site": {
      // The answer updates the card in place.
      if (s.items.some((i) => i.k === "site" && i.id === e.id)) return { ...s, items: s.items.map((i) => (i.k === "site" && i.id === e.id ? { ...i, decision: e.decision, ...(e.expired ? { expired: true } : {}) } : i)) };
      return { ...s, items: [...s.items, { k: "site", id: e.id, origin: e.origin, decision: e.decision }] };
    }
    case "comment":
      return { ...s, items: [...s.items, { k: "comment", id: e.id, path: e.path, line: e.line, body: e.body }] };
    case "checkpoint":
      return { ...s, resume: e.state };
    case "error":
      return { ...s, items: [...s.items, { k: "error", id: uid("e"), kind: e.kind, message: e.message }] };
    case "done": {
      let items = s.items
        // Anything still open ends here.
        .map((i): Item => (i.k === "step" && i.state === "run" ? { ...i, state: "fail", meta: e.reason === "interrupted" ? "stopped" : "not finished" } : i))
        // A line still open when the run ends had no step after it: it is the reply.
        .map((i): Item => (i.k === "text" && i.open ? { ...i, open: false, narration: false, ...(i.narration ? { settled: true } : {}) } : i))
        .filter((i) => i.k !== "approval")
        .map((i): Item => (i.k === "question" && !i.done ? { ...i, done: true, answer: null } : i));
      if (e.reason === "interrupted") items = [...items, { k: "note", id: uid("n"), text: "Stopped. Finished steps are kept; nothing after the last finished step was changed." }];
      return { ...s, items, running: false, status: null, tokens: 0 };
    }
    case "context_parts":
      return { ...s, parts: [...e.parts].sort((a, b) => b.tokens - a.tokens).slice(0, 6) };
    default:
      return s;
  }
}

/** What goes into the chat file: settled items only. */
/** An item as it is saved. The settle fade is for the moment a reply ends, not for a reload. */
export const persistItem = (i: Item): Item => (i.k === "text" ? (({ settled: _s, ...t }) => ({ ...t, open: false }))(i) : i.k === "step" && i.state === "run" ? { ...i, state: "fail", meta: "not finished" } : i);

/** What is saved of a thread besides its items. */
export function persistHead(s: ThreadState) {
  return {
    usage: s.usage,
    resume: s.resume,
    /** True while a run was going: a restart shows it as interrupted. */
    wasRunning: s.running,
    /** Still waiting for "continue" after an earlier restart. */
    interrupted: !!s.interrupted,
  };
}

/** A question or site prompt saved unanswered can never be answered: the run that asked is gone. */
const expire = (i: Item): Item => (i.k === "question" && !i.done ? { ...i, done: true, answer: null, expired: true } : i.k === "site" && !i.decision ? { ...i, expired: true } : i);

export function restore(raw: unknown): ThreadState {
  const t = emptyThread();
  if (!raw || typeof raw !== "object") return t;
  const r = raw as { items?: unknown; usage?: unknown; resume?: unknown };
  const items = (Array.isArray(r.items) ? (r.items.filter((i) => i && typeof i === "object" && typeof (i as Item).id === "string" && typeof (i as Item).k === "string") as Item[]) : []).map(expire);
  const u = r.usage as Usage | null;
  const usage = u && typeof u.context === "number" && typeof u.window === "number" ? u : null;
  if ((r as { wasRunning?: unknown }).wasRunning === true) {
    return {
      ...t,
      items: [...items, { k: "note", id: uid("n"), text: "NovaCode closed while this run was going. Everything up to the last saved step is kept; nothing after it ran." }],
      usage,
      resume: r.resume,
      interrupted: true,
    };
  }
  return { ...t, items, usage, resume: r.resume, interrupted: (r as { interrupted?: unknown }).interrupted === true };
}

/** Context used, 0 to 100. */
export const contextPct = (u: Usage | null) => (u && u.window ? Math.min(100, Math.round((u.context / u.window) * 100)) : 0);
/** The share of the context that came from the prompt cache, or null when the provider does not say. */
export const cacheHitPct = (u: Usage | null): number | null => (u && u.cached !== undefined && u.context ? Math.min(100, Math.round((u.cached / u.context) * 100)) : null);

/**
 * A model call that rebuilt the prompt cache: the reading before it read over half
 * from the cache, this one under a tenth of a prompt over 20k tokens. At most one
 * note an hour: `shownAt` is when the last one showed, null when none did.
 */
export function cacheRebuilt(prevPct: number | null, u: Usage, shownAt: number | null, now: number): boolean {
  const pct = cacheHitPct(u);
  if (prevPct === null || pct === null || prevPct <= 50 || pct >= 10 || u.context <= 20_000) return false;
  return shownAt === null || now - shownAt >= 60 * 60 * 1000;
}

/** The context meter's color for how full the context is. */
export const contextTone = (pct: number) => (pct > 85 ? "var(--del)" : pct >= 60 ? "var(--warn)" : "var(--add)");

/** The title for the chat header: the first user message, shortened. */
export function titleOf(items: Item[]): string {
  const u = items.find((i) => i.k === "user") as { text: string } | undefined;
  if (!u) return "New session";
  const t = u.text.replace(/\s+/g, " ").trim();
  return t.length > 60 ? t.slice(0, 58) + "…" : t;
}

export type { Decision };

/** Which engine a resume state belongs to (see each engine's `checkpoint`). */
export const resumeKey = (kind: string) => (kind === "anthropic" ? "sdk" : kind === "muse" ? "muse" : "native");

/** True when `resume` holds state the engine for `kind` can pick up. */
export function canResume(resume: unknown, kind: string): boolean {
  if (!resume || typeof resume !== "object") return false;
  const v = (resume as Record<string, unknown>)[resumeKey(kind)];
  return Array.isArray(v) ? v.length > 0 : !!v;
}

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n) + " …" : s);

/**
 * The thread as plain text for another engine: what the user said, what the
 * agent answered, and one short line per tool step. Tool output stays out;
 * the new model can read files again.
 */
export function carryOver(items: Item[]): string {
  const out: string[] = [];
  for (const it of items) {
    if (it.k === "user") out.push(`User: ${clip(it.text, 4000)}${it.atts.length ? ` (attached: ${it.atts.join(", ")})` : ""}${it.imgs?.length ? ` (images: ${it.imgs.map((i) => i.name).join(", ")})` : ""}`);
    else if (it.k === "text" && it.text.trim()) out.push(`${it.narration ? "NovaCode (step)" : "NovaCode"}: ${clip(it.text.trim(), 3000)}`);
    else if (it.k === "step") out.push(`  [${it.kind} ${clip(it.target, 160)}${it.meta ? `: ${it.meta}` : ""}${it.state === "fail" ? " (failed)" : ""}]`);
    else if (it.k === "goalturn") out.push(`  [${it.text}]`);
    else if (it.k === "question") out.push(`  [asked "${clip(it.question, 300)}" → ${it.answer ?? "no answer"}]`);
    else if (it.k === "divider") out.push("  [older turns were compacted here]");
    else if (it.k === "error") out.push(`  [error: ${clip(it.message, 300)}]`);
  }
  return out.join("\n");
}
