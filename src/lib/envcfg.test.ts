import { describe, expect, it } from "vitest";
import { envFromDetect, sanitizeCopyFiles, sanitizeEnv, sanitizeEnvs } from "./envcfg";
import { copiedLine } from "./sessions";
import { setLang } from "./i18n";

describe("copy into new worktrees", () => {
  it("keeps strings that are relative patterns, trimmed and unique", () => {
    expect(sanitizeCopyFiles([" .env* ", ".env*", "", "  ", "config/*.local.json", "**/.env"])).toEqual([".env*", "config/*.local.json", "**/.env"]);
  });

  it("drops non-strings, absolute paths and anything with ..", () => {
    expect(sanitizeCopyFiles([1, null, { a: 1 }, "/etc/passwd", "\\share", "C:/x", "../secret", "a\\..\\b", "a/../b", ".env"])).toEqual([".env"]);
    expect(sanitizeCopyFiles("not a list")).toEqual([]);
  });

  it("holds at most 50 patterns", () => {
    const many = Array.from({ length: 80 }, (_, i) => `f${i}`);
    expect(sanitizeCopyFiles(many)).toHaveLength(50);
  });

  it("is kept by the environment sanitizer and defaults to none", () => {
    const e = sanitizeEnv({ id: "api", type: "worktree", copyFiles: [".env*", "../x"] });
    expect(e?.copyFiles).toEqual([".env*"]);
    expect(sanitizeEnv({ id: "api", type: "worktree" })?.copyFiles).toEqual([]);
    expect(sanitizeEnvs(undefined).every((x) => Array.isArray(x.copyFiles))).toBe(true);
  });

  it("is proposed by Detect from repo", () => {
    const draft = envFromDetect({ name: "Detected: Node", kind: "worktree", setup: "pnpm install", dev: "pnpm run dev", vars: ["API_KEY"], secrets: ["API_KEY"], target: "", copyFiles: [".env*"] });
    expect(draft.copyFiles).toEqual([".env*"]);
    expect(draft.type).toBe("worktree");
    expect(draft.vars).toEqual({});
    const none = envFromDetect({ name: "Detected", kind: "container", setup: "", dev: "", vars: [], secrets: [], target: ".devcontainer/devcontainer.json" });
    expect(none.copyFiles).toEqual([]);
    expect(none.type).toBe("container");
  });

  it("says what was copied, as a setup step line", () => {
    setLang("en");
    expect(copiedLine({ copied: [{ path: ".env", files: 1, dir: false }, { path: ".env.local", files: 1, dir: false }], failed: [] })).toBe("copied 2 files (.env, .env.local)");
    expect(copiedLine({ copied: [{ path: "node_modules", files: 1203, dir: true }], failed: [] })).toBe("copied node_modules (1,203 files)");
    expect(copiedLine({ copied: [{ path: ".env", files: 1, dir: false }], failed: [] })).toBe("copied 1 file (.env)");
    expect(copiedLine({ copied: [], failed: ["x: denied"] })).toBe("copy into worktree");
  });
});
