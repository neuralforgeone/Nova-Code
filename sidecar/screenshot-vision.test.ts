// Screenshots and pasted images reach the model as pictures: a browser_screenshot comes back
// to the model as an image (native: a message after the tool results; the SDK: an image block
// in the tool result), Muse gets image parts, and a text-only model gets a clear note instead.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createServer, type Server } from "node:http";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { OllamaModel, OpenAIModel } from "./adapters.ts";
import { museContent } from "./images.ts";
import { MuseEngine } from "./muse.ts";
import { NativeEngine } from "./native.ts";
import type { AgentEvent, ImageRef } from "./protocol.ts";

// A 1x1 PNG.
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const B64 = PNG.toString("base64");
const shot = (n: number): ImageRef => ({ file: `s1/170000000000${n}.png`, mime: "image/png", name: `${n}.png`, dir: "shots" });

let tmp = "";
let oldData: string | undefined;
beforeAll(() => {
  tmp = mkdtempSync(path.join(os.tmpdir(), "nova-shot-"));
  oldData = process.env.NOVA_DATA_DIR;
  // The sidecar's data dir is app data/agent; screenshots sit in app data/shots.
  process.env.NOVA_DATA_DIR = path.join(tmp, "agent");
  mkdirSync(path.join(tmp, "shots", "s1"), { recursive: true });
  for (const n of [1, 2, 3]) writeFileSync(path.join(tmp, "shots", "s1", `170000000000${n}.png`), PNG);
});
afterAll(() => {
  if (oldData === undefined) delete process.env.NOVA_DATA_DIR;
  else process.env.NOVA_DATA_DIR = oldData;
  rmSync(tmp, { recursive: true, force: true });
});

type Body = { messages: { role: string; content: unknown; images?: string[] }[] };

/** A local OpenAI-compatible (or Ollama) server: the model takes `shots` screenshots, one per call, then answers. */
async function server(kind: "openai" | "ollama", shots: number) {
  const bodies: Body[] = [];
  let n = 0;
  const srv: Server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      bodies.push(JSON.parse(raw));
      const call = n++ < shots;
      if (kind === "openai") {
        res.writeHead(200, { "content-type": "text/event-stream" });
        const delta = call ? { tool_calls: [{ index: 0, id: `c${n}`, type: "function", function: { name: "browser_screenshot", arguments: JSON.stringify({ caption: `shot ${n}` }) } }] } : { content: "The page looks right." };
        res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta }] })}\n\ndata: [DONE]\n\n`);
      } else {
        res.writeHead(200, { "content-type": "application/x-ndjson" });
        const message = call ? { role: "assistant", content: "", tool_calls: [{ function: { name: "browser_screenshot", arguments: { caption: `shot ${n}` } } }] } : { role: "assistant", content: "The page looks right." };
        res.write(JSON.stringify({ message, done: true, done_reason: "stop", prompt_eval_count: 10, eval_count: 5 }) + "\n");
      }
      res.end();
    });
  });
  await new Promise<void>((ok) => srv.listen(0, "127.0.0.1", () => ok()));
  const port = (srv.address() as { port: number }).port;
  return { bodies, url: `http://127.0.0.1:${port}`, close: () => new Promise<void>((ok) => srv.close(() => ok())) };
}

/** A native engine whose browser answers each screenshot with the next saved picture. */
function engine(model: unknown, id: string) {
  const events: AgentEvent[] = [];
  let k = 0;
  const eng: NativeEngine = new NativeEngine(model as never, { model: id, window: 200_000, effort: "high", approvals: "full auto", root: process.cwd(), compactAt: 0.85, env: process.env, browser: true }, (e) => {
    events.push(e);
    if (e.t === "browser_call") queueMicrotask(() => eng.browserResult(e.id, { ok: true, text: "Posted the screenshot in the chat; it is attached here too.", image: shot(++k) }));
  });
  return { eng, events };
}

