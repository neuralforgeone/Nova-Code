// Skills (Settings › Skills): folders with a SKILL.md, global (app data) or per
// project (.nova/skills). The prompt lists each enabled skill's name and
// description; the agent loads one with load_skill when it needs it, and the
// other files in its folder (references, scripts, templates) with `file`.

import { open, readdir, readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import type { SkillRef } from "./protocol.ts";
import { leaves } from "./tools.ts";

export const SKILL_TOOL = {
  name: "load_skill",
  description:
    "Load one of the skills listed in the system prompt: returns its full instructions and the files in its folder. Pass `file` (a path from that list) to read one of those files. Say why you need it.",
  parameters: {
    type: "object",
    properties: {
      name: { type: "string", description: "The skill's name, exactly as listed." },
      reason: { type: "string", description: "One short sentence: why this skill helps with the task now." },
      file: { type: "string", description: "Optional. A file in the skill's folder, relative to it (for example references/api.md). Leave out to load SKILL.md." },
    },
    required: ["name", "reason"],
  },
} as const;

/** The skills section may take this share of the context window, and never more than SKILLS_MAX_TOKENS. */
export const SKILLS_SHARE = 0.05;
export const SKILLS_MAX_TOKENS = 4_000;

/**
 * The skills section of the system prompt. It is sent with every request, so it fits a
 * budget: a share of `window` (tokens; 0 or absent means unknown), capped. Skills are
 * listed with their descriptions while they fit, then by name only; whatever does not
 * fit is counted. load_skill accepts every enabled skill either way.
 */
export function skillsPrompt(skills: readonly SkillRef[] | undefined, window?: number): string {
  if (!skills?.length) return "";
  const budget = 4 * Math.min(SKILLS_MAX_TOKENS, window && window > 0 ? Math.floor(window * SKILLS_SHARE) : SKILLS_MAX_TOKENS);
  const out = [
    "## Skills",
    "These skills are available. When one fits the task, call load_skill with its name and a short reason before you start, then follow its instructions.",
  ];
  const intro = "More skills, by name only (load_skill gives the instructions): ";
  // rest[i]: what listing skills i.. by name takes. A description is added only while every
  // skill after it still fits by name, so names are dropped last.
  const rest = new Array<number>(skills.length + 1).fill(0);
  for (let k = skills.length - 1; k >= 0; k--) rest[k] = rest[k + 1] + skills[k].name.length + 2;
  const namesCost = (k: number) => (k < skills.length ? 1 + intro.length + rest[k] : 0);
  let used = out.join("\n").length;
  let i = 0;
  for (; i < skills.length; i++) {
    const line = `- ${skills[i].name}: ${skills[i].description.replace(/\s+/g, " ").slice(0, 300)}`;
    if (used + 1 + line.length + namesCost(i + 1) > budget) break;
    out.push(line);
    used += 1 + line.length;
  }
  const names: string[] = [];
  used += 1 + intro.length;
  for (; i < skills.length; i++) {
    const add = (names.length ? 2 : 0) + skills[i].name.length;
    if (used + add > budget) break;
    names.push(skills[i].name);
    used += add;
  }
  if (names.length) out.push(intro + names.join(", "));
  const left = skills.length - i;
  if (left)
    out.push(
      `${left} more ${left === 1 ? "skill is" : "skills are"} enabled but not listed, to save context. load_skill works for every skill named here; called with a name it does not know, it replies with the names of all of them.`,
    );
  return out.join("\n");
}

/** One load_skill result may take this share of the window, and never more than LOAD_MAX_TOKENS. */
export const LOAD_SHARE = 0.1;
export const LOAD_MAX_TOKENS = 10_000;

const MAX = 200_000;
const LIST_MAX = 100;

/** The text, cut to the load budget of the window (0 or absent: unknown) and saying so. */
function capped(text: string, window?: number): string {
  const budget = 4 * Math.min(LOAD_MAX_TOKENS, window && window > 0 ? Math.floor(window * LOAD_SHARE) : LOAD_MAX_TOKENS);
  return text.length > budget ? `${text.slice(0, budget)}\n…(cut: the first ${budget} of ${text.length} characters are shown)` : text;
}
const SKIP_DIRS = new Set([".git", "node_modules", "__pycache__", ".venv"]);

/** Files under `dir` as forward-slash paths, SKILL.md left out. Links are not listed or followed. */
export async function skillFiles(dir: string, cap = LIST_MAX): Promise<{ files: string[]; more: number }> {
  const files: string[] = [];
  let more = 0;
  const walk = async (rel: string, depth: number) => {
    let entries;
    try {
      entries = await readdir(path.join(dir, rel), { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const e of entries) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name) && depth < 8) await walk(r, depth + 1);
      } else if (e.isFile() && r !== "SKILL.md") {
        if (files.length < cap) files.push(r);
        else more++;
      }
    }
  };
  await walk("", 0);
  return { files, more };
}

