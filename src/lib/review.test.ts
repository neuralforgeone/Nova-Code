import { describe, expect, it } from "vitest";
import { detectTestCommand, hasChanges, hasUncommitted, mergedSessions, overlaps, reviewable, sanitizeTestCommands, testOutcome } from "./review";
import type { SessionMeta } from "./sessions";

function meta(over: Partial<SessionMeta> & { id: string }): SessionMeta {
  return {
    project: "/repo",
    title: over.id,
    createdAt: 0,
    updatedAt: 0,
    envId: "wt",
    envType: "worktree",
    envName: "Worktree",
    folder: `/wt/${over.id}`,
    branch: `nova/${over.id}`,
    base: "main",
    worktree: true,
    setupDone: true,
    archived: false,
    noMemory: false,
    last: "done",
    note: "",
    changes: { added: 3, removed: 1 },
    ...over,
  } as SessionMeta;
}

describe("reviewable sessions", () => {
  const running = new Set<string>();

  it("lists sessions of the open project with a branch, a worktree and changes, newest first", () => {
    const list = [
      meta({ id: "old", updatedAt: 1 }),
      meta({ id: "new", updatedAt: 9 }),
      meta({ id: "other", project: "/elsewhere", updatedAt: 99 }),
      meta({ id: "archived", archived: true }),
      meta({ id: "busy", updatedAt: 50 }),
      meta({ id: "plain", worktree: false, branch: null }),
      meta({ id: "empty", changes: { added: 0, removed: 0 } }),
      meta({ id: "run", runOf: "old" }),
      meta({ id: "pick", multi: { text: "", slug: "", runs: [], startedAt: 0 } }),
      meta({ id: "nobase", base: null, baseRef: null }),
    ];
    expect(reviewable(list, "/repo", new Set(["busy"])).map((m) => m.id)).toEqual(["new", "old"]);
  });

  it("leaves merged sessions out of the open list and lists them apart", () => {
    const list = [meta({ id: "open", updatedAt: 1 }), meta({ id: "done", merged: true, updatedAt: 9 }), meta({ id: "gone", merged: true, worktree: false })];
    expect(reviewable(list, "/repo", running).map((m) => m.id)).toEqual(["open"]);
    expect(mergedSessions(list, "/repo", running).map((m) => m.id)).toEqual(["done"]);
  });

  it("counts a session whose only work is uncommitted", () => {
    const m = meta({ id: "u", changes: { added: 0, removed: 0, uncommitted: { added: 2, removed: 0 } } });
    expect(hasChanges(m)).toBe(true);
    expect(reviewable([m], "/repo", running).map((x) => x.id)).toEqual(["u"]);
  });

  it("reports uncommitted work for the commit-first guard", () => {
    expect(hasUncommitted(meta({ id: "a" }))).toBe(false);
    expect(hasUncommitted(meta({ id: "b", changes: { added: 1, removed: 0, uncommitted: { added: 0, removed: 1 } } }))).toBe(true);
    expect(hasUncommitted(meta({ id: "c", changes: { added: 1, removed: 0, uncommitted: { added: 0, removed: 0 } } }))).toBe(false);
  });
});

describe("overlaps", () => {
  it("marks rows that change the same file, with the other titles and the shared files", () => {
    const out = overlaps([
      { id: "a", title: "Login", files: ["src/auth.ts", "src/app.ts"] },
      { id: "b", title: "Signup", files: ["src/auth.ts", "src/form.ts"] },
      { id: "c", title: "Docs", files: ["README.md"] },
    ]);
    expect(out.get("a")).toEqual({ shared: ["src/auth.ts"], others: ["Signup"] });
    expect(out.get("b")).toEqual({ shared: ["src/auth.ts"], others: ["Login"] });
    expect(out.has("c")).toBe(false);
  });

  it("lists every other session that shares a file, once each", () => {
    const out = overlaps([
      { id: "a", title: "A", files: ["x", "y"] },
      { id: "b", title: "B", files: ["x"] },
      { id: "c", title: "C", files: ["y", "x"] },
    ]);
    expect(out.get("a")).toEqual({ shared: ["x", "y"], others: ["B", "C"] });
  });
});

describe("test command detection", () => {
  const pkg = JSON.stringify({ scripts: { test: "vitest run" } });

  it("uses the package manager of the lockfile", () => {
    expect(detectTestCommand(["package.json", "pnpm-lock.yaml"], pkg)).toBe("pnpm test");
    expect(detectTestCommand(["package.json", "yarn.lock"], pkg)).toBe("yarn test");
    expect(detectTestCommand(["package.json", "package-lock.json"], pkg)).toBe("npm test");
    expect(detectTestCommand(["package.json"], pkg)).toBe("npm test");
  });

  it("needs a test script in package.json", () => {
    expect(detectTestCommand(["package.json"], JSON.stringify({ scripts: { build: "x" } }))).toBe("");
    expect(detectTestCommand(["package.json"], "not json")).toBe("");
    expect(detectTestCommand(["package.json"], null)).toBe("");
  });

  it("falls back to cargo test for a Rust project", () => {
    expect(detectTestCommand(["Cargo.toml", "src"], null)).toBe("cargo test");
    expect(detectTestCommand(["README.md"], null)).toBe("");
  });

  it("keeps only string commands per project", () => {
    expect(sanitizeTestCommands({ "/repo": "pnpm test", "/x": 3, "/y": "  " })).toEqual({ "/repo": "pnpm test" });
    expect(sanitizeTestCommands("nope")).toEqual({});
  });
});

describe("how a test run ended", () => {
  it("is passed, failed, stopped by the user, or timed out", () => {
    expect(testOutcome({ ok: true, timedOut: false }, false)).toBe("passed");
    expect(testOutcome({ ok: false, timedOut: false }, false)).toBe("failed");
    expect(testOutcome({ ok: false, timedOut: false }, true)).toBe("stopped");
    expect(testOutcome({ ok: false, timedOut: true }, false)).toBe("timedOut");
  });
});
