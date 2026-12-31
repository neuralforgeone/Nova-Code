import { describe, expect, it } from "vitest";
import type { MapData, MapNote } from "../../sidecar/protocol.ts";
import { findFiles, findNotes } from "./mapfind";

const note = (body: string, on: number[]): MapNote => ({ file: "n.md", name: "A note", description: "", type: "project", body, files: [], on, changed: [] });
const data = (files: [path: string, say: string][], notes: MapNote[] = []): MapData => ({ files: files.map(([path, say]) => ({ path, lines: 1, say, uses: [] })), notes, cut: false });

describe("finding files on the map", () => {
  const d = data(
    [
      ["src/lib/browser.ts", "Opens web pages"],
      ["src/components/BrowserView.tsx", "The Browser tab"],
      ["src/browser/index.ts", "Everything together"],
      ["src/lib/pick.ts", "Marks an element in the browser"],
      ["src/state.ts", "The app's state"],
    ],
    [note("Never call the browser before sign-in", [4]), note("About the whole project and the browser", [])],
  );

  it("puts names that start with it first, then names, paths, and what the files say or their notes", () => {
    expect(findFiles(d, [0, 0, 0, 0, 0], "Browser")).toEqual([0, 1, 2, 3, 4]);
    expect(findFiles(d, [0, 0, 0, 0, 0], "view")).toEqual([1]);
  });

  it("puts the more connected file first when both fit equally", () => {
    expect(findFiles(d, [1, 9, 0, 0, 0], "browser")).toEqual([1, 0, 2, 3, 4]);
  });

  it("needs every word, in any order", () => {
    expect(findFiles(d, [0, 0, 0, 0, 0], "tab  browser")).toEqual([1]);
    expect(findFiles(d, [0, 0, 0, 0, 0], "browser nothing")).toEqual([]);
  });

  it("does not mind case, accents or a missing dot, in Turkish either", () => {
    const tr = data([["src/isik.ts", "Işık ayarları"], ["src/IGNE.ts", "İğne"]], [note("Değişti: çalışmıyor", [0])]);
    expect(findFiles(tr, [0, 0], "ışık")).toEqual([0]);
    expect(findFiles(tr, [0, 0], "ISIK")).toEqual([0]);
    expect(findFiles(tr, [0, 0], "iğne")).toEqual([1]);
    expect(findFiles(tr, [0, 0], "degisti calismiyor")).toEqual([0]);
  });

  it("finds notes by the same rule: every word, anywhere in the name, the text or the files", () => {
    const [a, b] = [{ ...note("Işık ayarları değişti", []), files: ["src/state.ts"] }, note("Deploys on Fridays", [])];
    expect(findNotes([a, b], "degisti isik")).toEqual([a]);
    expect(findNotes([a, b], "state.ts")).toEqual([a]);
    expect(findNotes([a, b], " ")).toEqual([a, b]);
  });

  it("gives null without a query", () => {
    expect(findFiles(d, [], "   ")).toBeNull();
  });
});
