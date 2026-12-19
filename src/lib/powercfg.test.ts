import { describe, expect, it } from "vitest";
import { setLang } from "./i18n";
import { effectiveRole, roleLabel, roleProjectsWithout, sanitizePower } from "./powercfg";

describe("per-project role overrides", () => {
  it("keeps a project's 'the app's effort' and 'the app's approvals' choice across a restart", () => {
    const p = sanitizePower({
      roles: [{ id: "build", approvals: "auto edits" }],
      roleProjects: { "C:/a": { explore: { effort: null }, build: { approvals: null } } },
    });
    expect(p.roleProjects["C:/a"]).toEqual({ explore: { effort: null }, build: { approvals: null } });
    expect(effectiveRole(p, "explore", "C:/a").effort).toBeNull();
    expect(effectiveRole(p, "build", "C:/a").approvals).toBeNull();
  });
});

describe("role names", () => {
  it("shows built-in and app-made names in the UI language and a typed name as typed", () => {
    try {
      setLang("tr");
      expect(roleLabel({ name: "Build", builtin: true })).toBe("Geliştir");
      expect(roleLabel({ name: "New role", builtin: false })).toBe("Yeni rol");
      expect(roleLabel({ name: "Build copy", builtin: false })).toBe("Geliştir kopyası");
      expect(roleLabel({ name: "Docs bot", builtin: false })).toBe("Docs bot");
    } finally {
      setLang("en");
    }
    expect(roleLabel({ name: "New role", builtin: false })).toBe("New role");
    expect(roleLabel({ name: "Build copy", builtin: false })).toBe("Build copy");
  });
});

describe("deleting a role", () => {
  it("drops the role's overrides in every project and keeps the others", () => {
    const before = {
      "C:/a": { "my-role": { prompt: "Use tabs." }, build: { prompt: "Be brief." } },
      "C:/b": { "my-role": { effort: "low" as const } },
    };
    expect(roleProjectsWithout(before, "my-role")).toEqual({ "C:/a": { build: { prompt: "Be brief." } }, "C:/b": {} });
    expect(before["C:/a"]["my-role"]).toEqual({ prompt: "Use tabs." });
  });
});

describe("MCP start mode", () => {
  it("starts in every session unless it is switched off", () => {
    const p = sanitizePower({ mcp: [{ id: "echo", name: "Echo", command: "node" }, { id: "desk", name: "Desk", command: "node", everySession: false }] });
    expect(p.mcp.map((m) => m.everySession)).toEqual([true, false]);
  });
});
