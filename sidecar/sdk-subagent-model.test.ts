// Subagents on the SDK path: a subagent call that names no model runs on the session's
// subagent model; a model the call names is kept. The role and approvals still decide the call.

import { describe, expect, it } from "vitest";
import { SdkEngine } from "./sdk.ts";

const agent = (input: Record<string, unknown> = {}) => ({ hook_event_name: "PreToolUse", tool_name: "Agent", tool_input: { description: "research", prompt: "look", ...input }, tool_use_id: "a1" });
const signal = () => ({ signal: new AbortController().signal }) as never;
const noSubagents = { subagents: false, tools: { edit: true, shell: true, read: true, browser: true, mcp: "all" }, comments: true };

function engine(subagentModel?: "haiku" | "sonnet" | "opus" | null, role?: unknown) {
  return new SdkEngine({ provider: { id: "a", kind: "anthropic", key: "k" }, model: "m", window: 1000, effort: "high", approvals: "full auto", root: ".", compactAt: 0.85, subagentModel, role } as never, () => {});
}

describe("subagent model", () => {
  it("a subagent call that names no model runs on the subagent model, and the normal flow decides it", async () => {
    const out = await engine("haiku").preToolUse(agent() as never, "a1", signal());
    expect(out).toEqual({ hookSpecificOutput: { hookEventName: "PreToolUse", updatedInput: { description: "research", prompt: "look", model: "haiku" } } });
  });

  it("a role that forbids subagents still refuses the call, with the model set", async () => {
    const out = await engine("haiku", noSubagents).preToolUse(agent() as never, "a1", signal());
    expect(out).toMatchObject({ hookSpecificOutput: { permissionDecision: "deny", permissionDecisionReason: expect.stringContaining("cannot start subagents") } });
  });

  it("a model the call names is kept", async () => {
    const out = await engine("haiku").preToolUse(agent({ model: "opus" }) as never, "a1", signal());
    expect((out as { hookSpecificOutput?: { updatedInput?: unknown } }).hookSpecificOutput?.updatedInput).toBeUndefined();
  });

  it("without a subagent model the call is left alone", async () => {
    const out = await engine().preToolUse(agent() as never, "a1", signal());
    expect((out as { hookSpecificOutput?: { updatedInput?: unknown } }).hookSpecificOutput?.updatedInput).toBeUndefined();
  });

  it("null means the main model: the call is left alone", async () => {
    const out = await engine(null).preToolUse(agent() as never, "a1", signal());
    expect((out as { hookSpecificOutput?: { updatedInput?: unknown } }).hookSpecificOutput?.updatedInput).toBeUndefined();
  });

  it("set changes the subagent model at any time", async () => {
    const eng = engine("haiku");
    eng.set({ subagentModel: "sonnet" });
    const out = await eng.preToolUse(agent() as never, "a1", signal());
    expect(out).toMatchObject({ hookSpecificOutput: { updatedInput: { model: "sonnet" } } });
  });
});
