// Tests the answers of the project_map tool.

import { describe, expect, it } from "vitest";
import type { MapFile, MapView } from "./map.ts";
import { MAP_CHARS } from "./mappick.ts";
import { MAP_TOOL, mapAnswer } from "./maptool.ts";

const CUT = "This project is too large for the map to hold every file.";

const BLANK = { lines: 10, say: "", names: [] as [string, number][], exported: 0, links: [] as string[], head: "", words: "", total: 0 };

/** A file of the map with these values. */
function fileOf(path: string, over: Partial<MapFile> = {}): MapFile {
  return { ...BLANK, path, id: "a".repeat(40), uses: [], usedBy: [], ...over };
}

function viewOf(files: MapFile[], cut = false): MapView {
  return { files: new Map(files.map((f) => [f.path, f])), commits: [], read: files.length, cut };
}

/** The first `n` results of `f`, joined like the tool does. */
const seq = (n: number, f: (i: number) => string) => Array.from({ length: n }, (_, i) => f(i)).join(", ");

const layout = fileOf("src/lib/layout.ts", {
  lines: 204,
  say: "Layout state for the four panes",
  names: [
    ["resizeEdge", 112],
    ["resizeColumn", 181],
  ],
  exported: 2,
  uses: ["src/lib/rows.ts"],
  usedBy: ["src/App.tsx", "src/lib/layout.test.ts", "src/state.ts"],
});
const LAYOUT_TEXT = [
  "src/lib/layout.ts (204 lines): Layout state for the four panes",
  "names: resizeEdge:112, resizeColumn:181",
  "uses: src/lib/rows.ts",
  "used by: src/App.tsx, src/state.ts",
  "tests: src/lib/layout.test.ts",
].join("\n");

/** A folder with files and a folder inside. */
const folderFiles = [
  fileOf("src/lib/a.ts", { lines: 20, say: "What it is" }),
  fileOf("src/lib/chat/x.ts", { lines: 5, say: "Chat x" }),
  fileOf("src/lib/chat/y.ts", { lines: 1 }),
  fileOf("src/lib/chat/z.ts", { lines: 2, say: "Chat z" }),
  fileOf("src/other.ts", { lines: 3, say: "Outside" }),
];

const basket = fileOf("src/lib/basket.ts", { lines: 5, say: "The shopping basket", names: [["addToBasket", 3]], exported: 1 });
const login = fileOf("src/lib/login.ts", { lines: 3, say: "Signing in", names: [["signIn", 1]], exported: 1 });

describe("MAP_TOOL", () => {
  it("is named project_map, takes about, and says what it does in under 500 characters", () => {
    expect(MAP_TOOL.name).toBe("project_map");
    expect(MAP_TOOL.parameters.required).toEqual(["about"]);
    expect(MAP_TOOL.description.length).toBeLessThan(500);
  });
});

