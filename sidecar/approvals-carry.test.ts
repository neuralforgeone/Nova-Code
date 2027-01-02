// SDK approvals routed through NovaCode's policy, and context carried across
// engines when the chat switches provider.

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { fitCarry } from "./engine.ts";
import { NativeEngine, type ChatModel, type Msg } from "./native.ts";
import type { AgentEvent } from "./protocol.ts";
import { SdkEngine } from "./sdk.ts";

type Pre = { hook_event_name: "PreToolUse"; tool_name: string; tool_input: Record<string, unknown>; tool_use_id: string; session_id: string; transcript_path: string; cwd: string };
const pre = (tool: string, input: Record<string, unknown>, id = "tu1"): Pre => ({
  hook_event_name: "PreToolUse",
  tool_name: tool,
  tool_input: input,
  tool_use_id: id,
  session_id: "s",
  transcript_path: "",
  cwd: process.cwd(),
});
type HookOut = { hookSpecificOutput?: { permissionDecision?: string; permissionDecisionReason?: string } };

function make(approvals: "ask" | "auto edits" | "full auto", extra: Record<string, unknown> = {}) {
  const events: AgentEvent[] = [];
  const e = new SdkEngine(
    { provider: { id: "anthropic", kind: "anthropic", key: "k" }, model: "claude-opus-5-5", window: 1_000_000, effort: "high", approvals, root: process.cwd(), compactAt: 0.85, ...extra },
    (x) => events.push(x),
  );
  const call = (input: Pre) => e.preToolUse(input as never, input.tool_use_id, { signal: new AbortController().signal }) as Promise<HookOut>;
  return { e, events, call };
}
const decision = (r: HookOut) => r.hookSpecificOutput?.permissionDecision;
const tick = () => new Promise((r) => setTimeout(r, 10));

describe("a file that changes while its edit waits for approval", () => {
  const model = { stream: async function* () {} } as unknown as ChatModel;
  async function edit(tool: string, args: Record<string, unknown>, meanwhile: string) {
    const root = mkdtempSync(path.join(tmpdir(), "nova-wait-"));
    writeFileSync(path.join(root, "a.ts"), "one\ntwo\nthree\n");
    const events: AgentEvent[] = [];
    const e = new NativeEngine(model, { model: "m", window: 100_000, effort: "high", approvals: "ask", root, compactAt: 0.85, env: {} }, (x) => events.push(x));
    const run = (e as unknown as { runTool(c: unknown, s: AbortSignal): Promise<string> }).runTool({ id: "c1", name: tool, args: { path: "a.ts", ...args } }, new AbortController().signal);
    await vi.waitFor(() => expect(events.some((x) => x.t === "approval")).toBe(true));
    writeFileSync(path.join(root, "a.ts"), meanwhile);
    e.approve((events.find((x) => x.t === "approval") as { id: string }).id, "once");
    const said = await run;
    const text = readFileSync(path.join(root, "a.ts"), "utf8");
    e.close();
    rmSync(root, { recursive: true, force: true });
    return { said, text, end: events.find((x) => x.t === "step_end") as Extract<AgentEvent, { t: "step_end" }> };
  }

  it("keeps the user's change next to the edit", async () => {
    const r = await edit("edit_file", { old_string: "two", new_string: "TWO" }, "one\ntwo\nthree, by the user\n");
    expect(r.text).toBe("one\nTWO\nthree, by the user\n");
    expect(r.end.ok).toBe(true);
  });

  it("refuses an edit whose place is gone, and a write over a newer file", async () => {
    for (const [tool, args] of [["edit_file", { old_string: "two", new_string: "TWO" }], ["write_file", { content: "all new\n" }]] as const) {
      const r = await edit(tool, args, "written by the user\n");
      expect(r.text).toBe("written by the user\n");
      expect(r.said).toMatch(/^Error: /);
      expect(r.end.ok).toBe(false);
    }
  });
});

