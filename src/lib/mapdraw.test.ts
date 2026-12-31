// Tests what the map draws, with a fake canvas.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMapPainter, crowded, letterOf, rgb, STILL, type Motion, type Scene } from "./mapdraw";
import { fileNames, folderNames, HOME, layout, linksOf, screen, type GeoFile } from "./mapgeo";

interface Sign { text: string; x: number; y: number; colour: string; alpha: number }
/** The two canvases: the map, and the moving signs over it. */
let signs: Sign[] = [];
let still: Sign[] = [];
let boxes: { x: number; y: number; colour: string }[] = [];
/** Every picture of the field: pixels and width. */
let fields: { px: Uint32Array; w: number }[] = [];
/** Place and size of the field on screen. */
let laid: { x: number; y: number; w: number; h: number; alpha: number }[] = [];

const TOKENS: Record<string, string> = { "--s1": "#000", "--faint": "#3b3a37", "--dim": "#8a8880", "--mid": "#aeaca4", "--fg": "#eceae4", "--acc": "#f2b45c", "--add": "#8ccb9b", "--del": "#ef8f83", "--warn": "#d0a030", "--ui": "mono" };
const css = (hex: string) => `rgb(${rgb(hex).join(",")})`;

function canvas(main = false): HTMLCanvasElement {
  const el = { width: 0, height: 0, style: {}, after() {}, getContext: () => ctx };
  /** Everything drawn since the last wipe. */
  let own: Sign[] = [];
  let round: [number, number] = [0, 0];
  const wipe = () => {
    signs = signs.filter((x) => !own.includes(x));
    own = [];
  };
  const ctx = {
    fillStyle: "", strokeStyle: "", font: "", textAlign: "", textBaseline: "", lineJoin: "", lineWidth: 1, globalAlpha: 1,
    setTransform() {}, beginPath() {}, strokeText() {},
    arc(x: number, y: number) { round = [x, y]; },
    // A filled circle is a file. One in the background colour only makes room.
    fill() { if (this.fillStyle !== css("#000")) this.fillText("•", ...round); },
    clearRect() { wipe(); },
    drawImage(_: unknown, x: number, y: number, w: number, h: number) { laid.push({ x, y, w, h, alpha: this.globalAlpha }); },
    measureText: () => ({ width: 4.8 }),
    createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }),
    putImageData(i: ImageData) { fields.push({ px: new Uint32Array(i.data.buffer).slice(), w: i.width }); },
    getImageData(_x: number, _y: number, w: number, h: number) {
      const px = new Uint32Array(w * h);
      for (const z of own) px[Math.floor(z.y) * w + Math.floor(z.x)] = 1 + " .·:-=+*#".indexOf(z.text);
      return { data: new Uint8ClampedArray(px.buffer), width: w, height: h };
    },
    fillRect(x: number, y: number, w: number) {
      if (w === el.width) wipe();
      else boxes.push({ x, y, colour: this.fillStyle });
    },
    fillText(text: string, x: number, y: number) {
      const sign = { text, x, y, colour: this.fillStyle, alpha: this.globalAlpha };
      own.push(sign);
      signs.push(sign);
      if (main) still.push(sign);
    },
  };
  return el as unknown as HTMLCanvasElement;
}
/** Canvases for the field are not the map itself. */
const offMap = () => {
  const el = canvas();
  const ctx = el.getContext("2d")!;
  const write = ctx.fillText.bind(ctx);
  ctx.fillText = (...a: Parameters<typeof write>) => { write(...a); signs.pop(); };
  return el;
};
/** Signs in the last picture of the field. */
const inked = (f = fields.at(-1)!) => [...f.px].flatMap((p, i) => (p ? [[i % f.w, Math.floor(i / f.w), p]] : []));

