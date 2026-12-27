// What a conversation was told about its setup. The Claude engine records the system prompt with
// the first request and sends that record on every resume, whatever a later start passes, until it
// compacts; Muse takes no system prompt at all. So a role, skill, instruction or switch changed
// mid-chat goes to the model with the next message, and the checkpoint keeps what it was told.

import { createHash } from "node:crypto";
import { rolePrompt } from "./power.ts";
import type { RoleSpec, SkillRef } from "./protocol.ts";

/** The parts of the setup that can change in a running conversation; "" is off or none. */
export interface Setup {
  role?: RoleSpec;
  skills?: SkillRef[];
  instructions: string;
  browser: string;
  memory: string;
}

export interface Told {
  role: string;
  skills: string[];
  instructions: string;
  browser: boolean;
  memory: boolean;
}

const hash = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 16);

export const toldOf = (s: Setup): Told => ({
  role: hash(rolePrompt(s.role)),
  skills: (s.skills ?? []).map((x) => x.name).sort(),
  instructions: hash(s.instructions),
  browser: !!s.browser,
  // On or off only: the memory index changes with every save.
  memory: !!s.memory,
});

/** `told` from a saved checkpoint, or null when it has none (saved before NovaCode kept it). */
export function readTold(v: unknown): Told | null {
  const r = v && typeof v === "object" ? (v as Record<string, unknown>) : null;
  if (!r || typeof r.role !== "string" || typeof r.instructions !== "string" || !Array.isArray(r.skills)) return null;
  return { role: r.role, instructions: r.instructions, skills: r.skills.filter((x): x is string => typeof x === "string"), browser: r.browser === true, memory: r.memory === true };
}

/** Says which role applies now: earlier messages, and the recorded prompt, may name another one. */
export function roleNote(r: RoleSpec): string {
  const can = [r.tools.edit && "edit files", r.tools.shell && "run commands", r.subagents && "start subagents"].filter(Boolean);
  return [`This session's role is now ${r.name}. It replaces any earlier role: that role's instructions and limits no longer apply.`, rolePrompt(r), can.length ? `In this role you can ${can.join(", ")}.` : ""].filter(Boolean).join("\n");
}

/** What changed since `told`, for the front of the next message; "" when nothing did. */
export function setupNote(s: Setup, told: Told | null): string {
  const now = toldOf(s);
  const out: string[] = [];
  if (s.role && now.role !== told?.role) out.push(roleNote(s.role));
  if (told) {
    if (now.instructions !== told.instructions) out.push(s.instructions ? `The instructions changed. These replace the earlier ones:\n\n${s.instructions}` : "The global and project instructions given earlier no longer apply.");
    const added = (s.skills ?? []).filter((x) => !told.skills.includes(x.name));
    const gone = told.skills.filter((n) => !now.skills.includes(n));
    if (added.length) out.push(`More skills are available now (load_skill):\n${added.map((x) => `- ${x.name}: ${x.description}`).join("\n")}`);
    if (gone.length) out.push(`These skills are off now: ${gone.join(", ")}.`);
    if (now.browser !== told.browser) out.push(s.browser || "The browser tools are off now.");
    if (now.memory !== told.memory) out.push(s.memory || "Memory is off for this session now: do not use what you remembered from earlier sessions, and save nothing.");
  }
  return out.length ? `<novacode-setup>\nThe user changed this session's setup in NovaCode. Where it differs from what you were told before, this applies.\n\n${out.join("\n\n")}\n</novacode-setup>` : "";
}

/** Does moving from `a` to `b` take something away? */
export const narrows = (a: RoleSpec | undefined, b: RoleSpec): boolean =>
  (["read", "edit", "shell", "browser"] as const).some((k) => (a?.tools[k] ?? true) && !b.tools[k]) || ((a?.subagents ?? true) && !b.subagents);
