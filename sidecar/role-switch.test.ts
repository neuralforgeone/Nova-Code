// Changing a session's role mid-chat. The SDK keeps the system prompt of a conversation's first
// request, so the model hears about a new role with the next message; a switch during a turn
// takes rights away at once and never adds any.

import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentEvent, RoleSpec, StartOptions } from "./protocol.ts";

type Out = { hookSpecificOutput?: { permissionDecision?: string; permissionDecisionReason?: string; additionalContext?: string } };
const state: { put?: (...m: unknown[]) => void; received: { message: { content: string } }[]; prompted?: () => void } = { received: [] };

vi.mock("@anthropic-ai/claude-agent-sdk", () => ({
  tool: (...a: unknown[]) => a,
  createSdkMcpServer: (o: unknown) => o,
  query: ({ prompt }: { prompt: AsyncIterable<never> }) => {
    const out: unknown[] = [{ type: "system", subtype: "init", session_id: "conv" }];
    let wake: (() => void) | null = null;
    state.put = (...ms) => (out.push(...ms), wake?.());
    void (async () => {
      for await (const m of prompt) (state.received.push(m), state.prompted?.());
    })();
    const gen = (async function* () {
      for (;;) {
        while (out.length) yield out.shift();
        await new Promise<void>((r) => (wake = r));
      }
    })();
    return Object.assign(gen, { interrupt: async () => {}, setModel: async () => {}, close: () => {}, stopTask: async () => {}, getContextUsage: async () => ({}), mcpServerStatus: async () => [] });
  },
}));

const { SdkEngine, sdkPlan } = await import("./sdk.ts");
const { NativeEngine } = await import("./native.ts");
const { setupNote, toldOf } = await import("./told.ts");

const BUILD: RoleSpec = { id: "build", name: "Build", prompt: "", tools: { read: true, edit: true, shell: true, browser: true, mcp: "all" }, subagents: true, comments: false };
const PLAN: RoleSpec = { id: "plan", name: "Plan", prompt: "Plan only. Do not change anything.", tools: { read: true, edit: false, shell: false, browser: true, mcp: [] }, subagents: false, comments: false };
const ok = { type: "result", subtype: "success", is_error: false, result: "", modelUsage: {} };
const signal = new AbortController().signal;

afterEach(() => void (state.received = []));

function engine(o: Partial<StartOptions>) {
  const events: AgentEvent[] = [];
  const eng = new SdkEngine({ provider: { id: "a", kind: "anthropic", key: "k" }, model: "m", window: 200_000, effort: "high", approvals: "full auto", root: process.cwd(), compactAt: 0.85, ...o } as never, (e) => events.push(e));
  const pre = (tool_name: string, tool_input: Record<string, unknown> = {}, agent_id?: string) =>
    eng.preToolUse({ hook_event_name: "PreToolUse", tool_name, tool_input, tool_use_id: "t1", session_id: "s", transcript_path: "", cwd: "", ...(agent_id ? { agent_id } : {}) } as never, "t1", { signal }) as Promise<Out>;
  const post = () => eng.postToolUse({ hook_event_name: "PostToolUse", tool_name: "Read", tool_input: {}, tool_response: "", tool_use_id: "t1", session_id: "s", transcript_path: "", cwd: "" } as never, "t1", { signal }) as Promise<Out>;
  /** Starts a turn; the returned function ends it. */
  const begin = async (text: string) => {
    const prompted = new Promise<void>((r) => (state.prompted = r));
    const turn = eng.send(text, []);
    await prompted;
    return async () => (state.put!(ok), await turn);
  };
  const told = () => (events.filter((e) => e.t === "checkpoint").at(-1) as { state: { told?: unknown } } | undefined)?.state.told;
  return { eng, events, pre, post, begin, told, sent: () => state.received.map((m) => m.message.content) };
}

