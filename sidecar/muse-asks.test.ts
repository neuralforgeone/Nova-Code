// What Muse asks NovaCode, in the shape of its own schema (muse schema generate-ts, 1.4.25).

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MuseEngine } from "./muse.ts";
import type { AgentEvent, Approvals, StartOptions } from "./protocol.ts";

let dirs: string[] = [];
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
});

const CHOICES = [
  { choiceId: "c1", decision: "approved", label: "Yes", scope: "once" },
  { choiceId: "c2", decision: "approvedForSession", label: "Yes, for this session", scope: "session" },
  { choiceId: "c3", decision: "approvedPolicyAmendment", label: "Always", scope: "localPersistent" },
  { choiceId: "c4", decision: "denied", label: "No", scope: "once", acceptsFeedback: true },
];

function engine(approvals: Approvals, more: Partial<StartOptions> = {}) {
  const root = mkdtempSync(path.join(tmpdir(), "nova-muse-"));
  dirs.push(root);
  const events: AgentEvent[] = [];
  const sent: { method: string; p: Record<string, unknown> }[] = [];
  const fx = { fail: "" };
  const eng = new MuseEngine({ provider: { id: "muse", kind: "muse" }, model: "x", window: 100_000, effort: "high", approvals, root, compactAt: 0.85, commands: { allow: [], deny: ["rm -rf"] }, ...more } as never, (e) => events.push(e));
  const c = {
    request: async (method: string, p: Record<string, unknown>) => {
      sent.push({ method, p });
      if (fx.fail && method === fx.fail) throw new Error("no");
      return {};
    },
    reply: () => {},
    kill: () => {},
  };
  Object.assign(eng, { c, sessionId: "s1" });
  const on = (method: string, p: object, id?: number) => (eng as unknown as { onMessage(m: string, p: object, id?: number): void }).onMessage(method, p, id);
  let n = 0;
  const ask = (subject: object, toolName = "bash", rawArgs: object = {}, more: object = {}) => on("approval/request", { approvalId: `a${++n}`, availableChoices: CHOICES, currentRequirementId: { approvalId: `a${n}`, sourceIndex: 0 }, itemId: "i", judgeEscalated: false, protectedWrite: false, rawArgs: JSON.stringify(rawArgs), sessionId: "s1", subject, taskId: "t", toolCallId: "tc", toolName, turnId: "u", viewCursor: "v", ...more }, n);
  const card = () => events.filter((e) => e.t === "approval").at(-1) as Extract<AgentEvent, { t: "approval" }> | undefined;
  const decided = () => sent.filter((s) => s.method === "approval/decide").map((s) => s.p);
  const until = (f: () => unknown) => vi.waitFor(() => expect(f()).toBeTruthy());
  return { eng, root, events, sent, on, ask, card, decided, until, fx };
}

