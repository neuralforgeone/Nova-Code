// The flagship flow, headless: "add rate limiting to login" on a fresh copy of
// the nova-api fixture, through the real native loop and real tools. The
// scripted model stands in for the model; everything else is real, including
// the file edits and `cargo test`.

import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { NativeEngine } from "./native.ts";
import type { AgentEvent } from "./protocol.ts";
import { ScriptedModel } from "./scripted.ts";

const FIXTURE = path.resolve(__dirname, "../test-fixtures/nova-api");
let dirs: string[] = [];

export function freshFixture(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "nova-api-"));
  cpSync(FIXTURE, dir, { recursive: true, filter: (s) => !/[\\/]target([\\/]|$)/.test(s) });
  const git = (...a: string[]) => execFileSync("git", a, { cwd: dir, stdio: "ignore" });
  git("init", "-q");
  git("add", "-A");
  git("-c", "user.name=NovaCode test", "-c", "user.email=test@novacode.invalid", "commit", "-qm", "fixture");
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
});

function run(root: string, opts: { approvals?: "ask" | "auto edits" | "full auto"; answer?: string | null; deny?: "edit" | "command" } = {}) {
  const events: AgentEvent[] = [];
  const eng: NativeEngine = new NativeEngine(
    new ScriptedModel({ pace: 0 }),
    { model: "scripted-demo", window: 200_000, effort: "high", approvals: opts.approvals ?? "ask", root, compactAt: 0.85, env: process.env },
    (e) => {
      events.push(e);
      if (e.t === "approval") queueMicrotask(() => eng.approve(e.id, opts.deny === e.tool ? "deny" : "once"));
      if (e.t === "question") queueMicrotask(() => eng.answer(e.id, opts.answer === undefined ? "10 per minute" : opts.answer));
    },
  );
  return { eng, events, done: eng.send("Add rate limiting to login", []) };
}

describe("flagship: add rate limiting to login", () => {
  it(
    "reads, asks, edits, runs cargo test and passes, in ask mode",
    async () => {
      const root = freshFixture();
      const { events, done } = run(root);
      await done;

      const kinds = new Set(events.filter((e) => e.t === "status").map((e) => (e as { kind: string }).kind));
      for (const k of ["think", "reply", "read", "search", "ask", "write", "edit", "approve", "run"]) expect(kinds, k).toContain(k);

      // Every edit asked, and so did the command.
      const approvals = events.filter((e) => e.t === "approval");
      expect(approvals.map((a) => (a as { tool: string }).tool)).toEqual(["edit", "edit", "edit", "edit", "command"]);

      // The answer shaped the code.
      expect(readFileSync(path.join(root, "src/limiter.rs"), "utf8")).toContain("Limiter::new(10, Duration::from_secs(60))");
      expect(readFileSync(path.join(root, "src/login.rs"), "utf8")).toContain("app.limiter.check(ip)");

      // Diff cards carry real hunks with line numbers.
      const edits = events.filter((e) => e.t === "step_end" && e.detail?.kind === "diff");
      expect(edits).toHaveLength(4);
      const login = edits.map((e) => (e as { detail: { path: string; lines: unknown[]; added: number } }).detail).find((d) => d.path === "src/login.rs")!;
      expect(login.added).toBeGreaterThan(5);
      expect(login.lines[0]).toEqual(["@", null, null, expect.stringMatching(/^@@ -\d+,\d+ \+\d+,\d+ @@$/)]);

      // cargo test really ran, through the command tool, and passed.
      const runEnd = events.find((e) => e.t === "step_end" && e.detail?.kind === "run") as { ok: boolean; meta: string; detail: { output: string } };
      expect(runEnd.ok).toBe(true);
      expect(runEnd.meta).toMatch(/^\d+ passed$/);
      expect(runEnd.detail.output).toContain("attempt_after_the_limit_is_too_many ... ok");

      // A reviewable diff in git.
      const stat = execFileSync("git", ["status", "--porcelain"], { cwd: root, encoding: "utf8" });
      expect(stat).toMatch(/ M src\/login\.rs/);
      expect(stat).toMatch(/\?\? src\/limiter\.rs/);

      const final = events.filter((e) => e.t === "text").map((e) => (e as { delta: string }).delta).join("");
      expect(final).toContain("All ");
      expect(events.at(-1)).toEqual({ t: "done", reason: "end" });
    },
    180_000,
  );

  it(
    "auto edits asks only for the command; a denied command is reported",
    async () => {
      const root = freshFixture();
      const { events, done } = run(root, { approvals: "auto edits", deny: "command", answer: null });
      await done;
      expect(events.filter((e) => e.t === "approval").map((a) => (a as { tool: string }).tool)).toEqual(["command"]);
      // Declining the question falls back to the recommended 5.
      expect(readFileSync(path.join(root, "src/limiter.rs"), "utf8")).toContain("Limiter::new(5,");
      const runEnd = events.find((e) => e.t === "step_end" && (e as { meta: string }).meta === "denied by you");
      expect(runEnd).toBeTruthy();
      expect(events.filter((e) => e.t === "text").map((e) => (e as { delta: string }).delta).join("")).toContain("skipped the test run");
    },
    60_000,
  );

  it("interrupt while waiting for approval stops cleanly and keeps finished steps", async () => {
    const root = freshFixture();
    const events: AgentEvent[] = [];
    const eng: NativeEngine = new NativeEngine(
      new ScriptedModel({ pace: 0 }),
      { model: "scripted-demo", window: 200_000, effort: "high", approvals: "ask", root, compactAt: 0.85, env: process.env },
      (e) => {
        events.push(e);
        if (e.t === "question") queueMicrotask(() => eng.answer(e.id, "5 per minute"));
        if (e.t === "approval") setTimeout(() => eng.interrupt(), 5);
      },
    );
    await eng.send("Add rate limiting to login", []);
    expect(events.at(-1)).toEqual({ t: "done", reason: "interrupted" });
    expect(events.some((e) => e.t === "approval_end" && e.decision === "deny")).toBe(true);
    // The write never happened.
    expect(() => readFileSync(path.join(root, "src/limiter.rs"))).toThrow();
    // Every tool call in history has a result, so the next turn is valid.
    const calls = eng.messages.flatMap((m) => (m.role === "assistant" ? (m.toolCalls ?? []) : [])).map((c) => c.id);
    const results = eng.messages.filter((m) => m.role === "tool").map((m) => (m as { toolCallId: string }).toolCallId);
    expect(results).toEqual(calls);
  });
});
