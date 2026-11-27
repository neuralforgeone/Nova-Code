// HTTP adapters for the native loop: OpenAI-compatible chat completions
// (OpenAI, Astra, LM Studio, OpenRouter, any /v1 endpoint) and Ollama's
// /api/chat. Both stream; both map tool calls to the shared tool set.
// `fetch` is injected so tests run against a mock server.

import type { ChatModel, Chunk, ModelRequest, Msg, ToolCall } from "./native.ts";
import type { ModelInfo, ProviderRef } from "./protocol.ts";

export type Fetch = typeof fetch;

const trimBase = (u: string) => u.trim().replace(/\/+$/, "");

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
  throw new Error(`${what}: HTTP ${r.status}${detail ? ` ${detail}` : ""}`);
}

/** Reads a streamed body line by line. */
async function* lines(body: ReadableStream<Uint8Array>, signal: AbortSignal): AsyncIterable<string> {
  const reader = body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  const onAbort = () => void reader.cancel().catch(() => {});
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const l = buf.slice(0, i).replace(/\r$/, "");
        buf = buf.slice(i + 1);
        if (l) yield l;
      }
    }
    if (buf.trim()) yield buf.trim();
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

const parseArgs = (s: string): Record<string, unknown> => {
  try {
    const v = JSON.parse(s || "{}");
    return v && typeof v === "object" ? v : {};
  } catch {
    return { _raw: s };
  }
};

// ── OpenAI-compatible ─────────────────────────────────────────

export function toOpenAI(messages: Msg[]) {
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
    return { role: m.role, content: m.content };
  });
}

export class OpenAIModel implements ChatModel {
  private base: string;
  private key?: string;
  private f: Fetch;
  constructor(base: string, key?: string, f: Fetch = fetch) {
    this.base = trimBase(base);
    this.key = key;
    this.f = f;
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
        messages: toOpenAI(req.messages),
        ...(req.tools.length ? { tools: req.tools.map((t) => ({ type: "function", function: t })) } : {}),
      }),
    });
    if (!r.ok || !r.body) await fail(r, "chat request failed");
    const calls = new Map<number, { id: string; name: string; args: string }>();
    for await (const l of lines(r.body!, req.signal)) {
      if (!l.startsWith("data:")) continue;
      const data = l.slice(5).trim();
      if (data === "[DONE]") break;
      let j: {
        choices?: { delta?: { content?: string | null; reasoning_content?: string; reasoning?: string; tool_calls?: { index?: number; id?: string; function?: { name?: string; arguments?: string } }[] } }[];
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
        const i = tc.index ?? 0;
        const c = calls.get(i) ?? { id: tc.id ?? `call_${i}`, name: "", args: "" };
        if (tc.id) c.id = tc.id;
        if (tc.function?.name) c.name += tc.function.name;
        if (tc.function?.arguments) c.args += tc.function.arguments;
        calls.set(i, c);
      }
      if (j.usage) yield { type: "usage", input: j.usage.prompt_tokens ?? 0, output: j.usage.completion_tokens ?? 0 };
    }
    for (const c of [...calls.entries()].sort((a, b) => a[0] - b[0]).map((e) => e[1]))
      yield { type: "tool_call", call: { id: c.id, name: c.name, args: parseArgs(c.args) } as ToolCall };
  }
}

// ── Ollama ────────────────────────────────────────────────────

export function toOllama(messages: Msg[]) {
  return messages.map((m) => {
    if (m.role === "assistant")
      return { role: "assistant", content: m.content, ...(m.toolCalls?.length ? { tool_calls: m.toolCalls.map((c) => ({ function: { name: c.name, arguments: c.args } })) } : {}) };
    if (m.role === "tool") return { role: "tool", content: m.content, tool_name: m.name };
    return { role: m.role, content: m.content };
  });
}

export class OllamaModel implements ChatModel {
  private base: string;
  private f: Fetch;
  private ctx: number;
  constructor(base: string, ctx = 32_768, f: Fetch = fetch) {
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
        messages: toOllama(req.messages),
        ...(req.tools.length ? { tools: req.tools.map((t) => ({ type: "function", function: t })) } : {}),
        options: { num_ctx: Math.min(this.ctx, 32_768) },
      }),
    });
    if (!r.ok || !r.body) await fail(r, "Ollama chat failed");
    let n = 0;
    for await (const l of lines(r.body!, req.signal)) {
      let j: {
        message?: { content?: string; thinking?: string; tool_calls?: { function?: { name?: string; arguments?: Record<string, unknown> | string } }[] };
        done?: boolean;
        prompt_eval_count?: number;
        eval_count?: number;
        error?: string;
      };
      try {
        j = JSON.parse(l);
      } catch {
        continue;
      }
      if (j.error) throw new Error(j.error);
      if (j.message?.thinking) yield { type: "thinking", delta: j.message.thinking };
      if (j.message?.content) yield { type: "text", delta: j.message.content };
      for (const tc of j.message?.tool_calls ?? []) {
        const a = tc.function?.arguments;
        yield { type: "tool_call", call: { id: `call_${++n}`, name: tc.function?.name ?? "", args: typeof a === "string" ? parseArgs(a) : (a ?? {}) } };
      }
      if (j.done) yield { type: "usage", input: j.prompt_eval_count ?? 0, output: j.eval_count ?? 0 };
    }
  }
}

// ── model lists ───────────────────────────────────────────────

/** Known Anthropic windows, used only when /v1/models does not say. */
const ANTHROPIC_WINDOW = (id: string) => (/-(5|4-[6-9])(-|$)/.test(id) ? 1_000_000 : 200_000);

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
      const j = (await r.json()) as { data?: { id: string; display_name?: string; max_input_tokens?: number }[]; has_more?: boolean; last_id?: string };
      for (const m of j.data ?? []) out.push({ id: m.id, name: m.display_name ?? m.id, window: m.max_input_tokens ?? ANTHROPIC_WINDOW(m.id) });
      if (!j.has_more || !j.last_id) break;
      after = j.last_id;
    }
    return out;
  }
  if (p.kind === "openai") {
    if (!p.baseUrl) throw new Error("This provider has no base URL.");
    const r = await f(`${trimBase(p.baseUrl)}/models`, { signal, headers: p.key ? { authorization: `Bearer ${p.key}` } : {} });
    if (!r.ok) await fail(r, "GET /models");
    const j = (await r.json()) as { data?: { id: string; name?: string; context_length?: number; max_context_length?: number }[] };
    return (j.data ?? []).map((m) => ({ id: m.id, name: m.name ?? m.id, window: m.context_length ?? m.max_context_length }));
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
            const info = ((await s.json()) as { model_info?: Record<string, unknown> }).model_info ?? {};
            const k = Object.keys(info).find((x) => x.endsWith(".context_length"));
            if (k && typeof info[k] === "number") window = info[k] as number;
          }
        } catch {
          /* the list still works without windows */
        }
        return { id: m.name, name: m.name, window };
      }),
    );
  }
  throw new Error(`no model list for ${p.kind}`);
}
