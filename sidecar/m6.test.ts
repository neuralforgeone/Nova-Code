// M6 power features, sidecar side: role limits enforced in the approval layer
// (both engines), hooks, the MCP client against the local fixture server,
// skills, Review comments and the scripted variants multi-run compares.

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { cleanFixtures, freshFixture } from "./fixture.ts";
import { hookMatches, runHooks } from "./hooks.ts";
import { McpClient, probe, scrub } from "./mcp.ts";
import { NativeEngine } from "./native.ts";
import { Policy } from "./policy.ts";
import type { AgentEvent, HookSpec, McpServerSpec, RoleSpec, SkillRef } from "./protocol.ts";
import { ScriptedModel } from "./scripted.ts";
import { SdkEngine, classOf, sdkPlan } from "./sdk.ts";
import { mcpStep } from "./sdkmap.ts";
import { execFileSync } from "node:child_process";
import { loadSkill, skillsPrompt } from "./skills.ts";

const FIXTURE_MCP = path.resolve(__dirname, "../test-fixtures/mcp-echo/server.mjs");

const PLAN: RoleSpec = { id: "plan", name: "Plan", prompt: "Plan only.", tools: { read: true, edit: false, shell: false, browser: true, mcp: "all" }, subagents: false, comments: false };
const REVIEW: RoleSpec = { id: "review", name: "Review", prompt: "Review the diff.", tools: { read: true, edit: false, shell: false, browser: false, mcp: [] }, subagents: false, comments: true };

let dirs: string[] = [];
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  dirs = [];
  cleanFixtures();
});

const tmp = (p: string) => {
  const d = mkdtempSync(path.join(tmpdir(), p));
  dirs.push(d);
  return d;
};

function engine(root: string, extra: Partial<ConstructorParameters<typeof NativeEngine>[1]> = {}, onEvent?: (e: AgentEvent, eng: NativeEngine) => void, model = "scripted-demo") {
  const events: AgentEvent[] = [];
  const eng: NativeEngine = new NativeEngine(new ScriptedModel({ pace: 0 }), { model, window: 200_000, effort: "high", approvals: "full auto", root, compactAt: 0.85, env: process.env, ...extra }, (e) => {
    events.push(e);
    if (e.t === "question") queueMicrotask(() => eng.answer(e.id, "5 per minute"));
    onEvent?.(e, eng);
  });
  return { eng, events };
}

const steps = (events: AgentEvent[]) => {
  const open = new Map<string, Extract<AgentEvent, { t: "step" }>>();
  const out: { kind: string; target: string; ok: boolean; meta: string; detail?: unknown }[] = [];
  for (const e of events) {
    if (e.t === "step") open.set(e.id, e);
    if (e.t === "step_end" && open.has(e.id)) out.push({ kind: open.get(e.id)!.kind, target: open.get(e.id)!.target, ok: e.ok, meta: e.meta, detail: e.detail });
  }
  return out;
};
const lastText = (events: AgentEvent[]) => {
  let id = "";
  let t = "";
  for (const e of events) if (e.t === "text") (e.id === id ? (t += e.delta) : ((id = e.id), (t = e.delta)));
  return t;
};

