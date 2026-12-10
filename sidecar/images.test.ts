// Image attachments: what reaches each provider's request body, the note for
// text-only models, and that no base64 lands in checkpoints or token counts.
// The OpenAI-compatible path runs against a fake endpoint on 127.0.0.1.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { OllamaModel, OpenAIModel, toOllama, toOpenAI, type Fetch } from "./adapters.ts";
import { withAttachments } from "./engine.ts";
import { anthropicContent, imageNote, readImage } from "./images.ts";
import { NativeEngine } from "./native.ts";
import type { AgentEvent, Attachment, ImageRef } from "./protocol.ts";
import { ScriptedModel } from "./scripted.ts";
import { sdkUserMessage } from "./sdk.ts";
import { takesImages } from "./vision.ts";

// A 1x1 PNG.
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const B64 = PNG.toString("base64");
const REF: ImageRef = { file: "s1/1700000000000.png", mime: "image/png", name: "shot.png" };
const ATT: Attachment = { path: "shot.png", text: "", image: REF };

let tmp = "";
let oldData: string | undefined;
beforeAll(() => {
  tmp = mkdtempSync(path.join(os.tmpdir(), "nova-img-"));
  oldData = process.env.NOVA_DATA_DIR;
  // The sidecar's data dir is app data/agent; images sit in app data/chats/images.
  process.env.NOVA_DATA_DIR = path.join(tmp, "agent");
  mkdirSync(path.join(tmp, "chats", "images", "s1"), { recursive: true });
  writeFileSync(path.join(tmp, "chats", "images", "s1", "1700000000000.png"), PNG);
});
afterAll(() => {
  if (oldData === undefined) delete process.env.NOVA_DATA_DIR;
  else process.env.NOVA_DATA_DIR = oldData;
  rmSync(tmp, { recursive: true, force: true });
});

/** A fake OpenAI-compatible server: records each request body and streams one short reply. */
function fakeEndpoint() {
  const bodies: Record<string, unknown>[] = [];
  const server: Server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      bodies.push(JSON.parse(raw));
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "I see a small image." } }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 50, completion_tokens: 5 } })}\n\n`);
      res.end("data: [DONE]\n\n");
    });
  });
  return {
    bodies,
    start: () => new Promise<string>((ok) => server.listen(0, "127.0.0.1", () => ok(`http://127.0.0.1:${(server.address() as { port: number }).port}/v1`))),
    stop: () => new Promise<void>((ok) => server.close(() => ok())),
  };
}

describe("which models take images", () => {
  it("knows the vision families and leaves the rest text only", () => {
    expect(takesImages("anthropic", "claude-sonnet-4-5")).toBe(true);
    for (const id of ["gpt-4o", "gpt-4.1-mini", "gpt-5", "o3", "o4-mini", "openai/gpt-4o", "google/gemini-2.5-pro", "qwen2.5-vl-7b-instruct", "llava:13b", "llama3.2-vision", "gemma3:12b", "pixtral-12b"])
      expect(takesImages(id.includes(":") ? "ollama" : "openai", id), id).toBe(true);
    for (const id of ["gpt-3.5-turbo", "o1-mini", "o3-mini", "qwen2.5-coder:7b", "deepseek-coder", "llama3.1:8b", "gemma3:1b", "mistral-7b-instruct"])
      expect(takesImages(id.includes(":") ? "ollama" : "openai", id), id).toBe(false);
    expect(takesImages("scripted", "scripted-demo")).toBe(true);
    expect(takesImages("scripted", "scripted-strict")).toBe(false);
    // Muse: Meta's Wonder, Spark and Ember take images, in the Muse app and on the Model API.
    for (const id of ["meta/muse-spark-1.3", "meta/muse-wonder-1.0", "meta/muse-ember-1.1"]) expect(takesImages("muse", id), id).toBe(true);
    for (const id of ["muse-spark-1.3-contributor", "muse-spark-1.2", "muse-ember-1.0"]) expect(takesImages("openai", id), id).toBe(true);
    expect(takesImages("muse", "local/qwen2.5-coder")).toBe(false);
  });
});

