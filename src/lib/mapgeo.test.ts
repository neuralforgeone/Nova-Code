// Tests where folders, files and names go on the map.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  atHome,
  bringIn,
  cardSpot,
  carry,
  closer,
  covers,
  fileAt,
  fileNames,
  folderNames,
  held,
  layout,
  linksOf,
  screen,
  seatFor,
  seatSpot,
  step,
  toFolder,
  zoomAt,
  type Box,
  type FileName,
  type GeoFile,
  type MapLayout,
  type View,
  HOME,
} from "./mapgeo";

const fixture: [string, number[]][] = JSON.parse(readFileSync(new URL("../../test-fixtures/map-files.json", import.meta.url), "utf8"));
const files: GeoFile[] = fixture.map(([path, uses]) => ({ path, uses }));
const texts = files.map((f) => f.path.slice(f.path.lastIndexOf("/") + 1));
const SIZES: [number, number][] = [[694, 694], [460, 560], [1100, 800]];
const DIRS: [number, number][] = [[4, 0], [-4, 0], [0, 4], [0, -4], [4 * Math.SQRT1_2, 4 * Math.SQRT1_2], [-4 * Math.SQRT1_2, 4 * Math.SQRT1_2], [4 * Math.SQRT1_2, -4 * Math.SQRT1_2], [-4 * Math.SQRT1_2, -4 * Math.SQRT1_2]];

const overlap = (a: Box, b: Box) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
/** Files with the most links first. */
const byDegree = (fs: GeoFile[]) => {
  const { degree } = linksOf(fs);
  return fs.map((_, i) => i).sort((a, b) => degree[b] - degree[a] || a - b);
};
const order = byDegree(files);
/** The 48 files with the most links get a name. */
function namesAt(l: MapLayout, v: View, all = false, taken: Box[] = []): FileName[] {
  const want = new Map(order.slice(0, 48).map((i, k) => [i, 1000 - k] as [number, number]));
  return fileNames(l, v, texts, want, taken, all ? order : []);
}
/** The middle of the pane is on the map. */
function inside(l: MapLayout, v: View): boolean {
  const eps = 1e-9;
  const mx = (l.w / 2 - v.x) / v.k, my = (l.h / 2 - v.y) / v.k;
  return v.k >= 1 - eps && v.k <= l.most + eps && mx >= -eps && my >= -eps && mx <= l.w + eps && my <= l.h + eps;
}
function allFinite(l: MapLayout): boolean {
  const nums = [l.w, l.h, l.most, ...l.gap, ...l.folders.flatMap((f) => [f.x, f.y, f.r, f.half]), ...l.spots.flatMap((s) => [s.x, s.y, s.r])];
  return nums.every(Number.isFinite);
}
/** Map of the test project, or of a big made-up one. */
function madeUp(n: number, folders: number): GeoFile[] {
  let seed = 7;
  const rnd = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
  return Array.from({ length: n }, (_, i) => {
    const g = i % folders;
    const uses = [0, 1, 2].map(() => Math.floor(rnd() * n)).filter((j) => j !== i);
    return { path: `p${g % 30}/d${g}/f${i}.ts`, uses };
  });
}

describe("links", () => {
  it("lists each file once as a user, also when a link is repeated", () => {
    const { usedBy, degree } = linksOf([
      { path: "a.ts", uses: [1, 1] },
      { path: "b.ts", uses: [] },
    ]);
    expect(usedBy).toEqual([[], [0]]);
    expect(degree).toEqual([1, 1]);
  });
});

