// Context windows from each provider's model list, with fixture responses (no network).
import { describe, expect, it } from "vitest";
import { listModels, type Fetch } from "./adapters.ts";
import { museModels } from "./muse.ts";

/** Routes by URL; the first route whose text is in the URL answers. Records every call. */
function fixture(routes: [string, (init?: RequestInit) => unknown][]): Fetch & { urls: string[] } {
  const urls: string[] = [];
  const f = (async (url: string | URL, init?: RequestInit) => {
    urls.push(String(url));
    const r = routes.find(([k]) => String(url).includes(k));
    return r ? Response.json(r[1](init)) : new Response("not found", { status: 404 });
  }) as Fetch & { urls: string[] };
  f.urls = urls;
  return f;
}

describe("context windows per provider", () => {
  it("OpenAI-compatible lists: any common window field; nothing extra asked of a remote provider", async () => {
    const f = fixture([["/models", () => ({ data: [{ id: "a", context_length: 200_000 }, { id: "b", top_provider: { context_length: 65_536 } }, { id: "c" }] })]]);
    const m = await listModels({ id: "or", kind: "openai", baseUrl: "https://openrouter.example/api/v1", key: "k" }, f);
    expect(m.map((x) => x.window)).toEqual([200_000, 65_536, undefined]);
    expect(f.urls.some((u) => u.includes("/api/v0/"))).toBe(false);
  });

  it("OpenAI with no window field and no documented value keeps the fallback (undefined here, 128k in the UI)", async () => {
    const f = fixture([["/models", () => ({ data: [{ id: "gpt-6" }, { id: "gpt-6-mini" }] })]]);
    expect((await listModels({ id: "openai", kind: "openai", baseUrl: "https://api.openai.example/v1", key: "k" }, f)).map((x) => x.window)).toEqual([undefined, undefined]);
  });

  it("LM Studio on this computer: windows from /api/v0/models (loaded length first)", async () => {
    const f = fixture([
      ["/api/v0/models", () => ({ data: [{ id: "qwen3-14b", loaded_context_length: 16_384, max_context_length: 40_960 }, { id: "gemma-3-12b", max_context_length: 131_072 }] })],
      ["/v1/models", () => ({ data: [{ id: "qwen3-14b" }, { id: "gemma-3-12b" }, { id: "other" }] })],
    ]);
    const m = await listModels({ id: "lmstudio", kind: "openai", baseUrl: "http://localhost:1234/v1" }, f);
    expect(m.map((x) => [x.id, x.window])).toEqual([["qwen3-14b", 16_384], ["gemma-3-12b", 131_072], ["other", undefined]]);
  });

  it("Ollama: the architecture's context_length, and a Modelfile num_ctx wins", async () => {
    const f = fixture([
      ["/api/tags", () => ({ models: [{ name: "llama3.3:70b" }, { name: "qwen3:8b" }] })],
      [
        "/api/show",
        (init) => {
          const model = JSON.parse(String(init?.body)).model;
          return model === "qwen3:8b"
            ? { model_info: { "qwen3.context_length": 40_960 }, parameters: "temperature 0.6\nnum_ctx 8192\nstop <|im_end|>" }
            : { model_info: { "llama.context_length": 131_072 }, parameters: "stop <|eot_id|>" };
        },
      ],
    ]);
    const m = await listModels({ id: "ollama", kind: "ollama", baseUrl: "http://localhost:11434" }, f);
    expect(m.map((x) => [x.id, x.window])).toEqual([["llama3.3:70b", 131_072], ["qwen3:8b", 8192]]);
  });

  it("Anthropic: max_input_tokens or a context field from the list, else the documented window", async () => {
    const f = fixture([
      ["api.anthropic.com/v1/models", () => ({ data: [{ id: "claude-opus-5-5", max_input_tokens: 1_000_000 }, { id: "claude-x", context_window: 300_000 }, { id: "claude-haiku-4-5" }, { id: "claude-fable-5-2" }, { id: "claude-sonnet-4-5-20250929" }], has_more: false })],
    ]);
    const m = await listModels({ id: "anthropic", kind: "anthropic", key: "k" }, f);
    expect(m.map((x) => [x.id, x.window])).toEqual([["claude-opus-5-5", 1_000_000], ["claude-x", 300_000], ["claude-haiku-4-5", 200_000], ["claude-fable-5-2", 1_000_000], ["claude-sonnet-4-5-20250929", 200_000]]);
  });

  it("Meta: no window field, so the documented 1,048,576 for its Muse chat models; a reported field still wins", async () => {
    const f = fixture([["/models", () => ({ data: [{ id: "muse-spark-1.3" }, { id: "muse-ember-1.0" }, { id: "muse-wonder-1.0" }, { id: "muse-image-1.0" }, { id: "muse-spark-1.4", context_length: 2_097_152 }] })]]);
    expect((await listModels({ id: "meta", kind: "openai", baseUrl: "https://api.meta.example/v1", key: "LLM_x" }, f)).map((x) => x.window)).toEqual([1_048_576, 1_048_576, 1_048_576, undefined, 2_097_152]);
  });

  it("The Muse app: model/list's contextLimit, else the documented value", () => {
    const r = { models: [{ modelId: "local/q", displayLabel: "Q", contextLimit: 65_536 }, { modelId: "meta/muse-ember-1.0" }, { modelId: "local/x" }] };
    expect(museModels(r)).toEqual([
      { id: "local/q", name: "Q", window: 65_536 },
      { id: "meta/muse-ember-1.0", name: "meta/muse-ember-1.0", window: 1_048_576 },
      { id: "local/x", name: "local/x", window: undefined },
    ]);
  });
});
