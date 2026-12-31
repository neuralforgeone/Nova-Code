// Tests what the map draws, with a fake canvas.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMapPainter, crowded, letterOf, rgb, STILL, type Motion, type Scene } from "./mapdraw";
import { fileNames, folderNames, HOME, layout, linksOf, screen, type GeoFile } from "./mapgeo";

interface Sign { text: string; x: number; y: number; colour: string; alpha: number }
/** What the visible canvas got, in order; the field has a canvas of its own. */
let signs: Sign[] = [];
let field: Sign[] = [];
let boxes: { x: number; y: number; colour: string }[] = [];
/** How far each wipe of the field's canvas went, in its own pixels, and how large that canvas is. */
let wiped: { w: number; h: number; of: [number, number] }[] = [];

const TOKENS: Record<string, string> = { "--s1": "#000", "--faint": "#3b3a37", "--dim": "#8a8880", "--mid": "#aeaca4", "--fg": "#eceae4", "--acc": "#f2b45c", "--add": "#8ccb9b", "--del": "#ef8f83", "--warn": "#d0a030", "--ui": "mono" };
const css = (hex: string) => `rgb(${rgb(hex).join(",")})`;

function canvas(out: () => Sign[]): HTMLCanvasElement {
  let scale = 1;
  const el = { width: 0, height: 0, getContext: () => ctx };
  const ctx = {
    fillStyle: "", strokeStyle: "", font: "", textAlign: "", textBaseline: "", lineJoin: "", lineWidth: 1, globalAlpha: 1,
    setTransform(a: number) { scale = a; },
    clearRect(_x: number, _y: number, w: number, h: number) { wiped.push({ w: w * scale, h: h * scale, of: [el.width, el.height] }); },
    beginPath() {}, arc() {}, fill() {}, drawImage() {}, strokeText() {},
    measureText: () => ({ width: 4.8 }),
    fillRect(x: number, y: number) { boxes.push({ x, y, colour: this.fillStyle }); },
    fillText(text: string, x: number, y: number) { out().push({ text, x, y, colour: this.fillStyle, alpha: this.globalAlpha }); },
  };
  return el as unknown as HTMLCanvasElement;
}

beforeEach(() => {
  signs = [];
  field = [];
  boxes = [];
  wiped = [];
  vi.stubGlobal("document", { createElement: () => canvas(() => field) });
  vi.stubGlobal("getComputedStyle", () => ({ getPropertyValue: (n: string) => TOKENS[n] ?? "" }));
});
afterEach(() => vi.unstubAllGlobals());

const NAMES = ["src/a.ts", "src/b.ts", "src/c.ts", "src/d.ts", "lib/e.ts", "lib/f.ts", "lib/g.ts"];
const FILES: GeoFile[] = NAMES.map((path, i) => ({ path, uses: i === 0 ? [1, 4] : i === 5 ? [0] : [] }));
const at = (l: Scene["l"], i: number) => (s: Sign) => { const [x, y] = screen(l, HOME, i); return Math.abs(s.x - x) < 0.01 && Math.abs(s.y - y) < 0.01; };

function scene(over: Partial<Scene> = {}, files = FILES): Scene {
  const l = layout(files, 600, 400);
  const { usedBy, degree } = linksOf(files);
  const texts = files.map((f) => f.path.slice(4));
  return {
    l, v: HOME, uses: files.map((f) => f.uses), usedBy, degree,
    told: new Set(), opened: new Set(), changed: new Set(), noted: new Set(), notedFolders: new Set(), picked: new Set(),
    going: new Set(), left: new Set(), reach: null, tests: new Set(), way: [], others: new Map(), meets: [],
    aim: -1, at: -1, here: -1, lit: null, over: -1, folders: folderNames(l, HOME, -1), names: fileNames(l, HOME, texts, new Map(), [], []), ...over,
  };
}
function paint(s: Scene, m: Partial<Motion> = {}) {
  signs = [];
  boxes = [];
  const p = createMapPainter(canvas(() => signs));
  p.resize(600, 400, 1);
  p.paint(s, { ...STILL, ...m });
  return s;
}

