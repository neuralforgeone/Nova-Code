// Skill folders beyond SKILL.md (load_skill's `file`) and hook output that
// reaches the model (session_start and prompt_submit), in both engines.

import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CONTEXT_CAP, hookContext, runHooks, withHookContext } from "./hooks.ts";
import { NativeEngine, type ChatModel } from "./native.ts";
import type { AgentEvent, HookSpec, SkillRef } from "./protocol.ts";
import { ScriptedModel } from "./scripted.ts";
import { SdkEngine } from "./sdk.ts";
import { mcpStep } from "./sdkmap.ts";
import { SKILL_TOOL, loadSkill } from "./skills.ts";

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

function skillDir() {
  const root = tmp("nova-skillfiles-");
  const dir = path.join(root, "pdf");
  mkdirSync(path.join(dir, "references"), { recursive: true });
  mkdirSync(path.join(dir, "scripts"), { recursive: true });
  writeFileSync(path.join(dir, "SKILL.md"), "---\nname: pdf\ndescription: d\n---\n\nSee references/forms.md for forms.\n");
  writeFileSync(path.join(dir, "references", "forms.md"), "# Forms\r\nFill fields with fill.py.\r\n");
  writeFileSync(path.join(dir, "scripts", "fill.py"), "print('fill')\n");
  writeFileSync(path.join(dir, "logo.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0x0d]));
  writeFileSync(path.join(dir, "big.txt"), "x".repeat(200_001));
  writeFileSync(path.join(root, "secret.txt"), "outside the skill");
  const skills: SkillRef[] = [{ name: "pdf", description: "d", dir, scope: "global" }];
  return { root, dir, skills };
}

describe("load_skill files", () => {
  it("SKILL.md comes with the list of the folder's other files", async () => {
    const { skills } = skillDir();
    const r = await loadSkill(skills, "pdf");
    expect(r.ok).toBe(true);
    expect(r.text).toContain("See references/forms.md");
    expect(r.text).toContain("## Files in this skill");
    expect(r.text).toContain("- references/forms.md\n- scripts/fill.py");
    expect(r.text).not.toMatch(/^- SKILL\.md$/m);
  });

  it("caps the list", async () => {
    const { dir, skills } = skillDir();
    mkdirSync(path.join(dir, "many"));
    for (let i = 0; i < 120; i++) writeFileSync(path.join(dir, "many", `f${String(i).padStart(3, "0")}.md`), "x");
    const r = await loadSkill(skills, "pdf");
    expect(r.text.match(/^- /gm)?.length).toBe(100);
    expect(r.text).toMatch(/\(and \d+ more\)/);
  });

  it("reads a file by its path in the folder, with either slash", async () => {
    const { skills } = skillDir();
    const r = await loadSkill(skills, "pdf", "references/forms.md");
    expect(r).toMatchObject({ ok: true });
    expect(r.text).toBe("# pdf/references/forms.md\n\n# Forms\nFill fields with fill.py.\n");
    expect((await loadSkill(skills, "pdf", "scripts\\fill.py")).text).toContain("print('fill')");
    expect((await loadSkill(skills, "pdf", "SKILL.md")).text).toContain("## Files in this skill");
  });

  it("refuses paths that leave the folder, binaries, big files and folders", async () => {
    const { root, skills } = skillDir();
    const no = async (file: string, why: RegExp) => {
      const r = await loadSkill(skills, "pdf", file);
      expect(r.ok, file).toBe(false);
      expect(r.text, file).toMatch(why);
    };
    await no("../secret.txt", /\.\. are not allowed/);
    await no("references/../../secret.txt", /\.\. are not allowed/);
    await no(path.join(root, "secret.txt"), /relative/);
    await no("/etc/passwd", /relative/);
    await no("C:/Windows/win.ini", /relative/);
    await no("logo.png", /binary/);
    await no("big.txt", /limit is 200 KB/);
    await no("nope.md", /no such file/);
    await no("references", /is a folder.*references\/forms\.md/);
  });

  it("refuses a link that points outside the folder", async () => {
    const { root, dir, skills } = skillDir();
    const outside = path.join(root, "elsewhere");
    mkdirSync(outside);
    writeFileSync(path.join(outside, "keys.txt"), "nope");
    // A junction needs no admin rights on Windows; elsewhere it is a plain directory link.
    symlinkSync(outside, path.join(dir, "linked"), process.platform === "win32" ? "junction" : "dir");
    const r = await loadSkill(skills, "pdf", "linked/keys.txt");
    expect(r.ok).toBe(false);
    expect(r.text).toMatch(/links outside/);
    expect((await loadSkill(skills, "pdf")).text).not.toContain("linked/");
  });

  it("a project skill that links out of the project is not read", async () => {
    const t = tmp("nova-skill-out-");
    mkdirSync(path.join(t, "private", "keys"), { recursive: true });
    writeFileSync(path.join(t, "private", "keys", "SKILL.md"), "secret");
    mkdirSync(path.join(t, "project", ".nova"), { recursive: true });
    const at = path.join(t, "project", ".nova", "skills");
    symlinkSync(path.join(t, "private"), at, process.platform === "win32" ? "junction" : "dir");
    const skill = { name: "keys", description: "d", dir: path.join(at, "keys") };
    const r = await loadSkill([{ ...skill, scope: "project" }], "keys");
    expect(r.ok).toBe(false);
    expect(r.text).toMatch(/links outside the project/);
    expect((await loadSkill([{ ...skill, scope: "global" }], "keys")).text).toContain("secret");
  });

  it("the tool takes an optional file, and both engines draw it on the step", async () => {
    expect(SKILL_TOOL.parameters.properties.file).toBeTruthy();
    expect(SKILL_TOOL.parameters.required).not.toContain("file");
    expect(mcpStep("mcp__nova__load_skill", { name: "pdf", reason: "r", file: "references/forms.md" })).toMatchObject({ target: "pdf · references/forms.md" });

    const { dir, skills } = skillDir();
    const events: AgentEvent[] = [];
    const eng = new NativeEngine(new ScriptedModel({ pace: 0 }), { model: "scripted-demo", window: 200_000, effort: "high", approvals: "full auto", root: path.dirname(dir), compactAt: 0.85, env: process.env, skills }, (e) => events.push(e));
    const runTool = (eng as unknown as { runTool(c: unknown, s: AbortSignal): Promise<string> }).runTool.bind(eng);
    const out = await runTool({ id: "c1", name: "load_skill", args: { name: "pdf", reason: "the form", file: "references/forms.md" } }, new AbortController().signal);
    expect(out).toContain("Fill fields with fill.py.");
    expect(events.find((e) => e.t === "step")).toMatchObject({ kind: "skill", target: "pdf · references/forms.md" });
    const bad = await runTool({ id: "c2", name: "load_skill", args: { name: "pdf", reason: "x", file: "../secret.txt" } }, new AbortController().signal);
    expect(bad).toMatch(/not allowed/);
    eng.close();
  });
});

const node = (js: string) => `node -e "${js}"`;
const hook = (event: HookSpec["event"], command: string, id: string = event): HookSpec => ({ id, event, matcher: "", command, timeout: 20, source: "global" });

describe("hook context", () => {
  it("reads Claude Code's JSON shape, plain text, and nothing from control-only JSON", () => {
    expect(hookContext(JSON.stringify({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: "  Talk like a pirate. " } }))).toBe("Talk like a pirate.");
    expect(hookContext("plain words\n")).toBe("plain words");
    expect(hookContext(JSON.stringify({ continue: true }))).toBe("");
    expect(hookContext("{not json")).toBe("{not json");
    expect(hookContext("")).toBe("");
    expect(withHookContext("hi", [{ event: "session_start", text: "" }])).toBe("hi");
    expect(withHookContext("hi", [{ event: "prompt_submit", text: "ctx" }])).toBe('<hook-context event="prompt_submit">\nctx\n</hook-context>\n\nhi');
  });

  it("collects exit-0 output from session_start and prompt_submit only, capped at 10k", async () => {
    const root = tmp("nova-hookctx-");
    const emit = () => {};
    const ctx = { root, env: process.env, emit };
    const r = await runHooks(
      [hook("session_start", node("process.stdout.write('one')"), "a"), hook("session_start", node("process.stdout.write('two'); process.exit(1)"), "b"), hook("session_start", node("process.stdout.write('three')"), "c")],
      "session_start",
      {},
      ctx,
    );
    expect(r.context).toBe("one\n\nthree");
    const big = await runHooks([hook("prompt_submit", node("process.stdout.write('y'.repeat(15000))"))], "prompt_submit", { prompt: "p" }, ctx);
    expect(big.context!.length).toBeLessThanOrEqual(CONTEXT_CAP + 10);
    expect(big.context!.startsWith("y".repeat(CONTEXT_CAP))).toBe(true);
    const after = await runHooks([hook("after_tool", node("process.stdout.write('formatted')"))], "after_tool", { tool: "write_file" }, ctx);
    expect(after.context).toBeUndefined();
  }, 60_000);

  const hooks = () => [
    hook("session_start", node("process.stdout.write(JSON.stringify({hookSpecificOutput:{hookEventName:'SessionStart',additionalContext:'START-CTX'}}))")),
    hook("prompt_submit", node("process.stdout.write('PROMPT-CTX')")),
  ];

  it("the native engine sends session-start context once and prompt-submit context with each message", async () => {
    const events: AgentEvent[] = [];
    const eng = new NativeEngine(new ScriptedModel({ pace: 0 }), { model: "scripted-demo", window: 200_000, effort: "high", approvals: "full auto", root: tmp("nova-hooknative-"), compactAt: 0.85, env: process.env, hooks: hooks() }, (e) => events.push(e));
    await eng.send("first", []);
    await eng.send("second", []);
    const users = eng.messages.filter((m) => m.role === "user").map((m) => m.content as string);
    expect(users[0]).toBe('<hook-context event="session_start">\nSTART-CTX\n</hook-context>\n\n<hook-context event="prompt_submit">\nPROMPT-CTX\n</hook-context>\n\nfirst');
    expect(users[1]).toBe('<hook-context event="prompt_submit">\nPROMPT-CTX\n</hook-context>\n\nsecond');
    // The thread still shows each hook as a step.
    expect(events.filter((e) => e.t === "step" && e.kind === "hook")).toHaveLength(3);
    eng.close();
  }, 60_000);

  it("the SDK engine does the same with the message it sends", async () => {
    const events: AgentEvent[] = [];
    const eng = new SdkEngine({ provider: { id: "a", kind: "anthropic" }, model: "m", window: 1000, effort: "high", approvals: "ask", root: tmp("nova-hooksdk-"), compactAt: 0.85, hooks: hooks() }, (e) => events.push(e));
    const sent: string[] = [];
    const stub = eng as unknown as { runTurn(t: string): Promise<boolean>; refreshUsage(): Promise<void>; open(): Promise<void> };
    stub.open = async () => {};
    stub.runTurn = async (t: string) => {
      sent.push(t);
      return false;
    };
    stub.refreshUsage = async () => {};
    await eng.send("first", []);
    await eng.send("second", []);
    expect(sent[0]).toContain('<hook-context event="session_start">\nSTART-CTX\n</hook-context>');
    expect(sent[0]).toMatch(/PROMPT-CTX\n<\/hook-context>\n\nfirst$/);
    expect(sent[1]).not.toContain("START-CTX");
    expect(sent[1]).toMatch(/PROMPT-CTX\n<\/hook-context>\n\nsecond$/);
    eng.close();
  }, 60_000);

  it("a resumed SDK conversation skips session-start hooks until it is compacted", async () => {
    const events: AgentEvent[] = [];
    const eng = new SdkEngine({ provider: { id: "a", kind: "anthropic" }, model: "m", window: 1000, effort: "high", approvals: "ask", root: tmp("nova-hooksdk-"), compactAt: 0.85, hooks: hooks(), resume: { sdk: "earlier-session" } }, (e) => events.push(e));
    const sent: string[] = [];
    const stub = eng as unknown as { runTurn(t: string): Promise<boolean>; refreshUsage(): Promise<void>; pump(q: unknown): Promise<void>; open(): Promise<void> };
    stub.open = async () => {};
    stub.runTurn = async (t: string) => {
      sent.push(t);
      return false;
    };
    stub.refreshUsage = async () => {};
    await eng.send("first", []);
    // Its history already holds what they printed the first time.
    expect(sent[0]).not.toContain("START-CTX");
    expect(sent[0]).toMatch(/PROMPT-CTX\n<\/hook-context>\n\nfirst$/);
    // A compaction summary may leave it out: the next message brings it back.
    await stub.pump(
      (async function* () {
        yield { type: "system", subtype: "compact_boundary", compact_metadata: { trigger: "manual", pre_tokens: 900, post_tokens: 100 } };
      })(),
    );
    await eng.send("second", []);
    expect(sent[1]).toContain('<hook-context event="session_start">\nSTART-CTX\n</hook-context>');
    await eng.send("third", []);
    expect(sent[2]).not.toContain("START-CTX");
    // A new conversation starts empty: it gets the text again.
    eng.clear();
    await eng.send("fourth", []);
    expect(sent[3]).toContain("START-CTX");
    eng.close();
  }, 60_000);

  it("a resumed native conversation skips session-start hooks until it is compacted", async () => {
    const reply: ChatModel = {
      async *stream() {
        yield { type: "text", delta: "ok" };
        yield { type: "usage", input: 10, output: 1 };
      },
    };
    const history = [
      { role: "system" as const, content: "old system" },
      { role: "user" as const, content: '<hook-context event="session_start">\nSTART-CTX\n</hook-context>\n\nearlier' },
      { role: "assistant" as const, content: "done" },
    ];
    const eng = new NativeEngine(reply, { model: "m", window: 200_000, effort: "high", approvals: "full auto", root: tmp("nova-hooknative-"), compactAt: 0.85, env: process.env, hooks: hooks(), history }, () => {});
    const lastUser = () => eng.messages.filter((m) => m.role === "user").at(-1)!.content as string;
    await eng.send("first", []);
    expect(lastUser()).toBe('<hook-context event="prompt_submit">\nPROMPT-CTX\n</hook-context>\n\nfirst');
    await eng.compact(false);
    await eng.send("second", []);
    expect(lastUser()).toContain('<hook-context event="session_start">\nSTART-CTX\n</hook-context>');
    await eng.send("third", []);
    expect(lastUser()).not.toContain("START-CTX");
    eng.clear();
    await eng.send("fourth", []);
    expect(lastUser()).toContain("START-CTX");
    eng.close();
  }, 60_000);
});