describe.each(SIZES)("layout at %i x %i", (w, h) => {
  const l = layout(files, w, h);

  it("folder circles do not overlap and stay in the pane", () => {
    for (let a = 0; a < l.folders.length; a++) {
      const f = l.folders[a];
      expect(f.x - f.r).toBeGreaterThanOrEqual(0);
      expect(f.x + f.r).toBeLessThanOrEqual(w);
      expect(f.y - f.r).toBeGreaterThanOrEqual(0);
      expect(f.y + f.r).toBeLessThanOrEqual(h);
      for (let b = a + 1; b < l.folders.length; b++) {
        const g = l.folders[b];
        expect(Math.hypot(f.x - g.x, f.y - g.y)).toBeGreaterThanOrEqual(f.r + g.r);
      }
    }
  });

  it("folder names do not lie on other names or on other folders' circles", () => {
    const named = l.folders.filter((f) => !f.quiet);
    const box = (f: (typeof l.folders)[number]): Box => {
      const cy = f.y - f.r - 15 / 2 - 1;
      return [f.x - f.half, cy - 15 / 2, f.x + f.half, cy + 15 / 2];
    };
    for (const f of named) {
      const b = box(f);
      expect(b[0]).toBeGreaterThanOrEqual(0);
      expect(b[2]).toBeLessThanOrEqual(w);
      expect(b[1]).toBeGreaterThanOrEqual(0);
      for (const g of l.folders) {
        if (g === f) continue;
        const nx = Math.min(Math.max(g.x, b[0]), b[2]), ny = Math.min(Math.max(g.y, b[1]), b[3]);
        expect(Math.hypot(g.x - nx, g.y - ny)).toBeGreaterThanOrEqual(g.r);
      }
    }
    for (let a = 0; a < named.length; a++) for (let c = a + 1; c < named.length; c++) expect(overlap(box(named[a]), box(named[c]))).toBe(false);
  });

  it("every file has one spot inside its folder's circle", () => {
    expect(l.spots).toHaveLength(files.length);
    l.spots.forEach((s, i) => {
      const f = l.folders[s.folder];
      expect(f.files).toContain(i);
      expect(Math.hypot(s.x - f.x, s.y - f.y)).toBeLessThanOrEqual(f.r);
    });
    expect(allFinite(l)).toBe(true);
  });

  it("the same input gives the same layout twice", () => {
    expect(JSON.stringify(layout(files, w, h))).toBe(JSON.stringify(l));
  });

  it("a click exactly on a file picks that file", () => {
    const names = namesAt(l, HOME);
    for (let i = 0; i < files.length; i++) {
      const [x, y] = screen(l, HOME, i);
      expect(fileAt(l, HOME, names, x, y)).toBe(i);
    }
  });

  it("a click 4 px off picks the right file at once or after closer, at least 98% of the time", () => {
    const names = namesAt(l, HOME);
    let right = 0, total = 0;
    for (let i = 0; i < files.length; i++) for (const [dx, dy] of DIRS) {
      total++;
      const [x, y] = screen(l, HOME, i);
      const j = fileAt(l, HOME, names, x + dx, y + dy);
      if (j === i) { right++; continue; }
      const v = j >= 0 ? closer(l, HOME, j) : null;
      if (!v) continue;
      const [x2, y2] = screen(l, v, i);
      if (fileAt(l, v, namesAt(l, v), x2 + dx, y2 + dy) === i) right++;
    }
    expect(right / total).toBeGreaterThanOrEqual(0.98);
  });

  it("zooming in and out at one point comes back to where it was", () => {
    const deeper = zoomAt(l, HOME, w / 2, h / 2, 2);
    for (const v0 of [HOME, deeper]) for (const [px, py] of [[w * 0.3, h * 0.4], [w / 2, h / 2], [w * 0.8, h * 0.7]]) {
      const back = zoomAt(l, zoomAt(l, v0, px, py, 1.5), px, py, 1 / 1.5);
      expect(back.k).toBeCloseTo(v0.k, 6);
      expect(back.x).toBeCloseTo(v0.x, 6);
      expect(back.y).toBeCloseTo(v0.y, 6);
    }
  });

  it("the point under the pointer stays under it when zooming", () => {
    for (let gx = 1; gx < 10; gx++) for (let gy = 1; gy < 10; gy++) {
      const px = (w * gx) / 10, py = (h * gy) / 10;
      const v = zoomAt(l, HOME, px, py, 1.5);
      expect((px - v.x) / v.k).toBeCloseTo(px / HOME.k, 6);
      expect((py - v.y) / v.k).toBeCloseTo(py / HOME.k, 6);
    }
  });

  it("can be moved at any zoom, and the middle of the pane never leaves the map", () => {
    // Half of the map may leave on each side.
    expect(held(l, { k: 1, x: 120, y: -80 })).toEqual({ k: 1, x: 120, y: -80 });
    expect(held(l, { k: 1, x: 1e4, y: -1e4 })).toEqual({ k: 1, x: w / 2, y: -h / 2 });
    const views: View[] = [];
    for (let k = 0.5; k < 90; k *= 1.7) for (const f of [-1e4, -300, 0, 300, 1e4]) views.push({ k, x: f, y: -f });
    for (const v of views) expect(inside(l, held(l, v))).toBe(true);
    for (let gx = 0; gx <= 10; gx++) for (let gy = 0; gy <= 10; gy++) {
      const z = zoomAt(l, zoomAt(l, HOME, (w * gx) / 10, (h * gy) / 10, 3), (w * gy) / 10, (h * gx) / 10, 0.2);
      expect(inside(l, z)).toBe(true);
    }
    for (let i = 0; i < files.length; i += 37) expect(inside(l, toFolder(l, l.spots[i].folder))).toBe(true);
  });

  it("is whole and in its place again when it is zoomed out all the way", () => {
    expect(zoomAt(l, { k: 1, x: 150, y: 40 }, 10, 10, 0.8)).toEqual(HOME);
    expect(zoomAt(l, { k: 1.2, x: -30, y: 90 }, w, h, 0.5)).toEqual(HOME);
    expect(atHome(HOME)).toBe(true);
    expect(atHome({ k: 1, x: 40, y: 0 })).toBe(false);
  });

  it("keeps a moved whole map moved when the pane changes", () => {
    const wide = layout(files, w * 1.3, h);
    const v = carry(l, { k: 1, x: 90, y: -30 }, wide, (i) => i, -1);
    expect(v.k).toBe(1);
    expect(atHome(v)).toBe(false);
  });

  it("names never overlap at zoom 1, 2 and 5, and stay in the pane", () => {
    for (const k of [1, 2, 5]) {
      const v = held(l, { k, x: w / 2 - (w / 2) * k, y: h / 2 - (h / 2) * k });
      const folderBoxes = folderNames(l, v, -1).map((f) => f.box);
      const all = [...folderBoxes, ...namesAt(l, v, true, folderBoxes).map((n) => n.box)];
      for (let a = 0; a < all.length; a++) {
        expect(all[a][0]).toBeGreaterThanOrEqual(0);
        expect(all[a][2]).toBeLessThanOrEqual(w);
        for (let b = a + 1; b < all.length; b++) expect(overlap(all[a], all[b])).toBe(false);
      }
    }
  });

  it("a name is given only to a file whose dot is in the pane or near it", () => {
    for (const k of [2, 5]) {
      const v = held(l, { k, x: w / 2 - (w / 2) * k, y: h / 2 - (h / 2) * k });
      for (const n of namesAt(l, v, true)) {
        const [x, y] = screen(l, v, n.i);
        expect(x).toBeGreaterThanOrEqual(-10);
        expect(x).toBeLessThanOrEqual(w + 10);
        expect(y).toBeGreaterThanOrEqual(-10);
        expect(y).toBeLessThanOrEqual(h + 10);
      }
    }
  });

  it("cardSpot stays in the pane and does not cover its own file", () => {
    const cw = 320, ch = 180;
    for (let i = 0; i < files.length; i += 3) {
      const c = cardSpot(l, HOME, i, cw, ch, []);
      expect(c.dock).toBe(w < 520);
      expect(c.left).toBeGreaterThanOrEqual(8);
      expect(c.top).toBeGreaterThanOrEqual(8);
      expect(c.left + cw).toBeLessThanOrEqual(Math.max(w - 8, c.left));
      expect(c.top + ch).toBeLessThanOrEqual(Math.max(h - 8, c.top));
      const [x, y] = screen(l, HOME, i);
      const covers = x > c.left - 12 && x < c.left + cw + 12 && y > c.top - 12 && y < c.top + ch + 12;
      expect(covers).toBe(false);
    }
  });
});

