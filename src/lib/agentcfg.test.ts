import { describe, expect, it } from "vitest";
import { DEFAULT_COMMANDS, sanitizeAgent } from "./agentcfg";

describe("never-allowed commands", () => {
  it("adds the defaults a saved list lacks, once", () => {
    const old = sanitizeAgent({ commands: { allow: [], deny: ["rm -rf", "my-tool --wipe"] } }).commands;
    expect(old.deny).toEqual(["rm -rf", "my-tool --wipe", ...DEFAULT_COMMANDS.deny.filter((d) => d !== "rm -rf")]);
    expect(old.denyVersion).toBe(2);
  });

  it("keeps an emptied list empty, even from an older version", () => {
    expect(sanitizeAgent({ commands: { allow: [], deny: [] } }).commands.deny).toEqual([]);
    expect(sanitizeAgent({ commands: { allow: [], deny: [], denyVersion: 1 } }).commands.deny).toEqual([]);
  });

  it("keeps a default the user removed from a current list", () => {
    const deny = DEFAULT_COMMANDS.deny.filter((d) => d !== "irm | iex");
    const saved = sanitizeAgent({ commands: { allow: [], deny, denyVersion: 2 } });
    expect(saved.commands.deny).toEqual(deny);
    expect(sanitizeAgent(JSON.parse(JSON.stringify(saved))).commands.deny).toEqual(deny);
  });
});