describe("the role between turns", () => {
  it("a chat that started in Plan is told once that Build applies now", async () => {
    const first = engine({ role: PLAN });
    await (await first.begin("make a plan"))();
    // The system prompt of a new conversation already says it.
    expect(first.sent()[0]).toBe("make a plan");
    state.received = [];

    const next = engine({ role: BUILD, resume: { sdk: "conv", told: first.told() } });
    await (await next.begin("do it"))();
    await (await next.begin("and the tests"))();
    const [a, b] = next.sent();
    expect(a).toContain("role is now Build");
    expect(a).toContain("limits no longer apply");
    expect(a).toContain("you can edit files, run commands");
    expect(a.endsWith("do it")).toBe(true);
    expect(b).toBe("and the tests");
  });

  it("a start with the same setup says nothing, and a chat saved before gets the role", async () => {
    const same = engine({ role: PLAN, resume: { sdk: "conv", told: toldOf({ role: PLAN, skills: undefined, instructions: "", browser: "", memory: "" }) } });
    await (await same.begin("go on"))();
    expect(same.sent()[0]).toBe("go on");
    state.received = [];
    const old = engine({ role: PLAN, resume: { sdk: "conv" } });
    await (await old.begin("go on"))();
    expect(old.sent()[0]).toContain("role is now Plan");
    expect(old.sent()[0]).toContain("Plan only.");
  });

  it("says what else changed: instructions, skills, the browser and memory", () => {
    const skill = (name: string) => ({ name, description: `does ${name}`, dir: `/s/${name}`, scope: "global" as const });
    const before = toldOf({ role: BUILD, skills: [skill("a"), skill("b")], instructions: "Old rules", browser: "Browser", memory: "Notes" });
    const note = setupNote({ role: BUILD, skills: [skill("b"), skill("c")], instructions: "New rules", browser: "", memory: "" }, before);
    expect(note).toContain("New rules");
    expect(note).toContain("- c: does c");
    expect(note).not.toContain("- b:");
    expect(note).toContain("off now: a.");
    expect(note).toContain("browser tools are off");
    expect(note).toContain("Memory is off");
    expect(note).not.toContain("role is now");
    // A memory saved since only changes the index, which is not news.
    expect(setupNote({ role: BUILD, skills: [skill("a"), skill("b")], instructions: "Old rules", browser: "Browser", memory: "More notes" }, before)).toBe("");
  });
});

describe("the role during a turn", () => {
  it("Plan refuses the next edit and command at once, a subagent's too, and tells the agent", async () => {
    const { eng, pre, post, begin } = engine({ role: BUILD });
    const end = await begin("build it");
    expect((await pre("Bash", { command: "ls" })).hookSpecificOutput?.permissionDecision).toBe("allow");
    eng.set({ role: PLAN });
    for (const who of [undefined, "sub-1"]) {
      expect((await pre("Bash", { command: "ls" }, who)).hookSpecificOutput).toMatchObject({ permissionDecision: "deny", permissionDecisionReason: expect.stringContaining("Plan role cannot run commands") });
      expect((await pre("Write", { file_path: "a.txt", content: "x" }, who)).hookSpecificOutput?.permissionDecision).toBe("deny");
    }
    expect((await pre("Agent", { prompt: "x" })).hookSpecificOutput?.permissionDecision).toBe("deny");
    // Stopping a subagent that still runs is fine.
    expect((await pre("TaskStop", { task_id: "1" })).hookSpecificOutput?.permissionDecision).toBeUndefined();
    expect((await post()).hookSpecificOutput?.additionalContext).toContain("role is now Plan");
    expect(await post()).toEqual({});
    await end();
  });

  it("Build waits for the next turn: a running Plan turn gains nothing", async () => {
    const { eng, pre, post, begin } = engine({ role: PLAN });
    const end = await begin("plan it");
    eng.set({ role: BUILD });
    expect((await pre("Write", { file_path: "a.txt", content: "x" })).hookSpecificOutput?.permissionDecision).toBe("deny");
    expect(await post()).toEqual({});
    await end();
  });

  it("the native loop drops the tools and says which role refused", async () => {
    const events: AgentEvent[] = [];
    let calls = 0;
    const eng: InstanceType<typeof NativeEngine> = new NativeEngine(
      {
        async *stream(r) {
          if (calls++ === 0) {
            eng.set({ role: PLAN });
            yield { type: "tool_call", call: { id: "c1", name: "run_command", args: { command: "echo hi" } } };
          } else {
            expect(r.tools.map((t) => t.name)).not.toContain("run_command");
            expect(r.messages.some((m) => m.role === "user" && m.content.includes("role is now Plan"))).toBe(true);
            yield { type: "text", delta: "Here is the plan." };
          }
        },
      },
      { model: "m", window: 100_000, effort: "high", approvals: "full auto", root: process.cwd(), compactAt: 0.85, env: process.env, role: BUILD },
      (e) => events.push(e),
    );
    await eng.send("go", []);
    expect(calls).toBe(2);
    expect(events.find((e) => e.t === "step_end")).toMatchObject({ ok: false, meta: "not allowed in Plan" });
  });
});

describe("what a role is offered", () => {
  it("no dev server in a role that cannot run commands", () => {
    expect(sdkPlan({ role: PLAN, browser: true }, false).novaAllowed).not.toContain("mcp__nova__dev_server_start");
    expect(sdkPlan({ role: PLAN, browser: true }, false).novaAllowed).toContain("mcp__nova__browser_snapshot");
    expect(sdkPlan({ role: BUILD, browser: true }, false).novaAllowed).toContain("mcp__nova__dev_server_start");
  });
});