describe("the card of a file while the map moves", () => {
  const l = layout(files, 840, 470);
  const cw = 320, ch = 250;
  const i = l.spots.findIndex((s) => Math.abs(s.x - 420) < 60 && Math.abs(s.y - 235) < 60);
  /** Moves the map in steps and counts how often the card changes sides. */
  const walk = (views: View[], w = cw, h = ch, l0 = l) => {
    let seat = seatFor(l0, views[0], i, w, h, []), changes = 0, alone = 0;
    let at = seatSpot(l0, views[0], i, w, h, seat), file = screen(l0, views[0], i);
    for (const v of views) {
      let kept = true;
      if (covers(l0, v, i, w, h, seat)) {
        const next = seatFor(l0, v, i, w, h, [], at);
        if (!covers(l0, v, i, w, h, next)) [seat, kept, changes] = [next, false, changes + 1];
      }
      const p = seatSpot(l0, v, i, w, h, seat), f = screen(l0, v, i);
      if (kept) alone = Math.max(alone, Math.hypot(p.left - at.left, p.top - at.top) - Math.hypot(f[0] - file[0], f[1] - file[1]));
      [at, file] = [p, f];
    }
    return { changes, alone };
  };
  const pan = (from: number, to: number, n: number, y = 0): View[] => Array.from({ length: n + 1 }, (_, k) => held(l, { k: 1.6, x: from + ((to - from) * k) / n, y }));

  it("goes exactly as far as its file, and is back where it was when the map is", () => {
    const v = held(l, { k: 1.6, x: -250, y: -140 });
    const seat = seatFor(l, v, i, cw, ch, []);
    const [x, y] = screen(l, v, i), a = seatSpot(l, v, i, cw, ch, seat);
    const moved = held(l, { ...v, x: v.x + 9, y: v.y - 6 });
    const b = seatSpot(l, moved, i, cw, ch, seat), [x2, y2] = screen(l, moved, i);
    expect([b.left - a.left, b.top - a.top].map(Math.round)).toEqual([x2 - x, y2 - y].map(Math.round));
    expect(seatSpot(l, v, i, cw, ch, seat)).toEqual(a);
  });

  it("changes sides at most once on the way across, and never runs ahead of its file", () => {
    for (const y of [-200, -80, 40]) {
      const there = walk(pan(500, -900, 28, y));
      expect(there.changes).toBeLessThanOrEqual(1);
      expect(there.alone).toBeLessThan(1);
      expect(walk([...pan(500, -900, 28, y), ...pan(-900, 500, 28, y)]).changes).toBeLessThanOrEqual(3);
    }
  });

  it("steps aside by the shortest way when its file comes under it", () => {
    // The file moves up under the card.
    const v = held(l, { k: 1.6, x: 500 - l.spots[i].x * 1.6, y: 300 - l.spots[i].y * 1.6 });
    const from = { left: 340, top: 8 };
    expect(screen(l, v, i).map(Math.round)).toEqual([500, 300]);
    const up = { ...v, y: v.y - 55 };
    const p = cardSpot(l, up, i, cw, ch, [], from);
    expect(Math.hypot(p.left - from.left, p.top - from.top)).toBeLessThan(200);
    expect(covers(l, up, i, cw, ch, seatFor(l, up, i, cw, ch, [], from))).toBe(false);
    // Something is in the way, so take the next best side.
    const other = cardSpot(l, up, i, cw, ch, [{ box: [p.left, p.top, p.left + 10, p.top + 10], cost: 1000 }], from);
    expect([other.left, other.top]).not.toEqual([p.left, p.top]);
  });

  it("stays in the pane when its file leaves it", () => {
    for (const v of [...pan(500, -900, 20), ...pan(500, -900, 20, 300), held(l, { k: 8, x: 0, y: 0 }), held(l, { k: 8, x: -5000, y: -3000 })]) {
      const p = seatSpot(l, v, i, cw, ch, seatFor(l, HOME, i, cw, ch, []));
      expect(p.left).toBeGreaterThanOrEqual(8);
      expect(p.top).toBeGreaterThanOrEqual(8);
      expect(p.left + cw).toBeLessThanOrEqual(l.w - 8);
      expect(p.top + ch).toBeLessThanOrEqual(l.h - 8);
    }
  });

  it("keeps its distance when it grows: the edge that faces the file stays", () => {
    const seat = seatFor(l, HOME, i, cw, ch, []);
    const [x, y] = screen(l, HOME, i);
    const gap = (w: number, h: number) => {
      const p = seatSpot(l, HOME, i, w, h, seat);
      return [Math.max(p.left - x, x - p.left - w), Math.max(p.top - y, y - p.top - h)].map((n) => (n > 0 ? Math.round(n) : 0));
    };
    expect(gap(cw, ch - 60)).toEqual(gap(cw, ch));
  });

  it("does not flutter where no side is free, or on a narrow map", () => {
    const small = layout(files, 540, 300);
    const s = small.spots[i];
    const views = Array.from({ length: 40 }, (_, k) => held(small, { k: 1.2, x: 270 - s.x * 1.2 + Math.sin(k) * 30, y: 150 - s.y * 1.2 + Math.cos(k * 1.7) * 30 }));
    expect(walk(views, cw, ch, small).changes).toBeLessThanOrEqual(1);
    const narrow = layout(files, 460, 560);
    const n = narrow.spots[i];
    // The file crosses the middle, the card stays on its side.
    const across = Array.from({ length: 40 }, (_, k) => held(narrow, { k: 1.5, x: 230 - n.x * 1.5, y: 280 - n.y * 1.5 + (k % 2 ? 20 : -20) }));
    expect(walk(across, 444, 200, narrow).changes).toBe(0);
  });
});