const urls = (b: Body) => b.messages.flatMap((m) => (Array.isArray(m.content) ? (m.content as { type: string; image_url?: { url: string } }[]).filter((p) => p.type === "image_url").map((p) => p.image_url!.url) : []));

describe("a browser screenshot reaches the model as a picture", () => {
  it("OpenAI-compatible vision model: an image_url part after the tool result", async () => {
    const s = await server("openai", 1);
    const { eng } = engine(new OpenAIModel(`${s.url}/v1`), "gpt-4o");
    await eng.send("check the page", []);
    await s.close();
    const after = s.bodies[1];
    expect(urls(after)).toEqual([`data:image/png;base64,${B64}`]);
    const tool = after.messages.findIndex((m) => m.role === "tool");
    const pic = after.messages.findIndex((m) => Array.isArray(m.content));
    expect(pic).toBeGreaterThan(tool);
  });

  it("Ollama vision model: the picture in the message's images", async () => {
    const s = await server("ollama", 1);
    const { eng } = engine(new OllamaModel(s.url, 8192), "llava:13b");
    await eng.send("check the page", []);
    await s.close();
    expect(s.bodies[1].messages.some((m) => m.images?.[0] === B64)).toBe(true);
  });

  it("a text-only model gets a clear note instead of the picture", async () => {
    const s = await server("openai", 1);
    const { eng } = engine(new OpenAIModel(`${s.url}/v1`), "qwen2.5-coder");
    await eng.send("check the page", []);
    await s.close();
    expect(urls(s.bodies[1])).toEqual([]);
    expect(JSON.stringify(s.bodies[1].messages)).toContain("not sent: this model does not take images");
  });

  it("keeps only the newest two screenshots as pictures, so they do not fill the context", async () => {
    const s = await server("openai", 3);
    const { eng } = engine(new OpenAIModel(`${s.url}/v1`), "gpt-4o");
    await eng.send("check three pages", []);
    await s.close();
    const last = s.bodies.at(-1)!;
    expect(urls(last)).toHaveLength(2);
    expect(JSON.stringify(last.messages)).toContain("An earlier screenshot was here");
  });
});

describe("the screenshot cap counts pictures", () => {
  it("three screenshots in one step keep only the newest two", async () => {
    const events: AgentEvent[] = [];
    let k = 0;
    const bodies: Body[] = [];
    let n = 0;
    const srv: Server = createServer((req, res) => {
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", () => {
        bodies.push(JSON.parse(raw));
        res.writeHead(200, { "content-type": "text/event-stream" });
        const calls = [1, 2, 3].map((i) => ({ index: i - 1, id: `c${i}`, type: "function", function: { name: "browser_screenshot", arguments: JSON.stringify({ caption: `${i}` }) } }));
        const delta = n++ === 0 ? { tool_calls: calls } : { content: "done" };
        res.end(`data: ${JSON.stringify({ choices: [{ index: 0, delta }] })}\n\ndata: [DONE]\n\n`);
      });
    });
    await new Promise<void>((ok) => srv.listen(0, "127.0.0.1", () => ok()));
    const eng: NativeEngine = new NativeEngine(new OpenAIModel(`http://127.0.0.1:${(srv.address() as { port: number }).port}/v1`) as never, { model: "gpt-4o", window: 200_000, effort: "high", approvals: "full auto", root: process.cwd(), compactAt: 0.85, env: process.env, browser: true }, (e) => {
      events.push(e);
      if (e.t === "browser_call") queueMicrotask(() => eng.browserResult(e.id, { ok: true, text: "shot", image: shot(++k) }));
    });
    await eng.send("three shots", []);
    await new Promise<void>((ok) => srv.close(() => ok()));
    expect(urls(bodies[1])).toHaveLength(2);
    // The one left out is said, not dropped silently.
    expect(JSON.stringify(bodies[1].messages)).toContain("An earlier screenshot was here");
  });
});