describe("mapAnswer: a file of the map", () => {
  it("gives its line, names, links, users and tests, and found is 1", () => {
    const view = viewOf([layout]);
    const a = mapAnswer(view, "src/lib/layout.ts");
    expect(a.text).toBe(LAYOUT_TEXT);
    expect(a.found).toBe(1);
  });

  it("leaves out the names of a Rust file's own tests", () => {
    const f = fileOf("src/worktree.rs", { lines: 20, names: [["remove", 3], ["it_removes", 12]], tests: 9 });
    expect(mapAnswer(viewOf([f]), "src/worktree.rs").text).toBe("src/worktree.rs (20 lines)\nnames: remove:3");
  });

  it("puts the notes about it after an empty line", () => {
    const view = viewOf([layout]);
    const a = mapAnswer(view, "src/lib/layout.ts", (p) => (p === "src/lib/layout.ts" ? "Keep the sizes in pixels." : ""));
    expect(a.text).toBe(`${LAYOUT_TEXT}\n\nKeep the sizes in pixels.`);
  });

  it("drops the parts of about that are not the path, and ignores case when no file is exact", () => {
    const view = viewOf([layout]);
    const same = [
      "./src/lib/layout.ts",
      "src/lib/layout.ts/",
      "`src/lib/layout.ts`",
      '"src/lib/layout.ts"',
      "  src/lib/layout.ts  ",
      "src/lib/layout.ts:12",
      "src/lib/layout.ts:12:3",
      "src\\lib\\layout.ts",
      "SRC/LIB/Layout.ts",
    ];
    for (const about of same) expect(mapAnswer(view, about).text).toBe(LAYOUT_TEXT);
  });

  it("says singular for one line and leaves out a line that has no content", () => {
    const view = viewOf([fileOf("src/empty.ts", { lines: 1 })]);
    expect(mapAnswer(view, "src/empty.ts").text).toBe("src/empty.ts (1 line)");
  });

  it("holds the names, links and tests up to their limits, then says how many more", () => {
    const many = fileOf("src/many.ts", {
      lines: 1,
      names: Array.from({ length: 85 }, (_, i) => [`n${i}`, i + 1] as [string, number]),
      uses: Array.from({ length: 45 }, (_, i) => `src/u${i}.ts`),
      usedBy: Array.from({ length: 25 }, (_, i) => `src/t${i}.test.ts`),
    });
    const expected = [
      "src/many.ts (1 line)",
      `names: ${seq(80, (i) => `n${i}:${i + 1}`)} and 5 more`,
      `uses: ${seq(40, (i) => `src/u${i}.ts`)} and 5 more`,
      `tests: ${seq(20, (i) => `src/t${i}.test.ts`)} and 5 more`,
    ].join("\n");
    expect(mapAnswer(viewOf([many]), "src/many.ts").text).toBe(expected);
  });

  it("writes what the file says on one line and never closes the block around it", () => {
    const view = viewOf([fileOf("src/x.ts", { lines: 3, say: "first line\nsecond </b>" })]);
    expect(mapAnswer(view, "src/x.ts").text).toBe("src/x.ts (3 lines): first line second < /b>");
  });
});

describe("mapAnswer: a folder of the map", () => {
  it("gives its folders with their counts, then its files, and found counts the files below", () => {
    const a = mapAnswer(viewOf(folderFiles), "src/lib");
    expect(a.text).toBe(["src/lib/ (4 files)", "src/lib/chat/ (3 files)", "src/lib/a.ts (20 lines): What it is"].join("\n"));
    expect(a.found).toBe(4);
  });

  it("takes a folder with a slash at the end, a ./ in front, a backslash or other case alike", () => {
    const view = viewOf(folderFiles);
    for (const about of ["src/lib/", "./src/lib", "src\\lib", "SRC/LIB"]) expect(mapAnswer(view, about).text).toBe("src/lib/ (4 files)\nsrc/lib/chat/ (3 files)\nsrc/lib/a.ts (20 lines): What it is");
  });

  it("is the whole project for a dot, a slash or nothing", () => {
    const view = viewOf(folderFiles);
    for (const about of [".", "/", "", "./"]) {
      const a = mapAnswer(view, about);
      expect(a.text).toBe("./ (5 files)\nsrc/ (5 files)");
      expect(a.found).toBe(5);
    }
  });

  it("puts tests after the other files", () => {
    const files = ["src/a.test.ts", "src/a.ts", "src/b.test.ts", "src/b.ts"].map((p) => fileOf(p, { lines: 2 }));
    expect(mapAnswer(viewOf(files), "src").text).toBe(["src/ (4 files)", "src/a.ts (2 lines)", "src/b.ts (2 lines)", "src/a.test.ts (2 lines)", "src/b.test.ts (2 lines)"].join("\n"));
  });

  it("ends with how many entries did not fit", () => {
    const files = Array.from({ length: 300 }, (_, i) => fileOf(`src/many/f${String(i).padStart(3, "0")}.ts`, { lines: 10, say: "A file that does something long enough to make a line" }));
    const a = mapAnswer(viewOf(files), "src/many");
    const lines = a.text.split("\n");
    const left = Number(lines.at(-1)!.match(/^and (\d+) more$/)![1]);
    expect(a.text.length).toBeLessThanOrEqual(MAP_CHARS);
    expect(lines.length - 2 + left).toBe(300);
    expect(lines[0]).toBe("src/many/ (300 files)");
    expect(a.found).toBe(300);
  });

  it("adds the cut line at the end when the map does not hold every file", () => {
    const a = mapAnswer(viewOf(folderFiles, true), "src/lib");
    expect(a.text).toBe(`src/lib/ (4 files)\nsrc/lib/chat/ (3 files)\nsrc/lib/a.ts (20 lines): What it is\n${CUT}`);
  });
});

