// A message sent while the agent works reaches the main agent, not a subagent: the SDK runs
// the PostToolUse hook for a subagent's tools too, marked with `agent_id`.

import { describe, expect, it, vi } from "vitest";
import type { AgentEvent } from "./protocol.ts";

type Hook = (input: Record<string, unknown>, id: string, o: { signal: AbortSignal }) => Promise<{ hookSpecificOutput?: { additionalContext?: string } }>;
const state: {
  options?: Record<string, any>;
  prompted?: () => void;
  put?: (...m: unknown[]) => void;
  received: unknown[];
  backgroundTasks?: (id: string) => Promise<boolean>;
} = { received: [] };

vi.mock("@anthropic-ai/claude-agent-sdk", () => ({
  tool: (...a: unknown[]) => a,
  createSdkMcpServer: (o: unknown) => o,
  query: ({ prompt, options }: { prompt: AsyncIterable<unknown>; options: Record<string, unknown> }) => {
    state.options = options;
    const out: unknown[] = [];
    let wake: (() => void) | null = null;
    state.put = (...ms) => (out.push(...ms), wake?.());
    void (async () => {
      for await (const m of prompt) {
        state.received.push(m);
        state.prompted?.();
      }
    })();
    const gen = (async function* () {
      for (;;) {
        while (out.length) yield out.shift();
        await new Promise<void>((r) => (wake = r));
      }
    })();
    return Object.assign(gen, {
      interrupt: async () => {},
      setModel: async () => {},
      close: () => {},
      stopTask: async () => {},
      getContextUsage: async () => ({}),
      backgroundTasks: (id: string) => state.backgroundTasks!(id),
    });
  },
}));

const { SdkEngine } = await import("./sdk.ts");

const ok = { type: "result", subtype: "success", is_error: false, result: "", modelUsage: {} };
const idle = { type: "system", subtype: "session_state_changed", state: "idle" };
const toolDone = (agent?: string) => ({ hook_event_name: "PostToolUse", tool_name: "Bash", tool_input: { command: "ls" }, tool_response: "", tool_use_id: "t1", session_id: "s", transcript_path: "", cwd: "", ...(agent ? { agent_id: agent } : {}) });
const toolUse = (id: string, name: string, input: Record<string, unknown> = {}) => ({ type: "assistant", message: { content: [{ type: "tool_use", id, name, input }] }, parent_tool_use_id: null });
const toolResult = (id: string) => ({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content: "launched" }] }, parent_tool_use_id: null });
const notified = (tool: string) => ({ type: "system", subtype: "task_notification", task_id: "task-1", tool_use_id: tool, status: "completed", summary: "done", output_file: "" });
const tick = () => new Promise((r) => setTimeout(r, 20));

function engine() {
  const events: AgentEvent[] = [];
  const eng = new SdkEngine({ provider: { id: "a", kind: "anthropic", key: "k" }, model: "m", window: 200_000, effort: "high", approvals: "full auto", root: ".", compactAt: 0.85 } as never, (e) => events.push(e));
  return { eng, events };
}