describe("the folder names of the whole map", () => {
  it("are all there at any size, but for quiet folders", () => {
    const missing: string[] = [];
    for (let w = 460; w <= 1240; w += 60) for (const h of [480, 664, 820]) {
      const l = layout(files, w, h), named = new Set(folderNames(l, HOME, -1).map((n) => n.folder));
      l.folders.forEach((f, k) => { if (!f.quiet && !named.has(k)) missing.push(`${w}x${h} ${f.name}`); });
    }
    expect(missing).toEqual([]);
  });
});

describe("short folder names", () => {
  // These circles are small, so a long name is cut.
  const labels = (...dirs: string[]) => {
    const fs = [...Array.from({ length: 300 }, (_, n) => ({ path: `lib/${n}.ts`, uses: [] })), ...dirs.flatMap((d) => [1, 2, 3].map((n) => ({ path: `${d}/${n}.ts`, uses: [] })))];
    return layout(fs, 700, 500).folders.map((f) => f.label).sort();
  };

  it("keep the first and the last part, or the last two when that would name several folders the same", () => {
    expect(labels("source/components/navigation")).toEqual(["lib/", "source/…/navigation/"]);
    expect(labels("packages/first/src", "packages/second/src")).toEqual(["lib/", "…/first/src/", "…/second/src/"]);
  });
});