describe("the drawing of the map", () => {
  it("reads short and long colours, and falls back to grey", () => {
    expect(rgb("#000")).toEqual([0, 0, 0]);
    expect(rgb(" #1c1c1a")).toEqual([28, 28, 26]);
    expect(rgb("transparent")).toEqual([136, 136, 136]);
  });

  it("puts one letter on every file's place, by its links, and nothing nowhere", () => {
    const s = paint(scene());
    FILES.forEach((_, i) => expect(signs.filter(at(s.l, i)).map((x) => x.text)).toEqual([letterOf(s.degree[i])[0]]));
    expect([...signs, ...field].every((x) => Number.isFinite(x.x) && Number.isFinite(x.y))).toBe(true);
    expect(field.length).toBeGreaterThan(0);
    expect(signs.map((x) => x.text)).toEqual(expect.arrayContaining(["src/", "lib/"]));
  });

  it("marks what the session did: told in brackets, opened in the accent, changed in reverse, a note with a diamond", () => {
    const s = paint(scene({ told: new Set([1]), opened: new Set([2, 3]), changed: new Set([3]), noted: new Set([4]) }));
    const beside = (i: number) => signs.filter((x) => { const [, y] = screen(s.l, HOME, i); return Math.abs(x.y - y) < 0.01 && Math.abs(x.x - screen(s.l, HOME, i)[0]) < 8; }).map((x) => x.text);
    expect(beside(1).sort()).toEqual(["(", ")", "•"]);
    expect(signs.find(at(s.l, 2))?.colour).toBe(css("#f2b45c"));
    expect(signs.find(at(s.l, 3))?.colour).toBe(css("#000"));
    expect(boxes.filter((b) => b.colour === css("#f2b45c"))).toHaveLength(1);
    expect(signs.filter((x) => x.text === "◆")).toHaveLength(1);
  });

  it("puts the file in hand in brackets, and dims what has nothing to do with it", () => {
    const s = paint(scene({ at: 0, lit: new Set([0, 1, 4, 5]) }));
    const [x, y] = screen(s.l, HOME, 0);
    const row = signs.filter((z) => Math.abs(z.y - y) < 0.01 && "[]".includes(z.text));
    expect(row.map((z) => z.text)).toEqual(["[", "]"]);
    expect(row[0].x).toBeLessThan(x);
    expect(row[1].x).toBeGreaterThan(x);
    expect(signs.find(at(s.l, 1))?.colour).toBe(css("#eceae4"));
    expect(signs.find(at(s.l, 2))?.colour).not.toBe(css("#eceae4"));
  });

  /** Signs in a file's row, left to right. */
  const row = (s: Scene, i: number, reach = 14) => {
    const [x, y] = screen(s.l, HOME, i);
    return signs.filter((z) => Math.abs(z.y - y) < 0.01 && Math.abs(z.x - x) < reach).sort((a, b) => a.x - b.x);
  };

  it("puts braces around what goes with the message, bright, and around what was left out, quiet", () => {
    const s = paint(scene({ going: new Set([1]), left: new Set([2]), lit: new Set([1, 2]) }));
    expect(row(s, 1).map((z) => z.text)).toEqual(["{", "•", "}"]);
    expect(row(s, 2).map((z) => z.text)).toEqual(["{", "•", "}"]);
    expect(row(s, 1)[0].colour).toBe(css("#f2b45c"));
    expect(row(s, 2)[0].colour).not.toBe(css("#f2b45c"));
  });

  it("numbers what a change can reach by how far it is, and names the tests", () => {
    // 5 uses 0. Made up: 1 is two steps away, 2 is far, 6 is a test.
    const reach = new Map([[0, 0], [5, 1], [1, 2], [2, 12], [6, 1]]);
    const s = paint(scene({ at: 0, reach, tests: new Set([6]), lit: new Set(reach.keys()) }));
    const on = (i: number) => signs.filter(at(s.l, i)).map((x) => x.text);
    expect([on(5), on(1), on(2), on(6), on(3)]).toEqual([["1"], ["2"], ["+"], ["T"], ["•"]]);
    expect(signs.find(at(s.l, 6))?.colour).toBe(css("#8ccb9b"));
    // The wave passed the first ones but not the next.
    paint(s, { wave: 0 });
    expect([on(5), on(1)]).toEqual([["•"], ["•"]]);
    paint(s, { wave: 1 });
    expect([on(5), on(1)]).toEqual([["1"], ["•"]]);
  });

  it("draws the agent's way as dots in the accent, from file to file", () => {
    const amber = () => signs.filter((x) => x.text === "·" && x.colour.startsWith("rgb(") && Number(x.colour.slice(4).split(",")[0]) > Number(x.colour.split(",")[2].slice(0, -1)) * 1.8);
    paint(scene());
    expect(amber()).toEqual([]);
    paint(scene({ way: [0, 4, 6] }));
    const both = amber().length;
    paint(scene({ way: [0, 4] }));
    expect(amber().length).toBeGreaterThan(5);
    expect(both).toBeGreaterThan(amber().length);
  });

  it("puts another session's letter beside its files, and joins the files where two sessions meet", () => {
    const s = paint(scene({ others: new Map([[4, "A"], [2, "AC"]]), meets: [[0, 4]] }));
    const [x, y] = screen(s.l, HOME, 4);
    const a = signs.find((z) => z.text === "A")!;
    expect(a.x).toBeLessThan(x);
    expect(a.y).toBeLessThan(y);
    expect(a.colour).toBe(css("#d0a030"));
    expect(signs.find((z) => z.text === "AC")?.colour).toBe(css("#eceae4"));
    expect(signs.filter((z) => z.text === "~").length).toBeGreaterThan(5);
    // Both changed the same file, so the sign goes around it.
    paint(scene({ others: new Map([[4, "A"]]), meets: [[4, 4]] }));
    const around = signs.filter((z) => z.text === "~").map((z) => Math.hypot(z.x - x, z.y - y));
    expect(around.length).toBeGreaterThan(5);
    expect(Math.max(...around) - Math.min(...around)).toBeLessThan(0.01);
  });

  it("shows the agent's sign on the file it works on", () => {
    const s = paint(scene({ here: 2 }), { sign: "▌" });
    expect(signs.filter(at(s.l, 2)).map((x) => x.text)).toEqual(["▌"]);
  });

  it("wipes the whole field before it draws it again, also when the page is zoomed out", () => {
    const p = createMapPainter(canvas(() => signs));
    // Compact density at 100% scaling.
    p.resize(600, 400, 0.92);
    p.paint(scene(), STILL);
    p.recolour();
    p.paint(scene(), STILL);
    expect(wiped.length).toBeGreaterThan(1);
    for (const { w, h, of } of wiped) {
      expect(w).toBeGreaterThanOrEqual(of[0]);
      expect(h).toBeGreaterThanOrEqual(of[1]);
    }
  });

  it("types itself in: nothing at first, noise on the way", () => {
    const s = paint(scene(), { type: 0 });
    expect(signs).toEqual([]);
    paint(s, { type: 0.5 });
    const on = FILES.map((_, i) => signs.find(at(s.l, i))?.text);
    expect(on.some((t) => t !== undefined && t !== "•" && t !== "o")).toBe(true);
  });

  it("draws a folder with too many files as a disc with their number, but still shows the marked ones", () => {
    const many: GeoFile[] = Array.from({ length: 9000 }, (_, i) => ({ path: `big/${i}.ts`, uses: [(i + 1) % 9000] }));
    const s = paint(scene({ opened: new Set([7]) }, many));
    expect(crowded(s.l.folders[0], HOME)).toBe(true);
    expect(signs.map((x) => x.text)).toContain("9,000");
    expect(signs.filter((x) => x.text === "•")).toHaveLength(1);
  });
});
