// Skills (Settings › Skills): folders with a SKILL.md, from NovaCode's app
// data (global) or a project's .nova/skills. The agent sees each enabled
// skill's name and description in its prompt and loads one with load_skill
// when it needs it; the step row says which skill and why.

import { readFile } from "node:fs/promises";
import path from "node:path";
import type { SkillRef } from "./protocol.ts";

export const SKILL_TOOL = {
  name: "load_skill",
  description: "Load one of the skills listed in the system prompt: returns its full instructions. Say why you need it.",
  parameters: {
    type: "object",
    properties: {
      name: { type: "string", description: "The skill's name, exactly as listed." },
      reason: { type: "string", description: "One short sentence: why this skill helps with the task now." },
    },
    required: ["name", "reason"],
  },
} as const;

export function skillsPrompt(skills: readonly SkillRef[] | undefined): string {
  if (!skills?.length) return "";
  return [
    "## Skills",
    "These skills are available. When one fits the task, call load_skill with its name and a short reason before you start, then follow its instructions.",
    ...skills.map((s) => `- ${s.name}: ${s.description.replace(/\s+/g, " ").slice(0, 300)}`),
  ].join("\n");
}

const MAX = 200_000;

/** The skill's SKILL.md text (without its front matter), or an error the model can read. */
export async function loadSkill(skills: readonly SkillRef[] | undefined, name: string): Promise<{ ok: boolean; text: string; skill?: SkillRef }> {
  const s = (skills ?? []).find((x) => x.name === name) ?? (skills ?? []).find((x) => x.name.toLowerCase() === name.trim().toLowerCase());
  if (!s) return { ok: false, text: `There is no enabled skill named "${name}". Use one of: ${(skills ?? []).map((x) => x.name).join(", ") || "none"}.` };
  try {
    const raw = (await readFile(path.join(s.dir, "SKILL.md"), "utf8")).replace(/^﻿/, "").replace(/\r\n/g, "\n");
    const body = raw.replace(/^---\n[\s\S]*?\n---\n?/, "").trim();
    return { ok: true, skill: s, text: `# Skill: ${s.name}\n(folder: ${s.dir})\n\n${body.length > MAX ? body.slice(0, MAX) + "\n…(cut)" : body}` };
  } catch (e) {
    return { ok: false, text: `Could not read the skill "${s.name}": ${(e as Error).message}` };
  }
}
