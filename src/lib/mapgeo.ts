// Places for folders, files, names and the card. Same input, same map.

export interface GeoFile { path: string; uses: readonly number[] }
export interface Folder { name: string; label: string; files: number[]; x: number; y: number; r: number; half: number; quiet: boolean }
/** Place of one file. `folder` is an index in `folders`. */
export interface Spot { x: number; y: number; r: number; folder: number }
export interface MapLayout { w: number; h: number; folders: Folder[]; spots: Spot[]; gap: number[]; most: number }
export interface View { k: number; x: number; y: number }
export type Box = [x0: number, y0: number, x1: number, y1: number];
export interface FolderName { folder: number; text: string; x: number; y: number; box: Box }
export interface FileName { i: number; text: string; x: number; y: number; box: Box; strong: boolean }

/** Width of a Geist Mono character at 11 px. */
export const CHAR = 6.6;
export const HOME: View = { k: 1, x: 0, y: 0 };
/** The whole map, not moved. */
export const atHome = (v: View) => v.k <= 1.01 && Math.abs(v.x) < 1 && Math.abs(v.y) < 1;
const LABEL = 15;
const ALONE = 0.45;
/** Most room a file of a small project gets. */
const ROOMY = 32;
const MAX_FOLDERS = 60;
const MAX_ZOOM = 80;

/** Files and names grow slower than the map. */
export const grow = (k: number) => k ** 0.42;
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const overlap = (a: Box, b: Box) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
/** Folder of a path with a slash at the end. "./" for the root. */
const dirOf = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/") + 1) : "./");

/** Links without repeats, self links or unknown files. */
function linked(files: readonly GeoFile[]) {
  const n = files.length;
  const uses = files.map((f, i) => [...new Set(f.uses)].filter((j) => Number.isInteger(j) && j !== i && j >= 0 && j < n));
  const usedBy: number[][] = files.map(() => []);
  uses.forEach((us, i) => us.forEach((j) => usedBy[j].push(i)));
  const degree = uses.map((us, i) => us.length + usedBy[i].length);
  return { uses, usedBy, degree };
}

/** Same files and links give the same map. */
export const sameFiles = (a: readonly GeoFile[], b: readonly GeoFile[]) =>
  a.length === b.length && a.every((f, i) => f.path === b[i].path && f.uses.length === b[i].uses.length && f.uses.every((u, k) => u === b[i].uses[k]));

export function linksOf(files: readonly GeoFile[]): { usedBy: number[][]; degree: number[] } {
  const { usedBy, degree } = linked(files);
  return { usedBy, degree };
}

interface Group { name: string; list: number[]; first: number }

/** One folder per directory. Small ones join their parent, 60 at most. */
function folderGroups(files: readonly GeoFile[], degree: readonly number[]): { name: string; files: number[] }[] {
  const at = new Map<string, Group>();
  files.forEach((f, i) => {
    const d = dirOf(f.path), g = at.get(d);
    if (g) g.list.push(i);
    else at.set(d, { name: d, list: [i], first: i });
  });
  const merge = (g: Group) => {
    const up = dirOf(g.name.slice(0, -1)), p = at.get(up);
    if (p) {
      for (const i of g.list) p.list.push(i);
      p.first = Math.min(p.first, g.first);
    } else at.set(up, { name: up, list: g.list, first: g.first });
    at.delete(g.name);
  };
  // Longest path first, then by first file.
  const small = () => {
    let best: Group | undefined;
    for (const g of at.values()) if (g.list.length < 3 && g.name !== "./" && (!best || g.name.length > best.name.length || (g.name.length === best.name.length && g.first < best.first))) best = g;
    return best;
  };
  for (let g = small(); g; g = small()) merge(g);
  const fewest = () => {
    let best: Group | undefined;
    for (const g of at.values()) {
      if (g.name === "./") continue;
      const worse = !best || g.list.length < best.list.length || (g.list.length === best.list.length && (g.name.length > best.name.length || (g.name.length === best.name.length && g.name < best.name)));
      if (worse) best = g;
    }
    return best;
  };
  while (at.size > MAX_FOLDERS) {
    const g = fewest();
    if (!g) break;
    merge(g);
  }
  const byPath = (a: number, b: number) => degree[b] - degree[a] || (files[a].path < files[b].path ? -1 : 1);
  return [...at.values()]
    .sort((a, b) => a.first - b.first)
    .sort((a, b) => b.list.length - a.list.length)
    .map((g) => ({ name: g.name, files: g.list.sort(byPath) }));
}

