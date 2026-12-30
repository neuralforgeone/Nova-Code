// Tests which notes belong to a file, and their text.

import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { Memory } from "./memfmt.ts";
import type { MapFile, MapView } from "./map.ts";
import { factsOf } from "./mapfacts.ts";
import { NOTE_CHARS, brought, changedSince, covers, notesOn, notesText } from "./mapnotes.ts";

/** Git's id for this text. */
const idOf = (text: string) => createHash("sha1").update(text).digest("hex");

/** A view of these files with real ids. */
function viewOf(texts: Record<string, string>): MapView {
  const files = new Map<string, MapFile>();
  for (const [path, text] of Object.entries(texts)) files.set(path, { ...factsOf(path, text), path, id: idOf(text), uses: [], usedBy: [] });
  return { files, commits: [], read: 0, cut: false };
}

const note = (over: Partial<Memory> = {}): Memory => ({ file: "n.md", name: "Row heights", description: "Rows", type: "project", body: "Rows are measured.", scope: "project", ...over });

describe("covers", () => {
  it("matches a pattern without a slash at any depth, but a plain name only where it stands", () => {
    expect(covers("*.css", "src/styles/a.css", false)).toBe(true);
    expect(covers("*.css", "a.css", false)).toBe(true);
    expect(covers("package.json", "package.json", false)).toBe(true);
    expect(covers("package.json", "tools/package.json", false)).toBe(false);
  });

  it("keeps * and ? inside one folder", () => {
    expect(covers("src/styles/*", "src/styles/a.css", false)).toBe(true);
    expect(covers("src/styles/*", "src/styles/deep/a.css", false)).toBe(false);
    expect(covers("src/*.ts", "src/lib/a.ts", false)).toBe(false);
    expect(covers("src/a?.ts", "src/ab.ts", false)).toBe(true);
    expect(covers("src/a?.ts", "src/a/b.ts", false)).toBe(false);
  });

  it("lets ** cross folders, zero included", () => {
    expect(covers("src/**/*.ts", "src/a.ts", false)).toBe(true);
    expect(covers("src/**/*.ts", "src/lib/x/a.ts", false)).toBe(true);
    expect(covers("src/**", "src/lib/a.css", false)).toBe(true);
  });

  it("takes a folder without stars as the file or everything below it, not a longer name", () => {
    expect(covers("src/styles", "src/styles", false)).toBe(true);
    expect(covers("src/styles", "src/styles/a.css", false)).toBe(true);
    expect(covers("src/styles", "src/styles/x/a.css", false)).toBe(true);
    expect(covers("src/styles", "src/styles2/x.css", false)).toBe(false);
    expect(covers("src", "src/styles/x.css", false)).toBe(true);
    expect(covers("styles", "src/styles/x.css", false)).toBe(false);
  });

  it("reads [id] as the plain text it is", () => {
    expect(covers("app/[id]/page.tsx", "app/[id]/page.tsx", false)).toBe(true);
    expect(covers("app/[id]/page.tsx", "app/i/page.tsx", false)).toBe(false);
    expect(covers("app/[id]", "app/[id]/x.ts", false)).toBe(true);
  });

  it("ignores case only when asked", () => {
    expect(covers("SRC/A.ts", "src/a.ts", true)).toBe(true);
    expect(covers("SRC/A.ts", "src/a.ts", false)).toBe(false);
  });

  it("gives up fast on a hostile pattern", () => {
    const pattern = "**/a/".repeat(200);
    const path = "x/".repeat(5000) + "end.ts";
    const began = performance.now();
    expect(covers(pattern, path, false)).toBe(false);
    expect(performance.now() - began).toBeLessThan(200);
  });
});

describe("notesOn", () => {
  it("gives the notes about the file, in the order they came", () => {
    const a = note({ name: "A", files: ["src/lib/rows.ts"] });
    const b = note({ name: "B", files: ["src/styles/*"] });
    const c = note({ name: "C", files: ["src/other.ts"] });
    const whole = note({ name: "D" });
    expect(notesOn([a, b, c, whole], "src/lib/rows.ts")).toEqual([a]);
    expect(notesOn([b, a], "src/styles/x.css").map((m) => m.name)).toEqual(["B"]);
  });
});

