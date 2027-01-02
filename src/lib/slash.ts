// Slash commands and @ mentions in the composer: what the menu offers for the
// text being typed, fuzzy file matching, and turning a message into text plus
// the files it mentions.

export interface SlashCommand {
  name: string;
  /** English UI text; it is also the i18n key, so show it as t(desc). */
  desc: string;
  /** Picking it from the menu fills "/name " and waits for the argument instead of running. */
  arg?: boolean;
  /** Takes text after its name. */
  text?: boolean;
}

export const SLASH: readonly SlashCommand[] = [
  { name: "/compact", desc: "summarize older turns to free context" },
  { name: "/clear", desc: "start a fresh conversation" },
  { name: "/fork", desc: "copy this session and continue separately" },
  { name: "/rewind", desc: "undo the last turn and its file changes" },
  { name: "/goal", desc: "set a finish line: /goal all tests pass", text: true },
  { name: "/model", desc: "pick a model" },
  { name: "/effort", desc: "set thinking effort: low, medium, high, xhigh, max", arg: true, text: true },
  { name: "/approvals", desc: "ask, auto edits or full auto" },
  { name: "/review", desc: "walk through the changes, step by step" },
  { name: "/init", desc: "write starter instructions for this project" },
  { name: "/remember", desc: "save a memory: /remember we deploy on Fridays", text: true },
  { name: "/export", desc: "save this session as Markdown" },
  { name: "/usage", desc: "show usage by model" },
  { name: "/status", desc: "show connections and engine status" },
  { name: "/rename", desc: "rename this session: /rename new name", text: true },
  { name: "/memory", desc: "see and edit saved memories" },
  { name: "/skills", desc: "manage skills" },
  { name: "/mcp", desc: "manage MCP servers" },
  { name: "/permissions", desc: "change what the agent may do without asking" },
  { name: "/browse", desc: "open a page in the Browser tab: /browse localhost:3000", arg: true, text: true },
  { name: "/bug", desc: "write a bug report to fill in; nothing is sent" },
  { name: "/stop", desc: "interrupt the current run" },
  { name: "/help", desc: "list commands and shortcuts" },
];

/** The slash command being typed: the whole message is "/word" so far. */
export function slashQuery(text: string): string | null {
  const m = /^\/(\S*)$/.exec(text);
  return m ? m[0] : null;
}

export function slashMatches(q: string): SlashCommand[] {
  const lower = q.toLowerCase();
  return SLASH.filter((c) => c.name.startsWith(lower));
}

/**
 * Enabled skills as "/name" entries for the menu, after the built-in commands. A skill
 * named like a command is left out: the command wins. Sending "/name" loads the skill.
 */
export function skillMatches(q: string, skills: readonly { name: string; description: string; dir: string }[], off: readonly string[] = []): { name: string; desc: string }[] {
  const lower = q.toLowerCase();
  const taken = new Set(SLASH.map((c) => c.name));
  const offSet = new Set(off);
  return skills
    .filter((s) => /^[\w.-]+$/.test(s.name) && !offSet.has(s.dir))
    .map((s) => ({ name: `/${s.name}`, desc: s.description }))
    .filter((s) => !taken.has(s.name.toLowerCase()) && s.name.toLowerCase().startsWith(lower));
}

/** A typed command with its argument: "/effort max" → { name: "/effort", arg: "max" }. */
export function parseSlash(text: string): { name: string; arg: string } | null {
  const m = /^(\/[a-z]+)(?:\s+([\s\S]*))?$/i.exec(text.trim());
  if (!m) return null;
  const name = m[1].toLowerCase();
  if (!SLASH.some((c) => c.name === name)) return null;
  return { name, arg: (m[2] ?? "").trim() };
}

/** May text follow this command? */
export const takesText = (name: string) => SLASH.some((c) => c.name === name && c.text);

/** The @ mention under the caret: its start offset and the query after "@". */
export function mentionAt(text: string, caret: number): { start: number; query: string } | null {
  const before = text.slice(0, caret);
  const m = /(^|\s)@([\w./\\-]*)$/.exec(before);
  if (!m) return null;
  return { start: caret - m[2].length - 1, query: m[2].replace(/\\/g, "/") };
}

/** Fuzzy score for a path, or -1. File names and whole words score higher. */
export function fuzzyScore(query: string, path: string): number {
  if (!query) return 1;
  const q = query.toLowerCase();
  const p = path.toLowerCase();
  const nameStart = p.lastIndexOf("/") + 1;
  let score = 0;
  let j = 0;
  let prev = -2;
  for (let i = 0; i < p.length && j < q.length; i++) {
    if (p[i] !== q[j]) continue;
    let s = 1;
    if (i === prev + 1) s += 3;
    if (i === 0 || "/._-".includes(p[i - 1])) s += 4;
    if (i >= nameStart) s += 2;
    score += s;
    prev = i;
    j++;
  }
  if (j < q.length) return -1;
  // Shorter paths win ties.
  const name = p.slice(nameStart);
  if (name.startsWith(q)) score += name === q || name[q.length] === "." ? 50 : 40;
  else if (name.includes(q)) score += 20;
  else if (p.includes(q)) score += 15;
  return score - path.length * 0.01;
}

export function fuzzyFiles(query: string, files: readonly string[], limit = 8): string[] {
  const scored: [number, string][] = [];
  for (const f of files) {
    const s = fuzzyScore(query, f);
    if (s >= 0) scored.push([s, f]);
  }
  scored.sort((a, b) => b[0] - a[0] || a[1].localeCompare(b[1]));
  return scored.slice(0, limit).map((x) => x[1]);
}

/** Paths a message mentions with @, that exist in the project. */
export function mentionedFiles(text: string, files: ReadonlySet<string>): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/(^|\s)@([\w./\\-]+)/g)) {
    const p = m[2].replace(/\\/g, "/").replace(/[.,;:!?]+$/, "");
    if (files.has(p) && !out.includes(p)) out.push(p);
  }
  return out;
}