describe("role limits are enforced in the approval layer", () => {
  it("Plan cannot edit or run commands even in full auto, and says the plan instead", async () => {
    const root = freshFixture();
    const { eng, events } = engine(root, { role: PLAN });
    const names = eng.toolList().map((t) => t.name);
    expect(names).not.toContain("edit_file");
    expect(names).not.toContain("write_file");
    expect(names).not.toContain("run_command");
    expect(names).toContain("read_file");
    // The model asks anyway (the scripted one ignores the tool list): NovaCode refuses.
    await eng.send("Add rate limiting to login", []);
    const refused = steps(events).find((s) => s.kind === "write");
    expect(refused).toMatchObject({ ok: false, meta: "not allowed in Plan" });
    expect(existsSync(path.join(root, "src/limiter.rs"))).toBe(false);
    expect(lastText(events)).toContain("plan instead");
    // No approval mode change gets past it.
    eng.set({ approvals: "full auto" });
    const p = new Policy("full auto", { edits: true, commands: ["cargo test"] }, PLAN);
    p.remember("project", "edit");
    expect(p.limit("edit")).toMatch(/Plan role cannot edit/);
    expect(p.limit("command")).toMatch(/cannot run commands/);
    expect(p.limit("read")).toBeNull();
  });

  it("Review is read-only and comments on the diff", async () => {
    const root = freshFixture();
    const { eng, events } = engine(root, { role: REVIEW });
    expect(eng.toolList().map((t) => t.name)).toEqual(expect.arrayContaining(["read_file", "comment_on_diff"]));
    expect(eng.toolList().map((t) => t.name)).not.toContain("run_command");
    const diff = "diff --git a/src/limiter.rs b/src/limiter.rs\n--- /dev/null\n+++ b/src/limiter.rs\n@@ -0,0 +1,3 @@\n+pub fn for_login() -> Self {\n+    Limiter::new(5, Duration::from_secs(60))\n+}\n";
    await eng.send("Review the changes", [{ path: "changes.diff", text: diff }]);
    const comments = events.filter((e) => e.t === "comment") as Extract<AgentEvent, { t: "comment" }>[];
    expect(comments.length).toBeGreaterThan(0);
    expect(comments[0]).toMatchObject({ path: "src/limiter.rs", line: 2 });
    expect(comments[0].body).toMatch(/Name it/);
  });

  it("the SDK path refuses the same calls in its PreToolUse hook and drops the tools", async () => {
    const plan = sdkPlan({ role: PLAN, browser: true, mcp: [], skills: [] }, false);
    expect(plan.tools).not.toEqual(expect.arrayContaining(["Edit"]));
    for (const t of ["Edit", "Write", "Bash", "Agent"]) expect(plan.tools).not.toContain(t);
    expect(plan.tools).toContain("Read");
    expect(plan.prompt).toContain("## Role: Plan");
    const eng = new SdkEngine({ provider: { id: "a", kind: "anthropic" }, model: "m", window: 1000, effort: "high", approvals: "full auto", root: tmp("nova-sdk-"), compactAt: 0.85, role: PLAN }, () => {});
    const ask = (tool_name: string, tool_input: Record<string, unknown>) =>
      eng.preToolUse({ hook_event_name: "PreToolUse", tool_name, tool_input, tool_use_id: "t1", session_id: "s", transcript_path: "", cwd: "" } as never, "t1", { signal: new AbortController().signal });
    const edit = (await ask("Edit", { file_path: "a.txt", old_string: "a", new_string: "b" })) as { hookSpecificOutput?: { permissionDecision: string; permissionDecisionReason: string } };
    expect(edit.hookSpecificOutput).toMatchObject({ permissionDecision: "deny" });
    expect(edit.hookSpecificOutput!.permissionDecisionReason).toMatch(/cannot edit files/);
    const bash = (await ask("Bash", { command: "ls" })) as { hookSpecificOutput?: { permissionDecision: string } };
    expect(bash.hookSpecificOutput?.permissionDecision).toBe("deny");
    const read = (await ask("Read", { file_path: "a.txt" })) as { hookSpecificOutput?: unknown };
    expect(read.hookSpecificOutput).toBeUndefined();
    expect(classOf("mcp__echo__add")).toBe("mcp");
    expect(classOf("Agent")).toBe("subagent");
  });
});