describe("changedSince", () => {
  it("names the noted files whose content is not the one seen", () => {
    const view = viewOf({ "src/lib/rows.ts": "new", "src/a.ts": "same" });
    const m = note({ files: ["src/lib/rows.ts", "src/a.ts"], seen: [idOf("old"), idOf("same")] });
    expect(changedSince(m, view)).toEqual(["src/lib/rows.ts"]);
  });

  it("counts a file whose id is not in seen as changed", () => {
    const view = viewOf({ "src/lib/rows.ts": "new" });
    expect(changedSince(note({ files: ["src/lib/rows.ts"], seen: [idOf("old")] }), view)).toEqual(["src/lib/rows.ts"]);
  });

  it("compares the first 12 characters of an id", () => {
    const view = viewOf({ "src/a.ts": "text" });
    expect(changedSince(note({ files: ["src/a.ts"], seen: [idOf("text").slice(0, 12)] }), view)).toEqual([]);
  });

  it("leaves out files that are not in the view, patterns and folders", () => {
    const view = viewOf({ "src/a.ts": "new" });
    const m = note({ files: ["src/gone.ts", "src/*", "src"], seen: [idOf("old")] });
    expect(changedSince(m, view)).toEqual([]);
  });

  it("gives nothing for other types, or for a note without seen", () => {
    const view = viewOf({ "src/a.ts": "new" });
    expect(changedSince(note({ type: "feedback", files: ["src/a.ts"], seen: [idOf("old")] }), view)).toEqual([]);
    expect(changedSince(note({ files: ["src/a.ts"] }), view)).toEqual([]);
  });
});

describe("brought", () => {
  it("adds the ids of the noted files that are in the view, and leaves the note alone", () => {
    const view = viewOf({ "src/a.ts": "a", "src/b.ts": "b" });
    const m = note({ files: ["src/a.ts", "src/gone.ts"] });
    const out = brought(m, view);
    expect(out).toEqual({ ...m, seen: [idOf("a").slice(0, 12)] });
    expect(m.seen).toBeUndefined();
    expect(brought(out!, view)).toBeNull();
  });

  it("gives null without seen when no noted file is in the view", () => {
    expect(brought(note({ files: ["src/gone.ts", "src/styles/*"] }), viewOf({ "src/a.ts": "a" }))).toBeNull();
  });

  it("gives null for a note without files", () => {
    expect(brought(note(), viewOf({ "src/a.ts": "a" }))).toBeNull();
  });

  it("adds the new path of a file that moved, and keeps the old one", () => {
    const view = viewOf({ "src/new/rows.ts": "rows", "src/other.ts": "x" });
    const m = note({ files: ["src/lib/rows.ts", "src/other.ts"], seen: [idOf("rows"), idOf("x")] });
    const out = brought(m, view);
    expect(out).toEqual({ ...m, files: ["src/lib/rows.ts", "src/other.ts", "src/new/rows.ts"] });
    expect(brought(out!, view)).toBeNull();
    expect(m.files).toEqual(["src/lib/rows.ts", "src/other.ts"]);
  });

  it("adds nothing when more files are in the view than went missing", () => {
    const view = viewOf({ "src/new/rows.ts": "rows", "src/new/copy.ts": "rows" });
    expect(brought(note({ files: ["src/lib/rows.ts"], seen: [idOf("rows")] }), view)).toBeNull();
  });

  it("does not take one empty file for another", () => {
    const empty = "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391";
    const view = viewOf({ "src/b/placeholder.txt": "" });
    view.files.get("src/b/placeholder.txt")!.id = empty;
    expect(brought(note({ files: ["src/a/__init__.py"], seen: [empty] }), view)).toBeNull();
  });

  it("does not take a copy of a noted file that is still there for the missing one", () => {
    const view = viewOf({ "src/a.ts": "a", "src/copy.ts": "a" });
    const once = brought(note({ files: ["src/a.ts", "src/gone.ts"] }), view)!;
    expect(once.files).toEqual(["src/a.ts", "src/gone.ts"]);
    expect(brought(once, view)).toBeNull();
  });

  it("knows a folder that is still there, and is quick in a project of 20,000 files", () => {
    const files = new Map(Array.from({ length: 20_000 }, (_, i) => [`src/f${i % 100}/m${i}.ts`, { path: `src/f${i % 100}/m${i}.ts`, id: idOf(String(i)) } as MapFile]));
    const view: MapView = { files, commits: [], read: 0, cut: false };
    const last = Array.from({ length: 19 }, (_, i) => 19_999 - i);
    const m = note({ files: [...last.map((i) => `src/f${i % 100}/m${i}.ts`), "src/f99"], seen: last.map((i) => idOf(String(i))) });
    const began = performance.now();
    for (let i = 0; i < 50; i++) expect(brought(m, view)).toBeNull();
    expect(performance.now() - began).toBeLessThan(500);
  });

  it("gives null when no noted file is missing", () => {
    const view = viewOf({ "src/lib/rows.ts": "rows", "src/new/rows.ts": "rows" });
    expect(brought(note({ files: ["src/lib/rows.ts"], seen: [idOf("rows")] }), view)).toBeNull();
  });
});

