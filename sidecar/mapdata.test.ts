// Tests what the Map tab gets.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProjectMap, type MapFile, type MapView } from "./map.ts";
import { mapData } from "./mapdata.ts";
import { MemoryStore, type Memory } from "./memory.ts";
import type { AgentEvent } from "./protocol.ts";
import { Session } from "./session.ts";

/** Ids that differ in the first 12 characters. */
const id = (n: number) => `${n.toString(16).padStart(12, "0")}${"0".repeat(28)}`;
const file = (p: string, n: number, uses: string[] = []): MapFile => ({ path: p, id: id(n), lines: 3, say: `about ${p}`, names: [], exported: 0, links: [], head: "", words: "", total: 0, uses, usedBy: [] });
const viewOf = (files: MapFile[], cut = false): MapView => ({ files: new Map(files.map((f) => [f.path, f])), commits: [], read: 0, cut });
const note = (o: Partial<Memory> & Pick<Memory, "file">): Memory => ({ name: o.file, description: "", type: "project", body: "", scope: "project", ...o });

describe("mapData", () => {
  const view = viewOf([file("src/b.ts", 2, ["src/a.ts"]), file("src/a.ts", 1, ["src/b.ts", "src/a.ts", "gone/x.ts"])], true);

  it("sorts the files by path and gives their links as numbers", () => {
    const d = mapData(view, []);
    expect(d.files.map((f) => f.path)).toEqual(["src/a.ts", "src/b.ts"]);
    expect(d.files[0]).toEqual({ path: "src/a.ts", lines: 3, say: "about src/a.ts", uses: [1] });
    expect(d.files[1].uses).toEqual([0]);
    expect(d.cut).toBe(true);
    expect(d.notes).toEqual([]);
  });

  it("keeps the project's notes in the order given, with the numbers of their files", () => {
    const d = mapData(view, [
      note({ file: "global.md", scope: "global", body: "x" }),
      note({ file: "b.md", name: "B note", files: ["src/b.ts"], body: "about b" }),
      note({ file: "whole.md", name: "Whole", body: "all" }),
      note({ file: "a.md", name: "A and missing", files: ["src/a.ts", "nope.ts"], body: "a", description: "d", type: "reference" }),
    ]);
    expect(d.notes.map((n) => n.file)).toEqual(["b.md", "whole.md", "a.md"]);
    expect(d.notes[0]).toEqual({ file: "b.md", name: "B note", description: "", type: "project", body: "about b", files: ["src/b.ts"], on: [1], changed: [] });
    expect(d.notes[1]).toEqual(expect.objectContaining({ files: [], on: [] }));
    expect(d.notes[2]).toEqual(expect.objectContaining({ files: ["src/a.ts", "nope.ts"], on: [0], type: "reference", description: "d" }));
  });

  it("an exact file means only that file; a folder or a pattern means the files in it", () => {
    const v = viewOf([file("lib", 1), file("lib/x.ts", 2), file("src/a.ts", 3)]);
    const on = (...files: string[]) => mapData(v, [note({ file: "n.md", files })]).notes[0].on;
    expect(on("lib")).toEqual([0]);
    expect(on("src")).toEqual([2]);
    expect(on("*.ts")).toEqual([1, 2]);
    expect(on("src/*")).toEqual([2]);
    expect(on("nope")).toEqual([]);
  });

  it.runIf(process.platform === "win32" || process.platform === "darwin")("on Windows and macOS a path may differ in case", () => {
    const d = mapData(viewOf([file("src/a.ts", 1)]), [note({ file: "n.md", files: ["SRC/A.ts"] })]);
    expect(d.notes[0].on).toEqual([0]);
  });

  it("follows a file that moved, as a message does, and writes nothing", () => {
    const v = viewOf([file("src/new.ts", 7), file("src/other.ts", 8)]);
    const m = note({ file: "m.md", files: ["src/old.ts"], seen: [id(7)] });
    const d = mapData(v, [m]);
    expect(d.notes[0]).toEqual(expect.objectContaining({ files: ["src/old.ts"], on: [0], changed: [] }));
    expect(m.files).toEqual(["src/old.ts"]);
  });

  it("names the files whose content differs from when the note was written", () => {
    const v = viewOf([file("src/a.ts", 1), file("src/b.ts", 2)]);
    const d = mapData(v, [note({ file: "n.md", files: ["src/a.ts", "src/b.ts"], seen: [id(1)] })]);
    expect(d.notes[0]).toEqual(expect.objectContaining({ on: [0, 1], changed: [1] }));
    expect(mapData(v, [note({ file: "p.md", files: ["src/a.ts"] })]).notes[0].changed).toEqual([]);
  });

  it("handles 300 notes on exact files of 20,000 files in under 300 ms", () => {
    const at = (j: number) => `d${j % 900}/f${j}.ts`;
    const v = viewOf(Array.from({ length: 20_000 }, (_, j) => file(at(j), j + 1)));
    const memories = Array.from({ length: 300 }, (_, i) => note({ file: `n${i}.md`, files: [at(i * 66)], seen: [id(i * 66 + 1)] }));
    const began = performance.now();
    const d = mapData(v, memories);
    expect(performance.now() - began).toBeLessThan(300);
    expect(d.notes).toHaveLength(300);
    expect(d.notes[5].on).toEqual([d.files.findIndex((f) => f.path === at(330))]);
  });
});

