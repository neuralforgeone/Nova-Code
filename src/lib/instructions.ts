// /init: a starter AGENTS.md written from the repo itself (scripts, manifests, README,
// languages), with no model call, shown as a diff card to approve or discard. Loading
// AGENTS.md and NOVA.md lives in power.ts (trust) and sidecar/instructions.ts (prompt).

import { unified } from "../../sidecar/diff.ts";
import type { Chat } from "./chat";
import { t } from "./i18n";

/** What /init needs from the app; bound once in state.ts. */
export interface InitHost {
  chat(): Chat | null | undefined;
  /** The project's repo root. */
  project(): string | null;
  /** The folder the workspace shows (a session worktree, or the project). */
  folder(): string | null;
  listDir(rel: string): Promise<{ name: string; dir: boolean }[]>;
  /** A file's text in the open folder, or null when it is missing. */
  readFile(rel: string): Promise<string | null>;
  writeFile(rel: string, text: string): Promise<void>;
  toast(s: string): void;
  /** After a write: trusts the new AGENTS.md when it is the project's only instruction file and holds exactly this text. */
  trustWritten(project: string, text: string): Promise<void>;
}

let host: InitHost | null = null;
export function bindInit(h: InitHost) {
  host = h;
}

/** What /init read from the repo. */
export interface RepoScan {
  name: string;
  /** Top-level entries. */
  top: { name: string; dir: boolean }[];
  /** Direct children of the top-level folders it looked in, by folder. */
  sub: Record<string, string[]>;
  /** Text of the files it read, by path. */
  files: Record<string, string>;
}

const READ = ["package.json", "Cargo.toml", "src-tauri/Cargo.toml", "pyproject.toml", "requirements.txt", "go.mod", "Makefile", "README.md", "readme.md", "README", "pnpm-lock.yaml", "yarn.lock", "bun.lock", "bun.lockb", "package-lock.json"];
const SKIP_DIRS = new Set(["node_modules", "target", "dist", "build", "out", "coverage", "vendor", "venv", "__pycache__"]);
const LANGS: Record<string, string> = {
  ts: "TypeScript",
  tsx: "TypeScript",
  mts: "TypeScript",
  js: "JavaScript",
  jsx: "JavaScript",
  mjs: "JavaScript",
  rs: "Rust",
  py: "Python",
  go: "Go",
  java: "Java",
  kt: "Kotlin",
  swift: "Swift",
  rb: "Ruby",
  php: "PHP",
  cs: "C#",
  cpp: "C++",
  cc: "C++",
  c: "C",
  h: "C",
  dart: "Dart",
  ex: "Elixir",
  lua: "Lua",
  gd: "GDScript",
  vue: "Vue",
  svelte: "Svelte",
};

/** Languages by how many files use them, most first. */
export function languagesOf(s: RepoScan): string[] {
  const n = new Map<string, number>();
  const all = [...s.top.filter((e) => !e.dir).map((e) => e.name), ...Object.values(s.sub).flat()];
  for (const f of all) {
    const l = LANGS[(f.split(".").pop() ?? "").toLowerCase()];
    if (l && f.includes(".")) n.set(l, (n.get(l) ?? 0) + 1);
  }
  return [...n.entries()].sort((a, b) => b[1] - a[1]).map(([l]) => l);
}