/** Distance to the nearest other spot. Uses a grid to stay fast. */
function nearestGaps(spots: readonly Spot[]): number[] {
  if (spots.length < 2) return spots.map(() => 1000);
  const minX = Math.min(...spots.map((s) => s.x)), minY = Math.min(...spots.map((s) => s.y));
  const maxX = Math.max(...spots.map((s) => s.x)), maxY = Math.max(...spots.map((s) => s.y));
  const cell = Math.max(1, Math.sqrt(((maxX - minX + 1) * (maxY - minY + 1)) / spots.length));
  const cellOf = (s: Spot): [number, number] => [Math.floor((s.x - minX) / cell), Math.floor((s.y - minY) / cell)];
  const grid = new Map<string, number[]>();
  spots.forEach((s, i) => {
    const [cx, cy] = cellOf(s), key = `${cx},${cy}`;
    const g = grid.get(key);
    if (g) g.push(i);
    else grid.set(key, [i]);
  });
  const reach = Math.ceil(Math.max(maxX - minX, maxY - minY) / cell) + 1;
  return spots.map((s, i) => {
    const [cx, cy] = cellOf(s);
    let best = Infinity;
    // Stop when no closer spot is possible.
    for (let r = 0; r <= reach; r++) {
      for (let dx = -r; dx <= r; dx++) for (let dy = -r; dy <= r; dy++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
        for (const j of grid.get(`${cx + dx},${cy + dy}`) ?? []) if (j !== i) best = Math.min(best, Math.hypot(s.x - spots[j].x, s.y - spots[j].y));
      }
      if (best <= r * cell) break;
    }
    return best;
  });
}

