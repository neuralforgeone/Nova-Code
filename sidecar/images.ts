// Image attachments in model requests. Messages and checkpoints hold only an
// ImageRef (a file name under app data `chats/images/`, or `shots/` for a browser
// screenshot); the bytes are read here, when a provider's request body is built,
// and never kept.

import { readFileSync } from "node:fs";
import path from "node:path";
import { dataDir } from "./memory.ts";
import type { Attachment, ImageRef } from "./protocol.ts";
import { IMAGE_MAX, IMAGE_MIMES } from "./vision.ts";

/** Reads an image as base64, or null when it is gone or not allowed. */
export type ImageLoader = (ref: ImageRef) => string | null;

const FILE = /^[A-Za-z0-9_-]{1,64}\/\d{1,32}\.(png|jpg|gif|webp)$/;

export const imagePath = (file: string, dir?: "shots") => path.join(dataDir(), ...(dir === "shots" ? ["shots"] : ["chats", "images"]), ...file.split("/"));

export const readImage: ImageLoader = (ref) => {
  if (!FILE.test(ref.file) || !(IMAGE_MIMES as readonly string[]).includes(ref.mime)) return null;
  try {
    const b = readFileSync(imagePath(ref.file, ref.dir));
    return b.length <= IMAGE_MAX ? b.toString("base64") : null;
  } catch {
    return null;
  }
};

export const imagesOf = (atts: Attachment[]): ImageRef[] => atts.flatMap((a) => (a.image ? [a.image] : []));

/** What a model sees for an image it cannot get (a text-only model, or a file that is gone). */
export const imageNote = (ref: ImageRef, why: "model" | "missing") =>
  why === "model" ? `[image ${ref.name} not sent: this model does not take images]` : `[image ${ref.name} could not be attached: it is no longer on disk, or larger than 5 MB]`;

/** Anthropic Messages content: the images first, then the text. */
export function anthropicContent(text: string, images: ImageRef[], load: ImageLoader = readImage) {
  const out: ({ type: "image"; source: { type: "base64"; media_type: string; data: string } } | { type: "text"; text: string })[] = [];
  const notes: string[] = [];
  for (const r of images) {
    const data = load(r);
    if (data) out.push({ type: "image", source: { type: "base64", media_type: r.mime, data } });
    else notes.push(imageNote(r, "missing"));
  }
  out.push({ type: "text", text: notes.length ? `${notes.join("\n")}\n\n${text}` : text });
  return out;
}

/** OpenAI chat content: a string, or text and image_url parts when there are images. */
export function openaiContent(text: string, images: ImageRef[] | undefined, vision: boolean, load: ImageLoader = readImage) {
  if (!images?.length) return text;
  if (!vision) return `${images.map((r) => imageNote(r, "model")).join("\n")}\n\n${text}`;
  const parts: ({ type: "text"; text: string } | { type: "image_url"; image_url: { url: string } })[] = [];
  const notes: string[] = [];
  for (const r of images) {
    const data = load(r);
    if (data) parts.push({ type: "image_url", image_url: { url: `data:${r.mime};base64,${data}` } });
    else notes.push(imageNote(r, "missing"));
  }
  parts.unshift({ type: "text", text: notes.length ? `${notes.join("\n")}\n\n${text}` : text });
  return parts;
}

/** Ollama: base64 strings in `images`, or a note in the text for a text-only model. */
export function ollamaContent(text: string, images: ImageRef[] | undefined, vision: boolean, load: ImageLoader = readImage): { content: string; images?: string[] } {
  if (!images?.length) return { content: text };
  if (!vision) return { content: `${images.map((r) => imageNote(r, "model")).join("\n")}\n\n${text}` };
  const data: string[] = [];
  const notes: string[] = [];
  for (const r of images) {
    const d = load(r);
    if (d) data.push(d);
    else notes.push(imageNote(r, "missing"));
  }
  return { content: notes.length ? `${notes.join("\n")}\n\n${text}` : text, ...(data.length ? { images: data } : {}) };
}

/** Muse (MSP turn/start input): image parts, then the text; a note in the text for a text-only model. */
export function museContent(text: string, images: ImageRef[], vision: boolean, load: ImageLoader = readImage) {
  const parts: ({ type: "image"; base64Data: string; mediaType: string } | { type: "text"; text: string })[] = [];
  const notes: string[] = [];
  for (const r of images) {
    const data = vision ? load(r) : null;
    if (data) parts.push({ type: "image", base64Data: data, mediaType: r.mime });
    else notes.push(imageNote(r, vision ? "missing" : "model"));
  }
  parts.push({ type: "text", text: notes.length ? `${notes.join("\n")}\n\n${text}` : text });
  return parts;
}
