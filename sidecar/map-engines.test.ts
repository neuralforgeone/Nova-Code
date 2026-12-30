// Tests that every engine gets the same map text. The Claude SDK and Muse are fakes.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import type { AgentEvent, ProviderRef, StartOptions } from "./protocol.ts";

const toClaude: string[] = [];
let claudeMay: string[] = [];
vi.mock("@anthropic-ai/claude-agent-sdk", () => ({
  tool: (...a: unknown[]) => a,
  createSdkMcpServer: (o: unknown) => o,
  query: ({ prompt, options }: { prompt: AsyncIterable<{ message: { content: unknown } }>; options: { allowedTools?: string[] } }) => {
    claudeMay = options.allowedTools ?? [];
    const gen = (async function* () {
      for await (const m of prompt) {
        toClaude.push(String(m.message.content));
        yield { type: "result", subtype: "success", is_error: false, result: "", modelUsage: {} };
        yield { type: "system", subtype: "session_state_changed", state: "idle" };
      }
    })();
    return Object.assign(gen, { interrupt: async () => {}, setModel: async () => {}, close: () => {}, stopTask: async () => {}, getContextUsage: async () => ({}) });
  },
}));

const { Session } = await import("./session.ts");

let dir = "";
let root = "";
beforeAll(() => {
  dir = mkdtempSync(path.join(tmpdir(), "nova-mapengines-"));
  root = path.join(dir, "project");
  mkdirSync(root);
  writeFileSync(path.join(root, "basket.ts"), "// The shopping basket.\nexport function addToBasket() {}\n");
  writeFileSync(path.join(root, "login.ts"), "// Signing in.\nexport function signIn() {}\n");
  vi.stubEnv("NOVA_DATA_DIR", path.join(dir, "data", "agent"));
});
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

async function session(provider: ProviderRef, o: Partial<StartOptions> = {}, ready: (s: InstanceType<typeof Session>) => void = () => {}) {
  const out: AgentEvent[] = [];
  const s = new Session("s", (_sid, e) => out.push(e));
  await s.handle({ c: "start", provider, model: "m", window: 100_000, effort: "high", approvals: "ask", root, compactAt: 0.85, map: { project: root }, ...o });
  ready(s);
  await s.handle({ c: "send", text: "fix the basket", attachments: [] });
  expect(out.filter((e) => e.t === "error")).toEqual([]);
  expect(out.find((e) => e.t === "step" && e.kind === "map")).toMatchObject({ target: "1 file" });
  s.close();
}

async function native(): Promise<string> {
  let got = "";
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      got = (JSON.parse(raw) as { messages: { content: string }[] }).messages.at(-1)!.content;
      res.setHeader("content-type", "text/event-stream");
      res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: "ok" } }] })}\n\ndata: [DONE]\n\n`);
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const a = server.address();
  await session({ id: "local", kind: "openai", baseUrl: `http://127.0.0.1:${typeof a === "object" && a ? a.port : 0}/v1` });
  server.close();
  return got;
}

async function claude(): Promise<string> {
  await session({ id: "claude", kind: "anthropic", key: "k" });
  expect(claudeMay).toContain("mcp__nova__project_map");
  return toClaude.at(-1) ?? "";
}

async function muse(): Promise<string> {
  let got = "";
  await session({ id: "muse", kind: "muse" }, { resume: { muse: "s1" } }, (s) => {
    const eng = (s as unknown as { engine: { c: unknown; onMessage(m: string, p: object): void } }).engine;
    eng.c = {
      request: async (method: string, params: { input?: { text: string }[] }) => {
        if (method !== "turn/start") return {};
        got = params.input!.at(-1)!.text;
        setTimeout(() => eng.onMessage("turn/completed", {}), 10);
        return { turnId: "t1" };
      },
      reply: () => {},
      notify: () => {},
      kill: () => {},
    };
  });
  return got;
}

it("the same text reaches Claude, Muse and OpenAI-compatible models", async () => {
  const block = (sent: string) => /<file path="NovaCode project map">[\s\S]*?<\/file>\n\nfix the basket/.exec(sent)?.[0];
  const want = block(await native());
  expect(want).toContain("basket.ts (2 lines): The shopping basket");
  expect(want).not.toContain("login.ts");
  expect(block(await claude())).toBe(want);
  expect(block(await muse())).toBe(want);
});
