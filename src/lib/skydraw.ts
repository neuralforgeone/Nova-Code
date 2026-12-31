// The sky above the chat: files as stars, the agent's route as a line.

import { css, mix, rgb, type RGB } from "./mapdraw";
import { layout, linksOf, type Folder, type GeoFile } from "./mapgeo";

/** Size of the star field. */
const W = 900;
const H = 300;
/** Most stars in the field. */
const MOST = 700;
/** Smallest part of the field to show. */
const LEAST = [0.5, 0.45] as const;
const SIGNS = [".", "·", "+", "*"];
const rank = (links: number) => (links > 40 ? 3 : links > 18 ? 2 : links > 6 ? 1 : 0);
/** Free room around a star. */
const ROOM = [6.5, 7.5, 9, 12];
const OWN = 13;
const PX = [9, 10, 11, 13];
const COMET = "*+·..";

interface Place {
  x: number;
  y: number;
  rank: number;
}
export interface Field {
  spots: ReadonlyMap<string, Place>;
  folders: ReadonlyMap<string, Folder>;
  /** Most links first. */
  order: readonly string[];
}
export interface Frame {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}
export interface Band {
  w: number;
  h: number;
}
/** A file of the session, in the order opened. */
export interface Seen {
  path: string;
  n: number;
}
export interface Star {
  path: string;
  x: number;
  y: number;
  rank: number;
}

export function fieldOf(files: readonly GeoFile[]): Field {
  const { degree } = linksOf(files);
  const kept = files
    .map((_, i) => i)
    .sort((a, b) => degree[b] - degree[a] || a - b)
    .slice(0, MOST);
  const mine = [...kept].sort((a, b) => a - b);
  const again = new Map(mine.map((i, k) => [i, k]));
  const l = layout(mine.map((i) => ({ path: files[i].path, uses: files[i].uses.flatMap((j) => again.get(j) ?? []) })), W, H);
  return {
    spots: new Map(l.spots.map((s, k) => [files[mine[k]].path, { x: s.x, y: s.y, rank: rank(degree[mine[k]]) }])),
    folders: new Map(l.folders.map((f) => [f.name, f])),
    order: kept.map((i) => files[i].path),
  };
}

/** Same text, same number from 0 to 1. */
const hash = (s: string) => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0) / 2 ** 32;
};

/** Place of a file. New files get one near their folder. */
function placeOf(f: Field, path: string): Place | null {
  const own = f.spots.get(path);
  if (own) return own;
  for (let dir = path; dir !== "./"; ) {
    const cut = dir.replace(/\/$/, "").lastIndexOf("/");
    dir = cut < 0 ? "./" : dir.slice(0, cut + 1);
    const c = f.folders.get(dir);
    if (!c) continue;
    const turn = hash(path) * 2 * Math.PI;
    return { x: c.x + c.r * 0.7 * Math.cos(turn), y: c.y + c.r * 0.7 * Math.sin(turn), rank: 0 };
  }
  return null;
}

/** The part of the field to show. `was` stays while it fits. */
export function frameOf(f: Field, seen: readonly string[], was?: Frame): Frame {
  const at = seen.flatMap((p) => placeOf(f, p) ?? []);
  const inside = (s: Place, v: Frame) => s.x >= v.x0 && s.x <= v.x1 && s.y >= v.y0 && s.y <= v.y1;
  if (was && at.length && at.every((s) => inside(s, was))) return was;
  const all = at.length ? at : [...f.spots.values()];
  if (!all.length) return { x0: 0, y0: 0, x1: W, y1: H };
  const span = (pick: (s: Place) => number, least: number, max: number, a = Infinity, b = -Infinity): [number, number] => {
    for (const s of all) {
      a = Math.min(a, pick(s));
      b = Math.max(b, pick(s));
    }
    const more = Math.max(0, (least * max - (b - a)) / 2);
    return [a - more, b + more];
  };
  const held = at.length ? was : undefined;
  const [x0, x1] = span((s) => s.x, LEAST[0], W, held?.x0, held?.x1);
  const [y0, y1] = span((s) => s.y, LEAST[1], H, held?.y0, held?.y1);
  // Nothing opened yet: fill the whole band.
  return at.length ? { x0, y0, x1, y1 } : { x0: x0 + (x1 - x0) * 0.09, y0, x1: x1 - (x1 - x0) * 0.2, y1 };
}

