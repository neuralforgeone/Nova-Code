// A steer with images goes into the running turn as a user message with the picture, and is
// reported as steered once the agent's step takes it.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AgentEvent, ImageRef } from "./protocol.ts";

const state: {
  options?: Record<string, any>;
  prompted?: () => void;
  gate?: Promise<void>;
  put?: (...m: unknown[]) => void;
  received: any[];
} = { received: [] };

vi.mock("@anthropic-ai/claude-agent-sdk", () => ({
  tool: (...a: unknown[]) => a,
  createSdkMcpServer: (o: unknown) => o,
  query: ({ prompt, options }: { prompt: AsyncIterable<unknown>; options: Record<string, unknown> }) => {
    state.options = options;
    const out: unknown[] = [];
    let wake: (() => void) | null = null;
    state.put = (...ms) => (out.push(...ms), wake?.());
    const gate = state.gate;
    state.gate = undefined;
    void (async () => {
      await gate;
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
      backgroundTasks: async () => true,
    });
  },
}));

const { SdkEngine } = await import("./sdk.ts");

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const REF: ImageRef = { file: "s1/1700000000000.png", mime: "image/png", name: "shot.png" };
const ok = { type: "result", subtype: "success", is_error: false, result: "", modelUsage: {} };
const tick = () => new Promise((r) => setTimeout(r, 20));

let tmp = "";
let oldData: string | undefined;
beforeAll(() => {
  tmp = mkdtempSync(path.join(os.tmpdir(), "nova-steer-img-"));
  oldData = process.env.NOVA_DATA_DIR;
  process.env.NOVA_DATA_DIR = path.join(tmp, "agent");
  mkdirSync(path.join(tmp, "chats", "images", "s1"), { recursive: true });
  writeFileSync(path.join(tmp, "chats", "images", "s1", "1700000000000.png"), PNG);
});
afterAll(() => {
  if (oldData === undefined) delete process.env.NOVA_DATA_DIR;
  else process.env.NOVA_DATA_DIR = oldData;
  rmSync(tmp, { recursive: true, force: true });
});

function engine() {
  const events: AgentEvent[] = [];
  const eng = new SdkEngine({ provider: { id: "a", kind: "anthropic", key: "k" }, model: "m", window: 200_000, effort: "high", approvals: "full auto", root: ".", compactAt: 0.85 } as never, (e) => events.push(e));
  return { eng, events };
}

describe("steering with images", () => {
  it("reaches the model with its picture, and is reported as steered once a step takes it", async () => {
    const { eng, events } = engine();
    const prompted = new Promise<void>((r) => (state.prompted = r));
    const turn = eng.send("do the tasks", []);
    await prompted;

    expect(eng.steer("s1", "what is wrong here?", [REF])).toBe(true);
    await tick();
    const pushed = state.received.at(-1);
    const blocks = pushed.message.content as { type: string; text?: string }[];
    expect(blocks.some((b) => b.type === "image")).toBe(true);
    expect(blocks.some((b) => b.text === "what is wrong here?")).toBe(true);
    expect(events.some((e) => e.t === "steered")).toBe(false);

    state.put!({ type: "assistant", message: { content: [{ type: "text", text: "ok" }] }, parent_tool_use_id: null, user_message_uuids: [pushed.uuid] });
    await tick();
    expect(events.filter((e) => e.t === "steered")).toEqual([{ t: "steered", id: "s1", text: "what is wrong here?" }]);

    state.put!(ok);
    await turn;
  });

  it("withdraws an image steer the agent never took, so the app re-queues it once", async () => {
    let open!: () => void;
    state.gate = new Promise<void>((r) => (open = r));
    const { eng, events } = engine();
    const turn = eng.send("do the tasks", []);
    await tick();
    expect(eng.steer("s2", "withdrawn marker", [REF])).toBe(true);
    await tick();
    eng.interrupt();
    state.put!(ok);
    await turn;
    open();
    await tick();
    expect(events.some((e) => e.t === "steered")).toBe(false);
    expect(events.at(-1)).toEqual({ t: "done", reason: "interrupted" });
    expect(state.received.some((m) => JSON.stringify(m).includes("withdrawn marker"))).toBe(false);
  });

  it("reports an image steer the agent read as steered when the turn stops before its ack", async () => {
    const { eng, events } = engine();
    const prompted = new Promise<void>((r) => (state.prompted = r));
    const turn = eng.send("do the tasks", []);
    await prompted;
    expect(eng.steer("s4", "read before stop", [REF])).toBe(true);
    await tick();
    eng.interrupt();
    state.put!(ok);
    await turn;
    expect(events.filter((e) => e.t === "steered")).toEqual([{ t: "steered", id: "s4", text: "read before stop" }]);
    expect(events.at(-1)).toEqual({ t: "done", reason: "interrupted" });
  });

  it("reports an image steer the agent read as steered when the engine goes idle unacknowledged", async () => {
    const { eng, events } = engine();
    const prompted = new Promise<void>((r) => (state.prompted = r));
    const turn = eng.send("do the tasks", []);
    await prompted;
    expect(eng.steer("s3", "read this?", [REF])).toBe(true);
    await tick();
    state.put!({ type: "system", subtype: "session_state_changed", state: "idle" }, ok);
    await turn;
    expect(events.filter((e) => e.t === "steered")).toEqual([{ t: "steered", id: "s3", text: "read this?" }]);
    expect(events.at(-1)).toEqual({ t: "done", reason: "end" });
  });
});
