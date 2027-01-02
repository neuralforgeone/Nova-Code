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
/** The letters a flag stands for. GNU also takes --recursive and --force, and any short form of them. */
const letters = (w: string) => (FLAGS.test(w) ? [...w.slice(1)] : w.length > 2 ? ["--recursive", "--force"].filter((long) => long.startsWith(w)).map((long) => long[2]) : []);

/**
 * Do the entry's words appear in order in this part? Short flags may be split or
 * reordered (-rf, -fr, -r -f). A * in a word matches anything ("git push +*").
 */
function inSegment(entry: string[], seg: string[]): boolean {
  let i = 0;
  for (const e of entry) {
    if (FLAGS.test(e)) {
      // Every letter of the flag group in the flags after the last match.
      const have = new Set(seg.slice(i).flatMap(letters));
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

/** Search programs: flags with a value in the next word, and flags that replace the pattern word. */
const SEARCH: Record<"grep" | "rg" | "fd", { value: RegExp; noPattern: RegExp }> = {
  grep: {
    value: /^(-[^-]*[efABCmDd]|--(regexp|file|include|exclude|exclude-dir|after-context|before-context|context|max-count))$/,
    noPattern: /^(-[^-]*[ef].*|--(regexp|file)(=.*)?)$/,
  },
  rg: {
    value: /^(-[^-]*[efgtTABCmMjErd]|--(regexp|file|i?glob|type|type-not|after-context|before-context|context|max-count|max-columns|max-depth|threads|encoding|replace|sort|sortr|ignore-file))$/,
    noPattern: /^(-[^-]*[ef].*|--(regexp|file)(=.*)?|--files|--type-list)$/,
  },
  fd: { value: /^(-[^-]*[eEtdcSoj]|--(extension|exclude|type|max-depth|min-depth|exact-depth|color|size|owner|threads|changed-within|changed-before))$/, noPattern: /^$/ },
};

/** The places a search looks in: no flags, no flag values and no pattern. */
function searched(args: string[], { value, noPattern }: { value: RegExp; noPattern: RegExp }): string[] {
  const words = unixPaths(args.filter((_, i) => i === 0 || !value.test(args[i - 1])));
  return args.some((a) => noPattern.test(a)) ? words : words.slice(1);
}

function scanSegment(words: string[]): string | null {
  const [prog, ...args] = words;
  const name = bare(prog).toLowerCase();
  let hit: string | null = null;
  if (name === "find") {
    // Paths come first; -H, -L and -P may precede them.
    const end = args.findIndex((a) => /^[-(!]/.test(a) && !/^-[hlp]$/i.test(a));
    hit = rootIn((end < 0 ? args : args.slice(0, end)).filter((a) => !/^-[hlp]$/i.test(a)));
  } else if (name === "du") {
    hit = rootIn(unixPaths(args));
  } else if (name === "fd" || name === "fdfind") {
    hit = rootIn(searched(args, SEARCH.fd));
  } else if (name === "rg") {
    hit = rootIn(searched(args, SEARCH.rg));
  } else if (name === "ag") {
    hit = rootIn(searched(args, SEARCH.grep));
  } else if (/^e?f?grep$/.test(name)) {
    const recursive = args.some((a) => /^-[^-]/.test(a) && /r/i.test(a)) || args.some((a) => /^--(dereference-)?recursive$/.test(a));
    if (recursive) hit = rootIn(searched(args, SEARCH.grep));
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
  return firstHit(command, scanSegment, (t) => {
    // A backslash before ( or ) is shell escaping, not a word: keep it from reading as the root \.
    const c = t.replace(/\\(?=[()])/g, "");
    // A backslash escapes in bash and is a plain character in cmd and PowerShell: both are read.
    return [...new Set([c, dropEscapes(c)])].flatMap((x) => [scan(x), scan(x, false)]);
  });
}

const GUI_PROGRAMS = new Set(["explorer", "code", "cursor", "notepad", "notepad++", "open", "xdg-open"]);
const HEADLESS_PROGRAMS = new Set(["node", "npm", "pnpm", "npx", "python", "cargo", "git", "vite"]);
const START_VALUE_FLAG = /^-(filepath|argumentlist|args|verb|workingdirectory|windowstyle|credential|redirectstandard\w*)$/i;
const SHELLS = new Set(["sh", "bash", "zsh", "pwsh", "powershell"]);
/** Shell flags that take a command line as text. */
const RUN_FLAG = /^-([a-z]*c|command|commandwithargs)$/i;

/** The command line given to a shell (sh -c "…", cmd /c …), or "". */
function shellText([prog = "", ...args]: string[]): string {
  const name = bare(prog).toLowerCase();
  const flag = name === "cmd" ? /^\/[ck]$/i : SHELLS.has(name) ? RUN_FLAG : null;
  const k = flag ? args.findIndex((a) => flag.test(a)) : -1;
  return k < 0 ? "" : args.slice(k + 1).join(" ");
}

function opensIn(words: string[]): string | null {
  const [prog, ...args] = words;
  const name = bare(prog).toLowerCase();
  const text = words.join(" ").slice(0, 120);
  if (name === "invoke-item" || name === "ii" || GUI_PROGRAMS.has(name)) return text;
  if (name === "cmd" && /^start( |$)/i.test(shellText(words))) return text;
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
  return firstHit(command, opensIn, (t) => {
    // `open(` is a function call in an inline script (python3 -c "json.load(open(f))"): no shell runs the program that way.
    const c = t.replace(/\bopen(?=\()/g, "open_call");
    // Drops escapes before letters, digits and dashes, keeps them before operators.
    const unescaped = c.replace(/(?<=\S)[\\^`](?=[^\s()|;&<>])/g, "");
    return [...new Set([c, unescaped])].map((x) => scan(x));
  });
}

/** Index of the `)` that closes a `$(`, or the text's length. */
function closeParen(s: string, i: number): number {
  let depth = 1;
  for (let j = i; j < s.length; j++) {
    if (s[j] === "(") depth++;
    else if (s[j] === ")" && --depth === 0) return j;
  }
  return s.length;
}

/** Shells expand $( ) inside double quotes and unquoted heredocs too. */
function substitutions(s: string): string[] {
  const out: string[] = [];
  for (let k = s.indexOf("$("); k >= 0; k = s.indexOf("$(", k + 2)) out.push(s.slice(k + 2, closeParen(s, k + 2)));
  return out;
}

/** Splits into words and keeps quotes together; text given to a shell comes back as nested. */
function scan(cmd: string, escapes = true): { segs: Seg[]; nested: string[] } {
  const s = lines(cmd);
  const segs: Seg[] = [{ words: [], before: "" }];
  const nested: string[] = [];
  const heredocs: { delim: string; dash: boolean; quoted: boolean; seg: Seg }[] = [];
  let w = "";
  const flush = () => {
    if (w) segs[segs.length - 1].words.push(w);
    w = "";
  };
  const split = (before: string) => {
    flush();
    segs.push({ words: [], before });
  };
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    // Only matched outside quotes.
    const here = c === "@" ? /^@(['"])[ \t]*\n/.exec(s.slice(i)) : null;
    const doc = c === "<" ? /^<<(?!<)(-?)[ \t]*(['"]?)([^\s'"<>|;&()]+)\2/.exec(s.slice(i)) : null;
    if (here) {
      const start = i + here[0].length;
      const close = s.indexOf("\n" + here[1] + "@", start - 1);
      if (here[1] === '"') nested.push(...substitutions(s.slice(start, close < 0 ? s.length : close)));
      i = close < 0 ? s.length : close + 3;
    } else if (doc) {
      flush();
      heredocs.push({ delim: doc[3], dash: doc[1] === "-", quoted: doc[2] !== "", seg: segs[segs.length - 1] });
      i += doc[0].length;
    } else if (c === "'") {
      // Without its partner it is an apostrophe, as in cmd.
      const end = s.indexOf("'", i + 1);
      if (end > 0) w += s.slice(i + 1, end);
      i = end < 0 ? i + 1 : end + 1;
    } else if (c === '"') {
      i++;
      while (i < s.length && s[i] !== '"') {
        const tick = s[i] === "`" ? s.indexOf("`", i + 1) : -1;
        if (escapes && s[i] === "\\") {
          w += s.slice(i, i + 2);
          i += 2;
        } else if (s.startsWith("$(", i)) {
          const end = closeParen(s, i + 2);
          nested.push(s.slice(i + 2, end));
          i = end + 1;
        } else if (tick > 0) {
          nested.push(s.slice(i + 1, tick));
          i = tick + 1;
        } else w += s[i++];
      }
      i++;
    } else if (escapes && c === "\\") {
      // A backslash at a line end joins the lines.
      if (s[i + 1] === "\n") i += 2;
      else {
        w += s.slice(i, i + 2);
        i += 2;
      }
    } else if (c === "\n") {
      split(";");
      i++;
      for (const h of heredocs.splice(0)) {
        const body: string[] = [];
        while (i < s.length) {
          const eol = s.indexOf("\n", i);
          const line = s.slice(i, eol < 0 ? s.length : eol);
          i = eol < 0 ? s.length : eol + 1;
          if ((h.dash ? line.replace(/^\t+/, "") : line) === h.delim) break;
          body.push(line);
        }
        const next = segs[segs.indexOf(h.seg) + 1];
        const toShell = SHELLS.has(bare(h.seg.words[0] ?? "").toLowerCase()) || (next?.before === "|" && SHELLS.has(bare(next.words[0] ?? "").toLowerCase()));
        if (toShell) nested.push(body.join("\n"));
        else if (!h.quoted) nested.push(...substitutions(body.join("\n")));
      }
    } else if (s.startsWith("$(", i)) {
      const end = closeParen(s, i + 2);
      nested.push(s.slice(i + 2, end));
      i = end + 1;
    } else {
      const op = OPS.find((o) => s.startsWith(o, i));
      if (op) {
        split(OP_OF[op] ?? op);
        i += op.length;
      } else {
        if (/\s/.test(c)) flush();
        else w += c;
        i++;
      }
    }
  }
  flush();
  return { segs, nested };
}

/** What `check` finds first in the parts of a command and in the commands inside it, or null. */
function firstHit(command: string, check: (words: string[]) => string | null, read: (text: string) => ReturnType<typeof scan>[]): string | null {
  const texts = new Set([command]);
  // Characters of inner commands still to read: a tangled script must not take long.
  let left = 1_000_000;
  for (const t of texts) {
    for (const { segs, nested } of read(t)) {
      for (const { words } of segs) {
        const hit = words.length ? check(words) : null;
        if (hit) return hit;
      }
      for (const n of [...nested, ...segs.map((x) => shellText(x.words))]) if (!texts.has(n) && (left -= n.length) > 0) texts.add(n);
    }
  }
  return null;
}

// Anything that hides or redirects work never runs on the allow list alone.
const RISKY = /\$\(|`|[<>]|(^|[^&])&($|[^&])|\(|\)/;

const words = (s: string) => s.trim().split(/\s+/).filter(Boolean);

/** What makes find delete files or run programs: it has to be in the allowed entry itself. */
const ACTS = /^-(exec|execdir|ok|okdir|delete)$/;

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
  return parts.every((p) => entries.some((e) => e.length <= p.length && e.every((w, i) => p[i] === w) && !p.slice(e.length).some((w) => ACTS.test(w))));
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