export function layout(files: readonly GeoFile[], w: number, h: number): MapLayout {
  if (!files.length) return { w, h, folders: [], spots: [], gap: [], most: 9 };
  const { uses, degree } = linked(files);
  const fs: Folder[] = folderGroups(files, degree).map((g) => ({ name: g.name, label: g.name, files: g.files, x: 0, y: 0, r: 0, half: 0, quiet: w < 520 && g.files.length < 15 }));
  // Folder of each file.
  const inF: number[] = new Array(files.length);
  fs.forEach((f, k) => f.files.forEach((i) => (inF[i] = k)));
  const pull = fs.map(() => fs.map(() => 0));
  uses.forEach((us, i) => us.forEach((j) => {
    const a = inF[i], b = inF[j];
    if (a !== b) { pull[a][b]++; pull[b][a]++; }
  }));
  const wide = (f: Folder) => (f.quiet ? f.r : Math.max(f.r, f.half));
  // Files without links take less room.
  const weight = fs.map((f) => f.files.reduce((n, i) => n + (degree[i] ? 1 : ALONE), 0));
  // Cuts long names in the middle. Keeps the last two parts when names would be the same.
  const parts = fs.map((f) => f.name.split("/").filter(Boolean));
  const ends = parts.map((p) => `${p[0]}/…/${p[p.length - 1]}/`);
  const short = parts.map((p, k) => (p.length < 3 ? fs[k].name : ends.indexOf(ends[k]) === ends.lastIndexOf(ends[k]) ? ends[k] : `…/${p.slice(-2).join("/")}/`));
  // Folder label, cut when it is much wider than the circle.
  const size = (unit: number) => {
    for (const [k, f] of fs.entries()) {
      f.r = Math.max(unit * Math.sqrt(weight[k]) + 5, 12);
      f.label = f.name.length * CHAR > f.r * 2 + 34 ? short[k] : f.name;
      f.half = (f.label.length * CHAR) / 2 + 3;
    }
  };
  let stirred = false;
  const move = (a: Folder, b: Folder, x: number, y: number) => {
    a.x -= x / 2; a.y -= y / 2; b.x += x / 2; b.y += y / 2;
    stirred ||= Math.abs(x) + Math.abs(y) > 0.05;
  };
  /** The name of `u` must not touch the circle of `v`. */
  const clear = (u: Folder, v: Folder) => {
    if (u.quiet) return;
    const cy = u.y - u.r - LABEL / 2 - 1;
    const nx = clamp(v.x, u.x - u.half, u.x + u.half), ny = clamp(v.y, cy - LABEL / 2, cy + LABEL / 2);
    const ex = v.x - nx, ey = v.y - ny, e = Math.hypot(ex, ey);
    if (e >= v.r + 2) return;
    if (e > 0.01) move(u, v, (ex / e) * (v.r + 2 - e), (ey / e) * (v.r + 2 - e));
    else move(u, v, 0, v.y < u.y ? -v.r : v.r);
  };
  // Folders are circles with names. None may overlap.
  const apart = (a: Folder, b: Folder) => {
    const dx = b.x - a.x, dy = b.y - a.y;
    // Skips far pairs early. This runs millions of times.
    if (Math.abs(dy) > a.r + b.r + LABEL + 9 || Math.abs(dx) > Math.max(a.r, a.half) + Math.max(b.r, b.half) + 9) return;
    const d = Math.hypot(dx, dy) || 0.01;
    if (d < a.r + b.r + 9) { const m = (a.r + b.r + 9 - d) / d; move(a, b, dx * m, dy * m); }
    clear(a, b);
    clear(b, a);
    if (a.quiet || b.quiet) return;
    // One extra pixel, because of rounding.
    const ox = a.half + b.half + 2 - Math.abs(b.x - a.x), oy = LABEL + 1 - Math.abs(b.y - b.r - (a.y - a.r));
    if (ox > 0 && oy > 0) {
      if (ox < oy) move(a, b, (Math.sign(b.x - a.x) || 1) * ox, 0);
      else move(a, b, 0, (Math.sign(b.y - b.r - (a.y - a.r)) || 1) * oy);
    }
  };
  const every = (fn: (a: Folder, b: Folder, i: number, j: number) => void) => {
    for (let a = 0; a < fs.length; a++) for (let b = a + 1; b < fs.length; b++) fn(fs[a], fs[b], a, b);
  };
  const span = () => ({
    x0: Math.min(...fs.map((f) => f.x - wide(f))),
    x1: Math.max(...fs.map((f) => f.x + wide(f))),
    y0: Math.min(...fs.map((f) => f.y - f.r - (f.quiet ? 0 : LABEL))),
    y1: Math.max(...fs.map((f) => f.y + f.r)),
  });
  let unit = Math.min(ROOMY, Math.sqrt((0.42 * w * h) / (Math.PI * weight.reduce((a, b) => a + b, 0))));
  size(unit);
  const ax = w / h;
  fs.forEach((f, k) => {
    const t = k * 2.39996, d = 46 * Math.sqrt(k);
    f.x = d * Math.cos(t) * Math.sqrt(ax);
    f.y = (d * Math.sin(t)) / Math.sqrt(ax);
  });
  // Pulls linked folders together.
  const pairs: { a: Folder; b: Folder; by: number }[] = [];
  every((a, b, i, j) => pull[i][j] && pairs.push({ a, b, by: 0.0022 * Math.log1p(pull[i][j]) }));
  for (let it = 0; it < 600; it++) {
    const k = 1 - it / 600;
    for (const { a, b, by } of pairs) if (by * k) move(a, b, -2 * (by * k) * (b.x - a.x), -2 * (by * k) * (b.y - a.y));
    for (const f of fs) { f.x *= 1 - 0.006 * k; f.y *= 1 - 0.006 * ax * k; }
    every(apart);
  }
  // If the map does not fit, make the circles smaller and try again.
  for (let round = 0; round < 20; round++) {
    stirred = true;
    for (let it = 0; it < 500 && stirred; it++) {
      stirred = false;
      every(apart);
    }
    const s = span();
    const fx = (w - 20) / (s.x1 - s.x0), fy = (h - 16) / (s.y1 - s.y0);
    // The margin holds the rest, so do not go for exactly 1.
    if (Math.min(fx, fy) >= 0.995) break;
    // Too wide or too high: move the folders first.
    unit *= clamp(Math.sqrt(fx * fy), 0.84, 0.98);
    size(unit);
    for (const f of fs) { f.x *= Math.min(fx, 1.15); f.y *= Math.min(fy, 1.15); }
  }
  // Spare room goes between folders.
  const s = span();
  const gx = clamp((w - 20) / (s.x1 - s.x0), 1, 1.3), gy = clamp((h - 16) / (s.y1 - s.y0), 1, 1.3);
  const spots: Spot[] = new Array(files.length);
  fs.forEach((f, k) => {
    f.x = w / 2 + (f.x - (s.x0 + s.x1) / 2) * gx;
    f.y = h / 2 + (f.y - (s.y0 + s.y1) / 2) * gy;
    // Most links in the middle, others around it in a spiral.
    f.files.forEach((i, q) => {
      const d = f.files.length > 1 ? (f.r - 6) * Math.sqrt((q + 0.4) / f.files.length) : 0, t = q * 2.39996;
      spots[i] = {
        x: f.x + d * Math.cos(t),
        y: f.y + d * Math.sin(t),
        r: Math.min(1.3 + unit * 0.1, 3) + Math.min(3.6, Math.sqrt(degree[i]) * 0.42) * Math.min(1, unit / 9),
        folder: k,
      };
    });
  });
  const gap = nearestGaps(spots);
  const most = clamp(44 / gap.reduce((a, b) => Math.min(a, b), Infinity), 9, MAX_ZOOM);
  return { w, h, folders: fs, spots, gap, most };
}

