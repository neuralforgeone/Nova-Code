// Hooks written for Claude Code run unchanged: its stdin fields, tool names
// and input keys, CLAUDE_PROJECT_DIR, and the same payload from both engines.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { forPowerShell, hookPayload, runHooks } from "./hooks.ts";
import type { HookSpec } from "./protocol.ts";
import { pwshPath } from "./tools.ts";

let dirs: string[] = [];
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  dirs = [];
});
const tmp = (p: string) => {
  const d = mkdtempSync(path.join(tmpdir(), p));
  dirs.push(d);
  return d;
};

describe("hook payload", () => {
  const root = path.resolve(tmpdir(), "proj");

  it("carries Claude Code's fields next to NovaCode's", () => {
    const p = hookPayload("before_tool", { tool: "run_command", input: { command: "rm -rf build", timeout_s: 30 } }, root, "s1");
    expect(p).toMatchObject({
      event: "before_tool",
      root,
      tool: "run_command",
      input: { command: "rm -rf build", timeout_s: 30 },
      hook_event_name: "PreToolUse",
      session_id: "s1",
      cwd: root,
      tool_name: "Bash",
      tool_input: { command: "rm -rf build", timeout: 30_000 },
    });
    expect(hookPayload("prompt_submit", { prompt: "hi" }, root)).toMatchObject({ hook_event_name: "UserPromptSubmit", prompt: "hi" });
    expect(hookPayload("session_start", {}, root)).toMatchObject({ hook_event_name: "SessionStart", source: "startup" });
    expect(hookPayload("stop", { result: "end" }, root)).toMatchObject({ hook_event_name: "Stop", stop_hook_active: false });
    expect(hookPayload("after_tool", { tool: "read_file", input: { path: "a.ts" }, result: "1\tx" }, root)).toMatchObject({ hook_event_name: "PostToolUse", tool_response: "1\tx", result: "1\tx" });
  });

  it("is the same whichever engine sends it", () => {
    const native = hookPayload("before_tool", { tool: "edit_file", input: { path: "src/.env", old_string: "A=1", new_string: "A=2" } }, root, "s");
    const sdk = hookPayload("before_tool", { tool: "Edit", input: { file_path: path.join(root, "src", ".env"), old_string: "A=1", new_string: "A=2" } }, root, "s");
    expect(sdk).toEqual(native);
    expect(native).toMatchObject({ tool: "edit_file", input: { path: "src/.env" }, tool_name: "Edit", tool_input: { file_path: path.join(root, "src", ".env") } });
    const g1 = hookPayload("before_tool", { tool: "grep", input: { pattern: "x", path: "src", ignore_case: true } }, root);
    const g2 = hookPayload("before_tool", { tool: "Grep", input: { pattern: "x", path: path.join(root, "src"), "-i": true } }, root);
    expect(g2).toEqual(g1);
    expect(hookPayload("before_tool", { tool: "PowerShell", input: { command: "ls" } }, root)).toMatchObject({ tool: "run_command", tool_name: "PowerShell" });
    expect(hookPayload("before_tool", { tool: "mcp__echo__add", input: { a: 1 } }, root)).toMatchObject({ tool: "mcp__echo__add", tool_name: "mcp__echo__add", tool_input: { a: 1 } });
  });
});

describe("hook commands under PowerShell", () => {
  it("fills in $CLAUDE_PROJECT_DIR, calls a quoted program, and rewrites && for 5.1", () => {
    expect(forPowerShell('node "$CLAUDE_PROJECT_DIR/.claude/hooks/g.cjs"', "C:\\p", "pwsh.exe")).toBe('node "C:\\p/.claude/hooks/g.cjs"');
    expect(forPowerShell("node ${CLAUDE_PROJECT_DIR}/g.cjs", "C:\\p", "pwsh.exe")).toBe("node C:\\p/g.cjs");
    expect(forPowerShell('"C:\\Program Files\\nodejs\\node.exe" g.cjs', "C:\\p", "pwsh.exe")).toBe('& "C:\\Program Files\\nodejs\\node.exe" g.cjs');
    expect(forPowerShell("cd .claude && node g.cjs", "C:\\p", "C:\\Program Files\\PowerShell\\7\\pwsh.exe")).toBe("cd .claude && node g.cjs");
    expect(forPowerShell("cd .claude && node g.cjs", "C:\\p", "powershell.exe")).toBe("cd .claude; if ($?) { node g.cjs }");
    expect(forPowerShell("a && b || c", "C:\\p", "powershell.exe")).toBe("a; if ($?) { b; if (-not $?) { c } }");
    expect(forPowerShell('echo "a && b"', "C:\\p", "powershell.exe")).toBe('echo "a && b"');
  });

  it("finds pwsh.exe on PATH before the default install folder", () => {
    const bin = tmp("nova-pwsh-");
    writeFileSync(path.join(bin, "pwsh.exe"), "");
    expect(pwshPath({ PATH: `C:\\nowhere;${bin}`, ProgramFiles: "C:\\nowhere" })).toBe(path.join(bin, "pwsh.exe"));
    expect(pwshPath({ PATH: "C:\\nowhere", ProgramFiles: "C:\\nowhere" })).toBeNull();
  });
});