describe("approvals Muse asks for", () => {
  it("a command: the card shows it, and the answer carries what Muse needs to take it", async () => {
    const h = engine("ask");
    h.ask({ kind: "shell", command: "git status" });
    await h.until(h.card);
    expect(h.card()).toMatchObject({ tool: "command", title: "NovaCode wants to run `git status`" });
    h.eng.approve(h.card()!.id, "once");
    await h.until(() => h.decided().length);
    expect(h.decided()[0]).toMatchObject({ sessionId: "s1", approvalId: "a1", requirementId: { approvalId: "a1", sourceIndex: 0 }, choiceId: "c1" });
    expect(h.decided()[0].commandId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7/);
  });

  it("no means no, and the model hears why", async () => {
    const h = engine("ask");
    h.ask({ kind: "shell", command: "npm publish" });
    await h.until(h.card);
    h.eng.approve(h.card()!.id, "deny");
    await h.until(() => h.decided().length);
    expect(h.decided()[0]).toMatchObject({ choiceId: "c4", feedback: expect.stringContaining("denied") });
  });

  it("always stays with NovaCode: the same command does not ask again, another one does", async () => {
    const h = engine("auto edits");
    h.ask({ kind: "shell", command: "cargo test" });
    await h.until(h.card);
    h.eng.approve(h.card()!.id, "always");
    await h.until(() => h.decided().length === 1);
    h.ask({ kind: "shell", command: "cargo test" });
    await h.until(() => h.decided().length === 2);
    expect(h.decided().map((d) => d.choiceId)).toEqual(["c1", "c1"]);
    expect(h.events.filter((e) => e.t === "approval")).toHaveLength(1);
    h.ask({ kind: "shell", command: "cargo publish" });
    await h.until(() => h.events.filter((e) => e.t === "approval").length === 2);
  });

  it("a command with several parts is asked once, though Muse asks for each part", async () => {
    const h = engine("ask");
    const stage = (i: number) => h.ask({ kind: "shell", command: "npm ci && npm test" }, "bash", {}, { approvalId: "same", currentRequirementId: { approvalId: "same", sourceIndex: i } });
    stage(0);
    await h.until(h.card);
    h.eng.approve(h.card()!.id, "once");
    await h.until(() => h.decided().length === 1);
    stage(1);
    await h.until(() => h.decided().length === 2);
    expect(h.decided()[1].requirementId).toEqual({ approvalId: "same", sourceIndex: 1 });
    expect(h.events.filter((e) => e.t === "approval")).toHaveLength(1);
  });

  it("edits: asked in ask mode with the diff, let through in auto edits", async () => {
    const args = { path: "src/a.ts", old_string: "one", new_string: "two" };
    const h = engine("ask");
    h.ask({ kind: "fileAccess", access: "write", path: "src/a.ts" }, "edit_file", args);
    await h.until(h.card);
    expect(h.card()).toMatchObject({ tool: "edit", title: "NovaCode wants to edit `src/a.ts`", detail: { kind: "diff", path: "src/a.ts", added: 1, removed: 1 } });
    const a = engine("auto edits");
    a.ask({ kind: "fileAccess", access: "write", path: "src/a.ts" }, "edit_file", args);
    await a.until(() => a.decided().length);
    expect(a.decided()[0].choiceId).toBe("c1");
    expect(a.card()).toBeUndefined();
  });

  it("files outside the project are always asked about, and stay closed in full auto", async () => {
    const out = process.platform === "win32" ? "C:\\Windows\\win.ini" : "/etc/passwd";
    for (const access of ["read", "write"]) {
      const h = engine("auto edits");
      h.ask({ kind: "fileAccess", access, path: out }, access === "read" ? "read_file" : "write_file");
      await h.until(h.card);
      expect(h.card()!.title).toContain(out);
      const f = engine("full auto");
      f.ask({ kind: "fileAccess", access, path: out }, "read_file");
      await f.until(() => f.decided().length);
      expect(f.decided()[0]).toMatchObject({ choiceId: "c4", feedback: expect.stringContaining("outside the project folder") });
      const o = engine("full auto", { outside: true });
      o.ask({ kind: "fileAccess", access, path: out }, "read_file");
      await o.until(() => o.decided().length);
      expect(o.decided()[0].choiceId).toBe("c1");
    }
  });

  it("never-allowed commands and a role's limits answer without a card, whatever the mode", async () => {
    const h = engine("full auto");
    h.ask({ kind: "shell", command: "rm -rf build" });
    await h.until(() => h.decided().length);
    expect(h.decided()[0].choiceId).toBe("c4");
    expect(h.events.find((e) => e.t === "step_end")).toMatchObject({ ok: false, meta: "never allowed" });
    const PLAN = { id: "plan", name: "Plan", prompt: "", tools: { read: true, edit: false, shell: false, browser: false, mcp: [] }, subagents: false, comments: false };
    const p = engine("auto edits", { role: PLAN as never });
    p.ask({ kind: "shell", command: "ls" });
    p.ask({ kind: "fileAccess", access: "write", path: "a.ts" }, "write_file");
    p.ask({ kind: "tool", toolName: "something_new" }, "something_new");
    await p.until(() => p.decided().length === 3);
    expect(p.decided().map((d) => d.choiceId)).toEqual(["c4", "c4", "c4"]);
    expect(p.card()).toBeUndefined();
  });

  it("a kind it does not know and a protected file get a card even in full auto", async () => {
    for (const [subject, tool, more] of [[{ kind: "teleport" }, "warp", {}], [{ kind: "fileAccess", access: "write", path: ".muse/settings.json" }, "write_file", { protectedWrite: true }]] as const) {
      const h = engine("full auto");
      h.ask(subject, tool, {}, more);
      await h.until(h.card);
      expect(h.decided()).toEqual([]);
    }
  });

  it("NovaCode's own tools ask nothing", async () => {
    const h = engine("ask");
    h.ask({ kind: "tool", toolName: "mcp__nova__project_map" }, "mcp__nova__project_map", { about: "src" });
    await h.until(() => h.decided().length);
    expect(h.decided()[0].choiceId).toBe("c1");
    h.ask({ kind: "tool", toolName: "mcp__other__project_map" }, "mcp__other__project_map");
    await h.until(h.card);
  });

  it("a request settled elsewhere closes its card and sends nothing", async () => {
    const h = engine("ask");
    h.ask({ kind: "shell", command: "make" });
    await h.until(h.card);
    h.on("approval/resolved", { approvalId: "a1", sessionId: "s1" });
    await h.until(() => h.events.some((e) => e.t === "approval_end"));
    expect(h.decided()).toEqual([]);
  });

  it("an answer Muse does not take stops the turn instead of leaving it waiting", async () => {
    const h = engine("full auto");
    h.fx.fail = "approval/decide";
    Object.assign(h.eng, { turnId: "u", ctl: new AbortController() });
    h.ask({ kind: "shell", command: "make" });
    await h.until(() => h.sent.some((s) => s.method === "turn/interrupt"));
    expect(h.events.find((e) => e.t === "error")).toMatchObject({ kind: "provider" });
  });
});

