// Tests for the project_map tool and file notes in both engines. The Claude SDK is a fake.

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentEvent, RoleSpec, StartOptions } from "./protocol.ts";

type Tool = [name: string, description: string, shape: Record<string, unknown>, run: (args: Record<string, unknown>) => Promise<{ content: { text: string }[]; isError?: boolean }>];
const sdk: { options?: { allowedTools?: string[]; mcpServers?: { nova?: { tools: Tool[] } }; systemPrompt?: { append: string } } } = {};
vi.mock("@anthropic-ai/claude-agent-sdk", () => ({
  tool: (...a: unknown[]) => a,
  createSdkMcpServer: (o: unknown) => o,
  query: ({ prompt, options }: { prompt: AsyncIterable<never>; options: never }) => {
    sdk.options = options;
    const gen = (async function* () {
      for await (const m of prompt) {
        void m;
        yield { type: "result", subtype: "success", is_error: false, result: "", modelUsage: {} };
        yield { type: "system", subtype: "session_state_changed", state: "idle" };
      }
    })();
    return Object.assign(gen, { interrupt: async () => {}, setModel: async () => {}, close: () => {}, stopTask: async () => {}, getContextUsage: async () => ({}), mcpServerStatus: async () => [] });
  },
}));

const { Guide } = await import("./guide.ts");
const { ProjectMap } = await import("./map.ts");
const { MemoryStore, memoryFor } = await import("./memory.ts");
const { NativeEngine } = await import("./native.ts");
const { SdkEngine } = await import("./sdk.ts");
const { SdkMapper } = await import("./sdkmap.ts");
type ChatModel = import("./native.ts").ChatModel;
type Chunk = import("./native.ts").Chunk;

const NOTES = "Notes about these files, saved by the user or in earlier sessions:";
const PLAN: RoleSpec = { id: "plan", name: "Plan", prompt: "", tools: { read: true, edit: false, shell: false, browser: false, mcp: [] }, subagents: false, comments: false };
let dir = "";
let root = "";
let events: AgentEvent[] = [];
const store = () => new MemoryStore(path.join(dir, "data"), root);