/** The README's first heading and first plain paragraph. */
function readmeHead(text: string | undefined): { title: string; about: string } {
  if (!text) return { title: "", about: "" };
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const title = (lines.find((l) => /^#\s+\S/.test(l)) ?? "").replace(/^#\s+/, "").trim();
  const start = lines.findIndex((l) => /^#\s+\S/.test(l));
  const para: string[] = [];
  for (const l of lines.slice(start + 1)) {
    const s = l.trim();
    // Skip badges, images, html and quotes; stop at the next heading.
    if (/^#/.test(s)) break;
    if (!s) {
      if (para.length) break;
      continue;
    }
    if (/^(!\[|\[!\[|<|>|\||```)/.test(s)) continue;
    para.push(s);
  }
  return { title, about: para.join(" ").slice(0, 400) };
}

function json(text: string | undefined): Record<string, unknown> | null {
  try {
    const v = text ? JSON.parse(text) : null;
    return v && typeof v === "object" ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const tick = (s: string) => "`" + s + "`";

/** The commands /init can name: package scripts, cargo, go, python, make. */
export function commandsOf(s: RepoScan): { label: string; cmd: string }[] {
  const out: { label: string; cmd: string }[] = [];
  const f = s.files;
  const pkg = json(f["package.json"]);
  if (pkg) {
    const pm = f["pnpm-lock.yaml"] !== undefined ? "pnpm" : f["yarn.lock"] !== undefined ? "yarn" : f["bun.lock"] !== undefined || f["bun.lockb"] !== undefined ? "bun" : "npm";
    out.push({ label: "Install", cmd: `${pm} install` });
    const scripts = pkg.scripts && typeof pkg.scripts === "object" ? Object.keys(pkg.scripts as object) : [];
    const order = ["dev", "build", "test", "lint", "typecheck", "check", "format"];
    const sorted = [...scripts.filter((x) => order.includes(x)).sort((a, b) => order.indexOf(a) - order.indexOf(b)), ...scripts.filter((x) => !order.includes(x))].slice(0, 12);
    for (const name of sorted) out.push({ label: name, cmd: pm === "npm" ? (name === "test" ? "npm test" : `npm run ${name}`) : `${pm} ${name}` });
  }
  for (const [file, dir] of [
    ["Cargo.toml", ""],
    ["src-tauri/Cargo.toml", "src-tauri"],
  ] as const) {
    if (f[file] === undefined) continue;
    const at = dir ? ` (in ${dir}/)` : "";
    out.push({ label: `Rust build${at}`, cmd: "cargo build" }, { label: `Rust tests${at}`, cmd: "cargo test" }, { label: `Rust lint${at}`, cmd: "cargo clippy" });
  }
  if (f["go.mod"] !== undefined) out.push({ label: "Go build", cmd: "go build ./..." }, { label: "Go tests", cmd: "go test ./..." });
  const py = f["pyproject.toml"] ?? "";
  if (f["pyproject.toml"] !== undefined || f["requirements.txt"] !== undefined) {
    if (/\[tool\.poetry\]/.test(py)) out.push({ label: "Install", cmd: "poetry install" });
    else if (/\[tool\.uv\]|uv\.lock/.test(py)) out.push({ label: "Install", cmd: "uv sync" });
    else if (f["requirements.txt"] !== undefined) out.push({ label: "Install", cmd: "pip install -r requirements.txt" });
    if (/pytest/.test(py + (f["requirements.txt"] ?? "")) || s.top.some((e) => e.name === "tests" && e.dir)) out.push({ label: "Python tests", cmd: "pytest" });
    if (/ruff/.test(py)) out.push({ label: "Python lint", cmd: "ruff check ." });
  }
  const make = f["Makefile"];
  if (make)
    for (const m of [...make.matchAll(/^([A-Za-z][\w-]*):(?!=)/gm)].slice(0, 8))
      if (!out.some((o) => o.cmd === `make ${m[1]}`)) out.push({ label: `make ${m[1]}`, cmd: `make ${m[1]}` });
  return out;
}

/** The starter AGENTS.md for this repo. Plain notes the user is expected to edit. */
export function starterAgents(s: RepoScan): string {
  const readme = readmeHead(s.files["README.md"] ?? s.files["readme.md"] ?? s.files["README"]);
  const pkg = json(s.files["package.json"]);
  const crate = /^\s*name\s*=\s*"([^"]+)"/m.exec(s.files["Cargo.toml"] ?? "")?.[1];
  const name = readme.title || (typeof pkg?.name === "string" ? pkg.name : "") || crate || s.name;
  const about = readme.about || (typeof pkg?.description === "string" ? pkg.description : "");
  const langs = languagesOf(s);
  const cmds = commandsOf(s);
  const dirs = s.top.filter((e) => e.dir && !e.name.startsWith(".") && !SKIP_DIRS.has(e.name)).map((e) => e.name).slice(0, 12);
  const out: string[] = [`# ${name}`, "", "Notes for coding agents working in this repo. NovaCode drafted this file from the repo; edit it to match how the project works."];
  if (about) out.push("", about);
  if (langs.length) out.push("", `Languages: ${langs.join(", ")}.`);
  if (cmds.length) {
    out.push("", "## Commands", "");
    for (const c of cmds) out.push(`- ${c.label}: ${tick(c.cmd)}`);
  }
  if (dirs.length) {
    out.push("", "## Layout", "");
    for (const d of dirs) out.push(`- ${tick(d + "/")}`);
  }
  const test = cmds.find((c) => /test/i.test(c.label) || /\btest\b/.test(c.cmd));
  out.push(
    "",
    "## How to work here",
    "",
    "- Read the code around a change before editing it, and follow its style.",
    "- Keep changes small and focused on the task.",
    test ? `- Run ${tick(test.cmd)} after changing code, and fix what fails before you finish.` : "- Run the project's tests after changing code, and fix what fails before you finish.",
    "- Never commit secrets or keys.",
  );
  return out.join("\n") + "\n";
}

/** Reads what /init needs from the open folder. */
export async function scanRepo(h: Pick<InitHost, "listDir" | "readFile">, name: string): Promise<RepoScan> {
  const top = await h.listDir("").catch(() => [] as { name: string; dir: boolean }[]);
  const names = new Set(top.map((e) => e.name));
  const files: Record<string, string> = {};
  await Promise.all(
    READ.filter((p) => names.has(p.split("/")[0])).map(async (p) => {
      const text = await h.readFile(p).catch(() => null);
      if (text !== null) files[p] = text.length > 200_000 ? text.slice(0, 200_000) : text;
    }),
  );
  const sub: Record<string, string[]> = {};
  const look = top.filter((e) => e.dir && !e.name.startsWith(".") && !SKIP_DIRS.has(e.name)).slice(0, 20);
  await Promise.all(
    look.map(async (e) => {
      sub[e.name] = (await h.listDir(e.name).catch(() => [])).filter((x) => !x.dir).map((x) => x.name);
    }),
  );
  return { name, top, sub, files };
}

const nameOf = (p: string) => p.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || p;

/** /init: writes a starter AGENTS.md from the repo, shown as a diff card for approval. */
export async function initInstructions(): Promise<void> {
  const h = host;
  if (!h) return;
  const chat = h.chat();
  const folder = h.folder();
  if (!chat || !folder) return h.toast(t("Open a session first"));
  if ((await h.readFile("AGENTS.md").catch(() => null)) !== null) return h.toast(t("This project already has an AGENTS.md. Edit it in the editor."));
  const text = starterAgents(await scanRepo(h, nameOf(h.project() ?? folder)));
  const d = unified("", text);
  chat.propose({ path: "AGENTS.md", text, detail: { kind: "diff", path: "AGENTS.md", lines: d.lines, added: d.added, removed: d.removed, created: true } });
}

/** The /init card's buttons: Approve writes the file (never over one that appeared since), Discard drops it. */
export async function decideInit(chat: Chat, id: string, approve: boolean): Promise<void> {
  const it = chat.thread().items.find((i) => i.id === id);
  if (!it || it.k !== "propose" || it.state !== "open") return;
  if (!approve) return chat.settleProposal(id, "discarded");
  const h = host;
  if (!h) return;
  try {
    if ((await h.readFile(it.path).catch(() => null)) !== null) {
      // Stored in English, shown translated by the card.
      return chat.settleProposal(id, "open", `${it.path} exists now; NovaCode did not overwrite it.`);
    }
    await h.writeFile(it.path, it.text);
    chat.settleProposal(id, "written");
    const project = h.project();
    const folder = h.folder();
    if (project && folder && same(project, folder)) {
      await h.trustWritten(project, it.text).catch(() => {});
      h.toast(t("Wrote {path}. New sessions in this project load it.", { path: it.path }));
    } else h.toast(t("Wrote {path} in this session's worktree. It loads in new sessions once it is in the project folder.", { path: it.path }));
  } catch (e) {
    chat.settleProposal(id, "open", e instanceof Error ? e.message : String(e));
  }
}

const same = (a: string, b: string) => a.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase() === b.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
