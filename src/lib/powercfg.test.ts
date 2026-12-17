import { describe, expect, it } from "vitest";
import { effectiveRole, roleProjectsWithout, sanitizePower } from "./powercfg";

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