describe("small and empty projects", () => {
  const one: GeoFile[] = [{ path: "a.ts", uses: [] }];
  const flat: GeoFile[] = [
    { path: "src/a.ts", uses: [] },
    { path: "src/b.ts", uses: [] },
    { path: "src/c.ts", uses: [] },
  ];
  it.each([
    ["one file", one],
    ["one folder without links", flat],
    ["an empty project", []],
  ])("%s gives finite numbers and no errors", (_, fs) => {
    for (const [w, h] of SIZES) {
      const l = layout(fs, w, h);
      expect(allFinite(l)).toBe(true);
      expect(l.folders.length > 0).toBe(fs.length > 0);
      expect(l.spots).toHaveLength(fs.length);
      expect(l.gap).toHaveLength(fs.length);
      expect(JSON.stringify(l)).not.toContain("NaN");
      const txt = fs.map((f) => f.path);
      expect(fileNames(l, HOME, txt, new Map(fs.map((_, i) => [i, 1])), [], fs.map((_, i) => i)).every((n) => Number.isFinite(n.x))).toBe(true);
      expect(fileAt(l, HOME, [], 10, 10)).toBeLessThan(fs.length);
    }
  });

  it("a single file stands in the middle of a small circle", () => {
    const l = layout(one, 900, 700), [f] = l.folders;
    expect(f.r).toBeLessThan(60);
    expect([l.spots[0].x, l.spots[0].y]).toEqual([f.x, f.y]);
  });

  it("an empty project has no folders, spots or names", () => {
    const l = layout([], 694, 694);
    expect(l.folders).toEqual([]);
    expect(l.spots).toEqual([]);
    expect(folderNames(l, HOME, -1)).toEqual([]);
    expect(fileNames(l, HOME, [], new Map(), [], [])).toEqual([]);
  });
});

describe("the big project", () => {
  it("20,000 files in 900 folders: layout under 3 s, at most 60 folders", () => {
    const big = madeUp(20000, 900);
    const t0 = performance.now();
    const l = layout(big, 694, 694);
    const ms = performance.now() - t0;
    expect(ms).toBeLessThan(3000);
    expect(l.folders.length).toBeLessThanOrEqual(60);
    expect(allFinite(l)).toBe(true);
  }, 20000);
});