beforeEach(() => {
  signs = [];
  still = [];
  boxes = [];
  fields = [];
  laid = [];
  // The first one is the canvas on top.
  let asked = 0;
  vi.stubGlobal("document", { createElement: () => (asked++ % 3 ? offMap() : canvas()) });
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
  const p = createMapPainter(canvas(true));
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
    expect(signs.every((x) => Number.isFinite(x.x) && Number.isFinite(x.y))).toBe(true);
    expect(inked().length).toBeGreaterThan(20);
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
    const amber = () => boxes.filter((x) => Number(x.colour.slice(4).split(",")[0]) > Number(x.colour.split(",")[2].slice(0, -1)) * 1.8);
    paint(scene());
    expect(amber()).toEqual([]);
    paint(scene({ way: [0, 4, 6] }));
    const both = amber().length;
    paint(scene({ way: [0, 4] }));
    expect(amber().length).toBeGreaterThan(5);
    expect(both).toBeGreaterThan(amber().length);
  });

  it("lets the links of the file in hand run out from it, bright to what it uses, and a pulse along them", () => {
    const s = scene({ at: 0, lit: new Set([0, 1, 4, 5]) });
    const [x, y] = screen(s.l, HOME, 0);
    /** How far the dots are, and their colours. */
    const run = (m: Partial<Motion>) => {
      paint(s, m);
      return { n: boxes.length, far: Math.max(0, ...boxes.map((b) => Math.hypot(b.x - x, b.y - y))), tones: new Set(boxes.map((b) => b.colour)).size };
    };
    const [none, some, all] = [run({ trails: 0 }), run({ trails: 0.1 }), run({})];
    expect(none.n).toBe(0);
    expect(some.n).toBeGreaterThan(0);
    expect(some.far).toBeLessThan(all.far * 0.6);
    // One colour for what it uses, one for what uses it. The pulse is brighter.
    expect(all.tones).toBe(2);
    expect(run({ flow: 0.25 }).tones).toBeGreaterThan(4);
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

  /** A painter that has drawn `s` once. */
  const begun = (s: Scene, dots = 1) => {
    const p = createMapPainter(canvas(true));
    p.resize(600, 400, dots);
    p.paint(s, STILL);
    return p;
  };
  const moved = (s: Scene, v: Partial<Scene["v"]>): Scene => ({ ...s, v: { ...s.v, ...v } });

  it("leaves nothing of the old field when it types it again, also when the page is zoomed out", () => {
    const s = scene();
    // Compact density at 100% scaling.
    const p = begun(s, 0.92);
    const before = inked();
    p.paint(moved(s, { k: 3, x: -900, y: -700 }), STILL);
    p.paint(s, STILL);
    expect(fields.length).toBe(3);
    expect(inked()).toEqual(before);
  });

  it("moves the field with the map as a picture, and types it again only when it has to", () => {
    const s = moved(scene(), { k: 3, x: -600, y: -400 });
    const p = begun(s);
    const was = laid.at(-1)!;
    for (let i = 1; i <= 30; i++) p.paint(moved(s, { x: -600 + i, y: -400 - i }), { ...STILL, moving: true });
    expect(fields.length).toBe(1);
    expect([laid.at(-1)!.x - was.x, laid.at(-1)!.y - was.y]).toEqual([30, -30]);
    // At rest only the place changes, not the signs.
    p.paint(moved(s, { x: -570, y: -430 }), STILL);
    expect(fields.length).toBe(1);
    // Too far away, so a new picture is made.
    p.paint(moved(s, { x: -100, y: -400 }), { ...STILL, moving: true });
    expect(fields.length).toBe(2);
  });

  it("scales the field on the way to another zoom, and types it in its own size at the end", () => {
    const s = moved(scene(), { k: 3, x: -600, y: -400 });
    const p = begun(s);
    const { w, h } = laid.at(-1)!;
    // 300, 200 is the middle and stays there.
    const at = (k: number) => moved(s, { k, x: 300 - (900 * k) / 3, y: 200 - (600 * k) / 3 });
    p.paint(at(3.3), { ...STILL, moving: true });
    expect(fields.length).toBe(1);
    expect(laid.at(-1)!.w / w).toBeCloseTo(1.1);
    expect(laid.at(-1)!.h / h).toBeCloseTo(1.1);
    p.paint(at(3.3), STILL);
    expect(fields.length).toBe(2);
    expect(laid.at(-1)!.w).toBe(w);
    // Far fewer pictures than frames.
    for (let k = 3.3; k < 9; k *= 1.01) p.paint(at(k), { ...STILL, moving: true });
    expect(fields.length).toBeLessThan(9);
  });

  it("keeps each character where it was when the field is typed again at the same zoom", () => {
    const s = moved(scene(), { k: 3, x: -600, y: -400 });
    const p = begun(s);
    const [a, f] = [laid.at(-1)!, fields.at(-1)!];
    p.paint(moved(s, { x: -430.4, y: -400 }), STILL);
    expect(fields.length).toBe(2);
    const [b, g] = [laid.at(-1)!, fields.at(-1)!];
    /** Signs both views show, by place on the map. */
    const seen = (at: typeof a, of: typeof f, x: number) => inked(of).map(([c, r, p]) => [c + at.x - x, r + at.y, p] as const).filter(([c, r]) => c > 640 && c < 1150 && r > 5 && r < 395).map(([c, r, p]) => `${Math.round(c)} ${r} ${p}`);
    expect(seen(a, f, -600).length).toBeGreaterThan(10);
    expect(seen(b, g, -430)).toEqual(seen(a, f, -600));
    // On whole pixels, or the text blurs.
    expect([b.x, b.y].every(Number.isInteger)).toBe(true);
  });

  it("makes the field quiet while only some files count", () => {
    begun(scene());
    begun(scene({ at: 0, lit: new Set([0, 1]) }));
    expect(laid.map((x) => x.alpha === 1)).toEqual([true, false]);
  });

  it("puts a ring of dots around each folder, typed around from the top", () => {
    const s = scene({}, NAMES.map((path) => ({ path, uses: [] })));
    /** Distance of each dot from its ring, and its angle from 0 to 1. */
    const ring = (m: Partial<Motion>) => {
      const p = createMapPainter(canvas(true));
      p.resize(600, 400, 1);
      p.paint(s, { ...STILL, ...m });
      const { x: x0, y: y0 } = laid.at(-1)!;
      return inked().map(([c, r]) => {
        const all = s.l.folders.map((f) => [Math.abs(Math.hypot(c + x0 - f.x, r + y0 - f.y) - f.r - 1), ((Math.atan2(r + y0 - f.y, c + x0 - f.x) / (2 * Math.PI) + 1.26) % 1)]);
        return all.sort((a, b) => a[0] - b[0])[0];
      });
    };
    const all = ring({});
    expect(all.length).toBeGreaterThan(14 * s.l.folders.length);
    expect(Math.max(...all.map(([off]) => off))).toBeLessThan(1.5);
    const some = ring({ type: 0.35 });
    expect(some.length).toBeGreaterThan(5);
    expect(Math.max(...some.map(([, around]) => around))).toBeLessThan(0.6);
  });

  it("draws only what moves by itself again: the brackets, the agent's sign, a comet", () => {
    const s = scene({ here: 2, aim: 0 });
    const p = begun(s);
    still = [];
    p.paint(s, { ...STILL, lock: 0.5 });
    expect(signs.filter((x) => "[]".includes(x.text))).toHaveLength(2);
    p.paint(s, { ...STILL, hop: { a: 0, b: 4, t: 0.6 }, rings: [{ i: 4, t: 0.2 }] });
    expect(signs.filter((x) => x.text === "@").length).toBeGreaterThan(0);
    expect(still).toEqual([]);
    p.paint(s, { ...STILL, sign: "▌" });
    const once = still.length;
    p.paint(s, { ...STILL, sign: "▐" });
    expect(signs.filter(at(s.l, 2)).map((x) => x.text)).toEqual(["▐"]);
    expect(still.length).toBe(once);
    // Another file is another scene.
    p.paint({ ...s, aim: 1 }, STILL);
    expect(still.length).toBeGreaterThan(once);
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
