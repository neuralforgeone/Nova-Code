// Tests for file notes: the format, the index and the store.

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MEMORY_TOOL, MemoryStore, fileList, format, memoryDirs, parse } from "./memory.ts";

let dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(path.join(tmpdir(), "nova-notes-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
});

describe("file lists", () => {
  it("cleans paths: forward slashes, no ./ in front, no slash at the end, each once, empty ones dropped", () => {
    expect(fileList("src\\lib\\rows.ts, ./src/a.ts,, src/styles/, src/a.ts , ./ , ")).toEqual(["src/lib/rows.ts", "src/a.ts", "src/styles"]);
    expect(fileList("")).toEqual([]);
    expect(fileList(" , ,")).toEqual([]);
  });
  it("keeps 20 paths at most", () => {
    const many = Array.from({ length: 25 }, (_, i) => `src/f${i}.ts`).join(",");
    expect(fileList(many)).toHaveLength(20);
    expect(fileList(many)[19]).toBe("src/f19.ts");
  });
  it("turns a line break in a path into a space", () => {
    expect(fileList("src/a\r\nb.ts, src/c.ts")).toEqual(["src/a b.ts", "src/c.ts"]);
  });
});

describe("front matter with files", () => {
  it("writes files and seen after the type, and reads them back", () => {
    const t = format({ name: "Row heights", description: "measured", type: "project", body: "Rows are measured.", files: ["src/lib/rows.ts", "src/styles/*"], seen: ["3f2a", "9b1c"] });
    expect(t).toBe("---\nname: Row heights\ndescription: measured\ntype: project\nfiles: src/lib/rows.ts, src/styles/*\nseen: 3f2a, 9b1c\n---\n\nRows are measured.\n");
    expect(parse("row-heights.md", t, "project")).toEqual({
      file: "row-heights.md",
      name: "Row heights",
      description: "measured",
      type: "project",
      body: "Rows are measured.",
      scope: "project",
      files: ["src/lib/rows.ts", "src/styles/*"],
      seen: ["3f2a", "9b1c"],
    });
  });
  it("leaves old notes as they were, and parses them without the properties", () => {
    const old = "---\nname: Uses tabs\ndescription: indent with tabs\ntype: feedback\n---\n\nTabs in Go files.\n";
    expect(format({ name: "Uses tabs", description: "indent with tabs", type: "feedback", body: "Tabs in Go files.", files: [], seen: [] })).toBe(old);
    expect(format({ name: "Uses tabs", description: "indent with tabs", type: "feedback", body: "Tabs in Go files." })).toBe(old);
    const m = parse("uses-tabs.md", old, "global")!;
    expect(m).not.toHaveProperty("files");
    expect(m).not.toHaveProperty("seen");
  });
  it("leaves the properties out when their lines are empty", () => {
    const m = parse("a.md", "---\nname: a\ndescription: b\ntype: user\nfiles:\nseen:\n---\n\nc\n", "project")!;
    expect(m).not.toHaveProperty("files");
    expect(m).not.toHaveProperty("seen");
  });
  it("keeps a path with a line break on one line", () => {
    const t = format({ name: "n", description: "d", type: "project", body: "b", files: ["src/a\nb.ts"] });
    expect(t.split("\n")).toContain("files: src/a b.ts");
    expect(parse("n.md", t, "project")!.files).toEqual(["src/a b.ts"]);
  });
});

