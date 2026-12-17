// The SDK path keeps the context inside the window: the engine's own auto-compact runs
// between steps at NovaCode's compactAt, and a "prompt is too long" turn is compacted
// and goes on once by itself.

import { describe, expect, it, vi } from "vitest";
import type { AgentEvent } from "./protocol.ts";

type Msg = { type: string; message?: { content: unknown } };
const state: { options?: Record<string, any>; prompts: string[]; reply: (text: string, n: number) => unknown[] } = { prompts: [], reply: () => [] };

vi.mock("@anthropic-ai/claude-agent-sdk", () => ({
  tool: (...a: unknown[]) => a,
  createSdkMcpServer: (o: unknown) => o,
  query: ({ prompt, options }: { prompt: AsyncIterable<Msg>; options: Record<string, unknown> }) => {
    state.options = options;
    // Replies go through a queue, so Stop can end a turn that is still waiting.
    const out: unknown[] = [];
    let wake: (() => void) | null = null;
    const put = (...ms: unknown[]) => (out.push(...ms), wake?.());
    void (async () => {
      for await (const m of prompt) {
        const c = m.message?.content;
        const text = typeof c === "string" ? c : Array.isArray(c) ? c.map((p: { text?: string }) => p.text ?? "").join("") : "";
        state.prompts.push(text);
        put(...state.reply(text, state.prompts.length));
      }
    })();
    const gen = (async function* () {
      for (;;) {
        while (out.length) yield out.shift();
        await new Promise<void>((r) => (wake = r));
      }
    })();
    const aborted = { type: "result", subtype: "error_during_execution", is_error: true, errors: ["Request was aborted."], modelUsage: {} };
    return Object.assign(gen, { interrupt: async () => void put(aborted), setModel: async () => {}, close: () => {}, stopTask: async () => {}, getContextUsage: async () => ({}) });
  },
}));

const { SdkEngine } = await import("./sdk.ts");

const ok = { type: "result", subtype: "success", is_error: false, result: "", modelUsage: {} };
const say = (t: string) => ({ type: "assistant", parent_tool_use_id: null, message: { content: [{ type: "text", text: t }] } });
const tooLong = { type: "result", subtype: "success", is_error: true, result: "Prompt is too long: 212000 tokens > 200000 maximum", modelUsage: {} };
const boundary = { type: "system", subtype: "compact_boundary", compact_metadata: { trigger: "manual", pre_tokens: 199000, post_tokens: 20000 } };

function engine() {
  const events: AgentEvent[] = [];
  const eng = new SdkEngine({ provider: { id: "a", kind: "anthropic", key: "k" }, model: "m", window: 200_000, effort: "high", approvals: "full auto", root: ".", compactAt: 0.7 } as never, (e) => events.push(e));
  return { eng, events };
}

