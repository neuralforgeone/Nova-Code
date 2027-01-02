// NovaCode's own tools for the native loop: read, edit, write, grep, glob, a
// shell command and the ask-user question. Every path is checked against the
// project folder; nothing can read or write outside it.

import { spawn, execFile, type ChildProcess } from "node:child_process";
import { existsSync, lstatSync, realpathSync } from "node:fs";
import { lstat, mkdir, readFile, readdir, realpath, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import { splitLines, unified } from "./diff.ts";
import type { Match, StepDetail } from "./protocol.ts";

export class ToolError extends Error {}

/** Does this relative path lead out of its folder? "..cache/a.ts" does not. */
export const leaves = (rel: string) => rel === ".." || /^\.\.[\\/]/.test(rel) || path.isAbsolute(rel);

/** Forward-slash path relative to `root`, or a ToolError if it leaves the root. */
export function projectPath(root: string, p: string): { rel: string; abs: string } {
  if (typeof p !== "string" || !p.trim()) throw new ToolError("path is empty");
  const rootAbs = path.resolve(root);
  const abs = path.resolve(rootAbs, p.trim());
  const rel = path.relative(rootAbs, abs);
  if (leaves(rel)) throw new ToolError(`${p} is outside the project folder`);
  // A symlink on the way to the path must not lead outside the project either. A dangling one cannot be checked, so it is refused.
  let probe = abs;
  while (!existsSync(probe) && probe !== rootAbs) probe = path.dirname(probe);
  try {
    const realRoot = realpathSync(rootAbs);
    for (let at = abs; at !== rootAbs && at.startsWith(rootAbs); at = path.dirname(at)) {
      const st = lstatSync(at, { throwIfNoEntry: false });
      if (!st?.isSymbolicLink()) continue;
      let target: string;
      try {
        target = realpathSync(at);
      } catch {
        throw new ToolError(`${p} is a link that cannot be resolved`);
      }
      if (!within(realRoot, target)) throw new ToolError(`${p} is outside the project folder`);
    }
    const real = realpathSync(probe);
    const r2 = path.relative(realRoot, real);
    if (leaves(r2)) throw new ToolError(`${p} is outside the project folder`);
  } catch (e) {
    if (e instanceof ToolError) throw e;
  }
  return { rel: rel.split(path.sep).join("/"), abs };
}

const SKIP_DIRS = new Set([".git", "node_modules", "target", "dist", ".vite", ".next", "build", "__pycache__", ".venv"]);
export const MAX_FILE = 2 * 1024 * 1024;
export const tooLarge = (max: number) => (max === MAX_FILE ? "file is larger than 2 MB" : `file is larger than ${sizeText(max)}`);

const within = (realRoot: string, real: string) => !leaves(path.relative(realRoot, real));

/** The files whose real path (links resolved) is inside `root`. Folders are resolved once each. */
async function keepInside(root: string, files: string[]): Promise<string[]> {
  let realRoot: string;
  try {
    realRoot = await realpath(root);
  } catch {
    return files;
  }
  const dirs = new Map<string, Promise<boolean>>();
  const dirOk = (d: string) => {
    let p = dirs.get(d);
    if (!p) {
      p = realpath(path.join(root, d)).then((r) => within(realRoot, r), () => false);
      dirs.set(d, p);
    }
    return p;
  };
  const ok = async (f: string) => {
    if (!(await dirOk(path.dirname(f)))) return false;
    const st = await lstat(path.join(root, f)).catch(() => null);
    if (!st) return false;
    if (!st.isSymbolicLink()) return true;
    return realpath(path.join(root, f)).then((r) => within(realRoot, r), () => false);
  };
  const out: string[] = [];
  for (let i = 0; i < files.length; i += 64) {
    const part = files.slice(i, i + 64);
    const keep = await Promise.all(part.map(ok));
    part.forEach((f, j) => keep[j] && out.push(f));
  }
  return out;
}

/** .git in any case, with the trailing dots and spaces Windows ignores, or its 8.3 short name GIT~1. */
const isGitName = (c: string) => {
  const n = c.replace(/[. ]+$/, "").toLowerCase();
  return n === ".git" || /^git~\d+$/.test(n);
};
const inGitDir = (p: string) => p.split(/[\\/]/).some(isGitName);

/** Writes never reach the project's .git folder: its hooks and config run or steer git. Reads still work. */
async function refuseGit(root: string, rel: string, abs: string): Promise<void> {
  let probe = abs;
  while (!existsSync(probe) && probe !== path.dirname(probe)) probe = path.dirname(probe);
  const [realRoot, real] = await Promise.all([realpath(root), realpath(probe)]).catch(() => [root, root]);
  const inGit = inGitDir(rel) || inGitDir(path.relative(realRoot, real));
  if (inGit) throw new ToolError(`${rel} is inside .git, the project's git folder; the file tools do not write there`);
}

/** At most this many project files are listed; grep and glob say when they hit it. */
export const LIST_CAP = 20_000;

export const inSkipDir = (f: string) => f.split("/").slice(0, -1).some((d) => SKIP_DIRS.has(d));

/** Project files, relative and forward-slash. Uses git's view when it can. */
export async function listFiles(root: string, limit = LIST_CAP): Promise<string[]> {
  const viaGit = await new Promise<string[] | null>((res) => {
    execFile(
      "git",
      ["-c", "core.quotepath=off", "--no-optional-locks", "ls-files", "-co", "--exclude-standard", "-z"],
      { cwd: root, maxBuffer: 64 * 1024 * 1024, windowsHide: true, timeout: 30_000 },
      (err, out) => res(err ? null : out.split("\0").filter(Boolean)),
    );
  });
  // git lists what it finds through junctions and symlinked folders; keep only files that really are inside.
  if (viaGit) {
    // Over the cap, files in node_modules, target and the like go last, so a repo whose
    // .gitignore misses them still lists its own sources.
    const ranked = viaGit.length > limit ? [...viaGit.filter((f) => !inSkipDir(f)), ...viaGit.filter(inSkipDir)] : viaGit;
    const out: string[] = [];
    for (let i = 0; i < ranked.length && out.length < limit; i += limit) {
      out.push(...(await keepInside(root, ranked.slice(i, i + limit))));
    }
    return out.slice(0, limit);
  }
  const out: string[] = [];
  async function walk(dir: string) {
    if (out.length >= limit) return;
    let ents;
    try {
      ents = await readdir(path.join(root, dir), { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of ents) {
      const rel = dir ? `${dir}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) await walk(rel);
      } else if (e.isFile()) out.push(rel);
      if (out.length >= limit) return;
    }
  }
  await walk("");
  return out;
}

/** Glob to RegExp: `**`, `*`, `?`, `{a,b}` and character classes. */
export function globToRegExp(glob: string): RegExp {
  let re = "";
  let i = 0;
  let depth = 0;
  const g = glob.replace(/\\/g, "/").replace(/^\.\//, "");
  while (i < g.length) {
    const c = g[i];
    if (c === "*") {
      if (g[i + 1] === "*") {
        const slash = g[i + 2] === "/";
        re += slash ? "(?:.*/)?" : ".*";
        i += slash ? 3 : 2;
        continue;
      }
      re += "[^/]*";
    } else if (c === "?") re += "[^/]";
    else if (c === "{") {
      re += "(?:";
      depth++;
    } else if (c === "}" && depth) {
      re += ")";
      depth--;
    } else if (c === "," && depth) re += "|";
    else if (c === "[") {
      const end = g.indexOf("]", i);
      if (end > i) {
        re += g.slice(i, end + 1).replace(/^\[!/, "[^");
        i = end + 1;
        continue;
      }
      re += "\\[";
    } else re += c.replace(/[.+^$()|\\]/g, "\\$&");
    i++;
  }
  // A pattern without a slash matches at any depth, like most tools do.
  return new RegExp(g.includes("/") ? `^${re}$` : `^(?:.*/)?${re}$`);
}

/**
 * Where the file tools read and write. Local folders use the file system;
 * an SSH environment uses commands on the remote host (see env.ts).
 */
export interface Fs {
  /**
   * Raw text (BOM and line endings as stored). Throws ToolError when missing or binary.
   * `strict` also refuses text that is not valid UTF-8, so an edit cannot damage it.
   */
  read(rel: string, o?: ReadOpts): Promise<string>;
  /** Raw text, or null when the file does not exist. */
  tryRead(rel: string, o?: ReadOpts): Promise<string | null>;
  write(rel: string, raw: string): Promise<void>;
  /** Many files at once, null for one that cannot be shown. Where each read costs a connection. */
  readMany?(rels: string[]): Promise<(string | null)[]>;
  /** Project files, relative and forward-slash. */
  list(): Promise<string[]>;
  /** Size in bytes, or null when there is no such file. */
  size?(rel: string): Promise<number | null>;
}

export interface ReadOpts {
  strict?: boolean;
  /** Largest file to read, 2 MB when absent. read_file allows more, since it returns a range. */
  maxBytes?: number;
}

export const NOT_UTF8 = "not UTF-8 text";
export const UTF16 = "UTF-16 text";
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

export function localFs(root: string): Fs {
  const read = async (rel: string, o?: ReadOpts) => {
    const abs = path.join(root, rel);
    const s = await stat(abs).catch(() => null);
    if (!s) throw new ToolError("file not found");
    const [real, realRoot] = await Promise.all([realpath(abs), realpath(root)]).catch(() => [abs, root]);
    if (!within(realRoot, real)) throw new ToolError(`${rel} is outside the project folder`);
    if (s.isDirectory()) throw new ToolError("that is a folder, not a file");
    const max = o?.maxBytes ?? MAX_FILE;
    if (s.size > max) throw new ToolError(tooLarge(max));
    const buf = await readFile(abs);
    // PowerShell 5.1 writes UTF-16 with a BOM for `>` and Out-File; its zero bytes are not a binary file.
    const wide = buf[0] === 0xff && buf[1] === 0xfe ? "utf-16le" : buf[0] === 0xfe && buf[1] === 0xff ? "utf-16be" : null;
    if (wide) {
      if (o?.strict) throw new ToolError(UTF16);
      return new TextDecoder(wide).decode(buf);
    }
    if (buf.subarray(0, 8000).includes(0)) throw new ToolError("binary file");
    if (!o?.strict) return buf.toString("utf8");
    try {
      return utf8.decode(buf);
    } catch {
      throw new ToolError(NOT_UTF8);
    }
  };
  return {
    read,
    tryRead: async (rel, o) => {
      try {
        return await read(rel, o);
      } catch (e) {
        if (e instanceof ToolError && e.message === "file not found") return null;
        throw e;
      }
    },
    write: async (rel, raw) => {
      const abs = path.join(root, rel);
      await mkdir(path.dirname(abs), { recursive: true });
      await writeFile(abs, raw, "utf8");
    },
    list: () => listFiles(root),
    size: async (rel) => {
      const st = await stat(path.join(root, rel)).catch(() => null);
      return st?.isFile() ? st.size : null;
    },
  };
}

const stripBom = (s: string) => s.replace(/^\uFEFF/, "");

export interface ToolResult {
  /** What goes back to the model. */
  content: string;
  ok: boolean;
  /** Short text on the right of the step row. */
  meta: string;
  detail?: StepDetail;
}

/** read_file limits: the largest file it opens, the longest line it shows, and the most text it returns. */
export const READ_MAX_BYTES = 64 * 1024 * 1024;
export const READ_LINE_CAP = 2000;
export const READ_CHAR_CAP = 100_000;

export async function readTool(root: string, a: { path: string; offset?: number; limit?: number }, fs: Fs = localFs(root)): Promise<ToolResult> {
  const { rel } = projectPath(root, a.path);
  const lines = splitLines(stripBom(await fs.read(rel, { maxBytes: READ_MAX_BYTES })));
  const start = Math.max(1, Math.floor(a.offset ?? 1));
  const count = Math.min(2000, Math.max(1, Math.floor(a.limit ?? 2000)));
  const slice: string[] = [];
  let size = 0;
  let full = false;
  for (const l of lines.slice(start - 1, start - 1 + count)) {
    const shown = l.length > READ_LINE_CAP ? `${l.slice(0, READ_LINE_CAP).replace(/[\uD800-\uDBFF]$/, "")}… (line cut, ${l.length.toLocaleString("en-US")} characters)` : l;
    if (slice.length && size + shown.length > READ_CHAR_CAP) {
      full = true;
      break;
    }
    slice.push(shown);
    size += shown.length + 7;
  }
  const end = start + slice.length - 1;
  const numbered = slice.map((l, i) => `${String(start + i).padStart(5)}\t${l}`).join("\n");
  const note = full
    ? `\n(stopped at line ${end} of ${lines.length} to stay under ${READ_CHAR_CAP.toLocaleString("en-US")} characters; read on with offset ${end + 1})`
    : end < lines.length && (a.limit == null || a.limit > count)
      ? `\n(lines ${start}-${end} of ${lines.length}; read on with offset ${end + 1})`
      : "";
  return {
    content: slice.length ? numbered + note : start > 1 && lines.length ? `(the file has ${lines.length} lines; offset ${start} is past the end)` : "(empty file)",
    ok: true,
    meta: `${slice.length} line${slice.length === 1 ? "" : "s"}`,
    detail: { kind: "read", path: rel, start, lines: slice, total: lines.length },
  };
}

/** Builds the new text of an edit without writing, so approvals can show the diff. */
export async function planEdit(
  root: string,
  a: { path: string; old_string: string; new_string: string; replace_all?: boolean },
  fs: Fs = localFs(root),
): Promise<{ rel: string; abs: string; before: string; after: string; eol: string; bom: boolean; body: string }> {
  const { rel, abs } = projectPath(root, a.path);
  await refuseGit(root, rel, abs);
  let raw: string | null;
  try {
    raw = await fs.tryRead(rel, { strict: true });
  } catch (e) {
    if (e instanceof ToolError && e.message === NOT_UTF8)
      throw new ToolError("the file is not UTF-8 text (it may use a code page such as Windows-1254); editing it here would damage its characters. Convert it to UTF-8 first, or change it with a command that keeps its encoding.");
    if (e instanceof ToolError && e.message === UTF16)
      throw new ToolError("the file is UTF-16 text; editing it here would save it as UTF-8. Change it with a command that keeps its encoding, or convert it to UTF-8 first.");
    throw e;
  }
  if (raw === null) throw new ToolError("file not found; use write_file to create it");
  const bom = raw.startsWith("\uFEFF");
  const stored = bom ? raw.slice(1) : raw;
  const eol = mainEol(stored);
  const oldS = String(a.old_string ?? "").replace(/\r\n/g, "\n");
  const newS = String(a.new_string ?? "").replace(/\r\n/g, "\n");
  if (!oldS) throw new ToolError("old_string is empty");
  // Match on the stored text, a line break matching either ending, so lines outside the edit keep theirs.
  const re = new RegExp(oldS.split("\n").map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\r?\\n"), "g");
  const count = [...stored.matchAll(re)].length;
  if (count === 0) throw new ToolError("old_string was not found in the file");
  if (count > 1 && !a.replace_all) throw new ToolError(`old_string appears ${count} times; add context or set replace_all`);
  const body = stored.replace(a.replace_all ? re : new RegExp(re.source), (m: string, at: number) => {
    // New lines take the ending of the text they replace, or of the line they sit on.
    const end = m.includes("\r\n") ? "\r\n" : m.includes("\n") ? "\n" : lineEnd(stored, at + m.length) ?? eol;
    return end === "\r\n" ? newS.replace(/\n/g, "\r\n") : newS;
  });
  return { rel, abs, before: stored.replace(/\r\n/g, "\n"), after: body.replace(/\r\n/g, "\n"), eol, bom, body };
}

/** The ending most lines of the text use. */
export function mainEol(s: string): "\n" | "\r\n" {
  const crlf = s.split("\r\n").length - 1;
  const lf = s.split("\n").length - 1 - crlf;
  return crlf > lf ? "\r\n" : "\n";
}

/** The ending of the line that holds offset `at`, or null on a last line without one. */
function lineEnd(s: string, at: number): "\n" | "\r\n" | null {
  const i = s.indexOf("\n", at);
  if (i < 0) return null;
  return s[i - 1] === "\r" ? "\r\n" : "\n";
}

export type Replaces = { bytes: number; why: "binary" | "large" | "encoding" | "unreadable" };

export async function planWrite(root: string, a: { path: string; content: string }, fs: Fs = localFs(root)) {
  const { rel, abs } = projectPath(root, a.path);
  await refuseGit(root, rel, abs);
  let existing: string | null;
  // A file the tools cannot show (binary, over 2 MB, not UTF-8) still exists: say it is replaced, never "create".
  let replaces: Replaces | undefined;
  try {
    existing = await fs.tryRead(rel, { strict: true });
  } catch (e) {
    existing = null;
    const m = e instanceof Error ? e.message : "";
    if (m === "that is a folder, not a file") throw e;
    const why = m === "binary file" ? "binary" : m === "file is larger than 2 MB" ? "large" : m === NOT_UTF8 || m === UTF16 ? "encoding" : "unreadable";
    replaces = { bytes: (await fs.size?.(rel).catch(() => null)) ?? 0, why };
  }
  const eol = existing ? mainEol(existing) : "\n";
  const before = existing === null ? "" : existing.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  const after = String(a.content ?? "").replace(/\r\n/g, "\n");
  return { rel, abs, before, after, eol, bom: existing?.startsWith("\uFEFF") ?? false, created: existing === null && !replaces, replaces };
}

/** "3.1 MB" style sizes for the model and the card. */
export const sizeText = (b: number) => (b >= 1024 * 1024 ? `${(b / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);

export function diffDetail(rel: string, before: string, after: string, created: boolean, replaces?: Replaces): StepDetail {
  const d = unified(before, after);
  return { kind: "diff", path: rel, lines: d.lines, added: d.added, removed: d.removed, created, ...(replaces ? { replaces } : {}) };
}

/** Writes planned text back with the file's own line endings and BOM. */
export async function commit(p: { rel: string; abs: string; after: string; eol: string; bom: boolean; body?: string }, fs?: Fs) {
  if (fs) return fs.write(p.rel, rawOf(p));
  await mkdir(path.dirname(p.abs), { recursive: true });
  await writeFile(p.abs, rawOf(p), "utf8");
}

/** The planned text with the file's own line endings and BOM. An edit's `body` already has them. */
export const rawOf = (p: { after: string; eol: string; bom: boolean; body?: string }) =>
  (p.bom ? "\uFEFF" : "") + (p.body ?? (p.eol === "\r\n" ? p.after.replace(/\n/g, "\r\n") : p.after));

const diffMeta = (d: StepDetail) =>
  d.kind === "diff" ? [d.added ? `+${d.added}` : "", d.removed ? `−${d.removed}` : ""].filter(Boolean).join(" ") || "no change" : "";

export function editResult(rel: string, d: StepDetail, verb: string): ToolResult {
  return { content: `${verb} ${rel}`, ok: true, meta: diffMeta(d), detail: d };
}

/** Longest stretch of a line a pattern is tried on: on a minified file `a.*b` can take a minute. */
const STRETCH = 10_000;

/** Where the pattern matches in a line, or -1. Long lines are searched in stretches that overlap. */
function findIn(re: RegExp, line: string): number {
  if (line.length <= STRETCH) return line.search(re);
  for (let at = 0; at < line.length; at += STRETCH - 1000) {
    const i = line.slice(at, at + STRETCH).search(re);
    if (i >= 0) return at + i;
  }
  return -1;
}

export async function grepTool(root: string, a: { pattern: string; path?: string; glob?: string; ignore_case?: boolean }, fs: Fs = localFs(root)): Promise<ToolResult> {
  let re: RegExp;
  try {
    re = new RegExp(String(a.pattern), a.ignore_case ? "i" : "");
  } catch (e) {
    throw new ToolError(`bad regular expression: ${(e as Error).message}`);
  }
  const base = a.path ? projectPath(root, a.path).rel : "";
  const only = a.glob ? globToRegExp(a.glob) : null;
  const listed = await fs.list();
  const files = listed.filter((f) => (!base || f === base || f.startsWith(`${base}/`)) && (!only || only.test(f)));
  const matches: Match[] = [];
  const LIMIT = 200;
  let truncated = false;
  const step = fs.readMany ? 200 : 32;
  const readAll = fs.readMany ?? ((some: string[]) => Promise.all(some.map((f) => fs.read(f).catch(() => null))));
  for (let from = 0; from < files.length && !truncated; from += step) {
    const some = files.slice(from, from + step);
    const texts = await readAll(some);
    for (let k = 0; k < some.length && !truncated; k++) {
      const lines = splitLines(stripBom(texts[k] ?? ""));
      for (let i = 0; i < lines.length; i++) {
        const at = findIn(re, lines[i]);
        if (at < 0) continue;
        if (matches.length >= LIMIT) {
          truncated = true;
          break;
        }
        matches.push({ path: some[k], line: i + 1, text: at < 250 ? lines[i].slice(0, 300) : `…${lines[i].slice(at - 100, at + 200)}` });
      }
    }
  }
  return {
    content: (matches.length ? matches.map((m) => `${m.path}:${m.line}: ${m.text}`).join("\n") + (truncated ? "\n(more matches not shown)" : "") : "no matches") + listNote(listed, "searched"),
    ok: true,
    meta: `${matches.length}${truncated ? "+" : ""} match${matches.length === 1 ? "" : "es"}`,
    detail: { kind: "grep", pattern: String(a.pattern), matches, truncated },
  };
}

/** Tells the model when the file list stopped at the cap, so a miss is not read as "absent". */
const listNote = (listed: string[], verb: string) =>
  listed.length >= LIST_CAP
    ? `\n(the project has more than ${LIST_CAP.toLocaleString("en-US")} files and only that many were ${verb}, so this may be incomplete; if a file you expect is missing, read it by path or use run_command)`
    : "";

export async function globTool(root: string, a: { pattern: string }, fs: Fs = localFs(root)): Promise<ToolResult> {
  const re = globToRegExp(String(a.pattern));
  const listed = await fs.list();
  const all = listed.filter((f) => re.test(f));
  const paths = all.slice(0, 500);
  return {
    content: (paths.length ? paths.join("\n") + (all.length > paths.length ? `\n(${all.length - paths.length} more not shown)` : "") : "no files match") + listNote(listed, "matched"),
    ok: true,
    meta: `${all.length} file${all.length === 1 ? "" : "s"}`,
    detail: { kind: "glob", pattern: String(a.pattern), paths, truncated: all.length > paths.length },
  };
}

/** The shell the command tool uses: PowerShell on Windows, sh elsewhere. */
export function shellFor(platform = process.platform, env: NodeJS.ProcessEnv = process.env): { exe: string; args: (cmd: string) => string[] } {
  if (platform === "win32") return { exe: pwshPath(env) ?? "powershell.exe", args: (cmd) => ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", PS_UTF8 + cmd] };
  return { exe: "/bin/sh", args: (cmd) => ["-c", cmd] };
}

// Without this, PowerShell and the programs it starts (cmd, git on some setups) write in the
// OEM code page (857 on Turkish Windows) and the output is read as UTF-8.
const PS_UTF8 = "try { [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false) } catch {}; $OutputEncoding = [Text.UTF8Encoding]::new($false)\n";

let pwshCache: { key: string; exe: string | null } | null = null;

/** PowerShell 7 (pwsh.exe): first on PATH, as a terminal would find it, then its default install folder. */
export function pwshPath(env: NodeJS.ProcessEnv = process.env): string | null {
  const dirs = (env.PATH ?? env.Path ?? "").split(";").filter(Boolean);
  const pf = env.ProgramFiles ?? "C:\\Program Files";
  const key = dirs.join(";") + "|" + pf;
  if (pwshCache?.key === key) return pwshCache.exe;
  // lstat, not stat: the Microsoft Store's pwsh.exe is an app execution alias that stat cannot open.
  const found = [...dirs.map((d) => path.join(d.replace(/^"|"$/g, ""), "pwsh.exe")), path.join(pf, "PowerShell", "7", "pwsh.exe")].find(
    (p) => !!lstatSync(p, { throwIfNoEntry: false }),
  );
  pwshCache = { key, exe: found ?? null };
  return pwshCache.exe;
}

/** Kills a process and all its children (a cargo build spawns many). */
export function killTree(pid: number) {
  if (process.platform === "win32") {
    execFile("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true }, () => {});
  } else {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        /* already gone */
      }
    }
  }
}

/** Process groups of commands (macOS and Linux) that may still run, some after their shell ended. */
const groups = new Set<number>();
let sweep: NodeJS.Timeout | undefined;

/** Forgets the groups nothing runs in any more, before the system can give their number to another program. */
function dropEmptyGroups() {
  for (const g of groups) {
    try {
      process.kill(-g, 0);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ESRCH") groups.delete(g);
    }
  }
}

/** Remembers a command started in its own process group, so `endGroups` reaches what it left running. */
export function trackGroup(child: ChildProcess) {
  if (process.platform === "win32" || !child.pid) return;
  groups.add(child.pid);
  child.once("exit", dropEmptyGroups);
  sweep ??= setInterval(dropEmptyGroups, 60_000).unref();
}

/** Ends every command and what it left in the background: the sidecar is going away. */
export function endGroups() {
  for (const g of groups) {
    try {
      process.kill(-g, "SIGKILL");
    } catch {
      /* nothing left in it */
    }
  }
  groups.clear();
}

/**
 * Keeps the first `head` and last `tail` characters of a long output, cut on
 * line breaks, with a note of how much was left out in between. Build errors
 * and test summaries come at the end, so the tail gets the larger share.
 */
export function headTail(head = 20_000, tail = 40_000) {
  let first = "";
  let last = "";
  let total = 0;
  return {
    add(s: string) {
      total += s.length;
      if (first.length < head) {
        const room = head - first.length;
        first += s.slice(0, room);
        s = s.slice(room);
      }
      if (s) {
        last += s;
        if (last.length > 2 * tail) last = last.slice(-tail);
      }
    },
    text() {
      if (last.length > tail) last = last.slice(-tail);
      if (total === first.length + last.length) return first + last;
      let a = first;
      let b = last;
      const nl = a.lastIndexOf("\n");
      if (nl > head / 2) a = a.slice(0, nl + 1);
      else if (/[\uD800-\uDBFF]$/.test(a)) a = a.slice(0, -1);
      const nl2 = b.indexOf("\n");
      if (nl2 >= 0 && nl2 < tail / 2) b = b.slice(nl2 + 1);
      else if (/^[\uDC00-\uDFFF]/.test(b)) b = b.slice(1);
      const cut = total - a.length - b.length;
      return `${a.replace(/\n?$/, "\n")}(… ${cut.toLocaleString("en-US")} characters of output cut from the middle …)\n${b}`;
    },
  };
}

export function runTool(
  root: string,
  a: { command: string; timeout_s?: number },
  signal: AbortSignal,
  env: NodeJS.ProcessEnv,
  onOutput?: (chunk: string) => void,
  /** How to start the command; the local shell when absent (see env.ts for containers and SSH). */
  spec?: (cmd: string) => { exe: string; args: string[]; input?: string },
): Promise<ToolResult> {
  const command = String(a.command ?? "").trim();
  if (!command) return Promise.reject(new ToolError("command is empty"));
  const sh = shellFor();
  const how = spec ? spec(command) : { exe: sh.exe, args: sh.args(command) };
  const timeout = Math.min(1800, Math.max(5, a.timeout_s ?? 600)) * 1000;
  return new Promise((resolve) => {
    const out = headTail();
    const child = spawn(how.exe, how.args, {
      cwd: root,
      env: { ...env, CARGO_TERM_COLOR: "never", NO_COLOR: "1", TERM: "dumb" },
      windowsHide: true,
      detached: process.platform !== "win32",
      stdio: [how.input !== undefined ? "pipe" : "ignore", "pipe", "pipe"],
    });
    trackGroup(child);
    // It may end before it has read its input: its exit code says so.
    child.stdin?.on("error", () => {});
    if (how.input !== undefined) child.stdin?.end(how.input);
    const add = (s: string) => {
      if (!s) return;
      onOutput?.(s);
      out.add(s);
    };
    // One decoder per stream, so a character split across two chunks is not cut in half.
    const decoders = [child.stdout, child.stderr].map((st) => {
      const d = new StringDecoder("utf8");
      st?.on("data", (b: Buffer) => add(d.write(b)));
      return d;
    });
    let killedBy: "stop" | "timeout" | null = null;
    let done = false;
    let drain: NodeJS.Timeout | undefined;
    let giveUp: NodeJS.Timeout | undefined;
    const kill = (why: "stop" | "timeout") => {
      killedBy = why;
      if (child.pid) killTree(child.pid);
      // A process the kill cannot reach may keep the pipes open; do not wait for it.
      giveUp ??= setTimeout(() => finish(null), 5000);
    };
    const stop = () => kill("stop");
    signal.addEventListener("abort", stop, { once: true });
    const timer = setTimeout(() => kill("timeout"), timeout);
    const finish = (code: number | null, err?: Error) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      clearTimeout(drain);
      clearTimeout(giveUp);
      signal.removeEventListener("abort", stop);
      // Keep reading what a background process still writes, and throw it away, so it never
      // fails on a closed pipe; unref so those pipes do not hold the sidecar open.
      for (const st of [child.stdout, child.stderr]) {
        st?.removeAllListeners("data");
        st?.resume();
        (st as { unref?: () => void } | null)?.unref?.();
      }
      child.unref();
      for (const d of decoders) add(d.end());
      const text = (err ? `could not start: ${err.message}\n` : "") + out.text().replace(/\x1b\[[0-9;]*[A-Za-z]/g, "").trimEnd();
      const note = killedBy === "stop" ? "stopped" : killedBy === "timeout" ? "timed out" : code === 0 ? summarizeRun(text) : `exit ${code}`;
      resolve({
        content: `exit code: ${code ?? "none"}${killedBy ? ` (${note})` : ""}\n${text}`,
        ok: code === 0 && !killedBy,
        meta: note,
        detail: { kind: "run", command, output: text, code },
      });
    };
    child.on("error", (e) => finish(null, e));
    // "close" waits for every process holding the pipes, and a server started in the background
    // holds them for as long as it runs. Once the shell itself exits, read briefly, then finish.
    child.on("exit", (code) => {
      drain ??= setTimeout(() => finish(code), 500);
    });
    child.on("close", (code) => finish(code));
  });
}

/** "26 passed" from test output, else "done". */
export function summarizeRun(out: string): string {
  let passed = 0;
  let failed = 0;
  let any = false;
  for (const m of out.matchAll(/test result: \w+\. (\d+) passed; (\d+) failed/g)) {
    any = true;
    passed += +m[1];
    failed += +m[2];
  }
  if (any) return failed ? `${failed} failed` : `${passed} passed`;
  const js = out.match(/Tests\s+(?:(\d+) failed \| )?(\d+) passed/);
  if (js) return js[1] ? `${js[1]} failed` : `${js[2]} passed`;
  return "done";
}

/** Tool definitions in JSON Schema, shared by every native adapter. */
export const TOOL_SPECS = [
  {
    name: "read_file",
    description: "Read a text file in the project. Returns up to 2000 numbered lines; use offset and limit for the rest of a long file. Paths are relative to the project folder.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "File path relative to the project folder" },
        offset: { type: "integer", description: "First line to read, 1-based" },
        limit: { type: "integer", description: "Number of lines to read" },
      },
      required: ["path"],
    },
  },
  {
    name: "edit_file",
    description: "Replace an exact string in a file. old_string must match once unless replace_all is true. Read the file first.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string" },
        old_string: { type: "string" },
        new_string: { type: "string" },
        replace_all: { type: "boolean" },
      },
      required: ["path", "old_string", "new_string"],
    },
  },
  {
    name: "write_file",
    description: "Create a file or replace its whole content.",
    parameters: { type: "object", properties: { path: { type: "string" }, content: { type: "string" } }, required: ["path", "content"] },
  },
  {
    name: "grep",
    description: "Search file contents with a regular expression. Returns path:line: text.",
    parameters: {
      type: "object",
      properties: {
        pattern: { type: "string" },
        path: { type: "string", description: "Folder or file to search, relative" },
        glob: { type: "string", description: "Only files matching this glob, e.g. *.rs" },
        ignore_case: { type: "boolean" },
      },
      required: ["pattern"],
    },
  },
  {
    name: "glob",
    description: "List project files matching a glob such as src/**/*.rs.",
    parameters: { type: "object", properties: { pattern: { type: "string" } }, required: ["pattern"] },
  },
  {
    name: "run_command",
    description: "Run a shell command in the project folder (PowerShell on Windows, sh elsewhere) and return its output.",
    parameters: {
      type: "object",
      properties: { command: { type: "string" }, timeout_s: { type: "integer" } },
      required: ["command"],
    },
  },
  {
    name: "ask_user",
    description: "Ask the user a question when a choice is theirs to make. Give 2-4 short options; mark the one you recommend. When they have to compare things by eye (a layout, a snippet, a diagram), give each option a preview: ASCII art, or Markdown with a code block, shown beside the options.",
    parameters: {
      type: "object",
      properties: {
        question: { type: "string" },
        options: {
          type: "array",
          items: {
            type: "object",
            properties: { label: { type: "string" }, description: { type: "string" }, recommended: { type: "boolean" }, preview: { type: "string" } },
            required: ["label"],
          },
        },
      },
      required: ["question", "options"],
    },
  },
] as const;

export type ToolName = (typeof TOOL_SPECS)[number]["name"];