/** Keeps the middle of the pane on the map. */
export function held(l: MapLayout, v: View): View {
  const k = clamp(v.k, 1, l.most);
  return { k, x: clamp(v.x, l.w * (0.5 - k), l.w / 2), y: clamp(v.y, l.h * (0.5 - k), l.h / 2) };
}

export function screen(l: MapLayout, v: View, i: number): [x: number, y: number] {
  const s = l.spots[i];
  return [s.x * v.k + v.x, s.y * v.k + v.y];
}

/** Zooms at a point. All the way out shows the whole map. */
export function zoomAt(l: MapLayout, v: View, x: number, y: number, factor: number): View {
  const k = clamp(v.k * factor, 1, l.most);
  if (k <= 1) return HOME;
  return held(l, { k, x: x - ((x - v.x) * k) / v.k, y: y - ((y - v.y) * k) / v.k });
}

/** View with a folder in the middle. */
export function toFolder(l: MapLayout, folder: number): View {
  const f = l.folders[folder];
  const k = clamp(Math.min(l.w / (f.r * 2 + 50), l.h / (f.r * 2 + 60)), 1, l.most);
  return held(l, { k, x: l.w / 2 - f.x * k, y: l.h / 2 + 6 - f.y * k });
}

/** Zooms in when files around it are close. */
export function closer(l: MapLayout, v: View, i: number): View | null {
  if (l.gap[i] * v.k >= 26) return null;
  const k = clamp(44 / l.gap[i], v.k, l.most);
  const [x, y] = screen(l, v, i);
  return held(l, { k, x: x - l.spots[i].x * k, y: y - l.spots[i].y * k });
}

/** Brings a file near the edge to the middle. Null when it is fine. */
export function bringIn(l: MapLayout, v: View, i: number): View | null {
  const [x, y] = screen(l, v, i);
  if (!(!atHome(v) && (x < 30 || y < 30 || x > l.w - 30 || y > l.h - 30))) return null;
  return held(l, { k: v.k, x: l.w / 2 - l.spots[i].x * v.k, y: l.h / 2 - l.spots[i].y * v.k });
}

/** Same place in a new layout. `hold` or the middle file stays. `again` gives its new number, or -1. */
export function carry(from: MapLayout, v: View, to: MapLayout, again: (i: number) => number, hold: number): View {
  if (atHome(v)) return HOME;
  let i = hold >= 0 && again(hold) >= 0 ? hold : -1, d0 = Infinity;
  if (i < 0) from.spots.forEach((_, j) => {
    const [x, y] = screen(from, v, j), d = Math.hypot(x - from.w / 2, y - from.h / 2);
    if (d < d0 && again(j) >= 0) { d0 = d; i = j; }
  });
  if (i < 0) return HOME;
  const [x, y] = screen(from, v, i), at = to.spots[again(i)], k = clamp(v.k, 1, to.most);
  return held(to, { k, x: (x / from.w) * to.w - at.x * k, y: (y / from.h) * to.h - at.y * k });
}