describe("SDK compaction", () => {
  it("turns the engine's own auto-compact on at compactAt, so it compacts between steps", async () => {
    state.prompts = [];
    state.reply = () => [say("hi"), ok];
    const { eng } = engine();
    await eng.send("hello", []);
    expect(state.options?.settings).toMatchObject({ autoCompactEnabled: true });
    expect(state.options?.env.CLAUDE_AUTOCOMPACT_PCT_OVERRIDE).toBe("70");
    expect(state.options?.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW).toBe("200000");
  });

  it("compacts at compactAt of the model's whole window, not of the CLI's 400K auto window or one set in the environment", async () => {
    state.reply = () => [say("hi"), ok];
    const start = (model: string, window: number, env?: Record<string, string>) => {
      const eng = new SdkEngine({ provider: { id: "a", kind: "anthropic", key: "k" }, model, window, effort: "high", approvals: "full auto", root: ".", compactAt: 0.85, ...(env ? { env: { vars: env } } : {}) } as never, () => {});
      return eng;
    };
    await start("claude-opus-5-5", 1_000_000, { CLAUDE_CODE_AUTO_COMPACT_WINDOW: "400000" }).send("hello", []);
    expect(state.options?.env).toMatchObject({ CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: "85", CLAUDE_CODE_AUTO_COMPACT_WINDOW: "1000000" });
    // A model whose window was never detected (NovaCode falls back to 128K) still gets its Claude window.
    await start("claude-opus-5-5", 128_000).send("hello", []);
    expect(state.options?.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW).toBe("1000000");
    await start("claude-sonnet-4-5", 128_000).send("hello", []);
    expect(state.options?.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW).toBe("200000");
  });

  it("a model switch to another window starts the CLI again with that window", async () => {
    state.reply = () => [say("hi"), ok];
    const eng = new SdkEngine({ provider: { id: "a", kind: "anthropic", key: "k" }, model: "claude-sonnet-4-5", window: 200_000, effort: "high", approvals: "full auto", root: ".", compactAt: 0.85 } as never, () => {});
    await eng.send("one", []);
    expect(state.options?.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW).toBe("200000");
    eng.set({ model: "claude-opus-5-5", window: 1_000_000 });
    await eng.send("two", []);
    expect(state.options?.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW).toBe("1000000");
  });

  it("a turn the provider refuses as too long is compacted and goes on once, with no error shown", async () => {
    state.prompts = [];
    state.reply = (text) => (text === "/compact" ? [boundary, ok] : text.startsWith("The conversation was compacted") ? [say("Picked up from the summary."), ok] : [tooLong]);
    const { eng, events } = engine();
    await eng.send("keep going", []);
    expect(state.prompts).toEqual(["keep going", "/compact", expect.stringMatching(/^The conversation was compacted/)]);
    expect(events.filter((e) => e.t === "error")).toEqual([]);
    expect(events.some((e) => e.t === "compacted")).toBe(true);
    expect(events.at(-1)).toEqual({ t: "done", reason: "end" });
  });

  it("Stop during the compaction after an overflow stops the run; nothing more is sent", async () => {
    state.prompts = [];
    // The /compact never finishes by itself.
    state.reply = (text) => (text === "/compact" ? [] : [tooLong]);
    const { eng, events } = engine();
    const p = eng.send("keep going", []);
    await new Promise((r) => setTimeout(r, 30));
    eng.interrupt();
    await p;
    expect(state.prompts).toEqual(["keep going", "/compact"]);
    expect(events.at(-1)).toEqual({ t: "done", reason: "interrupted" });
  });

  it("a /compact that overflows too says so once", async () => {
    state.prompts = [];
    state.reply = () => [tooLong];
    const { eng, events } = engine();
    await eng.send("go", []);
    expect(state.prompts).toEqual(["go", "/compact"]);
    expect(events.filter((e) => e.t === "error")).toEqual([expect.objectContaining({ message: expect.stringMatching(/compacting it failed/) })]);
    expect(events.at(-1)).toEqual({ t: "done", reason: "error" });
  });

  it("a turn the engine started by itself that overflows is compacted and goes on once too", async () => {
    state.prompts = [];
    state.reply = (text) => (text === "/compact" ? [boundary, ok] : [say("Picked up."), ok]);
    const { eng, events } = engine();
    await eng.send("start", []);
    const e = eng as unknown as { wake(): void; pump: unknown; turn: { done(): void } | null; emit(x: AgentEvent): void; overflowed: string | null };
    // The engine answers on its own, and that answer no longer fits.
    e.wake();
    e.overflowed = "Prompt is too long: 212000 tokens > 200000 maximum";
    e.turn!.done();
    await new Promise((r) => setTimeout(r, 50));
    expect(state.prompts.slice(1)).toEqual(["/compact", expect.stringMatching(/^The conversation was compacted/)]);
    expect(events.filter((x) => x.t === "error")).toEqual([]);
    expect(events.at(-1)).toEqual({ t: "done", reason: "end" });
  });

  it("a second refusal after compacting shows the error and ends the turn", async () => {
    state.prompts = [];
    state.reply = (text) => (text === "/compact" ? [boundary, ok] : [tooLong]);
    const { eng, events } = engine();
    await eng.send("keep going", []);
    expect(state.prompts).toHaveLength(3);
    expect(events.filter((e) => e.t === "error")).toEqual([expect.objectContaining({ message: expect.stringMatching(/Prompt is too long/) })]);
    expect(events.at(-1)).toEqual({ t: "done", reason: "error" });
  });
});

describe("SDK compaction after a turn", () => {
  const big = { type: "assistant", parent_tool_use_id: null, message: { content: [{ type: "text", text: "hi" }], usage: { input_tokens: 150_000 } } };

  it("Stop during the compaction that follows a turn ends the run as interrupted", async () => {
    state.prompts = [];
    // The turn leaves the context past compactAt; the /compact never finishes by itself.
    state.reply = (text) => (text === "/compact" ? [] : [big, ok]);
    const { eng, events } = engine();
    const p = eng.send("hello", []);
    await new Promise((r) => setTimeout(r, 30));
    eng.interrupt();
    await p;
    expect(state.prompts).toEqual(["hello", "/compact"]);
    expect(events.at(-1)).toEqual({ t: "done", reason: "interrupted" });
  });

  it("a compaction that fails after a turn ends the run as an error", async () => {
    state.prompts = [];
    const failed = { type: "result", subtype: "error_during_execution", is_error: true, errors: ["compaction broke"], modelUsage: {} };
    state.reply = (text) => (text === "/compact" ? [failed] : [big, ok]);
    const { eng, events } = engine();
    await eng.send("hello", []);
    expect(events.filter((e) => e.t === "error")).toHaveLength(1);
    expect(events.at(-1)).toEqual({ t: "done", reason: "error" });
  });

  it("Stop while the stop hooks run ends the run as interrupted", async () => {
    state.prompts = [];
    state.reply = () => [say("done"), ok];
    const events: AgentEvent[] = [];
    const hooks = [{ id: "h", event: "stop", matcher: "", command: 'node -e "setTimeout(function(){},20000)"', timeout: 20, source: "global" }];
    const eng = new SdkEngine({ provider: { id: "a", kind: "anthropic", key: "k" }, model: "m", window: 200_000, effort: "high", approvals: "full auto", root: ".", compactAt: 0.7, hooks } as never, (e) => events.push(e));
    const t0 = Date.now();
    setTimeout(() => eng.interrupt(), 800);
    await eng.send("hello", []);
    expect(Date.now() - t0).toBeLessThan(8000);
    expect(events.at(-1)).toEqual({ t: "done", reason: "interrupted" });
  }, 30_000);
});