describe("the SDK path (unit-tested; it cannot run without an API key)", () => {
  const BUILD: RoleSpec = { id: "build", name: "Build", prompt: "", tools: { read: true, edit: true, shell: true, browser: true, mcp: "all" }, subagents: true, comments: false };
  const echo: McpServerSpec = { id: "echo", name: "echo", type: "stdio", command: "node", args: ["x.mjs"], env: { A: "1" }, secrets: ["T"], secretValues: { T: "tok-sdk-sentinel" }, tools: { fail: { on: false, approval: "ask" }, add: { on: true, approval: "auto" } } };
  const sdk = (o: Partial<ConstructorParameters<typeof SdkEngine>[0]>, events: AgentEvent[] = []) =>
    new SdkEngine({ provider: { id: "a", kind: "anthropic" }, model: "m", window: 1000, effort: "high", approvals: "ask", root: tmp("nova-sdk-"), compactAt: 0.85, role: BUILD, ...o }, (e) => events.push(e));
  const pre = (eng: SdkEngine, tool_name: string, tool_input: Record<string, unknown> = {}) =>
    eng.preToolUse({ hook_event_name: "PreToolUse", tool_name, tool_input, tool_use_id: "t1", session_id: "s", transcript_path: "", cwd: "" } as never, "t1", { signal: new AbortController().signal }) as Promise<{ hookSpecificOutput?: { permissionDecision: string; permissionDecisionReason: string } }>;

  it("passes skills, servers and switched-off tools to the SDK", () => {
    const plan = sdkPlan({ role: REVIEW, skills: [{ name: "s", description: "d", dir: "/x", scope: "global" }], mcp: [echo], browser: true }, true);
    // Review may use no MCP server, so none is passed.
    expect(plan.servers).toEqual([]);
    expect(plan.novaAllowed).toEqual(expect.arrayContaining(["mcp__nova__memory_save", "mcp__nova__load_skill", "mcp__nova__comment_on_diff"]));
    expect(plan.browser).toBe(false);
    const b = sdkPlan({ role: BUILD, mcp: [echo], browser: true }, false);
    expect(b.servers.map((s) => s.id)).toEqual(["echo"]);
    expect(b.disallowed).toEqual(["mcp__echo__fail"]);
    expect(b.tools).toEqual(expect.arrayContaining(["Edit", "Bash", "Agent"]));
  });

  it("a before-tool hook blocks an SDK call with its reason", async () => {
    const eng = sdk({ approvals: "full auto", hooks: [{ id: "h", event: "before_tool", matcher: "run_command", command: `node -e "process.stderr.write('no shell today'); process.exit(2)"`, timeout: 20, source: "global" }] });
    const r = await pre(eng, "Bash", { command: "ls" });
    expect(r.hookSpecificOutput).toMatchObject({ permissionDecision: "deny" });
    expect(r.hookSpecificOutput!.permissionDecisionReason).toContain("no shell today");
  }, 30_000);

  it("MCP tools: switched off is refused, auto runs, ask shows an MCP approval card", async () => {
    const events: AgentEvent[] = [];
    const eng = sdk({ mcp: [echo] }, events);
    expect((await pre(eng, "mcp__echo__fail")).hookSpecificOutput).toMatchObject({ permissionDecision: "deny" });
    expect((await pre(eng, "mcp__echo__add", { a: 1, b: 2 })).hookSpecificOutput).toMatchObject({ permissionDecision: "allow" });
    const p = pre(eng, "mcp__echo__echo", { text: "hi" });
    await new Promise((r) => setTimeout(r, 20));
    const card = events.find((e) => e.t === "approval") as Extract<AgentEvent, { t: "approval" }>;
    expect(card).toMatchObject({ tool: "mcp" });
    expect(card.title).toContain("from the echo MCP server");
    eng.approve(card.id, "once");
    expect((await p).hookSpecificOutput).toMatchObject({ permissionDecision: "allow" });
  });

  it("draws skill, MCP and comment calls as the native loop does", () => {
    expect(mcpStep("mcp__nova__load_skill", { name: "release-notes", reason: "r" })).toEqual({ kind: "skill", status: "skill", target: "release-notes" });
    expect(mcpStep("mcp__echo__add", {})).toEqual({ kind: "mcp", status: "run", target: "echo · add" });
    expect(mcpStep("mcp__nova__comment_on_diff", {})).toBeNull();
    expect(mcpStep("Read", {})).toBeUndefined();
  });

  it("sdk.ts loads under Node's own type stripping", () => {
    const url = new URL("./sdk.ts", import.meta.url).href;
    const out = execFileSync(process.execPath, ["--disable-warning=ExperimentalWarning", "--input-type=module", "-e", `const m = await import(${JSON.stringify(url)}); console.log(typeof m.sdkPlan);`], { encoding: "utf8" });
    expect(out.trim()).toBe("function");
  });
});

