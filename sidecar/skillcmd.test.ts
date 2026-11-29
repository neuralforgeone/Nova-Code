// "/name" of an enabled skill in the composer: the menu offers it, and the engine turns
// the message into an order to load that skill first.

import { describe, expect, it } from "vitest";
import { skillMatches } from "../src/lib/slash";
import { skillCommand } from "./skills.ts";

const skills = [
  { name: "caveman", description: "Terse replies", dir: "caveman", scope: "global" as const },
  { name: "prompt-engineer", description: "Writes prompts", dir: "prompt-engineer", scope: "global" as const },
  { name: "review", description: "A skill named like a command", dir: "review", scope: "global" as const },
];

describe("skills as slash commands", () => {
  it("turns /name into an order to load the skill, with or without a request", () => {
    expect(skillCommand("/caveman", skills)).toBe('The user picked the "caveman" skill. Call load_skill with the name "caveman" before anything else, then follow its instructions from now on in this conversation.');
    expect(skillCommand("/Prompt-Engineer  write a prompt for a Discord bot", skills)).toBe(
      'The user picked the "prompt-engineer" skill. Call load_skill with the name "prompt-engineer" before anything else, then follow its instructions for this request:\n\nwrite a prompt for a Discord bot',
    );
  });

  it("leaves other messages alone", () => {
    expect(skillCommand("/unknown do it", skills)).toBe("/unknown do it");
    expect(skillCommand("use /caveman later", skills)).toBe("use /caveman later");
    expect(skillCommand("/caveman", undefined)).toBe("/caveman");
  });

  it("lists enabled skills in the menu after the commands, never over a command", () => {
    expect(skillMatches("/cav", skills).map((s) => s.name)).toEqual(["/caveman"]);
    expect(skillMatches("/", skills).map((s) => s.name)).toEqual(["/caveman", "/prompt-engineer"]);
    expect(skillMatches("/", skills, ["caveman"]).map((s) => s.name)).toEqual(["/prompt-engineer"]);
  });
});