describe("steering with subagents", () => {
  it("keeps a steer message from a subagent's tool step and gives it to the main agent's next one", async () => {
    const { eng, events } = engine();
    const prompted = new Promise<void>((r) => (state.prompted = r));
    const turn = eng.send("do the tasks", []);
    await prompted;
    const post = state.options!.hooks.PostToolUse[0].hooks[0] as Hook;
    const signal = new AbortController().signal;

    eng.steer("s1", "how many subagents are you running?");
    expect(await post(toolDone("sub-1"), "t1", { signal })).toEqual({});
    expect(events.some((e) => e.t === "steered")).toBe(false);

    const main = await post(toolDone(), "t2", { signal });
    expect(main.hookSpecificOutput?.additionalContext).toContain("how many subagents are you running?");
    expect(events.filter((e) => e.t === "steered")).toEqual([{ t: "steered", id: "s1", text: "how many subagents are you running?" }]);

    state.put!(ok);
    await turn;
  });

  it("backgrounds a foreground Agent call once when a steer arrives", async () => {
    const { eng } = engine();
    state.backgroundTasks = vi.fn(async () => true);
    const prompted = new Promise<void>((r) => (state.prompted = r));
    const turn = eng.send("do the tasks", []);
    await prompted;
    state.put!(toolUse("ag1", "Agent", { description: "research", prompt: "look" }));
    await tick();

    eng.steer("s1", "use the other API");
    eng.steer("s2", "and keep the tests");
    await tick();
    expect(state.backgroundTasks).toHaveBeenCalledTimes(1);
    expect(state.backgroundTasks).toHaveBeenCalledWith("ag1");

    state.put!(notified("ag1"), ok);
    await turn;
  });

  it("does not background a foreground Bash call", async () => {
    const { eng } = engine();
    state.backgroundTasks = vi.fn(async () => true);
    const prompted = new Promise<void>((r) => (state.prompted = r));
    const turn = eng.send("run it", []);
    await prompted;
    state.put!(toolUse("b1", "Bash", { command: "sleep 100" }));
    await tick();

    eng.steer("s1", "stop that");
    await tick();
    expect(state.backgroundTasks).not.toHaveBeenCalled();

    state.put!(toolResult("b1"), ok);
    await turn;
  });

  it("delivers a steer at once while the turn is held, and an idle before the next result does not end it", async () => {
    const { eng, events } = engine();
    state.received = [];
    const prompted = new Promise<void>((r) => (state.prompted = r));
    const turn = eng.send("do the tasks", []);
    await prompted;
    let finished = false;
    void turn.then(() => (finished = true));
    state.put!(toolUse("ag1", "Agent", { description: "research", prompt: "look", run_in_background: true }), toolResult("ag1"), ok);
    await tick();

    eng.steer("s1", "switch to the other plan");
    await tick();
    const pushed = state.received.map((m) => (m as { message: { content: string } }).message.content);
    expect(pushed.filter((t) => t.includes("switch to the other plan"))).toHaveLength(1);
    expect(events.filter((e) => e.t === "steered")).toEqual([{ t: "steered", id: "s1", text: "switch to the other plan" }]);

    state.put!(idle);
    await tick();
    expect(finished).toBe(false);

    state.put!(ok, notified("ag1"), idle);
    await turn;
    expect(events.filter((e) => e.t === "steered")).toHaveLength(1);
  });

  it("keeps tracking a subagent whose launch result comes before the backgrounding is confirmed", async () => {
    const { eng } = engine();
    let confirm!: (ok: boolean) => void;
    state.backgroundTasks = vi.fn(() => new Promise<boolean>((r) => (confirm = r)));
    const prompted = new Promise<void>((r) => (state.prompted = r));
    const turn = eng.send("do the tasks", []);
    await prompted;
    let finished = false;
    void turn.then(() => (finished = true));
    state.put!(toolUse("ag1", "Agent", { description: "research", prompt: "look" }));
    await tick();

    eng.steer("s1", "use the other API");
    state.put!(toolResult("ag1"));
    await tick();
    confirm(true);
    await tick();
    state.put!(ok);
    await tick();
    expect(finished).toBe(false);

    state.put!(notified("ag1"), ok, idle);
    await turn;
  });

  it("keeps a steer pending when backgrounding fails, without an unhandled rejection", async () => {
    const { eng } = engine();
    state.backgroundTasks = vi.fn(async () => {
      throw new Error("background tasks are disabled");
    });
    const prompted = new Promise<void>((r) => (state.prompted = r));
    const turn = eng.send("do the tasks", []);
    await prompted;
    const post = state.options!.hooks.PostToolUse[0].hooks[0] as Hook;
    const signal = new AbortController().signal;
    state.put!(toolUse("ag1", "Agent", { description: "research", prompt: "look" }));
    await tick();

    eng.steer("s1", "one more thing");
    await tick();
    const main = await post(toolDone(), "t2", { signal });
    expect(main.hookSpecificOutput?.additionalContext).toContain("one more thing");

    state.put!(toolResult("ag1"), ok);
    await turn;
  });

  it("lets the main agent use TaskStop", () => {
    const { eng } = engine();
    void eng.send("hi", []);
    expect(state.options!.tools).toContain("TaskStop");
  });
});