describe("hooks", () => {
  it("match tool names", () => {
    expect(hookMatches("", "edit_file")).toBe(true);
    expect(hookMatches("*", "edit_file")).toBe(true);
    expect(hookMatches("edit_*|write_file", "write_file")).toBe(true);
    expect(hookMatches("run_command", "edit_file")).toBe(false);
    // One matcher works on both engines' tool names.
    expect(hookMatches("run_command", "Bash")).toBe(true);
    expect(hookMatches("Edit", "edit_file")).toBe(true);
    expect(hookMatches("edit_file|write_file", "Write")).toBe(true);
    expect(hookMatches("load_skill", "mcp__nova__load_skill")).toBe(true);
    expect(hookMatches("Bash", "read_file")).toBe(false);
  });

  it("a before-tool hook blocks with its reason; after-tool hooks show their output", async () => {
    const root = freshFixture();
    const hooks: HookSpec[] = [
      { id: "b", event: "before_tool", matcher: "run_command", command: `node -e "process.stderr.write('no test runs on Fridays'); process.exit(2)"`, timeout: 20, source: "global" },
      { id: "a", event: "after_tool", matcher: "write_file", command: `node -e "process.stdout.write('formatted')"`, timeout: 20, source: "global" },
    ];
    const { eng, events } = engine(root, { hooks }, undefined, "scripted-strict");
    await eng.send("Add rate limiting to login", []);
    const s = steps(events);
    const after = s.find((x) => x.kind === "hook" && x.target.startsWith("after tool · write_file"));
    expect(after).toMatchObject({ ok: true, meta: "formatted" });
    const block = s.find((x) => x.kind === "hook" && x.target.startsWith("before tool · run_command"));
    expect(block).toMatchObject({ ok: false, meta: "blocked" });
    // The command never ran.
    expect(s.some((x) => x.kind === "run")).toBe(false);
    const tool = eng.messages.find((m) => m.role === "tool" && m.name === "run_command");
    expect(tool?.content).toContain("no test runs on Fridays");
  }, 60_000);

  it("a prompt-submit hook can stop a message before the model sees it", async () => {
    const events: AgentEvent[] = [];
    const r = await runHooks([{ id: "p", event: "prompt_submit", matcher: "", command: `node -e "process.exit(2)"`, timeout: 10, source: "project" }], "prompt_submit", { prompt: "hi" }, { root: tmp("nova-hook-"), env: process.env, emit: (e) => events.push(e) });
    expect(r.blocked).toBeTruthy();
  });
});

const echoSpec = (over: Partial<McpServerSpec> = {}): McpServerSpec => ({ id: "echo", name: "echo", type: "stdio", command: "node", args: [FIXTURE_MCP], env: {}, secrets: [], tools: {}, ...over });