describe("the map command", () => {
  let dir = "";
  let root = "";
  let out: AgentEvent[] = [];

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "nova-mapdata-"));
    root = path.join(dir, "project");
    mkdirSync(path.join(root, "src"), { recursive: true });
    writeFileSync(path.join(root, "src", "basket.ts"), "// The shopping basket.\nexport const basket = 1;\n");
    writeFileSync(path.join(root, "src", "price.ts"), "// What an item costs.\nexport const price = 2;\n");
    execFileSync("git", ["init", "-q"], { cwd: root });
    process.env.NOVA_DATA_DIR = path.join(dir, "data", "agent");
    out = [];
  });
  afterEach(() => {
    vi.restoreAllMocks();
    delete process.env.NOVA_DATA_DIR;
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });

  const ask = (msg = "m1") => new Session("map", (_sid, e) => out.push(e)).handle({ c: "map", id: msg, project: root, root });
  const answer = () => out[0] as Extract<AgentEvent, { t: "map" }>;

  it("answers with the files and the project's notes", async () => {
    const store = new MemoryStore(path.join(dir, "data"), root);
    await store.save("project", { name: "Basket limit", description: "limit", type: "project", body: "At most 50 items.", files: ["src/basket.ts"] });
    await store.save("global", { name: "Tabs", description: "tabs", type: "user", body: "Tabs." });
    await ask();
    expect(out).toHaveLength(1);
    expect(answer()).toMatchObject({ t: "map", id: "m1" });
    expect(answer().error).toBeUndefined();
    expect(answer().data?.files.map((f) => f.path)).toEqual(["src/basket.ts", "src/price.ts"]);
    expect(answer().data?.notes.map((n) => [n.name, n.on])).toEqual([["Basket limit", [0]]]);
  });

  it("answers with the error when the map cannot be read", async () => {
    vi.spyOn(ProjectMap.prototype, "at").mockRejectedValueOnce(new Error("disk on fire"));
    await ask("m2");
    expect(out).toEqual([{ t: "map", id: "m2", error: "disk on fire" }]);
  });

  it("answers with the files and no notes when the memories cannot be read", async () => {
    vi.spyOn(MemoryStore.prototype, "list").mockRejectedValueOnce(new Error("no access"));
    await ask();
    expect(answer().data?.files).toHaveLength(2);
    expect(answer().data?.notes).toEqual([]);
  });
});