describe("stepping and moving to a file", () => {
  const l = layout(files, 694, 694);

  it("a step goes to a file in that direction, or stays where it is", () => {
    for (let i = 0; i < files.length; i += 11) {
      const j = step(l, i, 1, 0);
      if (j !== i) expect(l.spots[j].x - l.spots[i].x).toBeGreaterThan(0);
    }
    const rightmost = l.spots.reduce((a, s, i) => (s.x > l.spots[a].x ? i : a), 0);
    expect(step(l, rightmost, 1, 0)).toBe(rightmost);
  });

  it("bringIn does nothing at zoom 1, and at a zoom where the file is inside", () => {
    expect(bringIn(l, HOME, 0)).toBeNull();
    const v = zoomAt(l, HOME, 347, 347, 2);
    const mid = l.spots.findIndex((_, i) => { const [x, y] = screen(l, v, i); return x > 60 && y > 60 && x < 634 && y < 634; });
    expect(mid).toBeGreaterThanOrEqual(0);
    expect(bringIn(l, v, mid)).toBeNull();
  });

  it("carry keeps the whole map whole, and a closer view on the same file in the same part of the pane", () => {
    const wide = layout(files, 1100, 800);
    expect(carry(l, HOME, wide, (i) => i, -1)).toEqual(HOME);
    const at = 40;
    const v = closer(l, HOME, at) ?? zoomAt(l, HOME, 200, 200, 3);
    const [x, y] = screen(l, v, at);
    const w = carry(l, v, wide, (i) => i, at);
    const [x2, y2] = screen(wide, w, at);
    expect(w.k).toBeCloseTo(v.k, 6);
    expect(Math.abs(x2 / 1100 - x / 694)).toBeLessThan(0.12);
    expect(Math.abs(y2 / 800 - y / 694)).toBeLessThan(0.12);
  });

  it("carry goes by the file in the middle when none is in hand, and home when that file is gone", () => {
    const v = zoomAt(l, HOME, 300, 300, 4);
    const same = carry(l, v, l, (i) => i, -1);
    expect(same.k).toBeCloseTo(v.k, 6);
    expect(same.x).toBeCloseTo(v.x, 3);
    expect(same.y).toBeCloseTo(v.y, 3);
    expect(carry(l, v, l, () => -1, -1)).toEqual(HOME);
  });

  it("cardSpot goes where it covers the least that counts", () => {
    const i = l.spots.findIndex((s) => Math.abs(s.x - 347) < 40 && Math.abs(s.y - 347) < 40);
    const free = cardSpot(l, HOME, i, 200, 120, []);
    const side = free.left > l.spots[i].x ? [free.left, 0, 694, 694] : [0, 0, free.left + 200, 694];
    const other = cardSpot(l, HOME, i, 200, 120, [{ box: side as Box, cost: 500 }]);
    expect(other.left > side[2] || other.left + 200 < side[0]).toBe(true);
  });

  it("fileNames keeps a name off the marks around its file", () => {
    const i = order[0], want = new Map([[i, 1]]);
    const [near] = fileNames(l, HOME, texts, want, [], []);
    const [wide] = fileNames(l, HOME, texts, want, [], [], new Map([[i, l.spots[i].r + 10.5]]));
    const away = (n: FileName) => { const [x, y] = screen(l, HOME, i), b = n.box; return Math.hypot(Math.max(b[0] - x, x - b[2], 0), Math.max(b[1] - y, y - b[3], 0)); };
    expect(away(wide)).toBeGreaterThanOrEqual(away(near) + 8.9);
  });

  it("a file at the edge gets its name, moved inside", () => {
    const edge = l.spots.reduce((a, s, i) => (s.x > l.spots[a].x ? i : a), 0), [x, y] = screen(l, HOME, edge);
    // Blocked on the left, no room on the right.
    const [name] = fileNames(l, HOME, texts.map((t, i) => (i === edge ? "a-rather-long-name.test.tsx" : t)), new Map([[edge, 1]]), [[0, y - 7, x - 2, y + 7]], []);
    expect(name.i).toBe(edge);
    expect(name.box[2]).toBeLessThanOrEqual(694);
    expect(name.box[0]).toBeLessThan(x);
  });

  it("closer does nothing when the file has room", () => {
    const few = layout([1, 2, 3].map((n) => ({ path: `${n}.ts`, uses: [] })), 694, 694);
    expect(few.gap.every((g) => g >= 26)).toBe(true);
    expect(closer(few, HOME, 0)).toBeNull();
    expect(closer(l, HOME, 0)?.k).toBeGreaterThan(1);
  });
});