describe("MCP", () => {
  it("probes the stdio fixture and lists its tools", async () => {
    const r = await probe(echoSpec(), process.env, tmpdir());
    expect(r.ok).toBe(true);
    expect(r.tools.map((t) => t.name)).toEqual(["echo", "add", "token_check", "fail"]);
  });

  it("reports a server that does not start", async () => {
    const r = await probe(echoSpec({ command: "node", args: [path.join(tmpdir(), "no-such-server.mjs")] }), process.env, tmpdir());
    expect(r.ok).toBe(false);
    expect(r.error).toBeTruthy();
  });

  it("talks Streamable HTTP and passes secret headers without showing them", async () => {
    const port = await freePort();
    const srv = spawn(process.execPath, [FIXTURE_MCP, "--http", String(port)], { stdio: "ignore" });
    try {
      await waitPort(port);
      const spec: McpServerSpec = { id: "web", name: "web", type: "http", url: `http://127.0.0.1:${port}/mcp`, env: {}, secrets: ["X-Echo-Token"], secretValues: { "X-Echo-Token": "hdr-sentinel-1234" }, tools: {} };
      const c = new McpClient(spec);
      await c.connect(process.env, tmpdir());
      expect((await c.listTools()).length).toBe(4);
      const r = await c.callTool("token_check", {});
      expect(r.text).toBe("token set (17 characters)");
      expect((await c.callTool("add", { a: 2, b: 3 })).text).toBe("5");
      c.close();
    } finally {
      srv.kill();
    }
    expect(scrub("key hdr-sentinel-1234 leaked", { k: "hdr-sentinel-1234" })).toBe("key [secret] leaked");
  });

  it("the native loop uses enabled tools with per-tool approval; switched-off tools are refused", async () => {
    // The server runs in the session folder; nothing is written there.
    const root = tmpdir();
    const spec = echoSpec({ secrets: ["ECHO_TOKEN"], secretValues: { ECHO_TOKEN: "tok-sentinel-xyz" }, tools: { fail: { on: false, approval: "ask" }, token_check: { on: true, approval: "auto" } } });
    const { eng, events } = engine(root, { mcp: [spec], approvals: "ask" }, (e, en) => {
      if (e.t === "approval") queueMicrotask(() => en.approve(e.id, "once"));
    });
    await eng.send("use the echo tool to say hi there", []);
    try {
      const names = eng.toolList().map((t) => t.name);
      expect(names).toContain("mcp__echo__echo");
      expect(names).not.toContain("mcp__echo__fail");
      const s = steps(events);
      expect(s.find((x) => x.kind === "mcp" && x.target === "connect echo")).toMatchObject({ ok: true, meta: "4 tools" });
      expect(events.find((e) => e.t === "approval")).toMatchObject({ tool: "mcp" });
      expect(s.find((x) => x.target === "echo · echo")).toMatchObject({ ok: true, meta: "hi there" });
      // token_check is "auto": no card. The secret reached the server, never an event.
      const before = events.filter((e) => e.t === "approval").length;
      await eng.send("check the token", []);
      expect(events.filter((e) => e.t === "approval").length).toBe(before);
      expect(lastText(events)).toContain("token set (16 characters)");
      expect(JSON.stringify(events)).not.toContain("tok-sentinel-xyz");
    } finally {
      eng.close();
    }
  }, 30_000);
});

describe("skills", () => {
  it("the prompt lists them; load_skill reads one and the step says which and why", async () => {
    const root = tmp("nova-skill-");
    const dir = path.join(root, ".nova", "skills", "release-notes");
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "SKILL.md"), "---\nname: release-notes\ndescription: Write release notes from the git log.\n---\n\nGroup changes by area and lead with user-visible ones.\n");
    const skills: SkillRef[] = [{ name: "release-notes", description: "Write release notes from the git log.", dir, scope: "project" }];
    expect(skillsPrompt(skills)).toContain("- release-notes: Write release notes");
    expect((await loadSkill(skills, "nope")).ok).toBe(false);
    const { eng, events } = engine(root, { skills });
    await eng.send("Write the notes for this release with release-notes", []);
    const s = steps(events).find((x) => x.kind === "skill");
    expect(s).toMatchObject({ target: "release-notes", ok: true, meta: "the task asks for release-notes" });
    expect(lastText(events)).toContain("Group changes by area");
    expect(readFileSync(path.join(dir, "SKILL.md"), "utf8")).toContain("release-notes");
  });
});

describe("multi-run variants", () => {
  it("scripted-strict and scripted-lenient give the same task different diffs without asking", async () => {
    const a = freshFixture();
    const b = freshFixture();
    const r1 = engine(a, {}, undefined, "scripted-strict");
    const r2 = engine(b, {}, undefined, "scripted-lenient");
    await Promise.all([r1.eng.send("Add rate limiting to login", []), r2.eng.send("Add rate limiting to login", [])]);
    expect(r1.events.some((e) => e.t === "question")).toBe(false);
    expect(readFileSync(path.join(a, "src/limiter.rs"), "utf8")).toContain("Limiter::new(3,");
    expect(readFileSync(path.join(b, "src/limiter.rs"), "utf8")).toContain("Limiter::new(10,");
  }, 240_000);
});

async function freePort(): Promise<number> {
  return new Promise((res) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const p = (s.address() as { port: number }).port;
      s.close(() => res(p));
    });
  });
}
async function waitPort(port: number) {
  for (let i = 0; i < 50; i++) {
    const ok = await fetch(`http://127.0.0.1:${port}/`, { method: "POST", body: "{}" }).then(
      () => true,
      () => false,
    );
    if (ok) return;
    await new Promise((r) => setTimeout(r, 100));
  }
}