describe("Claude Code guard hooks", () => {
  const guard = (root: string) => {
    mkdirSync(path.join(root, ".claude", "hooks"), { recursive: true });
    writeFileSync(
      path.join(root, ".claude", "hooks", "guard.cjs"),
      `let s = ""; process.stdin.on("data", (d) => (s += d)).on("end", () => {
  const d = JSON.parse(s || "{}");
  if (!process.env.CLAUDE_PROJECT_DIR) { console.error("no CLAUDE_PROJECT_DIR"); process.exit(1); }
  if (d.hook_event_name === "PreToolUse" && d.tool_name === "Bash" && /rm\\s+-rf/.test(d.tool_input?.command ?? "")) { console.error("Blocked: rm -rf"); process.exit(2); }
  if (d.hook_event_name === "PreToolUse" && d.tool_name === "Edit" && /\\.env$/.test(d.tool_input?.file_path ?? "")) {
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: "no .env edits" } }));
  }
  process.exit(0);
});`,
    );
  };
  const spec = (command: string, matcher: string): HookSpec[] => [{ id: "g", event: "before_tool", matcher, command, timeout: 20, source: "project" }];

  it("block with exit 2 and with a JSON deny, on both engines' names", async () => {
    const root = tmp("nova-cchook-");
    guard(root);
    const ctx = { root, env: process.env, emit: () => {} };
    const cmd = 'node "$CLAUDE_PROJECT_DIR/.claude/hooks/guard.cjs"';
    expect((await runHooks(spec(cmd, "Bash"), "before_tool", { tool: "run_command", input: { command: "rm -rf build" } }, ctx)).blocked).toContain("Blocked: rm -rf");
    expect((await runHooks(spec(cmd, "Bash"), "before_tool", { tool: "Bash", input: { command: "rm -rf build" } }, ctx)).blocked).toContain("Blocked: rm -rf");
    expect((await runHooks(spec(cmd, "Bash"), "before_tool", { tool: "run_command", input: { command: "ls" } }, ctx)).blocked).toBeUndefined();
    expect((await runHooks(spec(cmd, "Edit|Write"), "before_tool", { tool: "edit_file", input: { path: ".env", old_string: "a", new_string: "b" } }, ctx)).blocked).toBe("no .env edits");
    expect((await runHooks(spec(cmd, "Edit|Write"), "before_tool", { tool: "Edit", input: { file_path: path.join(root, ".env"), old_string: "a", new_string: "b" } }, ctx)).blocked).toBe("no .env edits");
  }, 60_000);
});

describe("hooks that leave a process behind", () => {
  it("finish when the hook's shell exits, not when the background process lets go of the output", async () => {
    const root = tmp("nova-hookbg-");
    writeFileSync(path.join(root, "bg.cjs"), 'require("child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, 8000)"], { stdio: "inherit", detached: true, cwd: require("os").tmpdir() }).unref(); console.log("started");');
    const t0 = Date.now();
    const r = await runHooks([{ id: "bg", event: "session_start", matcher: "", command: "node bg.cjs", timeout: 30, source: "global" }], "session_start", {}, { root, env: process.env, emit: () => {} });
    const took = Date.now() - t0;
    expect(took, `took ${took} ms`).toBeLessThan(5000);
    expect(r.context).toBe("started");
  }, 20_000);
});

describe("Stop during hooks", () => {
  it("ends the running hook and skips the ones after it", async () => {
    const slow = 'node -e "setTimeout(function(){},20000)"';
    const list: HookSpec[] = [1, 2].map((n) => ({ id: `h${n}`, event: "prompt_submit", matcher: "", command: slow, timeout: 20, source: "global" }));
    const ac = new AbortController();
    const steps: string[] = [];
    const t0 = Date.now();
    setTimeout(() => ac.abort(), 800);
    await runHooks(list, "prompt_submit", { prompt: "hi" }, { root: process.cwd(), env: process.env, emit: (e) => void (e.t === "step" && steps.push(e.id)), signal: ac.signal });
    expect(Date.now() - t0).toBeLessThan(8000);
    expect(steps).toHaveLength(1);
  }, 30_000);
});