describe("questions Muse asks", () => {
  const question = (id: string, mode: "single" | "multiple") => ({ id, header: "H", question: `Which ${id}?`, options: [{ label: "A", description: "first" }, { label: "B", preview: { content: "code", format: "markdown" } }], selection: { mode } });

  it("shows each one and sends the answers by id", async () => {
    const h = engine("ask");
    h.on("userInput/request", { userInputId: "q1", questions: [question("color", "single"), question("parts", "multiple"), question("name", "single")], sessionId: "s1", itemId: "i", toolCallId: "t", toolName: "request_user_input", turnId: "u", viewCursor: "v" }, 7);
    const cards = () => h.events.filter((e) => e.t === "question") as Extract<AgentEvent, { t: "question" }>[];
    await h.until(() => cards().length === 1);
    expect(cards()[0]).toMatchObject({ question: "Which color?", options: [{ label: "A", description: "first" }, { label: "B", preview: "code" }] });
    h.eng.answer(cards()[0].id, { picks: ["B"], text: "" });
    await h.until(() => cards().length === 2);
    expect(cards()[1].multi).toBe(true);
    h.eng.answer(cards()[1].id, { picks: ["A", "B"], text: "both" });
    await h.until(() => cards().length === 3);
    h.eng.answer(cards()[2].id, { picks: [], text: "Ada" });
    await h.until(() => h.sent.length);
    expect(h.sent[0]).toMatchObject({ method: "userInput/answer", p: { sessionId: "s1", userInputId: "q1", answers: [{ questionId: "color", selectedLabel: "B" }, { questionId: "parts", selectedLabels: ["A", "B"], freeText: "both" }, { questionId: "name", freeText: "Ada" }] } });
    expect(h.sent[0].p.commandId).toBeTruthy();
  });

  it("declining cancels, and one that timed out in Muse closes", async () => {
    const h = engine("ask");
    const q = (id: string) => h.on("userInput/request", { userInputId: id, questions: [question("color", "single")], sessionId: "s1" }, 7);
    const card = () => h.events.filter((e) => e.t === "question").at(-1) as Extract<AgentEvent, { t: "question" }> | undefined;
    q("q1");
    await h.until(card);
    h.eng.answer(card()!.id, null);
    await h.until(() => h.sent.length);
    expect(h.sent[0]).toMatchObject({ method: "userInput/cancel", p: { userInputId: "q1", commandId: expect.any(String) } });
    q("q2");
    await h.until(() => h.events.filter((e) => e.t === "question").length === 2);
    h.on("userInput/settled", { userInputId: "q2", sessionId: "s1" });
    await h.until(() => h.events.filter((e) => e.t === "question_end").length === 2);
    expect(h.sent).toHaveLength(1);
  });
});

