// Settings › Agent command lists, checked by the approval layer (policy.ts).
// Never-allowed entries err wide: a match anywhere blocks the call. Always-allowed
// entries err narrow: every chained part must start with an allowed entry.

export interface CommandLists {
  allow: string[];
  deny: string[];
}

type Tok = { w: string } | { op: string };

// Longest first, so "&&" is never read as two "&".
const OPS = ["&&", "||", "|&", "$(", "<(", ">(", ">>", "|", ";", "&", "\n", "`", "(", ")", "{", "}", ">", "<"];
const OP_OF: Record<string, string> = { "\n": ";", "|&": "|", ">>": ">", "<(": "(", ">(": "(" };

/** Every line break a shell may run as one: CR alone ends a command in PowerShell and cmd. */
const lines = (cmd: string) => cmd.replace(/\r\n?|[\u0085\u2028\u2029]/g, "\n");

/** Words and operators. Quotes are dropped from words: `r""m` is rm, and `sh -c 'rm -rf /'` reads as sh -c rm -rf /. */
function tokens(cmd: string): Tok[] {
  const s = lines(cmd).replace(/\\\n/g, " ");
  const out: Tok[] = [];
  let w = "";
  const flush = () => {
    if (w) out.push({ w });
    w = "";
  };
  for (let i = 0; i < s.length; ) {
    const op = OPS.find((o) => s.startsWith(o, i));
    if (op) {
      flush();
      out.push({ op: OP_OF[op] ?? op });
      i += op.length;
      continue;
    }
    const c = s[i];
    if (/\s/.test(c)) flush();
    else if (c !== "'" && c !== '"') w += c;
    i++;
  }
  flush();
  return out;
}

interface Seg {
  words: string[];
  /** The operator before this part ("" for the first). */
  before: string;
}

function segments(toks: Tok[]): Seg[] {
  const out: Seg[] = [{ words: [], before: "" }];
  for (const t of toks) {
    if ("op" in t) out.push({ words: [], before: t.op });
    else out[out.length - 1].words.push(t.w);
  }
  return out;
}

/** A program word without its folder or Windows extension: /usr/bin/curl and curl.exe are both curl. */
const bare = (w: string) => w.replace(/^.*[\\/]/, "").replace(/\.(exe|cmd|bat|com|ps1)$/, "");

const FLAGS = /^-[a-z0-9]+$/;

/**
 * Do the entry's words appear in order in this part? Short flags may be split or
 * reordered (-rf, -fr, -r -f). A * in a word matches anything ("git push +*").
 */
