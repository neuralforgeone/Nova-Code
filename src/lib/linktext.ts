// Finds addresses and paths in text. Used by markdown.ts.

import { isAbsPath, splitLine } from "./pathmenu";

/** `href`: web address. `path`: in the project. `abs`: full path. Both can end with ":12". */
export interface Target {
  kind: "href" | "path" | "abs";
  value: string;
}

/** Known file endings. Without them "and/or.But" would be a file. */
const EXT =
  "tsx?|jsx?|[cm][tj]s|jsonc?|mdx?|txt|s?css|less|html?|xml|svg|png|jpe?g|gif|webp|avif|ico|pdf|rs|toml|lock|pyi?|ipynb|rb|go|java|kts?|cc?|h|cpp|hpp|cs|csproj|sln|fs|swift|mm?|php|luau?|sh|bash|zsh|ps1|psm1|bat|cmd|sql|ya?ml|ini|cfg|conf|env|csv|tsv|log|vue|svelte|astro|gd|tscn|tres|godot|gdshader|glsl|wgsl|proto|graphql|dart|zig|exs?|gradle|properties|plist|exe|dll|msi|dmg|app|zip|gz|tar|wasm|map|snap|diff|patch|woff2?|ttf|mp[34]|wav|db|sqlite";
/** Windows paths. Folder names may have spaces. */
const WIN = /^[A-Za-z]:(?:\\(?:(?![^\\\n]*(?:\.\w{1,5}|[,;:!?.])\s)[^\\/:*?"<>|\n]+\\)*[^\\/:*?"<>|\s]*|\/[^\s:*?"<>|]*)(?::\d+)?/;
/** Git Bash writes "C:\Users" as "/c/Users". */
const NIX = /^(?:~|\/(?:[A-Za-z]\/)?(?:Users|home|tmp|var|etc|opt|usr|private|mnt|root|srv|Applications|Volumes))\/[^\s:*?"<>|()]*(?::\d+)?/;
/** One part of a path. Brackets must come in pairs, like "app/[slug]/page.tsx". */
const PART = "(?:[\\w@.$+-]|\\[[\\w.-]+\\]|\\([\\w.-]+\\))+";
const REL = new RegExp(`^(?=[\\w@.$])(?:${PART}/)+(?:${PART})?\\.(?:${EXT})(?::\\d+(?:[:-]\\d+)?)?(?![\\w/\\\\])`, "i");
/** "github.com/a/b.ts" is a web address. */
const DOMAIN = /^(?:[\w-]+\.)+[a-z]{2,}\//i;
const LOCAL = /^(?:localhost|127\.0\.0\.1|0\.0\.0\.0)(?::\d{2,5}(?:\/[^\s<>"'`|]*)?|\/[^\s<>"'`|]+)/;
/** Cuts the end of a sentence. */
const trimmed = (s: string) => s.replace(/[.,;:!?)\]}'"»”`]+$/, "").length;

/** Length of the web address at the start, or 0. Knows ports and localhost. */
export function urlLength(text: string): number {
  let u = /^https?:\/\/[^\s<>"`|\\^{}]+/i.exec(text)?.[0] ?? "";
  // Cut sentence ends and unmatched brackets.
  for (let was = ""; u !== was; ) {
    was = u;
    u = u.replace(/[.,;:!?'*_~\]»”’]+$/, "");
    if (u.endsWith(")") && u.split(")").length > u.split("(").length) u = u.slice(0, -1);
  }
  return /^https?:\/\/[^/?#]/i.test(u) ? u.length : 0;
}

/** Length of the path at the start, or 0. In quotes or alone on a line it may have spaces. */
export function pathLength(text: string, before: string): number {
  const quoted = /["'“]/.test(before);
  const whole = quoted ? (/^[^"'”\n<>|*?]+(?=["'”])/.exec(text)?.[0] ?? "") : before === "\n" ? text.split("\n", 1)[0].trimEnd() : "";
  // Skip sentences and commands that start with a path.
  if ((WIN.test(whole) || NIX.test(whole)) && (quoted ? whole.length > 3 : /\.[A-Za-z0-9]{1,8}(?::\d+)?$/.test(whole)) && !/(?:\.\w{1,5}|[,;:!?.])\s|\s--?\w/.test(whole)) return whole.length;
  // ".json/.txt" is not a file.
  const m = WIN.exec(text) ?? NIX.exec(text) ?? (DOMAIN.test(text) || /^\.\w+\/\.\w+(?!\S*\/)/.test(text) ? null : REL.exec(text));
  // "a.cpp(133,24): error" ends at a.cpp.
  const place = m && /^(.*?\.\w{1,8})\(\d+(?:,\d+)*\):/.exec(text);
  if (place && place[1].length < m[0].length) return place[1].length;
  // Skip "C:\" and "~/" alone.
  return m && m[0].length > 3 ? trimmed(m[0]) : 0;
}

/** Length of a local address at the start ("localhost:5173/login"), or 0. */
export const localLength = (text: string): number => {
  const m = LOCAL.exec(text);
  return m ? trimmed(m[0]) : 0;
};

/** A path as a target. */
export function pathTarget(p: string): Target {
  if (!isAbsPath(splitLine(p).path)) return { kind: "path", value: p.replace(/\\/g, "/").replace(/^\.\//, "") };
  // Git Bash writes "/c/Users", JSON writes "C:\\Users".
  const value = p.replace(/^\/([A-Za-z])\/(?=Users\/)/, (_, d: string) => `${d.toUpperCase()}:/`);
  return { kind: "abs", value: /^[A-Za-z]:/.test(value) ? value.replace(/\\{2,}/g, "\\") : value };
}

const FILE = new RegExp(`^${PART}(?:/${PART})*\\.(?=\\w*[a-z])\\w{1,8}(?::\\d+(?:[:-]\\d+)?)?$`, "i");
const FOLDER = new RegExp(`^${PART}(?:/${PART})*/$`);

/** The address or path that inline code holds, or null. */
export function codeTarget(c: string): Target | null {
  if (/^https?:\/\/[^\s<>"]+$/i.test(c)) return { kind: "href", value: c };
  if (localLength(c) === c.length && c) return { kind: "href", value: `http://${c}` };
  const p = c.includes("/") ? c : c.replace(/\\/g, "/");
  if (p.includes("/") && !DOMAIN.test(p) && (FILE.test(p) || FOLDER.test(p))) return { kind: "path", value: p };
  return isAbsPath(c) ? pathTarget(c) : null;
}

const decoded = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

/** Target of a Markdown link. Null for scripts and mail addresses. */
export function linkTarget(dest: string): Target | null {
  let u = dest.trim().replace(/^<(.*)>$/, "$1");
  if (/^https?:\/\/[^/]/i.test(u)) return { kind: "href", value: u };
  if (/^www\.\w/i.test(u)) return { kind: "href", value: `https://${u}` };
  if (localLength(u)) return { kind: "href", value: `http://${u}` };
  // "file:///C:/a.md" has three slashes before the drive.
  if (/^file:\/\//i.test(u)) u = u.slice(7).replace(/^\/([A-Za-z]:)/, "$1");
  else if (/^[a-z][a-z0-9+.-]+:/i.test(u) || /^[^\s/@]+@[^\s/]+$/.test(u)) return null;
  u = decoded(u);
  // "a.ts#L40-L50" is a line, "a.md#part" is not.
  const line = /#L(\d+)(?:-L?\d+)?$/i.exec(u);
  u = u.replace(/#[^/\\]*$/, "") + (line ? `:${line[1]}` : "");
  if (isAbsPath(splitLine(u).path)) return { kind: "abs", value: u };
  u = u.replace(/\\/g, "/").replace(/^(?:\.\/)+/, "");
  return /^[^\s:*?"<>|/][^:*?"<>|]*(?::\d+)?$/.test(u) && /[./]/.test(u) ? { kind: "path", value: u } : null;
}