describe("request bodies", () => {
  it("reads the image by reference from app data only", () => {
    expect(readImage(REF)).toBe(B64);
    expect(readImage({ ...REF, file: "s1/../../x.png" })).toBeNull();
    expect(readImage({ ...REF, mime: "image/svg+xml" })).toBeNull();
    expect(readImage({ ...REF, file: "s1/42.png" })).toBeNull(); // gone
  });

  it("Anthropic: base64 image blocks before the text (SDK user message)", () => {
    const m = sdkUserMessage("what is this?", [REF]) as unknown as { message: { role: string; content: unknown } };
    expect(m.message.role).toBe("user");
    expect(m.message.content).toEqual([
      { type: "image", source: { type: "base64", media_type: "image/png", data: B64 } },
      { type: "text", text: "what is this?" },
    ]);
    // No images: plain text, as before.
    expect((sdkUserMessage("hi") as unknown as { message: { content: unknown } }).message.content).toBe("hi");
    // A file that is gone is said, not dropped.
    expect(anthropicContent("x", [{ ...REF, file: "s1/42.png" }])).toEqual([{ type: "text", text: `${imageNote(REF, "missing")}\n\nx` }]);
  });

  it("OpenAI-compatible: image_url data URLs for a vision model, a note for others", () => {
    const msgs = [{ role: "user" as const, content: "what is this?", images: [REF] }];
    expect(toOpenAI(msgs, { vision: true })[0]).toEqual({
      role: "user",
      content: [
        { type: "text", text: "what is this?" },
        { type: "image_url", image_url: { url: `data:image/png;base64,${B64}` } },
      ],
    });
    expect(toOpenAI(msgs, { vision: false })[0]).toEqual({ role: "user", content: "[image shot.png not sent: this model does not take images]\n\nwhat is this?" });
    expect(toOpenAI([{ role: "user", content: "plain" }])[0]).toEqual({ role: "user", content: "plain" });
  });

  it("Ollama: base64 in images for a vision model", () => {
    const msgs = [{ role: "user" as const, content: "look", images: [REF] }];
    expect(toOllama(msgs, { vision: true })[0]).toEqual({ role: "user", content: "look", images: [B64] });
    expect(toOllama(msgs, { vision: false })[0]).toMatchObject({ role: "user", content: expect.stringContaining("not sent") });
  });

  it("Ollama model decides vision from the model id", async () => {
    const bodies: { messages: { images?: string[] }[] }[] = [];
    const f = (async (_u: string, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init!.body)));
      return new Response(`${JSON.stringify({ message: { content: "ok" }, done: true, prompt_eval_count: 1, eval_count: 1 })}\n`);
    }) as unknown as Fetch;
    const req = (model: string) => ({ model, messages: [{ role: "user" as const, content: "look", images: [REF] }], tools: [] as [], effort: "high" as const, signal: new AbortController().signal });
    for await (const _ of new OllamaModel("http://x", 8192, f).stream(req("llava:7b"))) void _;
    for await (const _ of new OllamaModel("http://x", 8192, f).stream(req("qwen2.5-coder:7b"))) void _;
    expect(bodies[0].messages[0].images).toEqual([B64]);
    expect(bodies[1].messages[0].images).toBeUndefined();
  });

  it("file attachments still go as text; images never do", () => {
    const out = withAttachments("go", [{ path: "a.rs", text: "fn a() {}" }, ATT]);
    expect(out).toContain('<file path="a.rs">');
    expect(out).not.toContain("shot.png");
    expect(withAttachments("go", [ATT])).toBe("go");
  });
});

describe("native loop against a fake OpenAI-compatible endpoint", () => {
  const ep = fakeEndpoint();
  let base = "";
  beforeAll(async () => void (base = await ep.start()));
  afterAll(() => ep.stop());

  it("sends the image to a vision model and keeps base64 out of checkpoints", async () => {
    const events: AgentEvent[] = [];
    const e = new NativeEngine(new OpenAIModel(base), { model: "gpt-4o", window: 128_000, effort: "high", approvals: "ask", root: process.cwd(), compactAt: 0.9, env: {} }, (x) => events.push(x));
    await e.send("what is in this screenshot?", [ATT]);
    const body = ep.bodies.at(-1) as { messages: { role: string; content: unknown }[] };
    const user = body.messages.find((m) => m.role === "user")!;
    expect(user.content).toEqual([
      { type: "text", text: "what is in this screenshot?" },
      { type: "image_url", image_url: { url: `data:image/png;base64,${B64}` } },
    ]);
    // The resume state (saved in the chat file) holds the reference only.
    const cps = events.filter((x) => x.t === "checkpoint");
    expect(cps.length).toBeGreaterThan(0);
    for (const c of cps) {
      const s = JSON.stringify(c);
      expect(s).not.toContain(B64);
      expect(s).toContain(REF.file);
    }
    expect(events.some((x) => x.t === "done" && x.reason === "end")).toBe(true);
  });

  it("a text-only model gets a note in place of the image, never silence", async () => {
    const e = new NativeEngine(new OpenAIModel(base), { model: "deepseek-coder", window: 64_000, effort: "high", approvals: "ask", root: process.cwd(), compactAt: 0.9, env: {} }, () => {});
    await e.send("what is this?", [ATT]);
    const body = ep.bodies.at(-1) as { messages: { role: string; content: unknown }[] };
    const user = body.messages.find((m) => m.role === "user")!;
    expect(user.content).toBe("[image shot.png not sent: this model does not take images]\n\nwhat is this?");
    expect(JSON.stringify(body)).not.toContain(B64);
  });
});

describe("scripted demo", () => {
  it("says which images reached it", async () => {
    const events: AgentEvent[] = [];
    const e = new NativeEngine(new ScriptedModel({ pace: 0 }), { model: "scripted-demo", window: 200_000, effort: "high", approvals: "ask", root: process.cwd(), compactAt: 0.9, env: {} }, (x) => events.push(x));
    await e.send("look at this", [ATT]);
    const text = events.filter((x) => x.t === "text").map((x) => (x as { delta: string }).delta).join("");
    expect(text).toContain("one image");
    expect(text).toContain("shot.png (image/png)");
  });
});
