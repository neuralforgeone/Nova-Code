// Draws the project map on a canvas out of characters, as the start-up star is drawn (Boot.tsx).
// Folders are rings of dots, links a field that glows where much is connected, files are letters
// that grow with their links, and the file in hand stands in brackets. It knows nothing of the
// app: a layout, a view, what is marked, and the colours of the current look.

import { decodeText } from "./boot";
import { fmtNumber } from "./i18n";
import { CHAR, grow, HOME, screen, type FileName, type Folder, type FolderName, type MapLayout, type View } from "./mapgeo";

export interface Scene {
  l: MapLayout;
  v: View;
  /** Links of each file, and their number. */
  uses: readonly (readonly number[])[];
  usedBy: readonly (readonly number[])[];
  degree: readonly number[];
  told: ReadonlySet<number>;
  opened: ReadonlySet<number>;
  changed: ReadonlySet<number>;
  noted: ReadonlySet<number>;
  /** Folders with a note on many files. */
  notedFolders: ReadonlySet<number>;
  picked: ReadonlySet<number>;
  /** Files that go with the message, and files left out. */
  going: ReadonlySet<number>;
  left: ReadonlySet<number>;
  /** Steps from the changed file to each file (`at`), and its tests. Null: off. */
  reach: ReadonlyMap<number, number> | null;
  tests: ReadonlySet<number>;
  /** The agent's route. */
  way: readonly number[];
  /** Letters of sessions that changed a file. */
  others: ReadonlyMap<number, string>;
  /** Files where two sessions meet. Twice the same when both changed it. */
  meets: readonly (readonly [number, number])[];
  /** File under the pointer, file with the open card, and the agent's file. -1: none. */
  aim: number;
  at: number;
  here: number;
  /** Files that stay bright. Null: all. */
  lit: ReadonlySet<number> | null;
  /** Folder name under the pointer, or -1. */
  over: number;
  folders: readonly FolderName[];
  names: readonly FileName[];
}

/** Progress of each motion, 0 to 1. Nothing is drawn when all are 1. */
export interface Motion {
  /** The map appears. */
  type: number;
  /** The brackets close and the name appears. */
  lock: number;
  /** The links run out from the file. */
  trails: number;
  /** A pulse runs along the links twice. */
  flow: number;
  /** Steps the change has gone. */
  wave: number;
  /** The agent moves to the next file. */
  hop: { a: number; b: number; t: number } | null;
  /** The agent arrived. */
  rings: readonly { i: number; t: number }[];
  /** Sign at the agent's file. */
  sign: string;
  /** The view is moving. */
  moving: boolean;
}
export const STILL: Motion = { type: 1, lock: 1, trails: 1, flow: 1, wave: Infinity, hop: null, rings: [], sign: "", moving: false };

export type RGB = [number, number, number];
const RAMP = " .·:-=+*#";
const NOISE = "·:-=+*#%@<>/";
const COMET = "@O*o+•··.";
const FIELD_PX = 8;
const RING_PX = 10;
const NAME_PX = 11;
/** Most links drawn as lines, and fewer while the view moves. */
const LINKS_MAX = 20_000;
const LINKS_MOVING = 5_000;
/** Closer files are drawn as one disc. */
const CROWD = 4.5;
/** With more files only numbers show, no lines. */
const WAVES_MAX = 160;

/** Reads "#1c1c1a" or "#000". */
export const rgb = (v: string): RGB => {
  const h = v.trim().replace("#", "");
  const s = h.length === 3 ? [...h].map((c) => c + c).join("") : h;
  return /^[0-9a-f]{6}$/i.test(s) ? ([0, 2, 4].map((i) => parseInt(s.slice(i, i + 2), 16)) as RGB) : [136, 136, 136];
};
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
export const mix = (a: RGB, b: RGB, k: number): RGB => a.map((v, i) => v + (b[i] - v) * clamp(k, 0, 1)) as RGB;
export const css = (c: RGB) => `rgb(${Math.round(c[0])},${Math.round(c[1])},${Math.round(c[2])})`;
const ease = (t: number) => 1 - (1 - t) ** 3;
const noise = () => NOISE[(Math.random() * NOISE.length) | 0];

