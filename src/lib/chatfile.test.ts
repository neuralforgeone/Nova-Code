import { describe, expect, it } from "vitest";
import { createChatFile, dropChat, partKey } from "./chatfile";
import { restore, type Item } from "./thread";

/** A disk that counts what is written. */
function disk() {
  const files = new Map<string, string>();
  let wrote: string[] = [];
  let fail = "";
  return {
    files,
    wrote: () => wrote.splice(0),
    failOn: (s: string) => (fail = s),
    bytes: () => [...files.values()].reduce((a, s) => a + s.length, 0),
    chatLoad: async (k: string) => files.get(k) ?? null,
    chatSave: async (k: string, d: string) => {
      if (fail && k.includes(fail)) throw new Error("disk full");
      JSON.parse(d);
      files.set(k, d);
      wrote.push(k);
    },
    chatDrop: async (ks: string[]) => ks.forEach((k) => files.delete(k)),
  };
}

const step = (n: number, more: object = {}): Item => ({ k: "step", id: `s${n}`, kind: "run", target: `cmd ${n}`, state: "ok", meta: "done", detail: { kind: "run", command: `cmd ${n}`, output: `${n} `.repeat(4000), code: 0 }, ...more }) as Item;
const thread = (n: number) => Array.from({ length: n }, (_, i) => step(i));
const KEY = "session:s1";
const head = { sid: "s1", draft: "typed" };
const ids = (items: readonly Item[]) => items.map((i) => i.id);

/** Loads the chat as the app does. */
async function open(d: ReturnType<typeof disk>) {
  const f = createChatFile(d, KEY);
  const t = restore(await f.load());
  f.adopt(t.items);
  return { f, items: t.items };
}

describe("a chat on disk", () => {
  it("a short chat is one file in the format older versions read", async () => {
    const d = disk();
    const items = thread(5);
    await createChatFile(d, KEY).save(head, items);
    expect([...d.files.keys()]).toEqual([KEY]);
    const raw = JSON.parse(d.files.get(KEY)!);
    expect(raw).toMatchObject({ v: 2, sid: "s1", draft: "typed" });
    expect(raw.parts).toBeUndefined();
    expect(raw.items).toEqual(JSON.parse(JSON.stringify(items)));
  });

  it("a long chat comes back whole, and a new item writes only the small file", async () => {
    const d = disk();
    const f = createChatFile(d, KEY);
    let items = thread(300);
    await f.save(head, items);
    const all = d.wrote();
    expect(all.length).toBeGreaterThan(5);
    expect(all.at(-1)).toBe(KEY);
    expect((await open(d)).items).toEqual(items);
    for (let n = 300; n < 310; n++) {
      items = [...items, step(n)];
      await f.save(head, items);
    }
    const wrote = d.wrote();
    expect(wrote.filter((k) => k === KEY)).toHaveLength(10);
    expect(wrote.length).toBeLessThan(13);
    expect(d.files.get(KEY)!.length).toBeLessThan(900_000);
    expect(ids((await open(d)).items)).toEqual(ids(items));
  });

  it("goes on after a restart without writing the old parts again", async () => {
    const d = disk();
    await createChatFile(d, KEY).save(head, thread(300));
    d.wrote();
    const { f, items } = await open(d);
    await f.save(head, [...items, step(300)]);
    expect(d.wrote()).toEqual([KEY]);
  });

  it("an old item that changes writes its own part again, and the old file goes", async () => {
    const d = disk();
    const f = createChatFile(d, KEY);
    const items = thread(300);
    await f.save(head, items);
    const files = d.files.size;
    d.wrote();
    const next = items.map((i) => (i.id === "s3" ? { ...i, meta: "changed" } : i)) as Item[];
    await f.save(head, next);
    expect(d.wrote()).toHaveLength(2);
    expect(d.files.size).toBe(files);
    expect((await open(d)).items[3]).toMatchObject({ meta: "changed" });
  });

  it("a rewind takes the later parts away", async () => {
    const d = disk();
    const f = createChatFile(d, KEY);
    const items = thread(300);
    await f.save(head, items);
    const files = d.files.size;
    await f.save(head, items.slice(0, 120));
    expect(d.files.size).toBeLessThan(files);
    expect(ids((await open(d)).items)).toEqual(ids(items.slice(0, 120)));
    await f.save(head, []);
    expect([...d.files.keys()]).toEqual([KEY]);
    expect((await open(d)).items).toEqual([]);
  });

  it("a crash or a full disk in the middle loses nothing that was saved", async () => {
    const d = disk();
    const f = createChatFile(d, KEY);
    const items = thread(300);
    await f.save(head, items);
    const before = new Map(d.files);
    // The parts go through, the chat's own file does not.
    const real = d.chatSave;
    d.chatSave = async (k, t) => (k === KEY ? Promise.reject(new Error("disk full")) : real(k, t));
    const grown = [...items, ...Array.from({ length: 200 }, (_, i) => step(300 + i))];
    await expect(f.save(head, grown)).rejects.toThrow("disk full");
    expect(new Map(d.files)).toEqual(before);
    expect(ids((await open(d)).items)).toEqual(ids(items));
    d.chatSave = real;
    await f.save(head, grown);
    expect(ids((await open(d)).items)).toEqual(ids(grown));
  });

  it("what still runs stays in the small file, and a missing part is said", async () => {
    const d = disk();
    const f = createChatFile(d, KEY);
    const items = thread(300).map((i) => (i.id === "s40" ? { ...i, state: "run" } : i)) as Item[];
    await f.save(head, items);
    // Everything from the running step on.
    expect(ids(JSON.parse(d.files.get(KEY)!).items)).toEqual(ids(items).slice(-263));
    const done = thread(300);
    await f.save(head, done);
    const part = [...d.files.keys()].find((k) => k.includes("#"))!;
    d.files.delete(part);
    const back = (await open(d)).items;
    expect(back.some((i) => i.k === "note" && i.text.includes("missing or damaged"))).toBe(true);
    expect(ids(back)).toContain("s299");
  });

  it("deleting a chat removes its parts", async () => {
    const d = disk();
    await createChatFile(d, KEY).save(head, thread(300));
    d.files.set(partKey("session:s2", "x"), "[]");
    await dropChat(d, KEY);
    expect([...d.files]).toEqual([[partKey("session:s2", "x"), "[]"], [KEY, "{}"]].sort());
  });

  it("a save of a 30 MB chat takes a moment, not a tenth of a second", async () => {
    const d = disk();
    const f = createChatFile(d, KEY);
    let items = thread(3000);
    await f.save(head, items);
    expect(d.bytes()).toBeGreaterThan(30e6);
    const t = performance.now();
    for (let n = 0; n < 20; n++) await f.save(head, (items = [...items, step(3000 + n)]));
    expect((performance.now() - t) / 20).toBeLessThan(40);
  });
});