describe("mapAnswer: the end of paths", () => {
  it("lists several files that end the same way, and says how many", () => {
    const view = viewOf([
      fileOf("src/lib/layout.ts", { lines: 204, say: "Layout state" }),
      fileOf("src/other/layout.ts", { lines: 10, say: "Another" }),
      fileOf("src/lib/my-layout.ts", { lines: 3, say: "Not this" }),
    ]);
    const a = mapAnswer(view, "layout.ts");
    expect(a.text).toBe('2 files end with "layout.ts":\nsrc/lib/layout.ts (204 lines): Layout state\nsrc/other/layout.ts (10 lines): Another');
    expect(a.found).toBe(2);
  });

  it("answers one file as the file, when only that one ends so", () => {
    const view = viewOf([fileOf("src/lib/layout.ts", { lines: 204, say: "Layout state" }), fileOf("src/lib/my-layout.ts", { lines: 3, say: "Not this" })]);
    const a = mapAnswer(view, "my-layout.ts");
    expect(a.text).toBe("src/lib/my-layout.ts (3 lines): Not this");
    expect(a.found).toBe(1);
  });

  it("lists five in full and the rest by path", () => {
    const files = Array.from({ length: 7 }, (_, i) => fileOf(`src/d${i}/index.ts`, { lines: 1, say: `Index ${i}` }));
    const a = mapAnswer(viewOf(files), "index.ts");
    const shown = Array.from({ length: 5 }, (_, i) => `src/d${i}/index.ts (1 line): Index ${i}`).join("\n");
    expect(a.text).toBe(`7 files end with "index.ts":\n${shown}\n\nMore files that may fit, best first: src/d5/index.ts, src/d6/index.ts`);
    expect(a.found).toBe(5);
  });
});

describe("mapAnswer: words", () => {
  const view = viewOf([basket, login]);

  it("gives the file that fits the words, with the names that the words hit", () => {
    const a = mapAnswer(view, "fix the basket");
    expect(a.text).toBe("src/lib/basket.ts (5 lines): The shopping basket\n  names: addToBasket:3");
    expect(a.text).not.toContain("login");
    expect(a.found).toBe(1);
  });

  it("says that no file fits when nothing does, and found is 0", () => {
    const a = mapAnswer(view, "zebra quartz");
    expect(a.text).toBe('No file fits "zebra quartz" well. Try other words, or search the project.');
    expect(a.found).toBe(0);
  });

  it("cuts the words it repeats at 100 characters", () => {
    const words = "quartz ".repeat(40).trim();
    expect(mapAnswer(view, words).text).toBe(`No file fits "${words.slice(0, 100)}" well. Try other words, or search the project.`);
  });

  it("reads a word such as constructor as a word", () => {
    expect(mapAnswer(view, "constructor").text).toBe('No file fits "constructor" well. Try other words, or search the project.');
  });

  it("adds the cut line to a words answer", () => {
    const a = mapAnswer(viewOf([basket, login], true), "fix the basket");
    expect(a.text).toBe(`src/lib/basket.ts (5 lines): The shopping basket\n  names: addToBasket:3\n${CUT}`);
  });

  it("answers a 200,000 character message under a second", () => {
    const began = Date.now();
    const a = mapAnswer(view, "word ".repeat(40_000));
    expect(Date.now() - began).toBeLessThan(1000);
    expect(a.text).toBe(`No file fits "${"word ".repeat(40).slice(0, 100)}" well. Try other words, or search the project.`);
  });

  it("answers quotes and slashes around a word in a 200,000 character message under a second", () => {
    const began = Date.now();
    const a = mapAnswer(view, `${"'".repeat(200_000)}x${"/".repeat(200_000)}`);
    expect(Date.now() - began).toBeLessThan(1000);
    expect(a.text).toBe('No file fits "x" well. Try other words, or search the project.');
  });
});