function inSegment(entry: string[], seg: string[]): boolean {
  let i = 0;
  for (const e of entry) {
    if (FLAGS.test(e)) {
      // Every letter of the flag group in the single-dash words after the last match.
      const have = new Set(seg.slice(i).filter((x) => FLAGS.test(x)).flatMap((x) => [...x.slice(1)]));
      if (![...e.slice(1)].every((ch) => have.has(ch))) return false;
      continue;
    }
    const glob = e.includes("*") ? new RegExp("^" + e.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*") + "$") : null;
    const same = (w: string) => (glob ? glob.test(w) : w === e || (e.indexOf("/") < 0 && e.indexOf("\\") < 0 && bare(w) === e));
    while (i < seg.length && !same(seg[i])) i++;
    if (i >= seg.length) return false;
    i++;
  }
  return true;
}

const collapse = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

/** The text appears in the command with a break on both sides ("--force" is not in "--force-with-lease"). */
function inText(entry: string, cmd: string): boolean {
  const e = collapse(entry);
  const c = collapse(cmd);
  if (!e) return false;
  const edge = (ch: string | undefined) => ch === undefined || !/[\w.\-/\\]/.test(ch);
  for (let at = c.indexOf(e); at >= 0; at = c.indexOf(e, at + 1)) if (edge(c[at - 1]) && edge(c[at + e.length])) return true;
  return false;
}

/**
 * The never-allowed entry this command matches, or null. An entry matches
 * when its text appears in the command, or its words appear in order inside
 * one chained part; an entry with operators ("curl | sh") matches parts
 * joined by the same operators, in order, with others allowed between.
 */
export function deniedBy(command: string, deny: readonly string[]): string | null {
  for (const text of new Set([command, dropEscapes(command)])) {
    const hit = deniedIn(text, deny);
    if (hit) return hit;
  }
  return null;
}

/** Escape characters inside a word (bash \, cmd ^, PowerShell `) are dropped: r\m and de^l are rm and del. */
const dropEscapes = (cmd: string) => cmd.replace(/(?<=\S)[\\^`](?=\S)/g, "");

function deniedIn(command: string, deny: readonly string[]): string | null {
  const cmd = segments(tokens(command.toLowerCase())).filter((s) => s.words.length);
  for (const raw of deny) {
    const entry = raw.trim();
    if (!entry) continue;
    if (inText(entry, command)) return entry;
    const parts = segments(tokens(entry.toLowerCase())).filter((s) => s.words.length);
    if (!parts.length) continue;
    let from = 0;
    let ok = true;
    for (let k = 0; k < parts.length && ok; k++) {
      const p = parts[k];
      let hit = -1;
      for (let j = from; j < cmd.length; j++) {
        if (k > 0 && cmd[j].before !== p.before) continue;
        if (inSegment(p.words, cmd[j].words)) {
          hit = j;
          break;
        }
      }
      if (hit < 0) ok = false;
      else from = hit + 1;
    }
    if (ok) return entry;
  }
  return null;
}

/** A filesystem root: /, \, a Git Bash drive (/c, /c/) or a Windows drive (C:, C:\, C:/). */
const ROOT = /^(?:\/|\\|\/[a-z]\/?|[a-z]:[\\/]?)$/i;
const rootIn = (ws: string[]) => ws.find((w) => ROOT.test(w)) ?? null;
/** Unix and PowerShell arguments: flags start with -. */
const unixPaths = (args: string[]) => args.filter((a) => !a.startsWith("-"));
/** cmd arguments: switches start with /, but a bare / is the root. */
const cmdPaths = (args: string[]) => args.filter((a) => a === "/" || !a.startsWith("/"));
const psRecurse = (args: string[]) => args.some((a) => /^-r[a-z]*$/i.test(a));

function scanSegment(words: string[]): string | null {
  const [prog, ...args] = words;
  const name = bare(prog).toLowerCase();
  let hit: string | null = null;
  if (name === "find") {
    // Paths come first; -H, -L and -P may precede them.
    const end = args.findIndex((a) => /^[-(!]/.test(a) && !/^-[hlp]$/i.test(a));
    hit = rootIn((end < 0 ? args : args.slice(0, end)).filter((a) => !/^-[hlp]$/i.test(a)));
  } else if (name === "fd" || name === "fdfind" || name === "rg" || name === "ag" || name === "du") {
    hit = rootIn(unixPaths(args));
  } else if (/^e?f?grep$/.test(name)) {
    const recursive = args.some((a) => /^-[^-]/.test(a) && /r/i.test(a)) || args.some((a) => /^--(dereference-)?recursive$/.test(a));
    if (recursive) hit = rootIn(unixPaths(args));
  } else if (name === "ls") {
    const recursive = args.some((a) => /^-[^-]*R/.test(a) || /^-(r|recurse)$/i.test(a));
    if (recursive) hit = rootIn(unixPaths(args));
  } else if (name === "gci" || name === "get-childitem") {
    if (psRecurse(args)) hit = rootIn(unixPaths(args));
  } else if (name === "dir") {
    const recursive = args.some((a) => a.toLowerCase() === "/s") || psRecurse(args);
    if (recursive) hit = rootIn(cmdPaths(args));
  } else if (name === "where") {
    if (args.some((a) => a.toLowerCase() === "/r")) hit = rootIn(cmdPaths(args));
  } else if (name === "tree") {
    hit = rootIn(cmdPaths(args));
  }
  return hit ? `${bare(prog)} ${hit}` : null;
}

/**
 * The part of the command that recursively searches or lists a filesystem
 * root (find /, grep -r x /c/, dir /s C:\), or null. Each chained part is checked.
 */
export function wholeDiskScan(command: string): string | null {
  // A backslash before ( or ) is shell escaping, not a word: keep it from reading as the root \.
  const c = command.replace(/\\(?=[()])/g, "");
  for (const text of new Set([c, dropEscapes(c)])) {
    for (const seg of segments(tokens(text))) {
      if (!seg.words.length) continue;
      const hit = scanSegment(seg.words);
      if (hit) return hit;
    }
  }
  return null;
}

const GUI_PROGRAMS = new Set(["explorer", "code", "cursor", "notepad", "notepad++", "open", "xdg-open"]);
const HEADLESS_PROGRAMS = new Set(["node", "npm", "pnpm", "npx", "python", "cargo", "git", "vite"]);
const START_VALUE_FLAG = /^-(filepath|argumentlist|args|verb|workingdirectory|windowstyle|credential|redirectstandard\w*)$/i;

function opensIn(words: string[]): string | null {
  const [prog, ...args] = words;
  const name = bare(prog).toLowerCase();
  const text = words.join(" ").slice(0, 120);
  if (name === "invoke-item" || name === "ii" || GUI_PROGRAMS.has(name)) return text;
  if (name === "cmd" && args.some((a) => /^\/[ck]$/i.test(a))) {
    const k = args.findIndex((a) => /^\/[ck]$/i.test(a));
    const inner = args.slice(k + 1);
    if (inner[0]?.toLowerCase() === "start") return text;
    return inner.length ? opensIn(inner) : null;
  }
  if (name !== "start-process" && name !== "saps" && name !== "start") return null;
  let file: string | undefined;
  for (let i = 0; i < args.length && file === undefined; i++) {
    const a = args[i];
    if (/^-filepath$/i.test(a)) file = args[i + 1];
    else if (START_VALUE_FLAG.test(a)) i++;
    else if (!/^-/.test(a) && !/^\/(b|min|max|wait|separate|shared|i)$/i.test(a)) file = a;
  }
  if (!file) return null;
  const base = file.replace(/^.*[\\/]/, "");
  if (GUI_PROGRAMS.has(bare(file).toLowerCase())) return text;
  const ext = /\.([^.]+)$/.exec(base)?.[1]?.toLowerCase();
  if (!ext) return null;
  const headless = args.some((a) => /^-nonewwindow$/i.test(a)) || args.some((a, i) => /^-windowstyle$/i.test(a) && /^hidden$/i.test(args[i + 1] ?? ""));
  if (ext === "exe" && headless) return null;
  return HEADLESS_PROGRAMS.has(bare(file).toLowerCase()) ? null : text;
}

/**
 * The part of the command that would open a GUI app or a file in its default
 * app on the user's desktop (a .ps1 via Start-Process, Invoke-Item, explorer,
 * an editor, open, xdg-open), or null. Each chained part is checked.
 */
export function opensDesktopApp(command: string): string | null {
  // `open(` is a function call in an inline script (python3 -c "json.load(open(f))"): no shell runs the program that way.
  const c = command.replace(/\\(?=[()])/g, "").replace(/\bopen(?=\()/g, "open_call");
  for (const text of new Set([c, dropEscapes(c)])) {
    for (const seg of segments(tokens(text))) {
      if (!seg.words.length) continue;
      const hit = opensIn(seg.words);
      if (hit) return hit;
    }
  }
  return null;
}

// Anything that hides or redirects work never runs on the allow list alone.
const RISKY = /\$\(|`|[<>]|(^|[^&])&($|[^&])|\(|\)/;

const words = (s: string) => s.trim().split(/\s+/).filter(Boolean);

/** True when every chained part of the command starts with an allowed entry, word by word. */
export function allowedBy(command: string, allow: readonly string[]): boolean {
  const c = lines(command).trim();
  if (!c || !allow.length) return false;
  // Other control characters may split or hide a command: such a line always asks.
  if (/[\x00-\x08\x0b-\x1f\x7f]/.test(c)) return false;
  const whole = c.replace(/\s+/g, " ");
  // An entry with operators allows only that exact command line.
  if (allow.some((a) => a.trim().replace(/\s+/g, " ") === whole)) return true;
  if (RISKY.test(c)) return false;
  const parts = c.split(/&&|\|\||[|;\n]/).map(words).filter((p) => p.length);
  if (!parts.length) return false;
  const entries = allow.map(words).filter((e) => e.length);
  return parts.every((p) => entries.some((e) => e.length <= p.length && e.every((w, i) => p[i] === w)));
}

/** Cleans a stored list: trimmed, no empties or repeats, at most 200 entries of 300 characters. */
export function cleanList(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  for (const x of v) {
    if (typeof x !== "string") continue;
    const s = x.trim().replace(/\s+/g, " ").slice(0, 300);
    if (s && !out.includes(s)) out.push(s);
    if (out.length >= 200) break;
  }
  return out;
}
