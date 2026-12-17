// SDK messages become NovaCode events: the foreground subagent calls still waiting, and
// the background subagents' steps that end with their task notification.

import { describe, expect, it } from "vitest";
import { SdkMapper } from "./sdkmap.ts";

const mapper = () => new SdkMapper({ root: ".", readNow: () => "", window: 1000 });
const agentCall = (id: string, input: Record<string, unknown> = {}) => ({ type: "assistant", parent_tool_use_id: null, message: { content: [{ type: "tool_use", id, name: "Agent", input: { description: "research", prompt: "look", ...input } }] } });
const agentReturn = (id: string) => ({ type: "user", parent_tool_use_id: null, message: { content: [{ type: "tool_result", tool_use_id: id, content: "done" }] } });
const notified = (id: string) => ({ type: "system", subtype: "task_notification", task_id: `task-${id}`, tool_use_id: id, status: "completed", summary: "done", output_file: "" });
const result = { type: "result", subtype: "success", is_error: false, result: "", modelUsage: {} };

describe("foreground subagent calls", () => {
  it("a turn's result forgets a foreground call that never returned", () => {
    const m = mapper();
    m.map(agentCall("a1") as never);
    expect(m.foreground()).toEqual(["a1"]);
    m.map(result as never);
    expect(m.foreground()).toEqual([]);
  });

  it("a subagent's task notification forgets its call", () => {
    const m = mapper();
    m.map(agentCall("a2") as never);
    m.markBackground("a2");
    m.map(notified("a2") as never);
    expect(m.foreground()).toEqual([]);
    expect(m.background()).toEqual([]);
  });
});

describe("a subagent backgrounded after its result", () => {
  it("its task notification ends the background run without a second step end", () => {
    const m = mapper();
    m.map(agentCall("a3") as never);
    const back = m.map(agentReturn("a3") as never);
    expect(back.filter((e) => e.t === "step_end")).toHaveLength(1);
    m.markBackground("a3");
    expect(m.background()).toHaveLength(1);
    const out = m.map(notified("a3") as never);
    expect(out.filter((e) => e.t === "step_end")).toEqual([]);
    expect(m.background()).toEqual([]);
  });
});

describe("usage", () => {
  it("reports the prompt tokens the model call read from the cache", () => {
    const m = mapper();
    const call = { type: "assistant", parent_tool_use_id: null, message: { content: [{ type: "text", text: "hi" }], usage: { input_tokens: 10, cache_read_input_tokens: 700, cache_creation_input_tokens: 90 } } };
    expect(m.map(call as never)).toContainEqual({ t: "usage", usage: expect.objectContaining({ context: 800, cached: 700 }) });
  });
});
