// HTTP adapters for the native loop: OpenAI-compatible chat completions (any /v1
// endpoint) and Ollama's /api/chat. Both stream and map tool calls to the shared
// tool set. `fetch` is injected so tests can use a mock server.

import type { ChatModel, Chunk, ModelRequest, Msg, ToolCall } from "./native.ts";
import type { Effort, ModelInfo, ProviderRef } from "./protocol.ts";
import { ollamaContent, openaiContent, readImage, type ImageLoader } from "./images.ts";
import { takesImages } from "./vision.ts";
import { knownWindow, takesMax, windowField } from "./modelinfo.ts";

export type Fetch = typeof fetch;

const trimBase = (u: string) => u.trim().replace(/\/+$/, "");

/** A Retry-After header in milliseconds: seconds, or an HTTP date; at most 60 s. */
export function retryAfterMs(v: string | null, now = Date.now()): number | undefined {
  if (!v) return undefined;
  const s = v.trim();
  const ms = /^\d+$/.test(s) ? Number(s) * 1000 : Date.parse(s) - now;
  return Number.isFinite(ms) ? Math.min(60_000, Math.max(0, ms)) : undefined;
}

async function fail(r: Response, what: string): Promise<never> {
  let body = "";
  try {
    body = (await r.text()).slice(0, 300);
  } catch {
    /* none */
  }
  let detail = body;
  try {
    const j = JSON.parse(body) as { error?: { message?: string } | string; message?: string };
    detail = (typeof j.error === "string" ? j.error : j.error?.message) ?? j.message ?? body;
  } catch {
    /* not JSON */
  }
  if (r.status === 401 || r.status === 403) throw new Error(`The provider rejected the key (HTTP ${r.status}${detail ? `: ${detail}` : ""}). Check that it is an active API key.`);
  // The engine waits this long before it tries a busy provider again.
  const err: Error & { retryAfterMs?: number } = new Error(`${what}: HTTP ${r.status}${detail ? ` ${detail}` : ""}`);
  err.retryAfterMs = retryAfterMs(r.headers.get("retry-after"));
  throw err;
}

/** How long a stream may go without data before it counts as stalled. Under the 300 s
 * body timeout of Node's fetch, so a silent server gets the same clear error. */
export const IDLE_MS = 240_000;

/**
 * Reads a streamed body line by line. Only lines that `isData` accepts reset the idle
 * timer: a server that sends nothing but keepalive comments still times out.
 */
async function* lines(body: ReadableStream<Uint8Array>, signal: AbortSignal, idleMs: number, isData: (l: string) => boolean): AsyncIterable<string> {
  const reader = body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  let stalled = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const arm = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      stalled = true;
      void reader.cancel().catch(() => {});
    }, idleMs);
  };
  const onAbort = () => void reader.cancel().catch(() => {});
  signal.addEventListener("abort", onAbort, { once: true });
  arm();
  try {
    while (true) {
      let r: ReadableStreamReadResult<Uint8Array>;
      try {
        r = await reader.read();
      } catch (e) {
        if (stalled || signal.aborted) break;
        throw e;
      }
      if (r.done) break;
      buf += dec.decode(r.value, { stream: true });
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const l = buf.slice(0, i).replace(/\r$/, "");
        buf = buf.slice(i + 1);
        if (!l) continue;
        if (isData(l)) arm();
        yield l;
      }
    }
    if (stalled && !signal.aborted) throw new Error(`The provider sent no data for ${idleMs / 1000} s, so NovaCode stopped waiting for the reply. Try again; if it keeps happening, the provider may be busy or down.`);
    if (buf.trim()) yield buf.trim();
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", onAbort);
  }
}

/** A finished call. Arguments that do not parse mark it broken: cut by the token limit
 * when the reply ended for length, otherwise not JSON. It keeps empty args then, so the
 * history sent back stays valid. */
function toCall(id: string, name: string, raw: string, cut: boolean, last = false): ToolCall {
  // Cut right after the name: no arguments at all, which would parse as {}.
  if (cut && last && !raw.trim()) return { id, name, args: {}, broken: "length" };
  try {
    const v = JSON.parse(raw.trim() || "{}");
    return { id, name, args: v && typeof v === "object" && !Array.isArray(v) ? v : {} };
  } catch {
    return { id, name, args: {}, broken: cut ? "length" : "json" };
  }
}

/** Thrown when a stream ends without its end marker: the reply is incomplete. */
const CUT = "The connection to the provider closed before the reply finished, so the reply is incomplete. Try again.";

