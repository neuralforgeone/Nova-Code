// Project and global instructions in the system prompt, the same on both engines.
// The UI reads AGENTS.md and NOVA.md (only once the user trusted their exact text);
// nothing here reads from disk, so a file the agent edits never loads by itself.

import type { Instructions } from "./protocol.ts";

/** Each file and the global text are cut here, so one huge file cannot fill the context. */
export const MAX_INSTRUCTIONS = 40_000;

/** The rule for the user's desktop, in the prompt of every engine. */
export const DESKTOP_PROMPT = "Do not open apps or files on the user's desktop (default apps, editors, file explorer) unless the user asks.";

const cut = (s: string) => (s.length > MAX_INSTRUCTIONS ? s.slice(0, MAX_INSTRUCTIONS) + "\n…(cut: the file is longer)" : s);

/** The instructions sections for the system prompt ("" when there are none). */
export function instructionsPrompt(i: Instructions | undefined): string {
  if (!i) return "";
  const out: string[] = [];
  const g = i.global?.trim();
  if (g) out.push(["## Global instructions", "From the user's NovaCode settings; they apply in every project.", "", cut(g)].join("\n"));
  const files = (i.files ?? []).filter((f) => f.text.trim());
  if (files.length)
    out.push(
      [
        "## Project instructions",
        "From files in this project's repo root, which the user trusted. Follow them unless the user says otherwise in the chat.",
        ...files.map((f) => `\n### ${f.name}\n\n${cut(f.text.trim())}`),
      ].join("\n"),
    );
  return out.join("\n\n");
}
