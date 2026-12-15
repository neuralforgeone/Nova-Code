// A message sent while the agent works reaches the main agent, not a subagent: the SDK runs
// the PostToolUse hook for a subagent's tools too, marked with `agent_id`.

import { describe, expect, it, vi } from "vitest";
import type { AgentEvent } from "./protocol.ts";

type Hook = (input: Record<string, unknown>, id: string, o: { signal: AbortSignal }) => Promise<{ hookSpecificOutput?: { additionalContext?: string } }>;
const state: { options?: Record<string, any>; prompted?: () => void; put?: (...m: unknown[]) => void } = {};

vi.mock("@anthropic-ai/claude-agent-sdk", () => ({
  tool: (...a: unknown[]) => a,
  createSdkMcpServer: (o: unknown) => o,
  query: ({ prompt, options }: { prompt: AsyncIterable<unknown>; options: Record<string, unknown> }) => {
    state.options = options;
    const out: unknown[] = [];
    let wake: (() => void) | null = null;
    state.put = (...ms) => (out.push(...ms), wake?.());
    void (async () => {
      for await (const _ of prompt) state.prompted?.();
    })();
    const gen = (async function* () {
      for (;;) {
        while (out.length) yield out.shift();
        await new Promise<void>((r) => (wake = r));
      }
    })();
    return Object.assign(gen, { interrupt: async () => {}, setModel: async () => {}, close: () => {}, stopTask: async () => {}, getContextUsage: async () => ({}) });
  },
}));

const { SdkEngine } = await import("./sdk.ts");

const ok = { type: "result", subtype: "success", is_error: false, result: "", modelUsage: {} };
const toolDone = (agent?: string) => ({ hook_event_name: "PostToolUse", tool_name: "Bash", tool_input: { command: "ls" }, tool_response: "", tool_use_id: "t1", session_id: "s", transcript_path: "", cwd: "", ...(agent ? { agent_id: agent } : {}) });

describe("steering with subagents", () => {
  it("keeps a steer message from a subagent's tool step and gives it to the main agent's next one", async () => {
    const events: AgentEvent[] = [];
    const eng = new SdkEngine({ provider: { id: "a", kind: "anthropic", key: "k" }, model: "m", window: 200_000, effort: "high", approvals: "full auto", root: ".", compactAt: 0.85 } as never, (e) => events.push(e));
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
});