describe("the index and files", () => {
  it("says which files a note is about in its first line", async () => {
    const s = new MemoryStore(tmp(), "/proj");
    await s.save("project", { name: "Row heights", description: "measured", type: "project", body: "Rows are measured.", files: ["src/a.ts", "src/b.ts"] });
    expect((await s.index()).split("\n")[0]).toBe("- Row heights (project, project; about src/a.ts, src/b.ts): measured");
  });
  it("names at most three files and counts the rest", async () => {
    const s = new MemoryStore(tmp(), "/proj");
    await s.save("project", { name: "Row heights", description: "measured", type: "project", body: "Rows are measured.", files: ["src/a.ts", "src/b.ts", "src/c.ts", "src/d.ts", "src/e.ts"] });
    expect((await s.index()).split("\n")[0]).toBe("- Row heights (project, project; about src/a.ts, src/b.ts, src/c.ts and 2 more): measured");
  });
  it("leaves notes about files out when asked, and counts them", async () => {
    const s = new MemoryStore(tmp(), "/proj");
    await s.save("project", { name: "Tabs", description: "indent with tabs", type: "feedback", body: "Tabs in Go files." });
    await s.save("project", { name: "Row heights", description: "measured", type: "project", body: "Rows are measured.", files: ["src/a.ts"] });
    await s.save("project", { name: "Colours", description: "tokens", type: "feedback", body: "Use variables.", files: ["src/styles/*"] });
    expect(await s.index(8000, { files: false })).toBe("- Tabs (feedback, project): indent with tabs\n  Tabs in Go files.\n- 2 more are about certain files and come with those files.");
  });
  it("says one note is about files, and that line is the whole index when nothing else is saved", async () => {
    const s = new MemoryStore(tmp(), "/proj");
    await s.save("project", { name: "Row heights", description: "measured", type: "project", body: "Rows are measured.", files: ["src/a.ts"] });
    expect(await s.index(8000, { files: false })).toBe("- 1 more is about certain files and comes with those files.");
  });
  it("is the same as before when no note has files", async () => {
    const s = new MemoryStore(tmp(), "/proj");
    await s.save("project", { name: "Tabs", description: "indent with tabs", type: "feedback", body: "Tabs in Go files." });
    expect(await s.index(8000, { files: false })).toBe(await s.index());
  });
});

describe("saving files", () => {
  it("cleans the files it is given, and keeps them on an update that gives none", async () => {
    const s = new MemoryStore(tmp(), "/proj");
    await s.save("project", { name: "Row heights", description: "measured", type: "project", body: "Rows are measured.", files: ["./src\\lib\\rows.ts", "src/lib/rows.ts/", ""] });
    expect((await s.list())[0].files).toEqual(["src/lib/rows.ts"]);
    await s.save("project", { name: "Row heights", description: "measured again", type: "project", body: "Rows are measured." });
    expect((await s.list())[0]).toMatchObject({ description: "measured again", files: ["src/lib/rows.ts"] });
  });
  it("takes null for files as not given: some models send it for what they leave out", async () => {
    const s = new MemoryStore(tmp(), "/p");
    await s.save("project", { name: "Rows", description: "d", type: "project", body: "b", files: null as never });
    expect((await s.list())[0].files).toBeUndefined();
    await s.save("project", { name: "Rows", description: "d", type: "project", body: "b", files: ["src/a.ts"] });
    await s.save("project", { name: "Rows", description: "d", type: "project", body: "c", files: null as never });
    expect((await s.list())[0]).toMatchObject({ body: "c", files: ["src/a.ts"] });
  });
  it("removes the files when an empty list is given", async () => {
    const s = new MemoryStore(tmp(), "/proj");
    await s.save("project", { name: "Row heights", description: "measured", type: "project", body: "Rows are measured.", files: ["src/a.ts"] });
    await s.save("project", { name: "Row heights", description: "measured", type: "project", body: "Rows are measured.", files: [] });
    expect((await s.list())[0]).not.toHaveProperty("files");
  });
  it("drops the old seen ids on an update without files, and keeps the old files", async () => {
    const s = new MemoryStore(tmp(), "/proj");
    await s.save("project", { name: "Row heights", description: "measured", type: "project", body: "Rows are measured.", files: ["src/a.ts"] });
    const [m] = await s.list();
    expect(await s.refresh(m, { ...m, seen: ["3f2a"] })).toBe(true);
    expect((await s.list())[0]).toMatchObject({ files: ["src/a.ts"], seen: ["3f2a"] });
    await s.save("project", { name: "Row heights", description: "measured", type: "project", body: "Rows are measured." });
    const after = (await s.list())[0];
    expect(after.files).toEqual(["src/a.ts"]);
    expect(after).not.toHaveProperty("seen");
  });
  it("refuses files on a global memory, and a secret in a path", async () => {
    const s = new MemoryStore(tmp(), "/proj");
    await expect(s.save("global", { name: "a", description: "x", type: "user", body: "y", files: ["src/a.ts"] })).rejects.toThrow("a memory about certain files needs the project scope");
    await expect(s.save("project", { name: "a", description: "x", type: "project", body: "y", files: ["sk-ant-api03-AbCdEf0123456789xyz.ts"] })).rejects.toThrow(/secret/);
    expect(await s.list()).toEqual([]);
  });
});

