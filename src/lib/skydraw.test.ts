import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { GeoFile } from "./mapgeo";
import { fieldOf, frameOf, starAt, starsIn, type Band } from "./skydraw";

const FILES: GeoFile[] = (JSON.parse(readFileSync("test-fixtures/map-files.json", "utf8")) as [string, number[]][]).map(([path, uses]) => ({ path, uses }));
const BAND: Band = { w: 430, h: 60 };
const field = fieldOf(FILES);
const seen = ["src/state.ts", "src/lib/chat.ts", "sidecar/session.ts", "src/components/Chat.tsx"].filter((p) => FILES.some((f) => f.path === p));

const numbered = (paths: string[]) => paths.map((path, n) => ({ path, n }));

describe("the sky", () => {
  it("shows every file of the session inside the band, clear of the buttons", () => {
    expect(seen.length).toBeGreaterThan(2);
    const { own } = starsIn(field, frameOf(field, seen), BAND, numbered(seen));
    expect(own.map((s) => s.path)).toEqual(seen);
    for (const s of own) {
      expect(s.x).toBeGreaterThan(30);
      expect(s.x).toBeLessThan(BAND.w - 80);
      expect(s.y).toBeGreaterThan(5);
      expect(s.y).toBeLessThan(BAND.h);
    }
  });

  it("leaves the corner with the buttons free", () => {
    const { stars } = starsIn(field, frameOf(field, []), { w: 430, h: 110 }, []);
    expect(stars.some((s) => s.x > 430 - 78 && s.y >= 40)).toBe(true);
    expect(stars.filter((s) => s.x > 430 - 78 && s.y < 40)).toEqual([]);
  });

  it("keeps a dozen files of one folder apart", () => {
    const lib = FILES.map((f) => f.path).filter((p) => p.startsWith("src/lib/")).slice(0, 12);
    const { own } = starsIn(field, frameOf(field, lib), BAND, numbered(lib));
    expect(own).toHaveLength(12);
    own.forEach((a, i) => own.slice(i + 1).forEach((b) => expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThanOrEqual(13)));
  });

  it("keeps stars apart, so they never run into a smear", () => {
    for (const files of [[], seen]) {
      const { stars, own } = starsIn(field, frameOf(field, files), BAND, numbered(files));
      expect(stars.length).toBeGreaterThan(40);
      expect(stars.length).toBeLessThan(400);
      stars.forEach((a, i) => {
        for (const b of [...stars.slice(i + 1), ...own]) expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThanOrEqual(6.5);
      });
    }
  });

  it("leaves the stars of the session where they are when another file is opened", () => {
    const v = frameOf(field, seen);
    const before = starsIn(field, v, BAND, numbered(seen.slice(0, 2))).own;
    expect(starsIn(field, v, BAND, numbered(seen)).own.slice(0, 2)).toEqual(before);
    for (const [i, a] of starsIn(field, v, BAND, numbered(seen)).own.entries()) for (const b of starsIn(field, v, BAND, numbered(seen)).own.slice(i + 1)) expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThanOrEqual(13);
  });

  it("does not move while the agent goes from file to file inside the frame", () => {
    const [first, ...rest] = seen;
    const wide = frameOf(field, seen);
    // The frame only grows or stays.
    let f = frameOf(field, [first]);
    for (let n = 1; n <= rest.length; n++) {
      const next = frameOf(field, seen.slice(0, n + 1), f);
      expect(next.x0).toBeLessThanOrEqual(f.x0);
      expect(next.x1).toBeGreaterThanOrEqual(f.x1);
      f = next;
    }
    expect(frameOf(field, seen.slice(0, 2), wide)).toBe(wide);
  });

  it("has a place for a file the map does not know yet: in its folder", () => {
    const { own } = starsIn(field, frameOf(field, ["src/lib/brand-new.ts"]), BAND, numbered(["src/lib/brand-new.ts"]));
    expect(own).toHaveLength(1);
    const [again] = starsIn(field, frameOf(field, ["src/lib/brand-new.ts"]), BAND, numbered(["src/lib/brand-new.ts"])).own;
    expect(again).toEqual(own[0]);
    // New folder: use the nearest one on the map.
    expect(starsIn(field, frameOf(field, []), BAND, numbered(["src/lib/new/deep/x.ts"])).own).toHaveLength(1);
  });

  it("finds the star under the pointer", () => {
    const { own } = starsIn(field, frameOf(field, seen), BAND, numbered(seen));
    expect(starAt(own, own[1].x + 4, own[1].y - 3)?.path).toBe(seen[1]);
    expect(starAt(own, -50, -50)).toBeNull();
  });

  it("is empty without files", () => {
    const none = fieldOf([]);
    expect(starsIn(none, frameOf(none, []), BAND, [])).toEqual({ stars: [], own: [] });
    expect(starsIn(none, frameOf(none, ["a.ts"]), BAND, numbered(["a.ts"])).stars).toEqual([]);
  });

  it("stays quick in a huge project", () => {
    const many: GeoFile[] = Array.from({ length: 20_000 }, (_, i) => ({ path: `pkg${i % 40}/src/m${i % 7}/f${i}.ts`, uses: [(i * 7) % 20_000, (i * 13) % 20_000] }));
    const t = performance.now();
    const f = fieldOf(many);
    // The files with the most links.
    expect(f.spots.size).toBe(700);
    starsIn(f, frameOf(f, []), BAND, []);
    expect(performance.now() - t).toBeLessThan(600);
  });
});
