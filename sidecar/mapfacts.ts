// Facts about one file: summary, names, links and words. Every pattern runs in one pass.

import path from "node:path";

export interface Facts {
  lines: number;
  /** First sentence of the header comment, else the names in the file. */
  say: string;
  /** Names with lines. The first `exported` ones are public. */
  names: [name: string, line: number][];
  exported: number;
  /** Links as written in the file: "./x", "@/x", "mod x", "crate x", "py .a.b". */
  links: string[];
  /** Each word with how often it appears, " word 3 other 1 ": a tenth of the memory of a Map (see timesIn). */
  words: string;
  /** How many words there are in all. */
  total: number;
}

/** Longer files are on the map, but their words are not read. */
const WORDS_MAX = 200 * 1024;
/** Longer lines are minified code. */
const LINE_MAX = 400;
const SAY_MAX = 120;

const extOf = (p: string) => path.posix.extname(p).slice(1).toLowerCase();
const isJs = (ext: string) => /^(?:[cm]?[jt]sx?|vue|svelte)$/.test(ext);

const COMMON = new Set(
  "the an and or of to in on for with from is are was be it its this that as at by not no when so do does did can could should would will make give add fix use used up out into over off after before while only one two all any more less than then them they their there which who what how why new old set get let me my we our you your".split(" "),
);

/** "files", "filed" and "file" become one word. */
function stem(w: string): string {
  if (w.length < 4) return w;
  const s = w
    .replace(/(?:ings?|ed|es|(?<!s)s|e)$/, "")
    // "running" becomes "run", "called" becomes "call".
    .replace(/([^aeiouls])\1$/, "$1");
  if (s.length < 3) return w;
  return s.length > 3 ? s.replace(/y$/, "i") : s;
}

/** Words of a text or name. `browserTools` gives two. */
export function wordsOf(text: string): string[] {
  const words = text
    .normalize()
    .replace(/(\p{Ll}|\p{N})(\p{Lu})/gu, "$1 $2")
    .replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, "$1 $2")
    .toLowerCase()
    // Lowercasing the Turkish İ leaves an extra dot.
    .replace(/\p{M}/gu, "")
    .match(/\p{L}[\p{L}\p{N}]+/gu);
  return (words ?? []).filter((w) => !COMMON.has(w)).map(stem);
}

/** How often a word, written as wordsOf writes it, is in a file's `words`. */
export function timesIn(words: string, word: string): number {
  const at = words.indexOf(` ${word} `);
  return at < 0 ? 0 : parseInt(words.slice(at + word.length + 2), 10);
}

function countWords(text: string): Pick<Facts, "words" | "total"> {
  if (text.length > WORDS_MAX) return { words: "", total: 0 };
  // Cache: the same names come often.
  const seen = new Map<string, number>();
  for (const w of text.match(/[\p{L}\p{M}\p{N}]+/gu) ?? []) seen.set(w, (seen.get(w) ?? 0) + 1);
  const count = new Map<string, number>();
  let total = 0;
  for (const [name, n] of seen)
    for (const w of wordsOf(name)) {
      count.set(w, (count.get(w) ?? 0) + n);
      total += n;
    }
  return { words: count.size ? ` ${[...count].map(([w, n]) => `${w} ${n}`).join(" ")} ` : "", total };
}

const LEGAL = /copyright|spdx-license|licensed under|all rights reserved/i;
const TOOLING = /^\s*(?:eslint|prettier|biome|tslint|@ts-|<reference|go:build|\+build|-\*-|vim:|global )/i;

