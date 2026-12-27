// What every agent path implements, and the small helpers they share.

import type { AgentEvent, Answer, Approvals, Attachment, Decision, Effort, ImageRef, RoleSpec } from "./protocol.ts";
import type { BrowserAnswer } from "./browsertools.ts";
import type { Limits } from "./limits.ts";

export type Emit = (e: AgentEvent) => void;

export interface Engine {
  /** Runs one user turn to the end (or until interrupted). */
  send(text: string, attachments: Attachment[]): Promise<void>;
  interrupt(): void;
  approve(id: string, decision: Decision): void;
  answer(id: string, answer: Answer | string | null): void;
  set(o: { model?: string; window?: number; effort?: Effort; approvals?: Approvals; compactAt?: number; role?: RoleSpec }): void;
  /** Summarizes older turns. `auto` when the threshold triggered it. */
  compact(auto: boolean): Promise<void>;
  clear(): void;
  close(): void;
  /**
   * A message for the running turn, delivered at the next safe point (after a tool step).
   * Messages still waiting when the turn ends are dropped here: the UI sends them as the next turn.
   * False when no turn is running, so the message was not taken.
   */
  steer?(id: string, text: string, images?: ImageRef[]): boolean;
  /** Takes back a waiting steer message; false when it already reached the agent. */
  unsteer?(id: string): boolean;
  /** The UI's answer to a browser call (engines with browser tools). */
  browserResult?(id: string, a: BrowserAnswer): void;
  /** Connects an MCP server again after its connect step failed. */
  mcpReconnect?(server: string): Promise<void>;
  /** What the session has spent and its cap, for engines that know the cost (the Claude engine). */
  spend?(): Limits["cost"];
}

export class Interrupted extends Error {
  constructor() {
    super("interrupted");
  }
}

/** Pending approvals and questions; interrupt rejects them all. */
export class Waiters<T> {
  private map = new Map<string, { res: (v: T) => void; rej: (e: Error) => void }>();
  wait(id: string, signal: AbortSignal): Promise<T> {
    return new Promise<T>((res, rej) => {
      if (signal.aborted) return rej(new Interrupted());
      const onAbort = () => {
        this.map.delete(id);
        rej(new Interrupted());
      };
      signal.addEventListener("abort", onAbort, { once: true });
      this.map.set(id, {
        res: (v) => {
          signal.removeEventListener("abort", onAbort);
          res(v);
        },
        rej,
      });
    });
  }
  resolve(id: string, v: T): boolean {
    const w = this.map.get(id);
    if (!w) return false;
    this.map.delete(id);
    w.res(v);
    return true;
  }
  get size() {
    return this.map.size;
  }
}

let n = 0;
export const newId = (p: string) => `${p}${Date.now().toString(36)}${(n++).toString(36)}`;

/** A provider's "the prompt is longer than the context" error, in the wordings servers use
 * (OpenAI, vLLM, llama.cpp, LM Studio, Anthropic, Gemini). */
export const isContextError = (e: unknown) =>
  /context[ _-]?(length|window|size)|maximum context|too many tokens|(prompt|input) is too long|exceeds the maximum number of tokens/i.test(String((e as Error)?.message ?? e));

/** What the model reads after a compaction made room for the turn that overflowed. */
export const CONTINUE_OVERFLOW = "The conversation was compacted because it no longer fit the model's context window. Continue with my last request from the summary.";

/** compactAt (0 to 1) as the whole percent an engine's own auto-compact takes. */
export const compactPct = (f: number) => Math.min(100, Math.max(1, Math.round(f * 100)));

/** About 4 characters per token: good enough for a live counter. */
export const estTokens = (s: string) => Math.ceil(s.length / 4);

/** Attachments as context in front of the user's text. */
export function withAttachments(text: string, all: Attachment[]): string {
  // Images go as their own content parts (see images.ts), never as text.
  const atts = all.filter((a) => !a.image);
  if (!atts.length) return text;
  const blocks = atts.map((a) => `<file path="${a.path}">\n${a.text}\n</file>`).join("\n\n");
  return `${blocks}\n\n${text}`;
}

/** The carried-over thread as the opening of a conversation. */
export const carryIntro = (carry: string) =>
  `This conversation started with another model. Here is what happened so far, so you can continue from it:\n\n${carry}`;

/**
 * Keeps the newest part of a carried-over thread that fits in `tokens`, for
 * engines that cannot summarize before their first turn (SDK, Muse).
 */
export function fitCarry(carry: string, tokens: number): string {
  if (estTokens(carry) <= tokens) return carry;
  const keep = carry.slice(carry.length - tokens * 4);
  const cut = keep.indexOf("\n");
  return `(older turns were left out to fit the context)\n${cut >= 0 ? keep.slice(cut + 1) : keep}`;
}

export { isNarration } from "./narration.ts";

/** The secrets of a provider config: its key, and any username, password or query value in its base URL. */
export function secretsOf(p: { key?: string; baseUrl?: string } | undefined): string[] {
  const out = [p?.key ?? ""];
  try {
    const u = new URL(p?.baseUrl ?? "");
    out.push(...[u.username, u.password].flatMap((s) => [s, unescapeOr(s)]), ...u.searchParams.values());
  } catch {
    // No base URL, or not a URL: there is nothing more to hide.
  }
  return out.filter((s) => s.length >= 6);
}

/** The value decoded, or as it is when it is not valid percent-encoding. */
function unescapeOr(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/** An error's message plus the reason Node keeps in `cause` ("fetch failed" alone says nothing). */
export function errorText(e: unknown): string {
  const msg = String((e as Error)?.message ?? e);
  const c = (e as { cause?: unknown })?.cause;
  if (!c || typeof c !== "object") return msg;
  const { code, message } = c as { code?: unknown; message?: unknown };
  const why = [code, message].filter((x): x is string => typeof x === "string" && !!x && !msg.includes(x)).join(": ");
  return why ? `${msg} (${why})` : msg;
}

/** Resolves after `ms`, or at once when the signal aborts. */
export const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((res) => {
    if (ms <= 0 || signal.aborted) return res();
    const t = setTimeout(res, ms);
    signal.addEventListener("abort", () => (clearTimeout(t), res()), { once: true });
  });

/** Classifies provider errors for the error card. */
export function errorKind(e: unknown): "model" | "auth" | "rate" | "offline" | "provider" {
  const s = String((e as Error)?.message ?? e);
  // Checked first: a missing-model 404 often says "API key" too.
  if (/\b404\b.*\bmodel\b|\bmodel\b.*(\bnot found\b|\bdoes not exist\b|\bnot available\b|\bno access\b)/i.test(s)) return "model";
  if (/\b401\b|\b403\b|unauthori[sz]ed|invalid.*key|api key|authentication/i.test(s)) return "auth";
  if (/\b429\b|rate.?limit|overloaded|\b529\b/i.test(s)) return "rate";
  if (/ECONNREFUSED|ENOTFOUND|EAI_AGAIN|fetch failed|network|ETIMEDOUT|ECONNRESET/i.test(s)) return "offline";
  return "provider";
}