/** `vision`: the model takes images; otherwise each one becomes a short note. */
export function toOpenAI(messages: Msg[], o: { vision?: boolean; load?: ImageLoader } = {}) {
  return messages.map((m) => {
    if (m.role === "assistant")
      return {
        role: "assistant",
        content: m.content || (m.toolCalls?.length ? null : ""),
        ...(m.toolCalls?.length
          ? { tool_calls: m.toolCalls.map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: JSON.stringify(c.args) } })) }
          : {}),
      };
    if (m.role === "tool") return { role: "tool", tool_call_id: m.toolCallId, content: m.content };
    if (m.role === "user") return { role: "user", content: openaiContent(m.content, m.images, o.vision === true, o.load ?? readImage) };
    return { role: m.role, content: m.content };
  });
}

/** NovaCode's effort as an OpenAI-style `reasoning_effort` (minimal…xhigh): "max" goes as the
 * highest the model takes, xhigh unless it takes max. */
export const reasoningEffort = (e: Effort | undefined, model = ""): "low" | "medium" | "high" | "xhigh" | "max" =>
  e === "max" ? (takesMax(model) ? "max" : "xhigh") : e === "xhigh" ? "xhigh" : e === "low" || e === "medium" ? e : "high";

export class OpenAIModel implements ChatModel {
  private base: string;
  private key?: string;
  private f: Fetch;
  private reasoning: boolean;
  private idleMs: number;
  constructor(base: string, key?: string, f: Fetch = fetch, o: { reasoning?: boolean; idleMs?: number } = {}) {
    this.idleMs = o.idleMs ?? IDLE_MS;
    this.base = trimBase(base);
    this.key = key;
    this.f = f;
    this.reasoning = !!o.reasoning;
  }

  async *stream(req: ModelRequest): AsyncIterable<Chunk> {
    const r = await this.f(`${this.base}/chat/completions`, {
      method: "POST",
      signal: req.signal,
      headers: { "content-type": "application/json", ...(this.key ? { authorization: `Bearer ${this.key}` } : {}) },
      body: JSON.stringify({
        model: req.model,
        stream: true,
        stream_options: { include_usage: true },
        messages: toOpenAI(req.messages, { vision: takesImages("openai", req.model) }),
        ...(req.tools.length ? { tools: req.tools.map((t) => ({ type: "function", function: t })) } : {}),
        ...(this.reasoning ? { reasoning_effort: reasoningEffort(req.effort, req.model) } : {}),
      }),
    });
    if (!r.ok || !r.body) await fail(r, "chat request failed");
    // In arrival order. A call is keyed by its index when the server sends one; a new
    // id starts a new call even at a reused index, and without index or id a second
    // name does.
    const calls: { id: string; name: string; args: string }[] = [];
    const byIndex = new Map<number, (typeof calls)[number]>();
    // "length" means the reply hit the output token limit; no finish and no [DONE] means it was cut.
    let finish: string | null = null;
    let ended = false;
    for await (const l of lines(r.body!, req.signal, this.idleMs, (x) => x.startsWith("data:"))) {
      if (!l.startsWith("data:")) continue;
      const data = l.slice(5).trim();
      if (data === "[DONE]") {
        ended = true;
        break;
      }
      let j: {
        choices?: {
          delta?: { content?: string | null; reasoning_content?: string; reasoning?: string; tool_calls?: { index?: number; id?: string; function?: { name?: string; arguments?: string } }[] };
          finish_reason?: string | null;
        }[];
        usage?: { prompt_tokens?: number; completion_tokens?: number };
        error?: { message?: string };
      };
      try {
        j = JSON.parse(data);
      } catch {
        continue;
      }
      if (j.error) throw new Error(j.error.message ?? "provider error");
      const d = j.choices?.[0]?.delta;
      if (d?.reasoning_content || d?.reasoning) yield { type: "thinking", delta: String(d.reasoning_content ?? d.reasoning) };
      if (d?.content) yield { type: "text", delta: d.content };
      for (const tc of d?.tool_calls ?? []) {
        const name = tc.function?.name;
        let c = tc.index !== undefined ? byIndex.get(tc.index) : calls[calls.length - 1];
        if (c && tc.id && c.id && tc.id !== c.id) c = undefined;
        if (c && tc.index === undefined && !tc.id && name && c.name) c = undefined;
        if (!c) {
          c = { id: "", name: "", args: "" };
          calls.push(c);
        }
        if (tc.index !== undefined) byIndex.set(tc.index, c);
        if (tc.id) c.id = tc.id;
        // Some servers repeat the whole name in every chunk of a call, or send it so far.
        if (name && name !== c.name) c.name = name.startsWith(c.name) ? name : c.name + name;
        if (tc.function?.arguments) c.args += tc.function.arguments;
      }
      if (j.choices?.[0]?.finish_reason) finish = j.choices[0].finish_reason;
      if (j.usage) yield { type: "usage", input: j.usage.prompt_tokens ?? 0, output: j.usage.completion_tokens ?? 0 };
    }
    if (req.signal.aborted) return;
    if (!ended && !finish) throw new Error(CUT);
    for (const [i, c] of calls.entries()) yield { type: "tool_call", call: toCall(c.id, c.name, c.args, finish === "length", i === calls.length - 1) };
    if (finish) yield { type: "finish", reason: finish };
  }
}