/** Up to eight files around one. */
export function nearby(l: MapLayout, v: View, i: number): number[] {
  const p = l.spots[i];
  return l.spots
    .map((q, j): [number, number] => [Math.hypot(p.x - q.x, p.y - q.y) * v.k, j])
    .filter(([d, j]) => j !== i && d < 110)
    .sort((a, b) => a[0] - b[0])
    .slice(0, 8)
    .map((x) => x[1]);
}

/** The file at a point: a dot, a name, or the nearest dot within 32 px. Else -1. */
export function fileAt(l: MapLayout, v: View, names: readonly { i: number; box: Box }[], x: number, y: number): number {
  let best = -1, d0 = Infinity;
  l.spots.forEach((s, j) => {
    const d = Math.hypot(s.x * v.k + v.x - x, s.y * v.k + v.y - y);
    if (d < d0) { d0 = d; best = j; }
  });
  if (best < 0) return -1;
  if (d0 <= l.spots[best].r * grow(v.k) + 1.5) return best;
  const named = names.find(({ box: b }) => x >= b[0] && x <= b[2] && y >= b[1] && y <= b[3]);
  if (named) return named.i;
  return d0 < 32 ? best : -1;
}

/** Nearest file in a direction, or `from`. */
export function step(l: MapLayout, from: number, dx: number, dy: number): number {
  const a = l.spots[from];
  let best = from, d0 = Infinity;
  l.spots.forEach((b, i) => {
    const bx = b.x - a.x, by = b.y - a.y, f = bx * dx + by * dy, s = Math.abs(bx * dy) + Math.abs(by * dx);
    if (i !== from && f > 0.5 && f + 2.2 * s < d0) { d0 = f + 2.2 * s; best = i; }
  });
  return best;
}

/** Folder names that fit. Quiet folders get one from zoom 1.3. */
export function folderNames(l: MapLayout, v: View, aim: number): FolderName[] {
  const out: FolderName[] = [], taken: Box[] = [];
  l.folders.forEach((f, k) => {
    if (f.quiet && v.k < 1.3 && l.spots[aim]?.folder !== k) return;
    const cx = f.x * v.k + v.x, cy = f.y * v.k + v.y, r = f.r * v.k;
    if (cx + r < 8 || cx - r > l.w - 8 || cy + r < 8 || cy - r > l.h - 8) return;
    // Keep the name in view while zoomed in.
    const half = f.half, x = clamp(cx, half + 4, l.w - half - 4), y = Math.max(cy - r - 5, 14);
    const box: Box = [x - half, y - 11, x + half, y + 4];
    if (y > cy + r || taken.some((t) => overlap(box, t))) return;
    taken.push(box);
    out.push({ folder: k, text: f.label, x, y, box });
  });
  return out;
}

/** File names that fit. `want`: names to show first, `fill`: more if there is room, `wide`: extra width. */
export function fileNames(l: MapLayout, v: View, texts: readonly string[], want: ReadonlyMap<number, number>, taken: readonly Box[], fill: readonly number[], wide: ReadonlyMap<number, number> = new Map()): FileName[] {
  const dots = l.spots.map((s, i): [number, number, number] => [s.x * v.k + v.x, s.y * v.k + v.y, Math.max(s.r * grow(v.k) + 1.5, wide.get(i) ?? 0)]);
  // Only dots on screen can be in the way.
  const near = dots.flatMap(([x, y], j) => (x < -10 || y < -10 || x > l.w + 10 || y > l.h + 10 ? [] : [j]));
  const boxes: Box[] = [...taken], out: FileName[] = [], done = new Set<number>();
  const place = (i: number, strong: boolean, must: boolean) => {
    const [x, y, r] = dots[i];
    if (x < -10 || y < -10 || x > l.w + 10 || y > l.h + 10) return;
    const text = texts[i], tw = text.length * CHAR, gap = r + (must ? 5 : 3);
    // Beside the dot, or above and below it.
    const mid = clamp(x - tw / 2, 4, Math.max(4, l.w - tw - 4));
    const spots = [[x + gap, y - 6.5], [x - gap - tw, y - 6.5], [mid, y + gap], [mid, y - gap - 13]];
    // Important names may cover other dots.
    for (const clear of must ? [true, false] : [true]) for (const [lx, ly] of spots) {
      if (lx < 3 || lx + tw > l.w - 3 || ly < 1 || ly + 13 > l.h - 1) continue;
      const box: Box = [lx - 3, ly - 1, lx + tw + 3, ly + 14];
      if (boxes.some((t) => overlap(box, t))) continue;
      if (clear && near.some((j) => j !== i && dots[j][0] > lx - dots[j][2] && dots[j][0] < lx + tw + dots[j][2] && dots[j][1] > ly - dots[j][2] + 1 && dots[j][1] < ly + 12 + dots[j][2])) continue;
      boxes.push(box);
      out.push({ i, text, x: lx, y: ly + 10, box, strong });
      done.add(i);
      return;
    }
  };
  for (const [i] of [...want].sort((a, b) => b[1] - a[1]).slice(0, 48)) place(i, true, true);
  for (const i of fill) if (!want.has(i) && !done.has(i)) place(i, false, false);
  return out;
}

