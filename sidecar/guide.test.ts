// Tests for file notes in one session, on a real folder and memory store.

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Guide } from "./guide.ts";
import { ProjectMap } from "./map.ts";
import { MemoryStore } from "./memory.ts";
import type { StartOptions } from "./protocol.ts";

let dir = "";
let root = "";
const write = (p: string, text: string) => {
  mkdirSync(path.dirname(path.join(root, p)), { recursive: true });
  writeFileSync(path.join(root, p), text);
};
const store = () => new MemoryStore(path.join(dir, "data"), root);
const note = (name: string, files: string[], o: { type?: string; body?: string } = {}) => store().save("project", { name, description: name, type: o.type ?? "project", body: o.body ?? `${name} body.`, files });
const guide = (o: Partial<StartOptions> = {}) => new Guide({ provider: { id: "l", kind: "openai" }, model: "m", window: 1000, effort: "high", approvals: "ask", root, compactAt: 0.85, map: { project: root }, memory: { project: root, read: true, write: true }, ...o });

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "nova-guide-"));
  root = path.join(dir, "project");
  mkdirSync(root);
  vi.stubEnv("NOVA_DATA_DIR", path.join(dir, "data", "agent"));
  write("src/basket.ts", '// The shopping basket.\nimport { priceOf } from "./price";\nexport function addToBasket() {}\n');
  write("src/price.ts", "// What an item costs.\nexport function priceOf() {}\n");
  execFileSync("git", ["init", "-q"], { cwd: root });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

describe("a file the agent opens", () => {
  it("brings its notes once, to the main agent and to each subagent", async () => {
    await note("Basket limit", ["src/basket.ts"], { body: "At most 50 items." });
    const g = guide();
    const first = await g.opened("src/basket.ts");
    expect(first).toEqual({ text: "Notes about these files, saved by the user or in earlier sessions:\n- Basket limit (project, about src/basket.ts): At most 50 items.", count: 1 });
    expect((await g.opened(path.join(root, "src", "basket.ts"))).count).toBe(0);
    expect((await g.opened("src/basket.ts", "agent-1")).count).toBe(1);
    expect((await g.opened("src/basket.ts", "agent-1")).count).toBe(0);
  });

  it("brings a note again after it was changed, and all of them after clear()", async () => {
    await note("Basket limit", ["src/basket.ts"], { body: "At most 50 items." });
    const g = guide();
    await g.opened("src/basket.ts");
    await note("Basket limit", ["src/basket.ts"], { body: "At most 60 items." });
    expect((await g.opened("src/basket.ts")).text).toContain("At most 60 items.");
    expect((await g.opened("src/basket.ts")).count).toBe(0);
    g.clear();
    expect((await g.opened("src/basket.ts")).count).toBe(1);
  });

  it("brings nothing without a note on it, from outside the project, or with memory off", async () => {
    await note("Basket limit", ["src/basket.ts"]);
    await store().save("project", { name: "Whole project", description: "d", type: "project", body: "b" });
    expect((await guide().opened("src/price.ts")).count).toBe(0);
    expect((await guide().opened(path.join(dir, "elsewhere.ts"))).count).toBe(0);
    expect((await guide().opened("")).count).toBe(0);
    expect((await guide({ memory: null }).opened("src/basket.ts")).count).toBe(0);
    expect((await guide({ memory: { project: root, read: false, write: true } }).opened("src/basket.ts")).count).toBe(0);
  });

  it("does not wait long for the map: the note comes without saying what changed", async () => {
    await note("Basket limit", ["src/basket.ts"]);
    vi.spyOn(ProjectMap.prototype, "at").mockReturnValue(new Promise(() => {}));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let got: { count: number } | undefined;
    void guide().opened("src/basket.ts").then((n) => (got = n));
    // Skips only the wait for the map.
    while (!got) {
      await vi.advanceTimersByTimeAsync(1000);
      await new Promise((r) => setImmediate(r));
    }
    vi.useRealTimers();
    expect(got.count).toBe(1);
  });
});

describe("notes with a message", () => {
  it("fills in what the files were, and says later that one is different", async () => {
    await note("Basket limit", ["src/basket.ts"]);
    const g = guide();
    expect((await g.notes(["src/basket.ts"], await g.view())).text).not.toContain("different");
    expect((await store().list())[0].seen).toHaveLength(1);
    write("src/basket.ts", "// The shopping basket, rewritten.\n");
    const later = guide();
    expect((await later.notes(["src/basket.ts"], await later.view())).text).toContain("Written when src/basket.ts was different, so check it.");
  });

  it("follows a file that moved, and writes that down", async () => {
    await note("Basket limit", ["src/basket.ts"]);
    await guide().notes([], await guide().view());
    mkdirSync(path.join(root, "src", "shop"));
    renameSync(path.join(root, "src", "basket.ts"), path.join(root, "src", "shop", "basket.ts"));
    const g = guide();
    const got = await g.notes(["src/shop/basket.ts"], await g.view());
    expect(got.count).toBe(1);
    expect((await store().list())[0].files).toEqual(["src/basket.ts", "src/shop/basket.ts"]);
  });

  it("writes nothing when memory is read-only", async () => {
    await note("Basket limit", ["src/basket.ts"]);
    const g = guide({ memory: { project: root, read: true, write: false } });
    expect((await g.notes(["src/basket.ts"], await g.view())).count).toBe(1);
    expect((await store().list())[0].seen).toBeUndefined();
  });

  it("brings a note on several files once, in the order of the files", async () => {
    await note("Both", ["src/*"]);
    await note("Price", ["src/price.ts"]);
    const g = guide();
    const got = await g.notes(["src/price.ts", "src/basket.ts"], await g.view());
    expect(got.count).toBe(2);
    expect(got.text.split("- Both").length).toBe(2);
  });
});

describe("the project_map tool", () => {
  it("answers for a path, also a full one, with the notes about the file", async () => {
    await note("Basket limit", ["src/basket.ts"], { body: "At most 50 items." });
    const g = guide();
    const want = ["src/basket.ts (3 lines): The shopping basket", "names: addToBasket:3", "uses: src/price.ts", "", "Notes about these files, saved by the user or in earlier sessions:", "- Basket limit (project, about src/basket.ts): At most 50 items."].join("\n");
    expect(await g.answer("src/basket.ts")).toEqual({ text: want, ok: true });
    expect(await g.answer(path.join(root, "src", "basket.ts"))).toEqual({ text: want, ok: true });
    // A note that was only asked for still comes when the file is opened.
    expect((await g.opened("src/basket.ts")).count).toBe(1);
  });

  it("does not take a long text for a path", async () => {
    const g = guide();
    await g.view();
    const began = performance.now();
    expect((await g.answer("a/".repeat(100_000))).text).toContain("No file fits");
    expect(performance.now() - began).toBeLessThan(2000);
  });

  it("answers for a folder and for words, without notes when memory is off", async () => {
    await note("Basket limit", ["src/basket.ts"]);
    const g = guide({ memory: null });
    expect((await g.answer("src")).text).toBe("src/ (2 files)\nsrc/basket.ts (3 lines): The shopping basket\nsrc/price.ts (2 lines): What an item costs");
    expect((await g.answer("shopping basket")).text).toContain("src/basket.ts (3 lines)");
    expect((await g.answer("src/basket.ts")).text).not.toContain("Notes");
  });
});
