// MCP servers on the SDK path: a server that failed to connect shows a failed connect step with a
// reconnect; reconnect calls the running query and shows the new status.

import { describe, expect, it, vi } from "vitest";
import type { AgentEvent } from "./protocol.ts";

type Msg = { type: string; message?: { content: unknown } };
type St = { name: string; status: string; error?: string };
const state: { status: St[]; afterReconnect: St[]; reconnectError?: string; reconnected: string[]; reply: () => unknown[] } = {
  status: [],
  afterReconnect: [],
  reconnected: [],
  reply: () => [],
};

vi.mock("@anthropic-ai/claude-agent-sdk", () => ({
  tool: (...a: unknown[]) => a,
  createSdkMcpServer: (o: unknown) => o,
  query: ({ prompt }: { prompt: AsyncIterable<Msg> }) => {
    const out: unknown[] = [{ type: "system", subtype: "init", session_id: "s1", mcp_servers: [] }];
    let wake: (() => void) | null = null;
    const put = (...ms: unknown[]) => (out.push(...ms), wake?.());
    void (async () => {
      for await (const _ of prompt) put(...state.reply());
    })();
    const gen = (async function* () {
      for (;;) {
        while (out.length) yield out.shift();
        await new Promise<void>((r) => (wake = r));
      }
    })();
    const aborted = { type: "result", subtype: "error_during_execution", is_error: true, errors: ["Request was aborted."], modelUsage: {} };
    return Object.assign(gen, {
      interrupt: async () => void put(aborted),
      setModel: async () => {},
      close: () => {},
      stopTask: async () => {},
      getContextUsage: async () => ({}),
      mcpServerStatus: async () => state.status,
      reconnectMcpServer: async (name: string) => {
        state.reconnected.push(name);
        if (state.reconnectError) throw new Error(state.reconnectError);
        state.status = state.afterReconnect;
      },
    });
  },
}));

const { SdkEngine, sdkServer } = await import("./sdk.ts");

const result = { type: "result", subtype: "success", is_error: false, result: "", modelUsage: {} };
const docs = { id: "docs", name: "Docs", type: "http", url: "http://localhost:9/mcp", env: {}, tools: {} };

function engine() {
  const events: AgentEvent[] = [];
  const eng = new SdkEngine({ provider: { id: "a", kind: "anthropic", key: "k" }, model: "m", window: 200_000, effort: "high", approvals: "full auto", root: ".", compactAt: 0.7, mcp: [docs] } as never, (e) => events.push(e));
  return { eng, events };
}

type StepEnd = Extract<AgentEvent, { t: "step_end" }>;
const stepEnds = (events: AgentEvent[]) => events.filter((e): e is StepEnd => e.t === "step_end");
const steps = (events: AgentEvent[]) => events.filter((e) => e.t === "step");

describe("MCP connect steps on the SDK path", () => {
  it.runIf(process.platform === "win32")("does not let cmd take a server's program from the project folder", () => {
    const env = sdkServer({ id: "x", name: "X", type: "stdio", command: "cmd", args: ["/c", "npx"], env: {}, secrets: [], tools: {} }).env;
    expect(env).toHaveProperty("NoDefaultCurrentDirectoryInExePath", "1");
  });

  it("shows a failed connect step with its error and a reconnect for a server that failed", async () => {
    state.status = [{ name: "docs", status: "failed", error: "spawn failed" }];
    state.reply = () => [result];
    const { eng, events } = engine();
    await eng.send("hello", []);
    await vi.waitFor(() => expect(stepEnds(events)).toHaveLength(1));
    expect(steps(events)[0]).toMatchObject({ kind: "mcp", target: "connect Docs" });
    expect(stepEnds(events)[0]).toMatchObject({ ok: false, meta: "error", reconnect: "docs", detail: { kind: "text", text: "spawn failed" } });
  });

  it("shows nothing for a server that connected", async () => {
    state.status = [{ name: "docs", status: "connected" }];
    state.reply = () => [result];
    const { eng, events } = engine();
    await eng.send("hello", []);
    await new Promise((r) => setTimeout(r, 20));
    expect(steps(events)).toEqual([]);
  });

  it("reconnect calls the running query and shows the new status", async () => {
    state.status = [{ name: "docs", status: "failed", error: "spawn failed" }];
    state.afterReconnect = [{ name: "docs", status: "connected" }];
    state.reconnectError = undefined;
    state.reconnected = [];
    state.reply = () => [result];
    const { eng, events } = engine();
    await eng.send("hello", []);
    await vi.waitFor(() => expect(stepEnds(events)).toHaveLength(1));
    await eng.mcpReconnect("docs");
    expect(state.reconnected).toEqual(["docs"]);
    expect(stepEnds(events)).toHaveLength(2);
    expect(stepEnds(events)[1]).toMatchObject({ ok: true, meta: "connected" });
    expect(stepEnds(events)[1].reconnect).toBeUndefined();
  });

  it("a reconnect that throws shows a failed step with the error", async () => {
    state.status = [{ name: "docs", status: "failed", error: "spawn failed" }];
    state.reconnectError = "still down";
    state.reconnected = [];
    state.reply = () => [result];
    const { eng, events } = engine();
    await eng.send("hello", []);
    await vi.waitFor(() => expect(stepEnds(events)).toHaveLength(1));
    await eng.mcpReconnect("docs");
    expect(stepEnds(events)[1]).toMatchObject({ ok: false, reconnect: "docs", detail: { kind: "text", text: "still down" } });
  });

  it("reconnect does nothing for a server the session does not use", async () => {
    state.reconnected = [];
    state.reconnectError = undefined;
    state.reply = () => [result];
    const { eng } = engine();
    await eng.send("hello", []);
    await eng.mcpReconnect("nope");
    expect(state.reconnected).toEqual([]);
  });
});