/** First comment with real text, without comment signs. */
function headerOf(ext: string, text: string): string {
  const line = /^(?:py|rb|sh|bash|zsh|ps1|ya?ml|toml|gd|pl|exs?|r|conf|cfg|)$/.test(ext) ? "#" : /^(?:lua|sql|hs|elm)$/.test(ext) ? "--" : "//";
  const block = line === "//" ? /^\/\*+([\s\S]*?)\*\// : line === "--" ? /^--\[\[([\s\S]*?)\]\]/ : /^[a-zA-Z]{0,2}(?:"""([\s\S]*?)"""|'''([\s\S]*?)''')/;
  // In CSS only block comments count.
  const lines = /^(?:css|less|scss)$/.test(ext) ? null : new RegExp(String.raw`^(?:${line}.*(?:\r?\n[ \t]*|$))+`);
  let rest = text.trimStart().replace(/^#!(?!\[).*/, "").trimStart();
  for (;;) {
    const b = block.exec(rest);
    const m = b ?? lines?.exec(rest);
    if (!m?.[0]) return "";
    const body = (b ? (b[1] ?? b[2] ?? "") : m[0]).replace(/^[ \t]*(?:\/\/[/!]*|#+!?|--+|\*+)[ \t]?/gm, "");
    if (!LEGAL.test(body) && !TOOLING.test(body)) return body;
    rest = rest.slice(m[0].length).trimStart();
  }
}

/** First sentence on one line. "e.g." does not end it. */
function sentence(text: string): string {
  const t = text.replace(/\s+/g, " ").trim();
  const m = /^.{8,}?(?<!\b(?:e\.g|i\.e|etc|vs))[.!?](?=\s|$)/.exec(t);
  return (m ? m[0] : t).replace(/[.!?:]+$/, "");
}

const cut = (s: string) => (s.length <= SAY_MAX ? s : s.slice(0, SAY_MAX - 1).replace(/[\s,;:]+\S*$/, "") + "…");

function sayOf(ext: string, text: string, names: Facts["names"], exported: number): string {
  if (/^mdx?$/.test(ext)) {
    const title = /^#[ \t]+(.+)$/m.exec(text)?.[1] ?? "";
    const body = /(?:^|\n)\r?\n([^\s#|>`!<*\-\d[][^\n]*(?:\n[^\s#|>`][^\n]*)*)/.exec(text)?.[1] ?? "";
    return cut([title.trim(), sentence(body)].filter(Boolean).join(": "));
  }
  if (/^html?$/.test(ext)) return cut(sentence(/<title[^>]{0,200}>([^<]*)/i.exec(text)?.[1] ?? ""));
  if (/^(?:jsonc?|txt|csv|tsv|xml|svg)$/.test(ext)) return "";
  const header = sentence(headerOf(ext, text));
  if (header) return cut(header);
  const own = (exported ? names.slice(0, exported) : names).map((n) => n[0]);
  if (!own.length) return "";
  return cut(`Defines ${own.length > 5 ? `${own.slice(0, 4).join(", ")} and ${own.length - 4} more` : own.join(", ")}`);
}

const NOT_METHODS = /^(?:if|for|while|switch|catch|return|function|constructor|with|do|else|new|await|super)$/;

/** The name a line defines, and whether it is exported. */
function nameOn(ext: string, l: string): { name: string; out: boolean } | null {
  let m;
  if (isJs(ext)) {
    if ((m = /^\s*(export\s+)?(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(?:function\*?|class|interface|type|enum|namespace)\s+([\p{L}_$][\p{L}\p{N}_$]*)/u.exec(l))) return { name: m[2], out: !!m[1] };
    if ((m = /^export\s+(?:const|let|var)\s+([\p{L}_$][\p{L}\p{N}_$]*)/u.exec(l))) return { name: m[1], out: true };
    if ((m = /^\s*(?:const|let|var)\s+([\p{L}_$][\p{L}\p{N}_$]*)[^=]*=\s*(?:async\s*)?(?:function\b|\(.*\)[^=]*=>|[\w$]+\s*=>)/u.exec(l))) return { name: m[1], out: false };
    if ((m = /^\s+(?:(?:public|private|protected|static|async|get|set|override)\s+)*([\p{L}_$][\p{L}\p{N}_$]*)\s*(?:<[^>]*>)?\(.*\)\s*(?::[^{]+)?\{\s*$/u.exec(l)) && !NOT_METHODS.test(m[1])) return { name: m[1], out: false };
    return null;
  }
  if (ext === "rs") {
    m = /^\s*(pub(?:\([^)]*\))?\s+)?(?:(?:const|async|unsafe)\s+)*(?:fn|struct|enum|trait|type|union|static|const)\s+(?:mut\s+)?([A-Za-z_]\w*)/.exec(l);
    return m && { name: m[2], out: !!m[1] };
  }
  if (ext === "py") {
    m = /^(\s*)(?:async\s+)?(?:def|class)\s+([\p{L}_][\p{L}\p{N}_]*)/u.exec(l);
    return m && { name: m[2], out: !m[1] && !m[2].startsWith("_") };
  }
  m = /^(\s*)(?:[a-z]+\s+)*?(?:function|func|fun|def|class|struct|interface|enum|trait|protocol|module|record)\s+(?:\([^)]*\)\s*)?([\p{L}_][\p{L}\p{N}_]*)/u.exec(l);
  return m && { name: m[2], out: !m[1] };
}

/** Prose and data files define no names. */
const NO_NAMES = /^(?:mdx?|txt|rst|jsonc?|ya?ml|toml|css|scss|less|html?|xml|svg|ini|cfg|conf|csv|tsv|sql|)$/;

function namesOf(ext: string, lines: string[]): Pick<Facts, "names" | "exported"> {
  if (NO_NAMES.test(ext)) return { names: [], exported: 0 };
  const open: Facts["names"] = [];
  const inner: Facts["names"] = [];
  lines.forEach((l, i) => {
    const n = l.length <= LINE_MAX ? nameOn(ext, l) : null;
    if (n) (n.out ? open : inner).push([n.name, i + 1]);
  });
  return { names: [...open, ...inner], exported: open.length };
}

/** First names of every `crate::` path, also inside groups. */
function crateNames(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/\bcrate::(?:(\w+)|\{([^;]{0,4000}))/g)) {
    if (m[1]) {
      out.push(m[1]);
      continue;
    }
    let depth = 1;
    let word = "";
    const add = () => {
      const w = /^\s*(\w+)/.exec(word)?.[1];
      if (w) out.push(w);
      word = "";
    };
    for (const c of m[2]) {
      if (c === "{") depth++;
      else if (c === "}" && !--depth) break;
      if (depth === 1 && c === ",") add();
      else word += c;
    }
    add();
  }
  return out;
}

function linksOf(ext: string, text: string): string[] {
  const out = new Set<string>();
  const near = (s: string) => {
    const p = s.replace(/[?#].*$/, "");
    if (p && !/^(?:[a-z][\w+.-]*:|\/\/)/i.test(p)) out.add(/^(?:\.|\/|@\/|~\/)/.test(p) ? p : `./${p}`);
  };
  if (isJs(ext)) {
    // Packages have no dot or slash in front.
    for (const m of text.matchAll(/(?:\bfrom\s*|\bimport\s*(?:\(\s*)?|\brequire\(\s*)["']((?:\.|\/|@\/|~\/)[^"'\n]*)["']/g)) near(m[1]);
  } else if (/^(?:css|scss|less)$/.test(ext)) {
    for (const m of text.matchAll(/@import\s+(?:url\(\s*)?["']?([^"')\s;]+)/g)) near(m[1]);
  } else if (/^html?$/.test(ext)) {
    for (const m of text.matchAll(/\b(?:src|href)\s*=\s*["']([^"'#?]+)/g)) near(m[1]);
  } else if (ext === "rs") {
    for (const m of text.matchAll(/^[ \t]*(?:pub(?:\([^)\n]*\))?[ \t]+)?mod[ \t]+(\w+)[ \t]*;/gm)) out.add(`mod ${m[1]}`);
    for (const n of crateNames(text)) out.add(`crate ${n}`);
  } else if (ext === "py") {
    for (const m of text.matchAll(/^[ \t]*(?:import[ \t]+([^\n#]+)|from[ \t]+([.\w]+)[ \t]+import[ \t]+(?:\(([^)]{0,4000})\)|([^\n#]*)))/gm)) {
      const names = (m[1] ?? m[3] ?? m[4] ?? "").split(",").map((x) => x.trim().split(/\s+/)[0]);
      if (m[2]) out.add(`py ${m[2]}`);
      for (const n of names) if (/^[\w.]+$/.test(n)) out.add(`py ${m[2] ? `${m[2]}${m[2].endsWith(".") ? "" : "."}` : ""}${n}`);
    }
  }
  return [...out];
}

export function factsOf(file: string, text: string): Facts {
  const ext = extOf(file);
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  const { names, exported } = namesOf(ext, lines);
  return { lines: lines.length, say: sayOf(ext, text, names, exported), names, exported, links: linksOf(ext, text), ...countWords(text) };
}

const ENDINGS = ["", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts", ".d.ts", ".vue", ".svelte", ".css", ".scss", ".json", "/index.ts", "/index.tsx", "/index.js", "/index.jsx", "/index.mjs"];

/** The project file a link leads to, or null. */
export function resolveLink(from: string, link: string, has: (p: string) => boolean): string | null {
  const { dirname, join } = path.posix;
  const dir = dirname(from);
  const first = (all: string[]) => all.find((p) => p !== from && has(p)) ?? null;
  const [kind, name] = link.split(" ");
  if (kind === "mod") {
    // lib.rs, main.rs and mod.rs own their folder; others own a folder with their name.
    const own = /(?:^|\/)(?:lib|main|mod)\.rs$/.test(from) ? dir : from.replace(/\.rs$/, "");
    return first([join(own, `${name}.rs`), join(own, name, "mod.rs")]);
  }
  if (kind === "crate") {
    const i = `/${from}`.lastIndexOf("/src/");
    const src = from.slice(0, i + 3);
    return i < 0 ? null : first([join(src, `${name}.rs`), join(src, name, "mod.rs")]);
  }
  if (kind === "py") {
    const dots = /^\.*/.exec(name)![0].length;
    const p = name.slice(dots).replaceAll(".", "/");
    const roots = dots ? [join(dir, ...Array<string>(dots - 1).fill(".."))] : ["", "src", dir];
    return first(roots.flatMap((r) => [join(r, `${p}.py`), join(r, p, "__init__.py")]));
  }
  const alias = /^[@~]\/(.*)$/.exec(link);
  const bases = alias ? [join("src", alias[1]), join(alias[1])] : [link.startsWith("/") ? join(link.slice(1)) : join(dir, link)];
  // TypeScript can import "./a.js" and mean a.ts.
  return first(bases.flatMap((b) => [...ENDINGS.map((e) => b + e), ...(/\.[cm]?jsx?$/.test(b) ? [b.replace(/js(x?)$/, "ts$1"), b.replace(/js$/, "tsx")] : [])]));
}