describe("Muse gets image parts", () => {
  const img: ImageRef = shot(1);

  it("builds image parts for a vision model, a note for a text-only one", () => {
    expect(museContent("what is this?", [img], true)).toEqual([
      { type: "image", base64Data: B64, mediaType: "image/png" },
      { type: "text", text: "what is this?" },
    ]);
    expect(museContent("what is this?", [img], false)).toEqual([{ type: "text", text: "[image 1.png not sent: this model does not take images]\n\nwhat is this?" }]);
  });

  it("sends a pasted image to Muse Spark in turn/start", async () => {
    const calls: { method: string; params: Record<string, unknown> }[] = [];
    const eng = new MuseEngine({ provider: { id: "muse", kind: "muse" }, model: "meta/muse-spark-1.3", window: 1_048_576, effort: "high", approvals: "full auto", root: ".", compactAt: 0.85, resume: { muse: "s1" } } as never, () => {});
    (eng as unknown as { c: unknown }).c = {
      request: async (method: string, params: Record<string, unknown>) => {
        calls.push({ method, params });
        if (method === "turn/start") setTimeout(() => (eng as unknown as { onMessage(m: string, p: object): void }).onMessage("turn/completed", {}), 0);
        return { turnId: "t1" };
      },
      reply: () => {},
      notify: () => {},
      kill: () => {},
    };
    await eng.send("what is on this screenshot?", [{ path: "1.png", text: "", image: img }]);
    const input = calls.find((c) => c.method === "turn/start")!.params.input as { type: string }[];
    expect(input[0]).toEqual({ type: "image", base64Data: B64, mediaType: "image/png" });
    expect(input.at(-1)).toMatchObject({ type: "text", text: expect.stringContaining("what is on this screenshot?") });
  });
});

describe("the SDK path: a screenshot comes back as an image block", () => {
  it("the browser tool's result holds the picture", async () => {
    vi.resetModules();
    const tools: unknown[][] = [];
    vi.doMock("@anthropic-ai/claude-agent-sdk", () => ({
      tool: (...a: unknown[]) => (tools.push(a), a),
      createSdkMcpServer: (o: unknown) => o,
      query: () => Object.assign((async function* () {})(), { interrupt: async () => {}, close: () => {}, getContextUsage: async () => ({}) }),
    }));
    const { SdkEngine } = await import("./sdk.ts");
    const eng = new SdkEngine({ provider: { id: "a", kind: "anthropic", key: "k" }, model: "m", window: 200_000, effort: "high", approvals: "full auto", root: ".", compactAt: 0.85, browser: true } as never, (e) => {
      if (e.t === "browser_call") queueMicrotask(() => eng.browserResult(e.id, { ok: true, text: "Posted the screenshot.", image: img() }));
    });
    const img = () => shot(1);
    await (eng as unknown as { open(): Promise<void> }).open();
    const t = tools.find((x) => x[0] === "browser_screenshot");
    expect(t).toBeDefined();
    const r = (await (t![3] as (a: unknown) => Promise<{ content: unknown[] }>)({ caption: "x" })) as { content: unknown[] };
    expect(r.content).toEqual([
      { type: "text", text: "Posted the screenshot." },
      { type: "image", data: B64, mimeType: "image/png" },
    ]);
    vi.doUnmock("@anthropic-ai/claude-agent-sdk");
  });
});

describe("Muse effort", () => {
  it("sends the effort the model lists, else the highest it lists below it", async () => {
    const { museEffort } = await import("./muse.ts");
    expect(museEffort("max", ["minimal", "low", "medium", "high", "xhigh", "max"])).toBe("max");
    // muse-spark-1.3-contributor: no max.
    expect(museEffort("max", ["minimal", "low", "medium", "high", "xhigh"])).toBe("xhigh");
    expect(museEffort("high", null)).toBe("high");
    // Before Muse lists them: max only to the models documented to take it.
    expect(museEffort("max", null, "meta/muse-spark-1.3")).toBe("max");
    expect(museEffort("max", null, "meta/muse-spark-1.3-contributor")).toBe("xhigh");
  });
});