/** Letter, font size and radius of a file, by its links. */
export const letterOf = (links: number): [letter: string, px: number, reach: number] => (links > 40 ? ["@", 14, 4.6] : links > 18 ? ["O", 12.5, 3.8] : links > 6 ? ["o", 11.5, 3.2] : ["•", 11, 2]);

/** Distance between files of a folder on screen. */
const spacing = (f: Folder, v: View) => (f.r * v.k * 1.7) / Math.sqrt(f.files.length);
/** Too many files: draw one disc with the number. */
export const crowded = (f: Folder, v: View) => f.files.length > 30 && spacing(f, v) < CROWD;

/** Walks along a link in steps of `px` inside the pane. */
function walk(l: MapLayout, v: View, i: number, j: number, px: number, at: (x: number, y: number, t: number) => void) {
  const a = l.spots[i];
  const b = l.spots[j];
  const [ax, ay] = screen(l, v, i);
  const [bx, by] = screen(l, v, j);
  const f = l.folders[a.folder];
  const g = l.folders[b.folder];
  const qx = f === g ? (ax + bx) / 2 - (by - ay) * 0.12 : ((f.x + g.x) / 2) * v.k + v.x;
  const qy = f === g ? (ay + by) / 2 + (bx - ax) * 0.12 : ((f.y + g.y) / 2) * v.k + v.y;
  const first = Math.hypot(qx - ax, qy - ay);
  const second = Math.hypot(bx - qx, by - qy);
  const steps = Math.max(2, Math.ceil((first + second) / px));
  // Largest step on the curve, so points outside can be skipped.
  const longest = (2 * Math.max(first, second)) / steps || 1;
  for (let k = 1; k < steps; k++) {
    const t = k / steps;
    const u = 1 - t;
    const x = u * u * ax + 2 * u * t * qx + t * t * bx;
    const y = u * u * ay + 2 * u * t * qy + t * t * by;
    const out = Math.max(-x, x - l.w, -y, y - l.h);
    if (out > 0) k += Math.ceil(out / longest) - 1;
    else at(x, y, t);
  }
}