const find = (skills: readonly SkillRef[] | undefined, name: string) =>
  (skills ?? []).find((x) => x.name === name) ?? (skills ?? []).find((x) => x.name.toLowerCase() === name.trim().toLowerCase());

/**
 * A message that starts with "/name" of an enabled skill, as the model gets it: an order to
 * load that skill first, then the rest of the message. Any other message is unchanged.
 */
export function skillCommand(text: string, skills: readonly SkillRef[] | undefined): string {
  const m = /^\/([\w.-]+)(?:\s+([\s\S]*))?$/.exec(text.trim());
  const s = m ? find(skills, m[1]) : undefined;
  if (!m || !s) return text;
  const rest = (m[2] ?? "").trim();
  const order = `The user picked the "${s.name}" skill. Call load_skill with the name "${s.name}" before anything else, then follow its instructions`;
  return rest ? `${order} for this request:\n\n${rest}` : `${order} from now on in this conversation.`;
}

/**
 * The skill's SKILL.md text (without its front matter) and the list of its other
 * files, or with `file` one of those files. Errors come back as text the model can read.
 */
export async function loadSkill(
  skills: readonly SkillRef[] | undefined,
  name: string,
  file?: string,
  window?: number,
): Promise<{ ok: boolean; text: string; skill?: SkillRef }> {
  const s = find(skills, name);
  if (!s) return { ok: false, text: `There is no enabled skill named "${name}". Use one of: ${(skills ?? []).map((x) => x.name).join(", ") || "none"}.` };
  if (file?.trim() && file.trim().replace(/\\/g, "/").replace(/^\.\//, "") !== "SKILL.md") return skillFile(s, file.trim(), window);
  try {
    const md = path.join(s.dir, "SKILL.md");
    // A project's skill lies in <project>/.nova/skills/<name>.
    if (s.scope === "project" && !inside(await realpath(path.resolve(s.dir, "../../..")), await realpath(md))) throw new Error("it links outside the project.");
    const raw = (await readFile(md, "utf8")).replace(/^﻿/, "").replace(/\r\n/g, "\n");
    const body = raw.replace(/^---\n[\s\S]*?\n---\n?/, "").trim();
    const { files, more } = await skillFiles(s.dir);
    const list = files.length
      ? `\n\n## Files in this skill\nRead one with load_skill, name "${s.name}" and file set to its path:\n${files.map((f) => `- ${f}`).join("\n")}${more ? `\n(and ${more} more)` : ""}`
      : "";
    return { ok: true, skill: s, text: `# Skill: ${s.name}\n(folder: ${s.dir})\n\n${capped(body, window)}${list}` };
  } catch (e) {
    return { ok: false, text: `Could not read the skill "${s.name}": ${(e as Error).message}` };
  }
}

const inside = (root: string, p: string) => {
  const r = path.relative(root, p);
  return r !== "" && !leaves(r);
};

/** One file from a skill's folder: text only, at most 200 KB, never outside the folder. */
async function skillFile(s: SkillRef, file: string, window?: number): Promise<{ ok: boolean; text: string; skill?: SkillRef }> {
  const no = (why: string) => ({ ok: false, skill: s, text: `Cannot read "${file}" from the skill "${s.name}": ${why}` });
  const rel = file.replace(/\\/g, "/");
  if (path.isAbsolute(file) || path.win32.isAbsolute(file) || path.posix.isAbsolute(rel) || /^[a-z]:/i.test(rel)) return no("use a path relative to the skill's folder.");
  if (rel.split("/").some((part) => part === "..")) return no("paths with .. are not allowed.");
  try {
    const root = await realpath(s.dir);
    const full = path.join(root, ...rel.split("/").filter((p) => p && p !== "."));
    if (!inside(root, full)) return no("it is not inside the skill's folder.");
    const real = await realpath(full).catch(() => null);
    if (!real) return no("there is no such file.");
    if (!inside(root, real)) return no("it links outside the skill's folder.");
    const st = await stat(real);
    if (st.isDirectory()) {
      const { files } = await skillFiles(real, 50);
      return no(`it is a folder. Files in it: ${files.map((f) => `${rel.replace(/\/$/, "")}/${f}`).join(", ") || "none"}.`);
    }
    if (!st.isFile()) return no("it is not a regular file.");
    if (st.size > MAX) return no(`it is ${Math.round(st.size / 1024)} KB; the limit is 200 KB.`);
    const fh = await open(real, "r");
    let buf: Buffer;
    try {
      buf = await fh.readFile();
    } finally {
      await fh.close();
    }
    if (buf.subarray(0, 8192).includes(0)) return no("it is a binary file.");
    const text = buf.toString("utf8").replace(/^﻿/, "").replace(/\r\n/g, "\n");
    return { ok: true, skill: s, text: `# ${s.name}/${rel}\n\n${capped(text, window)}` };
  } catch (e) {
    return no((e as Error).message);
  }
}