describe("SDK pre-turn hooks", () => {
  it("Stop during a prompt-submit hook ends the turn as stopped, and nothing reaches the model", async () => {
    state.prompts = [];
    state.reply = () => [say("should not run"), ok];
    const events: AgentEvent[] = [];
    const hooks = [{ id: "h", event: "prompt_submit", matcher: "", command: 'node -e "setTimeout(function(){},20000)"', timeout: 20, source: "global" }];
    const eng = new SdkEngine({ provider: { id: "a", kind: "anthropic", key: "k" }, model: "m", window: 200_000, effort: "high", approvals: "full auto", root: ".", compactAt: 0.7, hooks } as never, (e) => events.push(e));
    const t0 = Date.now();
    setTimeout(() => eng.interrupt(), 800);
    await eng.send("hello", []);
    expect(Date.now() - t0).toBeLessThan(8000);
    expect(state.prompts).toEqual([]);
    expect(events.at(-1)).toEqual({ t: "done", reason: "interrupted" });
  }, 30_000);
});

describe("SDK Stop before the turn", () => {
  it("Stop while before-tool hooks run denies the call: the hooks after it were skipped", async () => {
    const hooks = [1, 2].map((n) => ({ id: `h${n}`, event: "before_tool", matcher: "", command: 'node -e "setTimeout(function(){},20000)"', timeout: 20, source: "global" }));
    const eng = new SdkEngine({ provider: { id: "a", kind: "anthropic", key: "k" }, model: "m", window: 200_000, effort: "high", approvals: "full auto", root: ".", compactAt: 0.7, hooks } as never, () => {});
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 800);
    const r = (await eng.preToolUse({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "rm -rf build" }, tool_use_id: "t1" } as never, "t1", { signal: ac.signal })) as { hookSpecificOutput?: { permissionDecision?: string } };
    expect(r.hookSpecificOutput?.permissionDecision).toBe("deny");
  }, 30_000);

  it("Stop while the engine opens sends nothing and keeps the carried-over thread for the next message", async () => {
    state.prompts = [];
    state.reply = () => [say("ok"), ok];
    const events: AgentEvent[] = [];
    const eng = new SdkEngine({ provider: { id: "a", kind: "anthropic", key: "k" }, model: "m", window: 200_000, effort: "high", approvals: "full auto", root: ".", compactAt: 0.7, carry: "User: earlier work" } as never, (e) => events.push(e));
    const inner = eng as unknown as { open(): Promise<void> };
    const open = inner.open.bind(eng);
    inner.open = async () => {
      await new Promise((r) => setTimeout(r, 300));
      await open();
    };
    setTimeout(() => eng.interrupt(), 50);
    await eng.send("first", []);
    expect(state.prompts).toEqual([]);
    expect(events.at(-1)).toEqual({ t: "done", reason: "interrupted" });
    await eng.send("second", []);
    expect(state.prompts).toHaveLength(1);
    expect(state.prompts[0]).toContain("User: earlier work");
  });
});

describe("SDK Stop during a restart", () => {
  it("Stop while the engine opens again for a changed setting sends nothing", async () => {
    state.prompts = [];
    state.reply = () => [say("ok"), ok];
    const events: AgentEvent[] = [];
    const eng = new SdkEngine({ provider: { id: "a", kind: "anthropic", key: "k" }, model: "m", window: 200_000, effort: "high", approvals: "full auto", root: ".", compactAt: 0.7 } as never, (e) => events.push(e));
    await eng.send("first", []);
    eng.set({ compactAt: 0.5 });
    const inner = eng as unknown as { open(): Promise<void> };
    const open = inner.open.bind(eng);
    inner.open = async () => {
      await new Promise((r) => setTimeout(r, 300));
      await open();
    };
    setTimeout(() => eng.interrupt(), 50);
    await eng.send("second", []);
    expect(state.prompts).toEqual(["first"]);
    expect(events.at(-1)).toEqual({ t: "done", reason: "interrupted" });
  });

  it("Stop while the engine opens again for a /compact sends nothing", async () => {
    state.prompts = [];
    state.reply = () => [say("ok"), ok];
    const eng = new SdkEngine({ provider: { id: "a", kind: "anthropic", key: "k" }, model: "m", window: 200_000, effort: "high", approvals: "full auto", root: ".", compactAt: 0.7 } as never, () => {});
    await eng.send("first", []);
    eng.set({ compactAt: 0.5 });
    const inner = eng as unknown as { open(): Promise<void> };
    const open = inner.open.bind(eng);
    inner.open = async () => {
      await new Promise((r) => setTimeout(r, 300));
      await open();
    };
    setTimeout(() => eng.interrupt(), 50);
    await eng.compact(false).catch(() => {});
    expect(state.prompts).toEqual(["first"]);
  });
});