describe("refresh", () => {
  it("writes files and seen again, and keeps the body on disk", async () => {
    const data = tmp();
    const s = new MemoryStore(data, "/proj");
    await s.save("project", { name: "Row heights", description: "measured", type: "project", body: "Rows are measured.", files: ["src/lib/rows.ts"] });
    const [was] = await s.list();
    expect(await s.refresh(was, { ...was, body: "changed by the caller", files: ["src/lib/rows-new.ts"], seen: ["3f2a"] })).toBe(true);
    expect((await s.list())[0]).toMatchObject({ body: "Rows are measured.", files: ["src/lib/rows-new.ts"], seen: ["3f2a"] });
  });
  it("writes nothing when someone else changed the note after it was read", async () => {
    const data = tmp();
    const root = "/proj";
    const s = new MemoryStore(data, root);
    await s.save("project", { name: "Row heights", description: "measured", type: "project", body: "Rows are measured.", files: ["src/lib/rows.ts"] });
    const [was] = await s.list();
    const file = path.join(memoryDirs(data, root).project!, was.file);
    writeFileSync(file, format({ ...was, body: "Rows are measured by the new script.", files: ["src/lib/rows.ts"] }), "utf8");
    const before = readFileSync(file, "utf8");
    expect(await s.refresh(was, { ...was, files: ["src/lib/other.ts"], seen: ["9b1c"] })).toBe(false);
    expect(readFileSync(file, "utf8")).toBe(before);
    expect((await s.list())[0]).toMatchObject({ body: "Rows are measured by the new script.", files: ["src/lib/rows.ts"] });
    expect((await s.list())[0]).not.toHaveProperty("seen");
  });
});

describe("two writers on one memory", () => {
  const text = (body: string) => ({ name: "Rows", description: "d", type: "project", body, files: ["src/a.ts"] });

  it("a refresh never brings back the text from before a save", async () => {
    const s = new MemoryStore(tmp(), "/p");
    for (let i = 0; i < 60; i++) {
      await s.save("project", text("old"));
      const [was] = await s.list();
      await Promise.all([s.refresh(was, { ...was, seen: ["3f2a"] }), s.save("project", text(`new ${i}`))]);
      expect((await s.list())[0].body).toBe(`new ${i}`);
    }
  });
  it("saves at the same moment all succeed, and the last one stands", async () => {
    const data = tmp();
    const all = Array.from({ length: 30 }, (_, i) => new MemoryStore(data, "/p").save("project", text(`save ${i}`)));
    expect((await Promise.allSettled(all)).filter((r) => r.status === "rejected")).toEqual([]);
    expect((await new MemoryStore(data, "/p").list()).map((m) => m.body)).toEqual(["save 29"]);
  });
  it("a save that is refused does not hold up the next one", async () => {
    const s = new MemoryStore(tmp(), "/p");
    await expect(s.save("project", { ...text("x"), type: "diary" })).rejects.toThrow(/type/);
    expect((await s.save("project", text("y"))).updated).toBe(false);
  });
});

describe("the memory tool", () => {
  it("takes files as an optional list and says when to name them", () => {
    expect(MEMORY_TOOL.parameters.properties.files).toMatchObject({ type: "array", items: { type: "string" } });
    expect(MEMORY_TOOL.parameters.required).not.toContain("files");
    expect(MEMORY_TOOL.description).toContain("When it is about certain files, name them in files: it then comes back when those files matter.");
  });
});
