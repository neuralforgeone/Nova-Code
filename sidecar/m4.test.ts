// Review and ship, sidecar side: hunks and one-hunk patches (applied with real
// git), drafts from the scripted model, the walkthrough check, and the
// scripted fix that a failing check or review comment sends back.

import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { cleanCommit, draftPrompt, finishDraft, scriptedDraft, splitPr } from "./draftfmt.ts";
import { cleanFixtures, freshFixture } from "./fixture.ts";
import { checkSteps, countLines, hunkPatch, jsonArray, parseDiff, promptDiff } from "./hunks.ts";
import { NativeEngine } from "./native.ts";
import type { AgentEvent } from "./protocol.ts";
import { ScriptedModel } from "./scripted.ts";
import { Session } from "./session.ts";

let dirs: string[] = [];
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
  cleanFixtures();
});

function repo(files: Record<string, string>) {
  const dir = mkdtempSync(path.join(tmpdir(), "nova-hunks-"));
  dirs.push(dir);
  const git = (...a: string[]) => execFileSync("git", a, { cwd: dir, encoding: "utf8" });
  git("init", "-q");
  git("config", "core.autocrlf", "false");
  for (const [p, t] of Object.entries(files)) writeFileSync(path.join(dir, p), t);
  git("add", "-A");
  git("-c", "user.name=t", "-c", "user.email=t@t.invalid", "commit", "-qm", "init");
  return { dir, git };
}

const forty = (change: number[] = [], eol = "\n") => Array.from({ length: 40 }, (_, i) => (change.includes(i + 1) ? `CHANGED ${i + 1}` : `line ${i + 1}`)).join(eol) + eol;

describe("hunks", () => {
  it("parse a diff and stage only the middle hunk with git apply", () => {
    const { dir, git } = repo({ "a.txt": forty() });
    writeFileSync(path.join(dir, "a.txt"), forty([3, 20, 37]));
    const files = parseDiff(git("diff", "-U3", "--", "a.txt"));
    expect(files).toHaveLength(1);
    expect(files[0].hunks).toHaveLength(3);
    expect(countLines(files)).toEqual({ added: 3, removed: 3 });
    execFileSync("git", ["apply", "--cached", "-"], { cwd: dir, input: hunkPatch(files[0], [1]) });
    const staged = git("diff", "--cached");
    expect(staged).toContain("+CHANGED 20");
    expect(staged).not.toContain("CHANGED 3\n");
  });

  it("keep CRLF and the no-newline marker so the patch applies", () => {
    const { dir, git } = repo({ "w.txt": forty([], "\r\n"), "n.txt": "first\nlast" });
    writeFileSync(path.join(dir, "w.txt"), forty([10], "\r\n"));
    writeFileSync(path.join(dir, "n.txt"), "first\nLAST");
    for (const f of ["w.txt", "n.txt"]) {
      const d = parseDiff(git("diff", "--", f))[0];
      execFileSync("git", ["apply", "--cached", "-"], { cwd: dir, input: hunkPatch(d, [0]) });
      expect(git("diff", "--", f)).toBe("");
    }
    expect(parseDiff(git("diff", "--cached", "--", "w.txt"))[0].crlf).toBe(true);
  });

  it("mark new and deleted files and label hunks for prompts", () => {
    const { dir, git } = repo({ "old.txt": "x\n" });
    writeFileSync(path.join(dir, "new.txt"), "a\nb\n");
    rmSync(path.join(dir, "old.txt"));
    git("add", "-A");
    const files = parseDiff(git("diff", "--cached"));
    expect(files.find((f) => f.path === "new.txt")?.isNew).toBe(true);
    expect(files.find((f) => f.path === "old.txt")?.isDeleted).toBe(true);
    expect(promptDiff(files)).toContain("### new.txt lines 1-2 (new file)");
  });

  it("walkthrough steps must point at real hunks; others are dropped or clamped", () => {
    const { dir, git } = repo({ "a.txt": forty() });
    writeFileSync(path.join(dir, "a.txt"), forty([20, 21]));
    const files = parseDiff(git("diff"));
    const steps = checkSteps(
      [
        { file: "a.txt", start: 15, end: 30, reason: "the change" },
        { file: "a.txt", start: 1, end: 2, reason: "outside every hunk" },
        { file: "missing.rs", start: 1, end: 5, reason: "not in the diff" },
        { file: "a.txt", start: 20, end: 20, reason: "" },
        "junk",
      ],
      files,
    );
    expect(steps).toEqual([{ file: "a.txt", start: 17, end: 24, reason: "the change" }]);
    expect(jsonArray('Here you go:\n```json\n[{"a":1}]\n```')).toEqual([{ a: 1 }]);
    expect(jsonArray("no json")).toBeNull();
  });
});

