// Which models take images, shared by the UI (the note before sending) and the
// sidecar (what goes into the request). Pure: no Node imports.

import type { ProviderKind } from "./protocol.ts";

/** Largest image NovaCode attaches; the Rust side checks the same. */
export const IMAGE_MAX = 5 * 1024 * 1024;
/** Images per message. */
export const IMAGE_LIMIT = 10;
export const IMAGE_MIMES = ["image/png", "image/jpeg", "image/gif", "image/webp"] as const;
export const IMAGE_EXTS = ["png", "jpg", "jpeg", "gif", "webp"];

const VISION = [
  /gpt-4o/,
  /gpt-4\.1/,
  /gpt-4-turbo/,
  /gpt-4-vision/,
  /gpt-5/,
  /(^|[/:])o[134](-|$)/,
  /chatgpt-4o/,
  /gemini/,
  /claude/,
  /vision/,
  /(^|[^a-z])vl([^a-z]|$)/,
  /qwen[\d.]*-?vl/,
  /qvq/,
  /llava/,
  /pixtral/,
  /llama-?4/,
  /gemma-?3(?![\d.]*[:-]1b)/,
  /minicpm-v/,
  /moondream/,
  /mistral-small-?3\.[12]/,
  /mistral-medium/,
  /grok-(2-vision|4)/,
  /phi-?3\.5-vision|phi-?4-multimodal/,
  /internvl/,
  // Meta documents text, image, video, audio and PDF input for Muse Wonder, Spark and Ember,
  // contributor variants included (dev.meta.ai/docs/choose-a-model).
  /(^|[/:])muse-(spark|ember|wonder)/,
];

/**
 * By provider kind and model id, with no per-model setting. Every Claude model
 * takes images; OpenAI-compatible, Ollama and Muse app ids must match a vision
 * family above ("meta/muse-spark-1.3" in the Muse app). Of the scripted models
 * only "scripted-demo" does, so the text-only note can be seen without a key.
 */
export function takesImages(kind: ProviderKind | undefined, model: string | undefined): boolean {
  const id = (model ?? "").toLowerCase();
  if (kind === "anthropic") return true;
  if (kind === "scripted") return id === "scripted-demo";
  if (kind === "openai" || kind === "ollama" || kind === "muse") {
    // o1-mini, o1-preview and o3-mini take no images.
    if (/(^|[/:])(o1-(mini|preview)|o3-mini)/.test(id)) return false;
    return VISION.some((r) => r.test(id));
  }
  return false;
}
