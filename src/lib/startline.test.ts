import { afterEach, describe, expect, it } from "vitest";
import { BUILTIN_ROLES, type RoleCfg } from "./powercfg";
import { setLang } from "./i18n";
import { startLine, type StartLineInput } from "./startline";

afterEach(() => setLang("en"));

const role = (id: string): RoleCfg => BUILTIN_ROLES.find((r) => r.id === id)!;
const base: StartLineInput = { worktree: true, approvals: "ask", claude: true, outsideFolder: false, role: role("build") };

describe("startLine", () => {
  it("says where the agent works", () => {
    expect(startLine({ ...base, worktree: true })).toBe("Works in its own worktree · asks before every edit and command");
    expect(startLine({ ...base, worktree: false })).toBe("Works in the project folder · asks before every edit and command");
  });

  it.each([
    ["ask", "asks before every edit and command"],
    ["auto edits", "edits files without asking, asks before commands"],
    ["full auto", "edits and runs commands without asking"],
  ] as const)("describes the %s approvals", (approvals, text) => {
    expect(startLine({ ...base, approvals })).toBe(`Works in its own worktree · ${text}`);
  });

  it("adds outside-folder reach only for full auto with a Claude model", () => {
    const full = { ...base, approvals: "full auto" as const, outsideFolder: true };
    expect(startLine({ ...full, claude: true })).toBe("Works in its own worktree · edits and runs commands without asking and may touch files outside the project");
    expect(startLine({ ...full, claude: false })).toBe("Works in its own worktree · edits and runs commands without asking");
    expect(startLine({ ...full, outsideFolder: false })).toBe("Works in its own worktree · edits and runs commands without asking");
    expect(startLine({ ...base, approvals: "auto edits", outsideFolder: true })).toBe("Works in its own worktree · edits files without asking, asks before commands");
  });

  it("names a non-default role", () => {
    expect(startLine({ ...base, role: { ...role("build"), id: "docs", name: "Docs", builtin: false } })).toBe("Works in its own worktree · asks before every edit and command · role: Docs");
  });

  it("says a read-only role only reads", () => {
    expect(startLine({ ...base, role: role("plan") })).toBe("Works in its own worktree · only reads · role: Plan");
    expect(startLine({ ...base, role: role("review") })).toBe("Works in its own worktree · only reads · role: Review");
  });

  it("translates to Turkish", () => {
    setLang("tr");
    expect(startLine({ ...base, worktree: false, approvals: "auto edits", role: role("plan") })).toBe("Proje klasöründe çalışır · yalnızca okur · rol: Planla");
  });
});