export function toOllama(messages: Msg[], o: { vision?: boolean; load?: ImageLoader } = {}) {
  return messages.map((m) => {
    if (m.role === "assistant")
      return { role: "assistant", content: m.content, ...(m.toolCalls?.length ? { tool_calls: m.toolCalls.map((c) => ({ function: { name: c.name, arguments: c.args } })) } : {}) };
    if (m.role === "tool") return { role: "tool", content: m.content, tool_name: m.name };
    if (m.role === "user") return { role: "user", ...ollamaContent(m.content, m.images, o.vision === true, o.load ?? readImage) };
    return { role: m.role, content: m.content };
  });
}

/** The largest num_ctx sent to Ollama: a model's native window can be far bigger than memory allows. */
export const OLLAMA_NUM_CTX = 32_768;

export class OllamaModel implements ChatModel {
  private base: string;
  private f: Fetch;
  private ctx: number;
  private idleMs: number;
  constructor(base: string, ctx = 32_768, f: Fetch = fetch, o: { idleMs?: number } = {}) {
    this.idleMs = o.idleMs ?? IDLE_MS;
    this.base = trimBase(base || "http://localhost:11434");
    this.ctx = ctx;
    this.f = f;
  }

  async *stream(req: ModelRequest): AsyncIterable<Chunk> {
    const r = await this.f(`${this.base}/api/chat`, {
      method: "POST",
      signal: req.signal,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: req.model,
        stream: true,
        messages: toOllama(req.messages, { vision: takesImages("ollama", req.model) }),
        ...(req.tools.length ? { tools: req.tools.map((t) => ({ type: "function", function: t })) } : {}),
        // Ollama cuts a longer prompt to num_ctx without an error; a window's full KV cache can
        // run a machine out of memory, so the context is capped at OLLAMA_NUM_CTX.
        options: { num_ctx: Math.min(req.window || this.ctx, OLLAMA_NUM_CTX) },
      }),
    });
    if (!r.ok || !r.body) await fail(r, "Ollama chat failed");
    let n = 0;
    let done = false;
    let parsed = 0;
    const calls: ToolCall[] = [];
    const raw: (string | null)[] = [];
    for await (const l of lines(r.body!, req.signal, this.idleMs, (x) => !x.startsWith(":"))) {
      let j: {
        message?: { content?: string; thinking?: string; tool_calls?: { function?: { name?: string; arguments?: Record<string, unknown> | string } }[] };
        done?: boolean;
        done_reason?: string;
        prompt_eval_count?: number;
        eval_count?: number;
        error?: string;
      };
      try {
        j = JSON.parse(l);
      } catch {
        continue;
      }
      parsed++;
      if (j.error) throw new Error(j.error);
      if (j.message?.thinking) yield { type: "thinking", delta: j.message.thinking };
      if (j.message?.content) yield { type: "text", delta: j.message.content };
      for (const tc of j.message?.tool_calls ?? []) {
        const a = tc.function?.arguments;
        // Ids are only unique in this reply; the engine makes them unique in the history.
        calls.push({ id: `call_${++n}`, name: tc.function?.name ?? "", args: typeof a === "object" && a ? a : {} });
        raw.push(typeof a === "string" ? a : null);
      }
      if (j.done) {
        done = true;
        // Calls go out only once the reply is complete; "length" means it hit the token limit.
        const cut = j.done_reason === "length";
        for (const [i, c] of calls.entries()) yield { type: "tool_call", call: raw[i] === null ? c : toCall(c.id, c.name, raw[i]!, cut) };
        calls.length = 0;
        raw.length = 0;
        yield { type: "usage", input: j.prompt_eval_count ?? 0, output: j.eval_count ?? 0 };
      }
    }
    if (!done && !req.signal.aborted) throw new Error(parsed ? CUT : `The reply from ${this.base} was not an Ollama chat stream. Check the address: it is the server's root, without /v1.`);
  }
}

/** Known Anthropic windows, used only when /v1/models does not say. */
export const ANTHROPIC_WINDOW = (id: string) => {
  // "claude-opus-5-5", "claude-opus-5", "claude-haiku-4-5-20251001": the version is the one or
  // two short numbers after the family name (never the date). 5.x and 4.6 or later have the 1M
  // window; earlier models, and "claude-3-5-sonnet-20241022" style ids, 200k.
  const v = /-(\d{1,2})(?:-(\d{1,2}))?(?:-\d{8})?$/.exec(id);
  const major = v ? Number(v[1]) : 0;
  const minor = v?.[2] ? Number(v[2]) : 0;
  return major >= 5 || (major === 4 && minor >= 6) ? 1_000_000 : 200_000;
};