describe("drafts", () => {
  it("clean model answers", () => {
    expect(cleanCommit('```\n"Add rate limiting to login."\n```')).toBe("Add rate limiting to login");
    expect(cleanCommit("Subject: " + "word ".repeat(30)).length).toBeLessThanOrEqual(72);
    expect(splitPr("# Add limits\n\n## What changed\n- x")).toEqual({ title: "Add limits", body: "## What changed\n- x" });
  });

  it("prompts carry the diff, commits and the conversation", () => {
    const p = draftPrompt("pr", { diff: "diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n+b\n", commits: ["Add b"], thread: "user: please", base: "main" });
    expect(p.user).toContain("Add b");
    expect(p.user).toContain("user: please");
    expect(p.user).toContain("### x lines 1-1");
    expect(draftPrompt("walkthrough", { diff: "" }).user).toContain("JSON array");
  });

  it("the scripted model writes all three from the flagship diff", async () => {
    const root = freshFixture();
    const events: AgentEvent[] = [];
    const eng: NativeEngine = new NativeEngine(new ScriptedModel({ pace: 0 }), { model: "scripted-demo", window: 200_000, effort: "high", approvals: "full auto", root, compactAt: 0.85, env: process.env }, (e) => {
      events.push(e);
      if (e.t === "question") queueMicrotask(() => eng.answer(e.id, "10 per minute"));
    });
    await eng.send("Add rate limiting to login", []);
    execFileSync("git", ["add", "-A"], { cwd: root });
    const diff = execFileSync("git", ["diff", "--cached", "-U3"], { cwd: root, encoding: "utf8" });
    const input = { diff, thread: "user: Add rate limiting to login\nNovaCode: cargo test: 9 passed", commits: ["Add per-IP rate limiting to login"] };
    expect(finishDraft("commit", scriptedDraft("commit", input), input)).toBe("Add per-IP rate limiting to login");
    const pr = scriptedDraft("pr", input);
    expect(pr.split("\n")[0]).toBe("Add per-IP rate limiting to login");
    expect(pr).toContain("## Testing");
    expect(pr).toContain("9 passed");
    const steps = JSON.parse(finishDraft("walkthrough", scriptedDraft("walkthrough", input), input));
    expect(steps.length).toBeGreaterThanOrEqual(3);
    expect(steps[0].file).toBe("src/limiter.rs");
    expect(steps[steps.length - 1].file).toMatch(/^tests\//);
    for (const s of steps) expect(s.reason.length).toBeGreaterThan(10);
  }, 120_000);

  it("the draft command answers on its own id, outside any thread", async () => {
    const out: AgentEvent[] = [];
    const s = new Session("draft-1", (_sid, e) => out.push(e));
    await s.handle({ c: "draft", id: "d1", provider: { id: "scripted", kind: "scripted" }, model: "scripted-demo", kind: "commit", input: { diff: "diff --git a/n.txt b/n.txt\nnew file mode 100644\n--- /dev/null\n+++ b/n.txt\n@@ -0,0 +1 @@\n+x\n" } });
    expect(out).toEqual([{ t: "draft", id: "d1", text: "Add n.txt" }]);
    await s.handle({ c: "draft", id: "d2", provider: { id: "m", kind: "muse" }, model: "x", kind: "commit", input: { diff: "" } });
    expect((out[1] as { error?: string }).error).toMatch(/cannot write drafts/);
  });
});

describe("send back to the agent", () => {
  it("a failing lint check about the 60 s window gets fixed by the scripted model", async () => {
    const root = freshFixture();
    const events: AgentEvent[] = [];
    const eng: NativeEngine = new NativeEngine(new ScriptedModel({ pace: 0 }), { model: "scripted-demo", window: 200_000, effort: "high", approvals: "full auto", root, compactAt: 0.85, env: process.env }, (e) => {
      events.push(e);
      if (e.t === "question") queueMicrotask(() => eng.answer(e.id, "10 per minute"));
    });
    await eng.send("Add rate limiting to login", []);
    expect(readFileSync(path.join(root, "src/limiter.rs"), "utf8")).toContain("Duration::from_secs(60))");
    await eng.send("The lint check failed on the pull request. Log tail:\nerror: magic number in a duration; use a named const\n --> src/limiter.rs:37:26", []);
    const t = readFileSync(path.join(root, "src/limiter.rs"), "utf8");
    expect(t).toContain("const LOGIN_WINDOW: Duration = Duration::from_secs(60);");
    expect(t).toMatch(/Limiter::new\(\d+, LOGIN_WINDOW\)/);
    expect(t.split("#[cfg(test)]")[0]).not.toMatch(/Limiter::new\(\d+, Duration::from_secs/);
    const last = events.filter((e) => e.t === "text").pop() as { delta: string } | undefined;
    // The edits must apply; the cargo test step may be slow while other test files build in parallel.
    const editIds = new Set(events.filter((e) => e.t === "step" && (e as { kind: string }).kind === "edit").map((e) => (e as { id: string }).id));
    expect(editIds.size).toBeGreaterThanOrEqual(2);
    expect(events.some((e) => e.t === "step_end" && editIds.has((e as { id: string }).id) && (e as { ok: boolean }).ok === false)).toBe(false);
    expect(last).toBeTruthy();
  }, 180_000);
});

describe("scripted commit subjects", () => {
  it("a docs-only change is named after the file", () => {
    const diff = "diff --git a/README.md b/README.md\n--- a/README.md\n+++ b/README.md\n@@ -1 +1,2 @@\n # nova-api\n+Sign-in is rate limited: 10 attempts per minute.\n";
    expect(scriptedDraft("commit", { diff })).toBe("Update README.md");
  });
});