export function createMapPainter(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext("2d")!;
  const plate = document.createElement("canvas");
  const pen = plate.getContext("2d")!;
  let font = "monospace";
  const C = { bg: [0, 0, 0] as RGB, faint: [0, 0, 0] as RGB, dim: [0, 0, 0] as RGB, mid: [0, 0, 0] as RGB, fg: [0, 0, 0] as RGB, acc: [0, 0, 0] as RGB, add: [0, 0, 0] as RGB, del: [0, 0, 0] as RGB, warn: [0, 0, 0] as RGB };
  let scale = 1;
  let cw = 5;
  const ch = FIELD_PX * 1.12;
  let cols = 0;
  let rows = 0;
  /** How many links pass each cell of the character grid, and the view it was counted for. */
  let field = new Float32Array(0);
  let counted: { l: MapLayout; v: View; each: number } | null = null;
  /** Most links in one cell. */
  let peak = { l: null as MapLayout | null, n: 1 };
  /** How far the plate's picture of the field is typed in. -1: it has to be drawn again. */
  let plated = -1;

  /** Reads the colours again. */
  function recolour() {
    const s = getComputedStyle(canvas);
    for (const k of Object.keys(C) as (keyof typeof C)[]) C[k] = rgb(s.getPropertyValue(k === "bg" ? "--s1" : `--${k}`));
    font = s.getPropertyValue("--ui").trim() || font;
    plated = -1;
  }

  /** `dots`: screen pixels per page pixel. */
  function resize(w: number, h: number, dots: number) {
    scale = dots;
    for (const c of [canvas, plate]) {
      c.width = Math.max(1, Math.round(w * dots));
      c.height = Math.max(1, Math.round(h * dots));
    }
    pen.font = `${FIELD_PX}px ${font}`;
    cw = pen.measureText("M").width * 1.05 || 5;
    cols = Math.ceil(w / cw);
    rows = Math.ceil(h / ch);
    field = new Float32Array(cols * rows);
    counted = null;
  }

  function count(s: Scene, v: View, each: number) {
    field.fill(0);
    const put = (x: number, y: number, n: number) => {
      const c = Math.floor(x / cw);
      const r = Math.floor(y / ch);
      if (c >= 0 && r >= 0 && c < cols && r < rows) field[r * cols + c] += n;
    };
    let n = 0;
    s.uses.forEach((us, i) => {
      for (const j of us) if (n++ % each === 0) walk(s.l, v, i, j, cw * 0.95, (x, y) => put(x, y, each));
    });
    for (const f of s.l.folders) {
      if (!crowded(f, v)) continue;
      const [cx, cy, r] = [f.x * v.k + v.x, f.y * v.k + v.y, f.r * v.k];
      for (let y = Math.max(ch / 2, cy - r); y <= Math.min(s.l.h, cy + r); y += ch) {
        for (let x = Math.max(cw / 2, cx - r); x <= Math.min(s.l.w, cx + r); x += cw) put(x, y, 14 * Math.max(0, 1 - Math.hypot(x - cx, y - cy) / r));
      }
    }
  }

  /** Counts the field for this view, if it is another one than the last. */
  function measure(s: Scene, moving: boolean) {
    const { l, v } = s;
    const links = s.uses.reduce((n, u) => n + u.length, 0);
    const each = Math.ceil(links / (moving ? LINKS_MOVING : LINKS_MAX)) || 1;
    if (counted?.l === l && counted.each === each && counted.v.k === v.k && counted.v.x === v.x && counted.v.y === v.y) return;
    // Brightness comes from the whole map.
    if (peak.l !== l) {
      count(s, HOME, Math.ceil(links / LINKS_MAX) || 1);
      peak = { l, n: field.reduce((a, b) => Math.max(a, b), 6) };
    }
    count(s, v, each);
    counted = { l, v, each };
    plated = -1;
  }

  /** The field as characters, drawn once per view and kept. */
  function plateField(type: number) {
    if (plated === type) return;
    plated = type;
    // Wiped in its own pixels: below a scale of 1 the page's pixels end before the canvas does.
    pen.setTransform(1, 0, 0, 1, 0, 0);
    pen.clearRect(0, 0, plate.width, plate.height);
    pen.setTransform(scale, 0, 0, scale, 0, 0);
    pen.font = `${FIELD_PX}px ${font}`;
    pen.textAlign = "center";
    pen.textBaseline = "middle";
    const glow = ease(clamp((type - 0.15) / 0.85, 0, 1));
    const full = Math.log1p(peak.n);
    let last = -1;
    for (let i = 0; i < field.length; i++) {
      if (!field[i]) continue;
      const c = i % cols;
      const r = (i / cols) | 0;
      // Small fixed noise, so busy places do not look flat.
      const rough = 1 + (((((c * 73856093) ^ (r * 19349663)) >>> 0) % 256) / 255 - 0.5) * 0.3;
      const b = Math.min(1, Math.log1p(field[i]) / full) * glow;
      const step = clamp(Math.round(b * rough * (RAMP.length - 1)), 0, RAMP.length - 1);
      if (!step) continue;
      const tone = Math.ceil(b * 12);
      if (tone !== last) pen.fillStyle = css(mix(C.bg, mix(C.faint, C.dim, tone / 9), 0.5 + tone / 24));
      last = tone;
      pen.fillText(RAMP[step], (c + 0.5) * cw, (r + 0.5) * ch);
    }
  }

  /** When the wave reaches a file, in steps. */
  function comes(s: Scene, i: number, level: number): number {
    const [x, y] = screen(s.l, s.v, i);
    const [ax, ay] = screen(s.l, s.v, s.at);
    return level - 1 + Math.min(1, Math.hypot(x - ax, y - ay) / (0.6 * Math.hypot(s.l.w, s.l.h)));
  }

  function paint(s: Scene, m: Motion) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.fillStyle = css(C.bg);
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    measure(s, m.moving);
    plateField(m.type);
    ctx.globalAlpha = s.lit ? 0.38 : 1;
    ctx.drawImage(plate, 0, 0);
    ctx.globalAlpha = 1;
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.lineJoin = "round";
    for (const f of s.l.folders) circle(s, f, m.type);
    for (let k = 1; k < s.way.length; k++) dots(s, s.way[k - 1], s.way[k], 7, "·", mix(C.bg, C.acc, s.lit ? 0.22 : 0.5));
    if (s.reach) waves(s, s.reach, m.wave);
    else if (s.at >= 0) trails(s, m);
    for (const [a, b] of s.meets) overlap(s, a, b);
    files(s, m);
    for (const r of m.rings) if (r.t >= 0) ring(s, r.i, r.t);
    if (m.hop) comet(s, m.hop.a, m.hop.b, m.hop.t);
    names(s, m);
  }

  /** A folder: a ring of dots, typed around from the top. */
  function circle(s: Scene, f: Folder, type: number) {
    const { l, v } = s;
    const [x, y, r] = [f.x * v.k + v.x, f.y * v.k + v.y, (f.r + 1) * v.k];
    if (x + r < 0 || y + r < 0 || x - r > l.w || y - r > l.h) return;
    ctx.font = `${RING_PX}px ${font}`;
    ctx.fillStyle = css(mix(C.bg, C.dim, s.lit ? 0.34 : 0.58));
    const dots = Math.max(14, Math.round((2 * Math.PI * r) / 7.5));
    for (let k = 0; k < dots * Math.min(1, type * 1.4); k++) {
      const t = (k / dots) * 2 * Math.PI - Math.PI / 2;
      const px = x + r * Math.cos(t);
      const py = y + r * Math.sin(t);
      if (px > -5 && py > -5 && px < l.w + 5 && py < l.h + 5) ctx.fillText("·", px, py);
    }
    if (type < 1 || !crowded(f, v)) return;
    say(fmtNumber(f.files.length), x, y, C.mid);
  }

  function files(s: Scene, m: Motion) {
    const { l, v } = s;
    const g = grow(v.k);
    const far = Math.hypot(l.w, l.h) / 2;
    const packed = l.folders.map((f) => crowded(f, v));
    const room = l.folders.map((f) => spacing(f, v));
    const isLit = (i: number) => !s.lit || s.lit.has(i);
    const met = new Set(s.meets.flat());
    const isMarked = (i: number) => s.going.has(i) || s.left.has(i) || s.others.has(i) || s.opened.has(i) || s.told.has(i) || s.noted.has(i) || i === s.aim || i === s.at || i === s.here || s.picked.has(i) || !!s.lit?.has(i);
    const inSight: number[] = [];
    l.spots.forEach((spot, i) => {
      const [x, y] = screen(l, v, i);
      if (x > -12 && y > -12 && x < l.w + 12 && y < l.h + 12 && (!packed[spot.folder] || isMarked(i))) inSight.push(i);
    });
    // The busy ones lie over the quiet ones, and what counts now over the rest.
    inSight.sort((a, b) => Number(isLit(a)) - Number(isLit(b)) || s.degree[a] - s.degree[b]);
    for (const i of inSight) {
      const [x, y] = screen(l, v, i);
      const opened = s.opened.has(i);
      const marked = isMarked(i);
      // Appears from the middle outwards.
      const p = clamp((m.type - 0.6 * Math.min(1, Math.hypot(x - l.w / 2, y - l.h / 2) / far)) / 0.36, 0, 1);
      if (p <= 0) continue;
      const [final, px, reach] = letterOf(s.degree[i]);
      // Letters shrink where files are close.
      const tight = room[l.spots[i].folder];
      const size = px * g * (marked ? 1 : clamp(tight / 10, 0.55, 1));
      ctx.fillStyle = css(C.bg);
      ctx.beginPath();
      ctx.arc(x, y, marked ? size * 0.42 + 1.4 : Math.min(size * 0.42 + 1.4, tight * 0.5), 0, 7);
      ctx.fill();
      ctx.font = `600 ${size.toFixed(1)}px ${font}`;
      if (p < 1) {
        ctx.fillStyle = css(mix(C.bg, C.dim, p));
        ctx.fillText(noise(), x, y);
        continue;
      }
      const level = i === s.at ? undefined : s.reach?.get(i);
      const wave = level === undefined ? 0 : comes(s, i, level);
      const came = m.wave >= wave;
      const lit = (isLit(i) && came) || i === s.aim;
      const amber = lit ? C.acc : mix(C.bg, C.acc, 0.55);
      if (i === s.here && m.sign) {
        ctx.fillStyle = css(C.acc);
        ctx.fillText(m.sign, x, y);
      } else if (level !== undefined && came) {
        // Noise from the wave, and the number of steps.
        const fresh = m.wave < wave + 0.5;
        ctx.font = `600 ${Math.max(size, 11.5 * g).toFixed(1)}px ${font}`;
        ctx.fillStyle = css(fresh ? C.fg : s.tests.has(i) ? C.add : mix(C.bg, C.fg, level === 1 ? 1 : level === 2 ? 0.75 : 0.55));
        ctx.fillText(fresh ? noise() : s.tests.has(i) ? "T" : level > 9 ? "+" : String(level), x, y);
      } else if (s.changed.has(i)) {
        // Changed files are drawn in reverse.
        ctx.fillStyle = css(amber);
        ctx.fillRect(x - size * 0.42, y - size * 0.55, size * 0.84, size * 1.06);
        ctx.fillStyle = css(C.bg);
        ctx.fillText(final, x, y);
      } else {
        ctx.fillStyle = css(opened ? amber : !lit ? mix(C.bg, C.mid, 0.32) : s.lit || i === s.aim ? C.fg : mix(C.bg, C.mid, 0.92));
        ctx.fillText(final, x, y);
      }
      if (s.going.has(i) || s.left.has(i)) pair("{", "}", x, y, (reach + 3.6) * g, 13 * g, s.going.has(i) ? C.acc : mix(C.bg, C.acc, 0.4));
      else if (s.told.has(i)) pair("(", ")", x, y, (reach + 3) * g, 13 * g, amber);
      if (s.picked.has(i)) pair("<", ">", x, y, (reach + 5) * g, 13 * g, C.fg);
      // Leaves room for the brackets.
      const off = i === (s.aim >= 0 ? s.aim : s.at) || s.picked.has(i) ? 5 : 0;
      const who = s.others.get(i);
      if (who) {
        ctx.fillStyle = css(met.has(i) ? C.warn : lit ? C.fg : mix(C.bg, C.fg, 0.4));
        ctx.font = `600 ${(9 * g).toFixed(1)}px ${font}`;
        ctx.fillText(who, x - (reach + 3.4 + off + (who.length - 1) * 2.7) * g, y - (reach + 3.2 + off * 0.6) * g);
      }
      if (s.noted.has(i)) {
        ctx.fillStyle = css(lit ? C.fg : mix(C.bg, C.fg, 0.4));
        ctx.font = `${(8 * g).toFixed(1)}px ${font}`;
        ctx.fillText("◆", x + (reach + 2.4 + off) * g, y - (reach + 2.4 + off * 0.6) * g);
      }
    }
  }

  /** One sign on each side of a file. */
  function pair(left: string, right: string, x: number, y: number, gap: number, size: number, c: RGB) {
    ctx.fillStyle = css(c);
    ctx.font = `600 ${size.toFixed(1)}px ${font}`;
    ctx.fillText(left, x - gap, y);
    ctx.fillText(right, x + gap, y);
  }

  /** A row of signs along the way between two files. */
  function dots(s: Scene, a: number, b: number, px: number, sign: string, c: RGB) {
    ctx.fillStyle = css(c);
    ctx.font = `600 ${RING_PX}px ${font}`;
    walk(s.l, s.v, a, b, px, (x, y) => ctx.fillText(sign, x, y));
  }

  /** Wavy line where two sessions meet. */
  function overlap(s: Scene, a: number, b: number) {
    if (a !== b) return dots(s, a, b, 8, "~", C.warn);
    ctx.fillStyle = css(C.warn);
    ctx.font = `600 ${RING_PX}px ${font}`;
    around(s, a, 13 * grow(s.v.k), 9, "~");
  }

  /** Lines of a change, from file to file. */
  function waves(s: Scene, reach: ReadonlyMap<number, number>, wave: number) {
    if (reach.size > WAVES_MAX) return;
    for (const [i, level] of reach) {
      const from = level && wave >= comes(s, i, level) ? s.uses[i].find((j) => reach.get(j) === level - 1) : undefined;
      if (from !== undefined) dots(s, from, i, 6.5, "·", mix(C.bg, s.tests.has(i) ? C.add : C.fg, level === 1 ? 0.55 : 0.34));
    }
  }

  /** Links of the open file. What it uses is brighter. */
  function trails(s: Scene, m: Motion) {
    const reach = ease(m.trails);
    const pulse = m.flow > 0 && m.flow < 1 ? (m.flow * 2) % 1 : -1;
    const users = s.usedBy[s.at];
    ctx.font = `${RING_PX}px ${font}`;
    for (const [list, own, k] of [[users, false, users.length > 40 ? 0.3 : 0.5], [s.uses[s.at], true, 0.85]] as const) {
      for (const j of list) walk(s.l, s.v, own ? s.at : j, own ? j : s.at, 6.5, (x, y, t) => {
        if ((own ? t : 1 - t) > reach) return;
        const near = pulse < 0 ? 0 : 1 - Math.abs(t - pulse) / 0.09;
        ctx.fillStyle = css(mix(C.bg, C.fg, near > 0 ? k + (1 - k) * near : k));
        ctx.fillText(near > 0.3 ? "•" : "·", x, y);
      });
    }
  }

  /** Signs in a circle around a file. */
  function around(s: Scene, i: number, r: number, n: number, sign: string) {
    const [x, y] = screen(s.l, s.v, i);
    for (let k = 0; k < n; k++) ctx.fillText(sign, x + r * Math.cos((k / n) * 2 * Math.PI), y + r * Math.sin((k / n) * 2 * Math.PI));
  }

  function ring(s: Scene, i: number, t: number) {
    const r = 8 + 26 * ease(t);
    ctx.fillStyle = css(mix(C.bg, C.acc, 1 - t));
    ctx.font = `600 ${RING_PX}px ${font}`;
    around(s, i, r, Math.round((2 * Math.PI * r) / 7), "·");
  }

  /** The agent's comet with its tail. */
  function comet(s: Scene, a: number, b: number, t: number) {
    const head = t < 0.5 ? 2 * t * t : 1 - (2 - 2 * t) ** 2 / 2;
    ctx.font = `600 12px ${font}`;
    walk(s.l, s.v, a, b, 8, (x, y, at) => {
      const back = Math.floor((head - at) * 24);
      if (at > head || back >= COMET.length) return;
      ctx.fillStyle = css(mix(C.bg, C.acc, 1 - back / COMET.length));
      ctx.fillText(COMET[back], x, y);
    });
  }

  /** A name with an edge, so it is easy to read. */
  function say(text: string, x: number, y: number, c: RGB, weight = 400) {
    ctx.font = `${weight} ${NAME_PX}px ${font}`;
    ctx.strokeStyle = css(C.bg);
    ctx.lineWidth = 5;
    ctx.strokeText(text, x, y);
    ctx.fillStyle = css(c);
    ctx.fillText(text, x, y);
  }

  function names(s: Scene, m: Motion) {
    const inHand = s.aim >= 0 ? s.aim : s.at;
    const typed = clamp((m.type - 0.25) / 0.6, 0, 1);
    ctx.textBaseline = "alphabetic";
    if (typed > 0) for (const f of s.folders) {
      say(typed < 1 ? decodeText(f.text, typed, noise) : f.text, f.x, f.y, f.folder === s.over ? C.fg : s.lit ? mix(C.bg, C.dim, 0.75) : C.dim);
      if (typed >= 1 && s.notedFolders.has(f.folder)) say("◆", f.x + (f.text.length * CHAR) / 2 + 7, f.y, s.lit ? mix(C.bg, C.fg, 0.4) : C.fg);
    }
    ctx.textAlign = "left";
    const named = clamp((m.type - 0.7) / 0.3, 0, 1);
    if (named > 0) for (const n of s.names) {
      const own = n.i === inHand;
      const known = Math.min(named, own ? m.lock : 1);
      // "state.ts +12 −3": the numbers in the colours of a diff.
      const [, name, plus = "", minus = ""] = /^(.*?)( \+\d+)?( −\d+)?$/.exec(n.text)!;
      const c = own || (n.strong && (!s.lit || s.lit.has(n.i))) ? C.fg : s.lit ? C.dim : C.mid;
      say(known < 1 ? decodeText(name, known, noise) : name, n.x, n.y, c, own ? 600 : 400);
      if (plus) say(plus, n.x + name.length * CHAR, n.y, C.add);
      if (minus) say(minus, n.x + (name.length + plus.length) * CHAR, n.y, C.del);
    }
    if (inHand < 0) return;
    // The brackets come in from both sides and close around the file.
    const [x, y] = screen(s.l, s.v, inHand);
    const g = grow(s.v.k);
    const p = ease(m.lock);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.globalAlpha = 0.25 + 0.75 * p;
    pair("[", "]", x, y, (letterOf(s.degree[inHand])[2] + 5) * g + (1 - p) * 13, 14.5 * g, C.acc);
    ctx.globalAlpha = 1;
  }

  recolour();
  return { paint, resize, recolour };
}