beforeEach(async () => {
  dir = mkdtempSync(path.join(tmpdir(), "nova-guide2-"));
  root = path.join(dir, "project");
  mkdirSync(path.join(root, "src"), { recursive: true });
  vi.stubEnv("NOVA_DATA_DIR", path.join(dir, "data", "agent"));
  writeFileSync(path.join(root, "src/basket.ts"), "// The shopping basket.\nexport function addToBasket() {}\n");
  writeFileSync(path.join(root, "src/price.ts"), "// What an item costs.\nexport function priceOf() {}\n");
  execFileSync("git", ["init", "-q"], { cwd: root });
  await store().save("project", { name: "Basket limit", description: "limit", type: "project", body: "At most 50 items.", files: ["src/basket.ts"] });
  await store().save("project", { name: "Uses pnpm", description: "pnpm only", type: "feedback", body: "pnpm" });
  events = [];
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

const start = (o: Partial<StartOptions> = {}): StartOptions => ({ provider: { id: "a", kind: "anthropic", key: "k" }, model: "m", window: 100_000, effort: "high", approvals: "ask", root, compactAt: 0.85, map: { project: root }, memory: { project: root, read: true, write: true }, ...o });
const rows = () => events.flatMap((e) => (e.t === "step" && e.kind === "map" ? [{ target: e.target, end: events.find((x) => x.t === "step_end" && x.id === e.id) }] : []));

describe("NovaCode's own loop", () => {
  const seen: { system: string; tools: string[]; messages: { role: string; content: string }[] }[] = [];
  /** A model that makes these calls one per step, then says ok. */
  async function run(calls: [name: string, args: Record<string, unknown>][], o: Partial<StartOptions> = {}, guided = true) {
    seen.length = 0;
    let n = 0;
    const model: ChatModel = {
      async *stream(r): AsyncIterable<Chunk> {
        seen.push({ system: r.messages[0].content, tools: r.tools.map((t) => t.name), messages: r.messages.map((m) => ({ role: m.role, content: m.content })) });
        const c = calls[n++];
        if (c) yield { type: "tool_call", call: { id: `c${n}`, name: c[0], args: c[1] } };
        else yield { type: "text", delta: "ok" };
      },
    };
    const s = start(o);
    const e = new NativeEngine(model, { model: "m", window: 100_000, effort: "high", approvals: "full auto", root, compactAt: 0.85, env: {}, memory: memoryFor(s), role: s.role, ...(guided ? { guide: new Guide(s) } : {}) }, (x) => events.push(x));
    await e.send("go", []);
    expect(events.filter((x) => x.t === "error")).toEqual([]);
  }

  it("tells the model about a file it read before its next step, once, and shows it", async () => {
    await run([["read_file", { path: "src/basket.ts" }], ["read_file", { path: "src/basket.ts" }], ["read_file", { path: "src/price.ts" }]]);
    const told = seen.map((s) => s.messages.filter((m) => m.content.startsWith(NOTES)).length);
    expect(told).toEqual([0, 1, 1, 1]);
    const [, second] = seen;
    // After the tool result, so calls and results stay together.
    expect(second.messages.slice(-2).map((m) => m.role)).toEqual(["tool", "user"]);
    expect(second.messages.at(-1)!.content).toContain("- Basket limit (project, about src/basket.ts): At most 50 items.");
    expect(rows()).toMatchObject([{ target: "1 note", end: { ok: true, meta: expect.stringMatching(/^about \d+ tokens$/), detail: { kind: "text", text: second.messages.at(-1)!.content } } }]);
  });

  it("has project_map in every role, without asking, and shows the answer as a map row", async () => {
    await run([["project_map", { about: "src/basket.ts" }]], { role: PLAN });
    expect(seen[0].tools).toContain("project_map");
    expect(seen[1].messages.at(-1)).toMatchObject({ role: "tool" });
    expect(seen[1].messages.at(-1)!.content).toContain("src/basket.ts (2 lines): The shopping basket\nnames: addToBasket:2\n\n" + NOTES);
    expect(rows()).toMatchObject([{ target: "src/basket.ts", end: { ok: true, detail: { kind: "text" } } }]);
    expect(events.some((e) => e.t === "approval")).toBe(false);
  });

  it("says so when the map cannot be read, and goes on", async () => {
    vi.spyOn(ProjectMap.prototype, "at").mockRejectedValue(new Error("disk on fire"));
    await run([["project_map", { about: "src" }]]);
    expect(seen[1].messages.at(-1)!.content).toBe("Error: the project map could not be read: disk on fire");
    expect(rows()).toMatchObject([{ target: "src", end: { ok: false, meta: "failed" } }]);
  });

  it("leaves notes on files out of the memory index, and has them there when the map is off", async () => {
    await run([]);
    expect(seen[0].system).toContain("- Uses pnpm (feedback, project): pnpm only");
    expect(seen[0].system).toContain("- 1 more is about certain files and comes with those files.");
    expect(seen[0].system).not.toContain("At most 50 items.");
    await run([["read_file", { path: "src/basket.ts" }]], { map: null }, false);
    expect(seen[0].system).toContain("At most 50 items.");
    expect(seen[0].tools).not.toContain("project_map");
    expect(seen[1].messages.some((m) => m.content.startsWith(NOTES))).toBe(false);
  });

  it("saves the files of a memory as project paths", async () => {
    await run([["memory_save", { scope: "project", type: "project", name: "Tax", description: "tax", body: "Prices hold no tax.", files: [path.join(root, "src", "price.ts"), "src/tax/*"] }]]);
    expect((await store().list()).find((m) => m.name === "Tax")!.files).toEqual(["src/price.ts", "src/tax/*"]);
  });
});

describe("Claude", () => {
  const post = (eng: InstanceType<typeof SdkEngine>, tool_name: string, tool_input: Record<string, unknown>, agent_id?: string) =>
    eng.postToolUse({ hook_event_name: "PostToolUse", tool_name, tool_input, tool_response: "", tool_use_id: "t1", session_id: "s", transcript_path: "", cwd: "", ...(agent_id ? { agent_id } : {}) } as never, "t1", { signal: new AbortController().signal }) as Promise<{ hookSpecificOutput?: { additionalContext: string } }>;
  const engine = (o: Partial<StartOptions> = {}, guided = true) => new SdkEngine(start(o), (e) => events.push(e), "s", guided ? new Guide(start(o)) : undefined);

  it("gets the notes on a file with that file's tool result, once; a subagent gets them in its own", async () => {
    const eng = engine();
    const file = path.join(root, "src", "basket.ts");
    expect((await post(eng, "Read", { file_path: file })).hookSpecificOutput?.additionalContext).toContain("At most 50 items.");
    expect(rows()).toMatchObject([{ target: "1 note", end: { ok: true } }]);
    expect(await post(eng, "Edit", { file_path: file })).toEqual({});
    expect((await post(eng, "Read", { file_path: file }, "sub-1")).hookSpecificOutput?.additionalContext).toContain("At most 50 items.");
    expect(await post(eng, "Read", { file_path: file }, "sub-1")).toEqual({});
    // Subagent notes add no row to the main thread.
    expect(rows()).toHaveLength(1);
    expect(await post(eng, "Grep", { path: file, pattern: "x" })).toEqual({});
    expect(await post(engine({ map: null }, false), "Read", { file_path: file })).toEqual({});
  });

  it("has the tool in NovaCode's own server, allowed without asking, and memory_save with files", async () => {
    const eng = engine({ role: PLAN });
    await eng.send("go", []);
    expect(sdk.options!.allowedTools).toContain("mcp__nova__project_map");
    const tools = sdk.options!.mcpServers!.nova!.tools;
    const map = tools.find((t) => t[0] === "project_map")!;
    expect((await map[3]({ about: "src/basket.ts" })).content[0].text).toContain("src/basket.ts (2 lines): The shopping basket");
    vi.spyOn(ProjectMap.prototype, "at").mockRejectedValueOnce(new Error("disk on fire"));
    expect(await map[3]({ about: "src" })).toEqual({ content: [{ type: "text", text: "Error: the project map could not be read: disk on fire" }], isError: true });
    const save = tools.find((t) => t[0] === "memory_save")!;
    await save[3]({ scope: "project", type: "project", name: "Tax", description: "tax", body: "Prices hold no tax.", files: [path.join(root, "src", "price.ts")] });
    expect((await store().list()).find((m) => m.name === "Tax")!.files).toEqual(["src/price.ts"]);
    expect(sdk.options!.systemPrompt!.append).toContain("1 more is about certain files");
    eng.close();
  });

  it("shows a project_map call as a map row", () => {
    const m = new SdkMapper({ root, window: 1000, readNow: () => "" });
    const call = m.map({ type: "assistant", message: { content: [{ type: "tool_use", id: "t1", name: "mcp__nova__project_map", input: { about: "src/basket.ts" } }] } } as never);
    expect(call).toContainEqual({ t: "step", id: "t1", kind: "map", target: "src/basket.ts" });
    const end = m.map({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1", content: [{ type: "text", text: "src/basket.ts (2 lines)" }] }] } } as never);
    expect(end.find((e) => e.t === "step_end")).toMatchObject({ id: "t1", ok: true, meta: "about 6 tokens", detail: { kind: "text", text: "src/basket.ts (2 lines)" } });
  });
});
