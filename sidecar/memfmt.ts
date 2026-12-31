// Memory file format and secret detection, without Node APIs, so the UI
// (Settings › Memory) and the sidecar share one implementation.

export const MEMORY_TYPES = ["user", "feedback", "project", "reference"] as const;
export type MemoryType = (typeof MEMORY_TYPES)[number];
export type Scope = "global" | "project";

export interface Memory {
  file: string;
  name: string;
  description: string;
  type: MemoryType;
  body: string;
  scope: Scope;
  /** Paths or patterns it is about. Missing: the whole project. */
  files?: string[];
  /** Ids of those files when it was written. */
  seen?: string[];
}

/** FNV-1a 64, the same as the Rust core's `chats::fnv`. */
export function fnv64(s: string): string {
  let h = 0xcbf29ce484222325n;
  for (const b of new TextEncoder().encode(s)) {
    h ^= BigInt(b);
    h = (h * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return h.toString(16).padStart(16, "0");
}

/** The running platform, in Node or a webview. */
const platformNow = (): string => {
  const p = (globalThis as { process?: { platform?: string } }).process?.platform;
  if (p) return p;
  const ua = (globalThis as { navigator?: { userAgent?: string } }).navigator?.userAgent ?? "";
  return ua.includes("Windows") ? "win32" : ua.includes("Mac") ? "darwin" : "linux";
};

/** The project key: forward slashes, no trailing slash, lower case on Windows and macOS. */
export function projectKey(root: string, platform = platformNow()): string {
  let k = root.replace(/[\\/]+$/, "").replace(/\\/g, "/");
  if (platform === "win32" || platform === "darwin") k = k.toLowerCase();
  return k;
}

const SECRET_PATTERNS: [RegExp, string][] = [
  [/\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{16,}/, "an API key"],
  [/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}|\bgithub_pat_[A-Za-z0-9_]{20,}/, "a GitHub token"],
  [/\bxox[abpors]-[A-Za-z0-9-]{10,}/, "a Slack token"],
  [/\bAKIA[0-9A-Z]{16}\b/, "an AWS access key"],
  [/\bAIza[0-9A-Za-z_-]{35}\b/, "a Google API key"],
  [/-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----/, "a private key"],
  [/\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/, "a JSON web token"],
  [/\b(?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|client[_-]?secret|auth)\b\s*(?:is|=|:)\s*["']?[^\s"']{6,}/i, "a password or token"],
  [/\b[a-z][a-z0-9+.-]*:\/\/[^\s:@/]+:[^\s@/]{3,}@/i, "a URL with a password"],
];

/** Why `text` looks like it holds a secret, or null. */
export function findSecret(text: string): string | null {
  for (const [re, what] of SECRET_PATTERNS) if (re.test(text)) return what;
  // Long random-looking strings: letters and digits mixed, 32+ characters.
  for (const m of text.matchAll(/[A-Za-z0-9+/_=-]{32,}/g)) {
    const t = m[0];
    if (/[a-z]/.test(t) && /[A-Z]/.test(t) && /\d/.test(t) && !/^[a-z-]+$/.test(t)) return "a long token";
  }
  return null;
}

export function slugName(name: string): string {
  const s = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/, "");
  return s || "memory";
}

/** Same memory when only case, spaces or punctuation differ. */
export function sameName(a: string, b: string): boolean {
  const plain = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  return plain(a) === plain(b);
}

const clean = (s: string) => s.replace(/\r\n/g, "\n").replace(/^\s+|\s+$/g, "");
export const oneLine = (s: string) => clean(s).replace(/\s+/g, " ");

/** Paths from a comma-separated text, cleaned, 20 at most. */
export function fileList(text: string): string[] {
  const out = new Set<string>();
  for (const part of text.split(",")) {
    const p = part.replace(/\\/g, "/").replace(/[\r\n\t]+/g, " ").trim().replace(/^(\.\/)+/, "").replace(/\/+$/, "");
    if (p) out.add(p);
  }
  return [...out].slice(0, 20);
}

/** "src/a.ts, src/b.ts, src/c.ts and 2 more" */
export const aboutText = (files: string[]) => files.slice(0, 3).join(", ") + (files.length > 3 ? ` and ${files.length - 3} more` : "");

const commaList = (text: string) => text.split(",").map((s) => s.trim()).filter(Boolean);

export function format(m: Pick<Memory, "name" | "description" | "type" | "body" | "files" | "seen">): string {
  // oneLine stops a line break in a path from starting a new field.
  const files = m.files?.length ? `\nfiles: ${m.files.map(oneLine).join(", ")}` : "";
  const seen = m.seen?.length ? `\nseen: ${m.seen.map(oneLine).join(", ")}` : "";
  return `---\nname: ${oneLine(m.name)}\ndescription: ${oneLine(m.description)}\ntype: ${m.type}${files}${seen}\n---\n\n${clean(m.body)}\n`;
}

export function parse(file: string, text: string, scope: Scope): Memory | null {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!m) return null;
  const fm: Record<string, string> = {};
  for (const line of m[1].split(/\r?\n/)) {
    const i = line.indexOf(":");
    if (i > 0) fm[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  const type = (MEMORY_TYPES as readonly string[]).includes(fm.type) ? (fm.type as MemoryType) : "project";
  const memory: Memory = { file, name: fm.name || file.replace(/\.md$/, ""), description: fm.description ?? "", type, body: clean(m[2]), scope };
  const files = fileList(fm.files ?? "");
  if (files.length) memory.files = files;
  const seen = commaList(fm.seen ?? "");
  if (seen.length) memory.seen = seen;
  return memory;
}

/** A short title for lists: the entry's name, cut to six words when it runs longer than eight. */
export function shortTitle(name: string, body = ""): string {
  const words = (name.trim() || body.trim()).split(/\s+/).filter(Boolean);
  if (!words.length) return "untitled";
  return words.length > 8 ? words.slice(0, 6).join(" ") + "…" : words.join(" ");
}
