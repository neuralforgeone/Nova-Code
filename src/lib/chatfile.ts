// A chat on disk. A long one is saved in parts: finished items go into files that are written once,
// and the chat's own file holds the newest items and the list of parts. Without that a chat of
// 30 MB was written again every second or two while an agent worked.

import type { AgentApi } from "./agentapi";
import { persistItem, type Item } from "./thread";

/** Characters in a part. */
const PART = 400_000;
/** The newest items stay out of parts: they still change. */
const NEWEST = 20;

interface Part {
  id: string;
  items: readonly Item[];
}

export const partKey = (key: string, id: string) => `${key}#${id}`;
const newId = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);

/** Will this item stay as it is? */
const finished = (i: Item) => !(i.k === "approval" || (i.k === "step" && i.state === "run") || (i.k === "text" && i.open) || (i.k === "question" && !i.done) || (i.k === "site" && !i.decision));

/** A part's items, or null when its file is missing or damaged. */
function listOf(text: string | null): Item[] | null {
  try {
    const v: unknown = JSON.parse(text ?? "null");
    return Array.isArray(v) ? (v as Item[]) : null;
  } catch {
    return null;
  }
}

type Api = Pick<AgentApi, "chatLoad" | "chatSave" | "chatDrop">;

export function createChatFile(api: Api, key: string) {
  let parts: Part[] = [];
  /** The newest items as text, so a save only makes text of what changed. */
  let texts = new Map<Item, string>();

  /** The chat as one object, or null when there is none. Throws when a file cannot be read or does not parse. */
  async function load(): Promise<Record<string, unknown> | null> {
    const text = await api.chatLoad(key);
    const raw = (text ? JSON.parse(text) : null) as Record<string, unknown> | null;
    parts = [];
    if (!raw || !Array.isArray(raw.parts)) return raw;
    const ids = raw.parts.filter((p): p is string => typeof p === "string");
    const lists = await Promise.all(ids.map((id) => api.chatLoad(partKey(key, id)).then(listOf)));
    parts = ids.flatMap((id, k) => (lists[k] ? [{ id, items: lists[k] }] : []));
    const lost = (id: string) => ({ k: "note", id: `lost-${id}`, text: "A part of this chat is missing or damaged on disk." }) as Item;
    return { ...raw, items: [...lists.flatMap((l, k) => l ?? [lost(ids[k])]), ...(Array.isArray(raw.items) ? raw.items : [])] };
  }

  /** After a load: the items as the thread holds them, so the next save knows which parts still fit. */
  function adopt(items: readonly Item[]) {
    let at = 0;
    for (const p of parts) {
      const now = items.slice(at, at + p.items.length);
      // Not the same items in the same places: the next save cuts the parts anew.
      if (now.length !== p.items.length || now.some((x, i) => x.id !== p.items[i].id)) break;
      p.items = now;
      at += now.length;
    }
  }

  /** Saves the chat: `head` is everything but the items. */
  async function save(head: Record<string, unknown>, items: readonly Item[]): Promise<void> {
    const before = parts;
    const kept: Part[] = [];
    const drop = async (ps: Part[]) => void (ps.length && (await api.chatDrop?.(ps.map((p) => partKey(key, p.id))).catch(() => {})));
    try {
      await put(head, items, kept);
    } catch (e) {
      // The file on disk does not name the new parts.
      await drop(kept.filter((p) => !before.includes(p)));
      throw e;
    }
    parts = kept;
    // Only now: until here the file on disk still named them.
    await drop(before.filter((p) => !kept.includes(p)));
  }

  async function put(head: Record<string, unknown>, items: readonly Item[], kept: Part[]): Promise<void> {
    let at = 0;
    for (const p of parts) {
      const now = items.slice(at, at + p.items.length);
      const fits = now.length === p.items.length && now.every((x, i) => x.id === p.items[i].id && finished(x));
      if (!fits) break;
      // One of its items changed: this part alone is written again.
      if (now.some((x, i) => x !== p.items[i])) kept.push(await write(now));
      else kept.push(p);
      at += now.length;
    }
    const next = new Map<Item, string>();
    const textOf = (i: Item) => {
      let t = next.get(i) ?? texts.get(i);
      if (t === undefined) t = JSON.stringify(persistItem(i));
      next.set(i, t);
      return t;
    };
    let size = 0;
    for (let i = at; i < items.length - NEWEST && finished(items[i]); i++) {
      size += textOf(items[i]).length;
      if (size < PART) continue;
      kept.push(await write(items.slice(at, i + 1), textOf));
      for (const x of items.slice(at, i + 1)) next.delete(x);
      at = i + 1;
      size = 0;
    }
    const rest = items.slice(at).filter((i) => i.k !== "approval").map(textOf);
    const top = JSON.stringify({ v: kept.length ? 3 : 2, ...head, ...(kept.length ? { parts: kept.map((p) => p.id) } : {}) });
    await api.chatSave(key, `${top.slice(0, -1)},"items":[${rest.join(",")}]}`);
    texts = next;
  }

  async function write(items: readonly Item[], textOf = (i: Item) => JSON.stringify(persistItem(i))): Promise<Part> {
    const id = newId();
    await api.chatSave(partKey(key, id), `[${items.map(textOf).join(",")}]`);
    return { id, items };
  }

  return { load, adopt, save };
}

/** Empties the file of a deleted chat and removes its parts. */
export async function dropChat(api: Api, key: string): Promise<void> {
  const raw = await api.chatLoad(key).then((t) => JSON.parse(t ?? "null") as { parts?: unknown } | null).catch(() => null);
  await api.chatSave(key, "{}");
  const ids = Array.isArray(raw?.parts) ? raw.parts.filter((p): p is string => typeof p === "string") : [];
  if (ids.length) await api.chatDrop?.(ids.map((id) => partKey(key, id))).catch(() => {});
}
