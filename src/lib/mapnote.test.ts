import { describe, expect, it } from "vitest";
import type { MapNote } from "../../sidecar/protocol.ts";
import { parse } from "../../sidecar/memfmt.ts";
import { noteFile, noteMarks, noteProblem } from "./mapnote";

const old = (over: Partial<MapNote> = {}): MapNote => ({
  file: "guide-notes.md",
  name: "Guide notes",
  description: "Guide tone",
  type: "feedback",
  body: "Keep the guide short\nand plain",
  files: ["src/guide.ts"],
  on: [0],
  changed: [],
  ...over,
});

describe("noteFile", () => {
  it("makes a project note: name from the first words, description from the first line, the whole text as body", () => {
    const text = "Use the mono font for every number in the map\nsecond line here";
    const out = noteFile(text, ["src/map.ts"], null, []);
    const m = parse(out.file, out.text, "project")!;
    expect(out.file).toBe("use-the-mono-font-for-every.md");
    expect(m.name).toBe("Use the mono font for every");
    expect(m.description).toBe("Use the mono font for every number in the map");
    expect(m.type).toBe("project");
    expect(m.body).toBe(text);
    expect(m.files).toEqual(["src/map.ts"]);
  });

  it("writes no files line for the whole project and no seen line", () => {
    const out = noteFile("Tell the agent about the release", [], null, []);
    expect(out.text).not.toContain("files:");
    expect(out.text).not.toContain("seen:");
  });

  it("cuts the name at 60 characters and the description at 140 with an ellipsis", () => {
    const long = "a".repeat(200);
    const out = noteFile(long, [], null, []);
    const m = parse(out.file, out.text, "project")!;
    expect(m.name.length).toBeLessThanOrEqual(60);
    expect(m.description.length).toBe(140);
    expect(m.description.endsWith("…")).toBe(true);
  });

  it("adds ' 2', ' 3' when the file name is taken, so a new note never writes over another", () => {
    const taken = ["guide-notes.md", "guide-notes-2.md"];
    const out = noteFile("Guide notes", [], null, taken);
    const m = parse(out.file, out.text, "project")!;
    expect(out.file).toBe("guide-notes-3.md");
    expect(m.name).toBe("Guide notes 3");
  });

  it("keeps the file, name and type of an edited note and the description it had", () => {
    const out = noteFile("New words about the guide", ["src/guide.ts", "src/guide.ts"], old(), []);
    const m = parse(out.file, out.text, "project")!;
    expect(out.file).toBe("guide-notes.md");
    expect(m.name).toBe("Guide notes");
    expect(m.type).toBe("feedback");
    expect(m.description).toBe("Guide tone");
    expect(m.body).toBe("New words about the guide");
    expect(m.files).toEqual(["src/guide.ts"]);
  });

  it("makes the description from the new text when the old one came from the old text", () => {
    const out = noteFile("Fresh first line\nmore", [], old({ description: "Keep the guide short" }), []);
    const m = parse(out.file, out.text, "project")!;
    expect(m.description).toBe("Fresh first line");
  });

  it("drops the files of an edited note when the field is empty", () => {
    const out = noteFile("Same text", [], old(), []);
    expect(parse(out.file, out.text, "project")!.files).toBeUndefined();
  });
});

describe("noteMarks", () => {
  it("marks single files, and the folder when a note is about more than three files in it", () => {
    // Files 0 to 4 are in folder 0, 5 and 6 in folder 1.
    const folderOf = (i: number) => (i < 5 ? 0 : 1);
    expect(noteMarks([old({ on: [1, 5] })], folderOf)).toEqual({ files: new Set([1, 5]), folders: new Set() });
    expect(noteMarks([old({ on: [0, 1, 2, 3, 5] }), old({ on: [1] }), old({ on: [] })], folderOf)).toEqual({ files: new Set([1, 5]), folders: new Set([0]) });
  });
});

describe("noteProblem", () => {
  it("refuses an empty note", () => {
    expect(noteProblem("   \n ", [])).not.toBeNull();
  });

  it("refuses a secret in the text", () => {
    const p = noteProblem("The key is sk-ant-abcdefghijklmnopqrstuvwx", []);
    expect(p).toContain("an API key");
  });

  it("refuses a secret in the files", () => {
    expect(noteProblem("A note", ["ghp_abcdefghijklmnopqrstuvwxyz"])).toContain("a GitHub token");
  });

  it("accepts an ordinary note", () => {
    expect(noteProblem("The map keeps the guide short", ["src/guide.ts"])).toBeNull();
  });
});