/** Best place for the card near its file. An open card (`from`) moves as little as possible. */
export function cardSpot(l: MapLayout, v: View, i: number, w: number, h: number, avoid: readonly { box: Box; cost: number }[], from?: { left: number; top: number }): { left: number; top: number; dock: boolean } {
  const dock = l.w < 520;
  const [x, y] = screen(l, v, i);
  if (dock) return { left: 8, top: y > l.h / 2 ? 8 : l.h - h - 8, dock };
  const own: Box = [x - 12, y - 12, x + 12, y + 12];
  let bestCost = Infinity, left = 8, top = 8;
  const lefts = [x + 22, x - 22 - w, x - w / 2, 8, l.w - w - 8], tops = [y - 34, y + 24, y - 24 - h, y - h / 2, 8, l.h - h - 8];
  if (from) { lefts.push(from.left); tops.push(from.top); }
  for (const l0 of lefts) for (const t0 of tops) {
    const cl = clamp(l0, 8, Math.max(8, l.w - w - 8)), ct = clamp(t0, 8, Math.max(8, l.h - h - 8));
    const card: Box = [cl, ct, cl + w, ct + h];
    const way = from ? Math.hypot(cl - from.left, ct - from.top) : Math.hypot(cl + w / 2 - x, ct + h / 2 - y) * 0.15;
    const cost = avoid.reduce((sum, a) => sum + (overlap(card, a.box) ? a.cost : 0), overlap(card, own) ? 1e5 : 0) + way;
    if (cost < bestCost) { bestCost = cost; left = cl; top = ct; }
  }
  return { left, top, dock };
}

/** Place of a card relative to its file. */
export interface Seat { x: number; y: number; before: boolean; above: boolean; dock: boolean }

/** Place for a card that opens or moves aside. */
export function seatFor(l: MapLayout, v: View, i: number, w: number, h: number, avoid: readonly { box: Box; cost: number }[], from?: { left: number; top: number }): Seat {
  const { left, top, dock } = cardSpot(l, v, i, w, h, avoid, from);
  const [x, y] = screen(l, v, i);
  const before = left + w <= x, above = top + h <= y;
  return { x: before ? x - left - w : left - x, y: above ? y - top - h : top - y, before, above: dock ? top <= 8 : above, dock };
}

/** Card position for this place. Stops at the edge of the pane. */
export function seatSpot(l: MapLayout, v: View, i: number, w: number, h: number, s: Seat): { left: number; top: number } {
  if (s.dock) return { left: 8, top: s.above ? 8 : l.h - h - 8 };
  const [x, y] = screen(l, v, i);
  return { left: clamp(s.before ? x - s.x - w : x + s.x, 8, Math.max(8, l.w - w - 8)), top: clamp(s.above ? y - s.y - h : y + s.y, 8, Math.max(8, l.h - h - 8)) };
}

/** Whether the card covers its own file. */
export function covers(l: MapLayout, v: View, i: number, w: number, h: number, s: Seat): boolean {
  const [x, y] = screen(l, v, i), { left, top } = seatSpot(l, v, i, w, h, s);
  return overlap([left, top, left + w, top + h], [x - 12, y - 12, x + 12, y + 12]);
}
