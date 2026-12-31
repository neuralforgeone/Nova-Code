// Images in model requests. Messages hold only file names; bytes are read when a request is built.

import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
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

/** Tool pictures kept per session. */
const KEEP = 30;
/** Attached images have 16 digits, so they are never deleted here. */
const KEPT = /^\d{17}\./;
let seq = 0;

/** File ending from the first bytes. */
function kindOf(b: Buffer): string | null {
  if (b.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))) return "png";
  if (b.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return "jpg";
  const head = b.toString("latin1", 0, 12);
  return head.startsWith("GIF8") ? "gif" : /^RIFF.{4}WEBP$/s.test(head) ? "webp" : null;
}

/** Saves a picture from a tool (base64) and returns its file name, or null. */
export function keepPicture(sid: string, data64: string): string | null {
  const b = Buffer.from(data64, "base64");
  const ext = b.length <= IMAGE_MAX ? kindOf(b) : null;
  if (!ext || !/^[A-Za-z0-9_-]{1,64}$/.test(sid)) return null;
  const file = `${sid}/${Date.now()}${String(seq++ % 10_000).padStart(4, "0")}.${ext}`;
  const folder = path.dirname(imagePath(file));
  try {
    mkdirSync(folder, { recursive: true });
    writeFileSync(imagePath(file), b);
    for (const old of readdirSync(folder).filter((f) => KEPT.test(f)).sort().slice(0, -KEEP)) rmSync(path.join(folder, old), { force: true });
    return file;
  } catch {
    return null;
  }
}

/** Result line for a step with pictures. */
export const picturesMeta = (n: number) => (n > 1 ? `${n} pictures` : "picture");
/** Most pictures shown on one step. */
export const PICTURES = 6;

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