describe("Muse's steps", () => {
  const item = (h: ReturnType<typeof engine>, tool: string, args: object, end: object = {}) => {
    const it = { itemId: `i${Math.random()}`, kind: "toolCall", tool, args: JSON.stringify(args), revision: 1, status: "running" };
    h.on("item/started", { item: it });
    h.on("item/completed", { item: { ...it, status: "completed", ...end } });
  };
  const steps = (h: ReturnType<typeof engine>) => h.events.filter((e) => e.t === "step").map((e) => `${(e as { kind: string }).kind} ${(e as { target: string }).target}`);

  it("name files and commands, not raw arguments", () => {
    const h = engine("ask");
    mkdirSync(path.join(h.root, "src"));
    writeFileSync(path.join(h.root, "src", "a.ts"), "zero\none\nTWO\nthree\n");
    item(h, "read_file", { path: path.join(h.root, "src", "a.ts") }, { visibleOutput: "text" });
    item(h, "search", { pattern: "needle", path: "src" });
    item(h, "edit_file", { path: "src/a.ts", old_string: "two", new_string: "TWO" }, { patchSummary: { added: 1, removed: 1, files: 1 } });
    item(h, "write_file", { file_path: "src/b.ts", content: "x\ny\n" });
    item(h, "apply_patch", { patch: "*** Begin Patch\n*** Update File: src/c.ts\n@@\n-a\n+b\n*** End Patch" });
    item(h, "bash", { command: "npm test", description: "Run the tests" }, { visibleOutput: "3 passed", exitCode: 0 });
    item(h, "bash", { command: "exit 3" }, { visibleOutput: "", exitCode: 3 });
    item(h, "mcp__nova__project_map", { about: "src/a.ts" }, { visibleOutput: "map" });
    expect(steps(h)).toEqual(["read src/a.ts", "grep needle", "edit src/a.ts", "write src/b.ts", "edit src/c.ts", "run npm test", "run exit 3", "map src/a.ts"]);
    const ends = h.events.filter((e) => e.t === "step_end") as Extract<AgentEvent, { t: "step_end" }>[];
    expect(ends[2]).toMatchObject({ ok: true, meta: "+1 −1", detail: { kind: "diff", path: "src/a.ts", lines: expect.arrayContaining([["-", 3, null, "two"], ["+", null, 3, "TWO"]]) } });
    expect(ends[5]).toMatchObject({ ok: true, detail: { kind: "run", command: "npm test", output: "3 passed", code: 0 } });
    expect(ends[6]).toMatchObject({ ok: false, detail: { code: 3 } });
  });

  it("say that a memory was saved", () => {
    const h = engine("ask");
    item(h, "mcp__nova__memory_save", { name: "Likes blue", scope: "global" }, { visibleOutput: 'Saved memory "Likes blue" (global).' });
    expect(h.events).toContainEqual({ t: "memory", name: "Likes blue", scope: "global", updated: false });
  });
});

describe("the approval mode", () => {
  it("reaches Muse when it is switched, or Muse starts again with it", async () => {
    const h = engine("full auto", { commands: { allow: [], deny: [] } });
    h.eng.set({ approvals: "ask" });
    await h.until(() => h.sent.length);
    expect(h.sent[0]).toMatchObject({ method: "session/setApprovalMode", p: { sessionId: "s1", mode: "promptUnmatched", commandId: expect.any(String) } });
    h.fx.fail = "session/setApprovalMode";
    h.eng.set({ approvals: "full auto" });
    await h.until(() => (h.eng as unknown as { reopen: boolean }).reopen);
  });
});
