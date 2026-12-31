// Clicks on links in agent text: pages, files and pictures.

import { isLocalOrigin, originOf } from "./browsercfg";
import type { Target } from "./linktext";
import { absOf, openPathMenu, relOf } from "./pathmenu";

export interface LinkHost {
  /** The session's folder and its files. */
  root: () => string | null;
  files: () => readonly string[];
  /** Opens a file in the editor. */
  edit: (path: string, line: number) => void;
  /** Shows a file or folder in the file manager. */
  reveal: (path: string) => void;
  /** Shows a local picture large, or one that is loaded. */
  picture: (path: string) => void;
  large: (src: string) => void;
  /** Opens a page in NovaCode's browser (`inside`) or the user's. */
  page: (url: string, inside: boolean) => void;
}

export type Way = { do: "edit"; path: string; line: number } | { do: "reveal" | "picture"; path: string } | { do: "page"; url: string; inside: boolean };

const PICTURE = /\.(?:png|jpe?g|gif|webp|svg)$/i;

/** Splits "a.ts:12", "a.ts:12-20" and "a.ts:12:5" into path and line. */
function split(p: string): { path: string; line: number } {
  const m = /^(.+?):(\d+)(?:[:-]\d+)?$/.exec(p);
  return m && m[1].length > 1 ? { path: m[1], line: Number(m[2]) || 1 } : { path: p, line: 1 };
}

/** What a click does. Null: nothing. */
export function whereTo(to: Target, root: string | null, files: readonly string[]): Way | null {
  if (to.kind === "href") return { do: "page", url: to.value, inside: isLocalOrigin(originOf(to.value) ?? "") };
  const { path, line } = split(to.value);
  const rel = to.kind === "path" ? path : relOf(root, path);
  if (rel === null) return { do: PICTURE.test(path) ? "picture" : "reveal", path };
  if (!root) return null;
  // "@src/a.ts" is an attached file, "b/src/a.ts" comes from a git diff.
  const at = rel.replace(/\/+$/, "").replace(/^(?:@|[ab]\/)(?=(.+))/, (lead, name: string) => (files.includes(name) ? "" : lead));
  if (PICTURE.test(at)) return { do: "picture", path: absOf(root, at) };
  if (files.includes(at)) return { do: "edit", path: at, line };
  if (rel.endsWith("/") || files.some((f) => f.startsWith(`${at}/`))) return { do: "reveal", path: absOf(root, at) };
  // Agents often leave out the first folders. Take the match closest to the top.
  const ends = files.filter((f) => f.endsWith(`/${at}`)).sort((a, b) => a.length - b.length);
  return { do: "edit", path: ends[0] ?? at, line };
}

/** The file for a bare name like "MapView.tsx:774". Null when none or several fit. */
export function knownName(text: string, files: readonly string[]): string | null {
  const m = /^([\w@.$-]+\.[A-Za-z]\w{0,7})(:\d+)?$/.exec(text);
  if (!m) return null;
  const found = files.filter((f) => f === m[1] || f.endsWith(`/${m[1]}`));
  return found.length === 1 ? found[0] + (m[2] ?? "") : null;
}

const targetOf = (el: HTMLElement): Target | null => {
  const { href, path, abs } = el.dataset;
  return href ? { kind: "href", value: href } : abs ? { kind: "abs", value: abs } : path ? { kind: "path", value: path } : null;
};
const linkAt = (e: Event) => (e.target as Element | null)?.closest?.<HTMLElement>("[data-href],[data-path],[data-abs]") ?? null;

/** Opens a link. `other`: use the other browser. */
export function follow(to: Target, h: LinkHost, other = false): void {
  const way = whereTo(to, h.root(), h.files());
  if (!way) return;
  if (way.do === "page") h.page(way.url, way.inside !== other);
  else if (way.do === "edit") h.edit(way.path, way.line);
  else h[way.do](way.path);
}

/** Handles a click or Enter on a link. True when it was one. */
export function onLinkClick(e: MouseEvent | KeyboardEvent, h: LinkHost): boolean {
  // Selecting text is not a click.
  if (e.type === "click" && getSelection()?.isCollapsed === false) return false;
  const img = (e.target as Element | null)?.closest?.<HTMLImageElement>(".mdimg img");
  if (img) return h.large(img.src), true;
  const el = linkAt(e);
  const to = el && targetOf(el);
  if (to) follow(to, h, e.ctrlKey || e.metaKey);
  return !!to;
}

/** Opens the right-click menu for a link. */
export function onLinkMenu(e: MouseEvent, h: LinkHost): boolean {
  const el = linkAt(e);
  const to = el && targetOf(el);
  if (!to) return false;
  const at = { x: e.clientX, y: e.clientY };
  if (to.kind === "href") openPathMenu({ ...at, url: to.value });
  else {
    const root = h.root();
    const { path, line } = split(to.value);
    if (to.kind === "path" && !root) return false;
    const way = whereTo(to, root, h.files());
    const rel = way?.do === "edit" ? way.path : null;
    openPathMenu({ ...at, abs: to.kind === "abs" ? path : absOf(root!, rel ?? path), rel: rel && h.files().includes(rel) ? rel : null, line });
  }
  e.preventDefault();
  return true;
}

/** Turns a file name into a link on hover, so files are only searched when needed. */
export function onNameOver(e: MouseEvent, h: LinkHost) {
  const c = (e.target as Element | null)?.closest?.<HTMLElement>("code:not(.path,.mdlink)");
  if (!c || c.closest("pre,a")) return;
  const found = knownName(c.textContent ?? "", h.files());
  if (!found) return;
  c.classList.add("path");
  c.dataset.path = found;
}
