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

describe("a picture in a tool's result", () => {
  const image = { type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } };
  const run = (name: string, input: Record<string, unknown>, content: unknown, parent: string | null = null) => {
    const kept: string[] = [];
    const m = new SdkMapper({ root: "C:/p", readNow: () => "", window: 1000, keep: (d) => (kept.push(d), `s1/${kept.length}.png`) });
    m.map({ type: "assistant", parent_tool_use_id: parent, message: { content: [{ type: "tool_use", id: "t1", name, input }] } } as never);
    const out = m.map({ type: "user", parent_tool_use_id: parent, message: { content: [{ type: "tool_result", tool_use_id: "t1", content }] } } as never);
    return { end: out.find((e) => e.t === "step_end"), out, kept };
  };

  it("is on the step that read it", () => {
    expect(run("Read", { file_path: "C:\\p\\docs\\a.png" }, [image]).end).toMatchObject({ ok: true, meta: "picture", detail: { kind: "read", path: "docs/a.png", lines: [], pics: ["s1/1.png"] } });
  });

  it("is on the step of the server that sent it, with its words", () => {
    const { end } = run("mcp__windows__Screenshot", {}, [{ type: "text", text: "Cursor: 1,2" }, image, image]);
    expect(end).toMatchObject({ ok: true, meta: "2 pictures", detail: { kind: "text", text: "Cursor: 1,2", pics: ["s1/1.png", "s1/2.png"] } });
  });

  it("is not kept twice: NovaCode's own screenshot has a card, a subagent's step has none to show it in", () => {
    expect(run("mcp__nova__browser_screenshot", {}, [{ type: "text", text: "ok" }, image]).kept).toEqual([]);
    const sub = run("Read", { file_path: "C:/p/a.png" }, [image], "ag");
    expect(sub.kept).toEqual([]);
    expect(sub.out).toContainEqual({ t: "sub", parent: "ag", line: expect.objectContaining({ kind: "read", state: "ok", meta: "picture" }) });
  });

  it("does not turn other files without numbered lines into empty ones", () => {
    expect(run("Read", { file_path: "C:/p/a.pdf" }, "PDF file read: C:/p/a.pdf (12KB)").end).toMatchObject({ meta: "done", detail: { kind: "text", text: "PDF file read: C:/p/a.pdf (12KB)" } });
    expect(run("Read", { file_path: "C:/p/a.txt" }, "<system-reminder>Warning: the file exists but the contents are empty.</system-reminder>").end).toMatchObject({ meta: "0 lines", detail: { kind: "read", path: "a.txt" } });
  });
});

describe("a command's output", () => {
  it("comes without the terminal's colour codes", () => {
    const m = mapper();
    m.map({ type: "assistant", parent_tool_use_id: null, message: { content: [{ type: "tool_use", id: "b1", name: "Bash", input: { command: "pnpm test" } }] } } as never);
    const out = m.map({ type: "user", parent_tool_use_id: null, message: { content: [{ type: "tool_result", tool_use_id: "b1", content: "\x1b[1m\x1b[32m✓\x1b[39m\x1b[22m a.test.ts\n" }] } } as never);
    expect(out.find((e) => e.t === "step_end")).toMatchObject({ detail: { kind: "run", output: "✓ a.test.ts" } });
  });
});