/** Nearest free place. */
function clear(s: Star, others: readonly Star[], w: number, h: number): Star {
  for (let r = 0; r <= 48; r += 6) for (let k = 0; k < (r ? 12 : 1); k++) {
    const x = s.x + r * Math.cos((k / 12) * 2 * Math.PI);
    const y = s.y + r * Math.sin((k / 12) * 2 * Math.PI);
    if (x > 34 && x < w - 84 && y > 8 && y < h - 6 && others.every((o) => Math.hypot(o.x - x, o.y - y) >= OWN)) return { ...s, x, y };
  }
  return s;
}

/** Stars in the band. `own`: files of the session. */
export function starsIn(f: Field, v: Frame, { w, h }: Band, seen: readonly Seen[]): { stars: Star[]; own: Star[] } {
  // Away from the grip and the buttons.
  const at = (path: string, s: Place, up: number): Star => ({ path, x: 42 + ((s.x - v.x0) / (v.x1 - v.x0)) * (w - 136) + (hash(`${path}~`) - 0.5) * 18, y: 11 + up * (h - 18), rank: s.rank });
  // Each star keeps its place when new ones come.
  const own: Star[] = [];
  for (const { path, n } of seen) {
    const s = placeOf(f, path);
    if (s) own.push(clear(at(path, s, 0.06 + 0.88 * ((0.25 + n * 0.618034) % 1)), own, w, h));
  }
  const mine = new Set(seen.map((s) => s.path));
  const stars: Star[] = [];
  for (const p of f.order) {
    if (mine.has(p)) continue;
    const place = f.spots.get(p)!;
    const s = at(p, place, ((place.y - v.y0) / (v.y1 - v.y0)) * 0.3 + hash(p) * 0.7);
    if (s.x < 6 || s.x > w - 6 || s.y < 5 || s.y > h - 2 || (s.x > w - 78 && s.y < 40)) continue;
    if (own.some((r) => Math.hypot(r.x - s.x, r.y - s.y) < OWN) || stars.some((o) => Math.hypot(o.x - s.x, o.y - s.y) < ROOM[o.rank])) continue;
    stars.push(s);
  }
  return { stars, own };
}

/** The star near the pointer, within 11 px. */
export function starAt(stars: readonly Star[], x: number, y: number): Star | null {
  let best: Star | null = null;
  let d0 = 11;
  for (const s of stars) {
    const d = Math.hypot(s.x - x, s.y - y);
    if (d < d0) [best, d0] = [s, d];
  }
  return best;
}

export interface SkyScene {
  stars: readonly Star[];
  /** Files of the session. */
  own: readonly Star[];
  changed: ReadonlySet<string>;
  /** The agent's route. It is at the last one. */
  way: readonly Star[];
  /** 0: at rest. 1: the agent works. */
  glow: number;
  tick: number;
  /** Sign on the newest star while the agent works. */
  sign: string;
  /** Way of the comet, 0 to 1. */
  hop: number;
  /** Star under the pointer. */
  over: { star: Star; name: string } | null;
}

