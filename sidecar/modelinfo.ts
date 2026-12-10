// What a model id says about the model, for providers whose model list leaves it out.
// Shared by the sidecar (model lists) and the UI (provider cards, the model picker).

/**
 * Context windows a provider documents but does not report in its model list. The last
 * step of detection, after the list's own fields and the provider's own endpoints.
 */
export function knownWindow(id: string): number | undefined {
  // "meta/muse-spark-1.3" in the Muse app, "muse-spark-1.3" on the Meta Model API.
  const name = id.slice(id.lastIndexOf("/") + 1);
  // Meta documents 1,048,576 tokens for its Muse chat models (Spark, Ember, Wonder and the -contributor variants).
  if (/^muse-(spark|ember|wonder)/i.test(name)) return 1_048_576;
  return undefined;
}

/** A window field, under any of the names OpenAI-compatible model lists use. */
export function windowField(m: Record<string, unknown>): number | undefined {
  const top = (m.top_provider ?? {}) as Record<string, unknown>;
  const limits = (m.limits ?? {}) as Record<string, unknown>;
  for (const v of [m.context_length, m.context_window, m.max_context_length, m.max_context, m.max_input_tokens, m.max_model_len, m.input_token_limit, top.context_length, limits.max_input_tokens, limits.context_window])
    if (typeof v === "number" && Number.isFinite(v) && v > 0) return Math.round(v);
  return undefined;
}

/** Image, voice, transcription, embedding, speech and segmentation models cannot run a chat. */
export const isChatModel = (id: string) => !/image|voice|transcri|embed|tts|whisper|(^|[-_/.])sam([-_.\d]|$)/i.test(id);

/** Meta's models that take the "max" effort (muse-wonder-1.0, muse-spark-1.3, muse-ember-1.x); not
 * muse-spark-1.2, 1.1 or 1.3-contributor (dev.meta.ai/docs/choose-a-model). */
export const takesMax = (id: string) => /(^|\/)muse-(wonder|ember|spark-1\.3)/i.test(id) && !isContributor(id);

/** Meta's contributor tier: cheaper, and Meta may use the prompts for training. */
export const isContributor = (id: string) => /-contributor($|[-_.])/i.test(id);

/** "200k", "1M": a window as it reads in the UI. */
export const fmtWindow = (n: number) => (n >= 1_000_000 ? `${Math.round(n / 100_000) / 10}M` : `${Math.round(n / 1000)}k`);