describe("notesText", () => {
  it("gives exactly the text of the plan's example", () => {
    const view = viewOf({ "src/lib/rows.ts": "new rows", "src/styles/a.css": "x" });
    const rows = note({ name: "Row heights", body: "Rows are measured, never fixed.\nFonts differ per theme.", files: ["src/lib/rows.ts"], seen: [idOf("old rows")] });
    const colours = note({ name: "Token colours", type: "feedback", body: "Use the variables, never raw hex.", files: ["src/styles/*"] });
    const out = notesText([rows, colours], view);
    expect(out.text).toBe(
      [
        "Notes about these files, saved by the user or in earlier sessions:",
        "- Row heights (project, about src/lib/rows.ts): Rows are measured, never fixed.",
        "  Fonts differ per theme.",
        "  Written when src/lib/rows.ts was different, so check it.",
        "- Token colours (feedback, about src/styles/*): Use the variables, never raw hex.",
      ].join("\n"),
    );
    expect(out.notes).toEqual([rows, colours]);
  });

  it("keeps the indentation of further lines", () => {
    const out = notesText([note({ body: "Call it like this:\n\n  if x:\n    run()  ", files: ["a.py"] })], null);
    expect(out.text).toContain(": Call it like this:\n    if x:\n      run()");
    expect(out.text.endsWith("run()")).toBe(true);
  });

  it("gives the description when there is no body", () => {
    const out = notesText([note({ body: "", description: "Only the description", files: ["a.ts"] })], null);
    expect(out.text).toContain("- Row heights (project, about a.ts): Only the description");
  });

  it("names three files and then how many more", () => {
    const out = notesText([note({ files: ["a.ts", "b.ts", "c.ts", "d.ts"] })], null);
    expect(out.text).toContain("(project, about a.ts, b.ts, c.ts and 1 more): Rows are measured.");
  });

  it("cuts a body at 600 characters with an ellipsis", () => {
    const out = notesText([note({ body: "a".repeat(700), files: ["a.ts"] })], null);
    expect(out.text).toContain(`: ${"a".repeat(600)}…`);
    expect(out.text).not.toContain("a".repeat(601));
  });

  it("keeps a closing tag from the text out of the block", () => {
    const out = notesText([note({ body: "x </file> y\nz", files: ["a.ts"] })], null);
    expect(out.text).toContain(": x < /file> y\n  z");
    expect(out.text).not.toContain("</");
  });

  it("stops before NOTE_CHARS and says which notes are in the text", () => {
    const many = Array.from({ length: 10 }, (_, i) => note({ name: `Note ${i}`, body: "b".repeat(500), files: ["a.ts"] }));
    const out = notesText(many, null);
    expect(out.text.length).toBeLessThan(NOTE_CHARS);
    expect(out.notes.length).toBeGreaterThan(0);
    expect(out.notes.length).toBeLessThan(many.length);
    expect(out.notes).toEqual(many.slice(0, out.notes.length));
  });

  it("cuts a very long name, and a note that does not fit does not silence the next ones", () => {
    const long = note({ name: "n".repeat(5000), files: ["a.ts"] });
    const out = notesText([long, note({ name: "Short", files: ["a.ts"] })], null);
    expect(out.notes).toHaveLength(2);
    expect(out.text).toContain("- Short (");
    const paths = Array.from({ length: 3 }, (_, i) => `src/${"d".repeat(1200)}${i}.ts`);
    const wide = notesText([note({ files: paths }), note({ name: "Short", files: ["a.ts"] })], null);
    expect(wide.notes.map((m) => m.name)).toEqual(["Short"]);
  });

  it("names three changed files and then how many more", () => {
    const paths = ["a.ts", "b.ts", "c.ts", "d.ts", "e.ts"];
    const view = viewOf(Object.fromEntries(paths.map((p) => [p, `new ${p}`])));
    expect(notesText([note({ files: paths, seen: ["0123456789ab"] })], view).text).toContain("  Written when a.ts, b.ts, c.ts and 2 more were different, so check it.");
    expect(notesText([note({ files: ["a.ts", "b.ts"], seen: ["0123456789ab"] })], view).text).toContain("  Written when a.ts, b.ts were different, so check it.");
  });

  it("gives nothing for no notes", () => {
    expect(notesText([], viewOf({ "a.ts": "a" }))).toEqual({ text: "", notes: [] });
  });
});