export function createSkyPainter(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext("2d")!;
  let font = "monospace";
  /** Last font. Setting one is slow. */
  let set = "";
  let scale = 1;
  let band: Band = { w: 0, h: 0 };
  const C = { bg: [0, 0, 0] as RGB, dim: [0, 0, 0] as RGB, mid: [0, 0, 0] as RGB, fg: [0, 0, 0] as RGB, acc: [0, 0, 0] as RGB };

  function recolour() {
    const s = getComputedStyle(canvas);
    for (const k of Object.keys(C) as (keyof typeof C)[]) C[k] = rgb(s.getPropertyValue(k === "bg" ? "--s1" : `--${k}`));
    font = s.getPropertyValue("--ui").trim() || font;
  }
  function resize(b: Band, dots: number) {
    band = b;
    scale = dots;
    canvas.width = Math.max(1, Math.round(b.w * dots));
    canvas.height = Math.max(1, Math.round(b.h * dots));
  }
  const put = (sign: string, x: number, y: number, px: number, c: RGB, weight = 400) => {
    const f = `${weight} ${px}px ${font}`;
    if (f !== set) ctx.font = set = f;
    ctx.fillStyle = css(c);
    ctx.fillText(sign, x, y);
  };

  function paint(s: SkyScene) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    set = "";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    for (const star of s.stars) {
      // Some stars flare up at times.
      const lit = s.glow > 0 && Math.sin(s.tick * 0.3 + hash(star.path) * 60) > 0.94;
      const r = Math.min(3, star.rank + (lit ? 1 : 0));
      put(SIGNS[r], star.x, star.y, PX[r], mix(C.bg, star.rank > 1 ? C.mid : C.dim, (0.5 + star.rank * 0.05) * (1 + 0.5 * s.glow) + (lit ? 0.35 : 0)));
    }
    const newest = s.way.at(-1);
    s.way.forEach((b, i) => {
      if (i && (i < s.way.length - 1 || s.hop >= 1)) line(s.way[i - 1], b, 0.32 + 0.28 * s.glow);
    });
    for (const star of s.own) {
      if (star.path === newest?.path) continue;
      const changed = s.changed.has(star.path);
      put(changed ? "@" : "*", star.x, star.y, changed ? 11 : 13, mix(C.bg, C.acc, s.way.some((w) => w.path === star.path) ? 0.8 + 0.2 * s.glow : 0.5), 600);
    }
    if (newest) {
      if (s.hop < 1) comet(s.way[s.way.length - 2] ?? newest, newest, s.hop);
      else if (s.sign) {
        put(s.sign, newest.x, newest.y, 13, C.acc, 600);
        // Light to the sides, then up and down.
        const [dx, dy] = s.tick % 6 < 3 ? [9, 0] : [0, 9];
        for (const k of [-1, 1]) put("·", newest.x + dx * k, newest.y + dy * k, 10, mix(C.bg, C.acc, 0.7));
      } else put(s.changed.has(newest.path) ? "@" : "*", newest.x, newest.y, s.changed.has(newest.path) ? 11 : 13, mix(C.bg, C.acc, 0.8 + 0.2 * s.glow), 600);
    }
    if (s.over) named(s.over.star, s.over.name);
  }

  function line(a: Star, b: Star, k: number) {
    const d = Math.hypot(b.x - a.x, b.y - a.y);
    const c = mix(C.bg, C.acc, k);
    for (let at = 9; at < d - 7; at += 6) put("·", a.x + ((b.x - a.x) * at) / d, a.y + ((b.y - a.y) * at) / d, 9, c);
  }
  function comet(a: Star, b: Star, t: number) {
    const head = 1 - (1 - t) ** 2;
    const d = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    for (let k = 0; k < COMET.length; k++) {
      const at = head - (k * 6) / d;
      if (at > 0) put(COMET[k], a.x + (b.x - a.x) * at, a.y + (b.y - a.y) * at, 12, mix(C.bg, C.acc, 1 - k / COMET.length), 600);
    }
  }
  /** Name on the side with more room. */
  function named(star: Star, name: string) {
    const right = star.x < band.w / 2;
    ctx.textAlign = right ? "left" : "right";
    ctx.font = `11px ${font}`;
    ctx.lineJoin = "round";
    ctx.lineWidth = 6;
    ctx.strokeStyle = css(C.bg);
    const x = star.x + (right ? 10 : -10);
    ctx.strokeText(name, x, star.y);
    ctx.fillStyle = css(C.fg);
    ctx.fillText(name, x, star.y);
  }

  recolour();
  return { paint, resize, recolour };
}