export async function listModels(p: ProviderRef, f0: Fetch = fetch, signal?: AbortSignal): Promise<ModelInfo[]> {
  // A refused connection reads better as "not running" than "fetch failed".
  const f: Fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    try {
      return await f0(url as string, init);
    } catch (e) {
      if ((e as Error).name === "AbortError") throw e;
      throw new Error(`Could not reach ${new URL(String(url)).origin}. Is it running, and is the address right?`);
    }
  }) as Fetch;
  if (p.kind === "anthropic") {
    if (!p.key) throw new Error("No API key is stored for Anthropic.");
    const out: ModelInfo[] = [];
    let after: string | undefined;
    for (let page = 0; page < 10; page++) {
      const r = await f(`https://api.anthropic.com/v1/models?limit=100${after ? `&after_id=${encodeURIComponent(after)}` : ""}`, {
        signal,
        headers: { "x-api-key": p.key, "anthropic-version": "2023-06-01" },
      });
      if (!r.ok) await fail(r, "Anthropic /v1/models");
      const j = (await r.json()) as { data?: ({ id: string; display_name?: string } & Record<string, unknown>)[]; has_more?: boolean; last_id?: string };
      for (const m of j.data ?? []) out.push({ id: m.id, name: m.display_name ?? m.id, window: windowField(m) ?? ANTHROPIC_WINDOW(m.id) });
      if (!j.has_more || !j.last_id) break;
      after = j.last_id;
    }
    return out;
  }
  if (p.kind === "openai") {
    if (!p.baseUrl) throw new Error("This provider has no base URL.");
    const r = await f(`${trimBase(p.baseUrl)}/models`, { signal, headers: p.key ? { authorization: `Bearer ${p.key}` } : {} });
    if (!r.ok) await fail(r, "GET /models");
    const j = (await r.json()) as { data?: ({ id: string; name?: string } & Record<string, unknown>)[] };
    const list: ModelInfo[] = (j.data ?? []).map((m) => ({ id: m.id, name: m.name ?? m.id, window: windowField(m) }));
    // Detection order: the list's own fields, then the provider's own endpoint, then the
    // documented values in knownWindow(). LM Studio reports windows only on its own REST API (/api/v0/models). Asked only for a
    // server on this computer, so no extra request goes to a remote provider.
    const base = new URL(trimBase(p.baseUrl));
    if (list.some((m) => m.window === undefined) && ["localhost", "127.0.0.1", "[::1]"].includes(base.hostname)) {
      try {
        const r2 = await f(`${base.origin}/api/v0/models`, { signal });
        if (r2.ok) {
          const j2 = (await r2.json()) as { data?: { id: string; loaded_context_length?: number; max_context_length?: number }[] };
          // A loaded model runs with its loaded length; otherwise the most it can take.
          const by = new Map((j2.data ?? []).map((m) => [m.id, m.loaded_context_length ?? m.max_context_length]));
          for (const m of list) if (m.window === undefined && typeof by.get(m.id) === "number") m.window = by.get(m.id);
        }
      } catch {
        /* not LM Studio: the list stands without windows */
      }
    }
    for (const m of list) m.window ??= knownWindow(m.id);
    return list;
  }
  if (p.kind === "ollama") {
    const base = trimBase(p.baseUrl || "http://localhost:11434");
    const r = await f(`${base}/api/tags`, { signal });
    if (!r.ok) await fail(r, "Ollama /api/tags");
    const j = (await r.json()) as { models?: { name: string; model?: string }[] };
    const models = j.models ?? [];
    return Promise.all(
      models.map(async (m) => {
        let window: number | undefined;
        try {
          const s = await f(`${base}/api/show`, { method: "POST", signal, headers: { "content-type": "application/json" }, body: JSON.stringify({ model: m.name }) });
          if (s.ok) {
            const show = (await s.json()) as { model_info?: Record<string, unknown>; parameters?: string };
            const info = show.model_info ?? {};
            const k = Object.keys(info).find((x) => x.endsWith(".context_length"));
            if (k && typeof info[k] === "number") window = info[k] as number;
            // A num_ctx set in the Modelfile is what the model runs with: it wins.
            const ctx = /(?:^|\n)\s*num_ctx\s+(\d+)/.exec(show.parameters ?? "");
            if (ctx) window = Number(ctx[1]);
          }
        } catch {
          /* the list still works without windows */
        }
        return { id: m.name, name: m.name, window: window ?? knownWindow(m.name) };
      }),
    );
  }
  throw new Error(`no model list for ${p.kind}`);
}
