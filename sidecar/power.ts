// What both engines add for roles and skills: the role's prompt, the skills
// index and the Review role's comment tool. Kept in one place so the SDK path
// and the native loop say the same thing.

import type { RoleSpec, StartOptions } from "./protocol.ts";
import { skillsPrompt } from "./skills.ts";

export const COMMENT_TOOL = {
  name: "comment_on_diff",
  description: "Leave a review comment on one line of the session's changes. path is relative to the project; line is the line number in the new file.",
  parameters: {
    type: "object",
    properties: {
      path: { type: "string" },
      line: { type: "number" },
      body: { type: "string", description: "The comment: what is wrong and what to do instead." },
    },
    required: ["path", "line", "body"],
  },
} as const;

export function rolePrompt(r: RoleSpec | undefined): string {
  if (!r) return "";
  const cannot = [!r.tools.edit && "edit files", !r.tools.shell && "run commands or start the dev server", !r.tools.browser && "use the browser", !r.subagents && "start subagents"].filter(Boolean);
  return [
    `## Role: ${r.name}`,
    r.prompt.trim(),
    cannot.length ? `In this role you cannot ${cannot.join(", ")}; NovaCode refuses those calls.` : "",
    r.comments ? "Review the session's changes (they are attached to the message) and leave one comment_on_diff per problem, on the line it concerns. End with a short verdict." : "",
  ]
    .filter(Boolean)
    .join("\n");
}

/** Role and skills sections for the system prompt ("" when neither is set). */
export function powerPrompt(o: Pick<StartOptions, "role" | "skills">): string {
  return [rolePrompt(o.role), skillsPrompt(o.skills)].filter(Boolean).join("\n\n");
}

/** A comment's line number from the model: a positive whole number or 1. */
export const lineOf = (v: unknown) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n > 0 ? n : 1;
};
