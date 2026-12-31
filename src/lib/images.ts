// Image attachments: copying a picked or pasted image into the session's images folder
// (src-tauri/src/images.rs), thumbnails, and checks before sending. The sidecar reads
// the files itself; the thread and the chat file only hold their names.

import type { Attachment, ImageRef, ProviderKind } from "../../sidecar/protocol.ts";
import { IMAGE_LIMIT, IMAGE_MAX, IMAGE_MIMES, takesImages } from "../../sidecar/vision.ts";

export { IMAGE_EXTS, IMAGE_LIMIT, IMAGE_MAX, takesImages } from "../../sidecar/vision.ts";

/** An image waiting in the composer (already saved under the session). */
export interface PendingImage extends ImageRef {
  size: number;
  /** Data URL for the chip's thumbnail. */
  url: string;
}

async function invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import("@tauri-apps/api/core");
  try {
    return await invoke<T>(cmd, args);
  } catch (e) {
    throw new Error(typeof e === "string" ? e : e instanceof Error ? e.message : String(e));
  }
}

export const imageApi = {
  /** Copies a file from the open dialog. */
  import: (sid: string, path: string) => invoke<PendingImage>("image_import", { sid, path }),
  /** Saves pasted bytes (base64). */
  paste: (sid: string, name: string, data64: string) => invoke<PendingImage>("image_paste", { sid, name, data64 }),
  read: (file: string) => invoke<string>("image_read", { file }),
  /** A local picture as a data URL. */
  show: (path: string) => invoke<string>("image_show", { path }),
  delete: (file: string) => invoke<void>("image_delete", { file }),
};

/** English reason a pasted file cannot be attached (an i18n key), or null. */
export function imageProblem(mime: string, size: number): string | null {
  if (!(IMAGE_MIMES as readonly string[]).includes(mime)) return "Only PNG, JPEG, GIF and WebP images can be attached.";
  if (size > IMAGE_MAX) return "The image is larger than 5 MB.";
  return null;
}

/** Room left for images in this message. */
export const imageRoom = (pending: number) => Math.max(0, IMAGE_LIMIT - pending);

/**
 * Why the message cannot go with its images, or null. The images are never
 * dropped without a word: a model without vision blocks the send with a note.
 */
export function imageBlock(images: number, model: { kind: ProviderKind; id: string } | null, manyRuns: boolean): "model" | "runs" | null {
  if (!images) return null;
  if (manyRuns) return "runs";
  if (model && !takesImages(model.kind, model.id)) return "model";
  return null;
}

/** The sidecar attachment for a pending image: a reference, no bytes. */
export const imageAttachment = (p: ImageRef): Attachment => ({ path: p.name, text: "", image: { file: p.file, mime: p.mime, name: p.name, ...(p.dir ? { dir: p.dir } : {}) } });

/** A browser screenshot (app data shots/<sid>/<n>.png) as an image reference. */
export const shotRef = (file: string): ImageRef => ({ file, mime: "image/png", name: file.split("/").pop() ?? "screenshot.png", dir: "shots" });

/** Base64 of a pasted file, without the data URL prefix. */
export function fileBase64(f: Blob): Promise<string> {
  return new Promise((ok, fail) => {
    const r = new FileReader();
    r.onload = () => ok(String(r.result).replace(/^data:[^,]*,/, ""));
    r.onerror = () => fail(r.error ?? new Error("could not read the image"));
    r.readAsDataURL(f);
  });
}

/** Thumbnails for thread messages, read once per file. */
const cache = new Map<string, Promise<string>>();
export function imageUrl(file: string): Promise<string> {
  let p = cache.get(file);
  if (!p) {
    p = imageApi.read(file).catch(() => "");
    cache.set(file, p);
    // Keep the newest few; older ones are read again when shown.
    if (cache.size > 40) cache.delete(cache.keys().next().value!);
  }
  return p;
}
/** A thumbnail already in hand (the chip's) so the thread shows it at once. */
export const rememberImage = (file: string, url: string) => void cache.set(file, Promise.resolve(url));

/** Dev builds only (window.__novaTestImage): attaches a drawn test image to the open chat, no dialog or clipboard. */
export async function devTestImage(app: { sessions: { currentId(): string | null; chat(id: string): { sid: string; addImage(im: PendingImage): void } | undefined } }) {
  const chat = app.sessions.chat(app.sessions.currentId() ?? "");
  if (!chat) throw new Error("open a session first");
  const c = document.createElement("canvas");
  c.width = 240;
  c.height = 140;
  const g = c.getContext("2d")!;
  g.fillStyle = "#1d4ed8";
  g.fillRect(0, 0, 240, 140);
  g.fillStyle = "#fff";
  g.font = "20px sans-serif";
  g.fillText("NovaCode test", 50, 78);
  const data = c.toDataURL("image/png").replace(/^data:[^,]*,/, "");
  chat.addImage(await imageApi.paste(chat.sid, "test-image.png", data));
}