describe("SDK approvals go through NovaCode, never the SDK alone", () => {
  it("asks for a read-only shell command in ask mode, then allows it", async () => {
    const { e, events, call } = make("ask");
    const p = call(pre("Bash", { command: "git status" }));
    await tick();
    const ap = events.find((x) => x.t === "approval") as Extract<AgentEvent, { t: "approval" }>;
    expect(ap).toMatchObject({ tool: "command", title: "NovaCode wants to run `git status`" });
    e.approve(ap.id, "once");
    // The hook's allow means the SDK's own rules and prompt never decide this call.
    expect(decision(await p)).toBe("allow");
  });

  it("auto edits lets edits through and still asks for every command", async () => {
    const { e, events, call } = make("auto edits");
    expect(decision(await call(pre("Edit", { file_path: "README.md", old_string: "a", new_string: "b" })))).toBe("allow");
    expect(events.some((x) => x.t === "approval")).toBe(false);
    const p = call(pre("PowerShell", { command: "Get-ChildItem" }, "tu2"));
    await tick();
    const ap = events.find((x) => x.t === "approval") as Extract<AgentEvent, { t: "approval" }>;
    expect(ap.tool).toBe("command");
    e.approve(ap.id, "deny");
    expect(decision(await p)).toBe("deny");
  });

  it("ask mode asks for edits too, and remembers always for this session", async () => {
    const { e, events, call } = make("ask");
    const p = call(pre("Bash", { command: "cargo test" }));
    await tick();
    e.approve((events.find((x) => x.t === "approval") as { id: string }).id, "always");
    expect(decision(await p)).toBe("allow");
    expect(decision(await call(pre("Bash", { command: "cargo test" }, "tu3")))).toBe("allow");
    expect(events.filter((x) => x.t === "approval")).toHaveLength(1);
  });

  it("full auto asks nothing; reads follow the normal flow; outside paths are denied", async () => {
    const { events, call } = make("full auto");
    expect(decision(await call(pre("Bash", { command: "cargo test" })))).toBe("allow");
    expect(await call(pre("Read", { file_path: "README.md" }))).toEqual({});
    const no = await call(pre("Write", { file_path: "../escape.txt", content: "x" }));
    expect(decision(no)).toBe("deny");
    // The refusal names the switch: otherwise nobody learns that it exists.
    expect(no.hookSpecificOutput?.permissionDecisionReason).toContain("Files outside the project in full auto");
    expect(events.some((x) => x.t === "approval")).toBe(false);
  });

  it("Settings › Agent lets full auto reach files outside the project, and nothing else", async () => {
    const out = { file_path: "../escape.txt", content: "x" };
    const on = make("full auto", { outside: true });
    expect(decision(await on.call(pre("Write", out)))).toBe("allow");
    expect(decision(await on.call(pre("Read", { file_path: "../escape.txt" }, "tu2")))).toBeUndefined();
    expect(await on.e["canUseTool"]("Read", { file_path: "../escape.txt" }, { signal: new AbortController().signal, toolUseID: "tu3" } as never)).toMatchObject({ behavior: "allow" });
    // Switching away from full auto puts the folder guard back.
    on.e.set({ approvals: "auto edits" });
    expect(decision(await on.call(pre("Write", out, "tu4")))).toBe("deny");
    // A role without edits still refuses, outside or not.
    const plan = make("full auto", { outside: true, role: { id: "plan", name: "Plan", prompt: "", tools: { read: true, edit: false, shell: false, browser: false, mcp: "none" }, subagents: false, comments: false } });
    expect(decision(await plan.call(pre("Write", out)))).toBe("deny");
  });
});

describe("context carry-over", () => {
  it("trims the oldest part to fit", () => {
    expect(fitCarry("short", 100)).toBe("short");
    const long = Array.from({ length: 200 }, (_, i) => `line ${i}`).join("\n");
    const fit = fitCarry(long, 50);
    expect(fit.startsWith("(older turns were left out")).toBe(true);
    expect(fit).toContain("line 199");
    expect(fit.split("\n")).not.toContain("line 1");
  });

  it("the native engine starts from the carried thread and compacts it first when too big", async () => {
    const seen: Msg[][] = [];
    const model: ChatModel = {
      async *stream(r) {
        seen.push([...r.messages]);
        yield { type: "text", delta: r.tools.length ? "ok" : "summary of the earlier work" };
        yield { type: "usage", input: 100, output: 1 };
      },
    };
    const events: AgentEvent[] = [];
    const carry = "User: add rate limiting\nNovaCode: Done.\n" + "x".repeat(8000);
    const e = new NativeEngine(model, { model: "m", window: 1000, effort: "high", approvals: "ask", root: process.cwd(), compactAt: 0.85, env: {}, carry }, (x) => events.push(x));
    expect(e.messages[1].content).toContain("This conversation started with another model");
    await e.send("now add a test", []);
    const c = events.findIndex((x) => x.t === "compacted");
    expect(c).toBeGreaterThanOrEqual(0);
    expect(c).toBeLessThan(events.findIndex((x) => x.t === "text"));
    // The turn itself saw the summary, then the new message.
    const turn = seen.at(-1)!;
    expect(turn.some((m) => m.content.includes("summary of the earlier work"))).toBe(true);
    expect(turn.at(-1)).toEqual({ role: "user", content: "now add a test" });
  });

  it("a small carried thread goes in as is", () => {
    const empty: ChatModel = { async *stream() {} };
    const e = new NativeEngine(empty, { model: "m", window: 200000, effort: "high", approvals: "ask", root: process.cwd(), compactAt: 0.85, env: {}, carry: "User: hi" }, () => {});
    expect(e.messages.map((m) => m.role)).toEqual(["system", "user", "assistant"]);
  });
});
