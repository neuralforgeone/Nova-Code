// Meta's Model API through the OpenAI-compatible adapter, against a local fixture
// (never api.meta.ai): models come from GET /v1/models, the key is sent as a bearer
// token whatever its format, and the effort setting goes as reasoning_effort.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import { OpenAIModel, listModels, reasoningEffort } from "./adapters.ts";
import type { Effort } from "./protocol.ts";

const KEY = "LLM_fixture-key-not-real";
let server: Server;
let base = "";
const seen: { path: string; auth?: string; body?: Record<string, unknown> }[] = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      seen.push({ path: req.url ?? "", auth: req.headers.authorization, ...(raw ? { body: JSON.parse(raw) } : {}) });
      if (req.url === "/v1/models") {
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ object: "list", data: [{ id: "muse-spark-1.3-contributor", object: "model" }, { id: "muse-spark-1.2", object: "model" }] }));
        return;
      }
      res.setHeader("content-type", "text/event-stream");
      res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: "ok" } }] })}\n\ndata: [DONE]\n\n`);
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const a = server.address();
  base = `http://127.0.0.1:${typeof a === "object" && a ? a.port : 0}/v1`;
});
afterAll(() => server.close());

describe("Meta Model API", () => {
  it("lists the models the API reports, with the LLM_ key as a bearer token", async () => {
    const models = await listModels({ id: "meta", kind: "openai", baseUrl: base, key: KEY, reasoning: true });
    expect(models.map((m) => m.id)).toEqual(["muse-spark-1.3-contributor", "muse-spark-1.2"]);
    // The list has no window field: Meta documents 1,048,576 tokens for the family.
    expect(models.map((m) => m.window)).toEqual([1_048_576, 1_048_576]);
    expect(seen.find((s) => s.path === "/v1/models")?.auth).toBe(`Bearer ${KEY}`);
  });

  it("maps effort to reasoning_effort; max goes as max only to the models Meta documents with it", () => {
    expect((["low", "medium", "high", "xhigh", "max"] as Effort[]).map((e) => reasoningEffort(e))).toEqual(["low", "medium", "high", "xhigh", "xhigh"]);
    for (const m of ["muse-spark-1.3", "muse-wonder-1.0", "muse-ember-1.1", "muse-ember-1.0", "meta/muse-spark-1.3"]) expect(reasoningEffort("max", m), m).toBe("max");
    for (const m of ["muse-spark-1.3-contributor", "muse-wonder-1.0-contributor", "muse-ember-1.1-contributor", "muse-spark-1.2", "muse-spark-1.1", "gpt-5"]) expect(reasoningEffort("max", m), m).toBe("xhigh");
  });

  it("sends reasoning_effort only for providers that take it", async () => {
    const run = async (m: OpenAIModel, effort: Effort) => {
      seen.length = 0;
      for await (const _ of m.stream({ model: "muse-spark-1.3-contributor", messages: [{ role: "user", content: "hi" }], tools: [], effort, signal: new AbortController().signal })) void _;
      return seen.find((s) => s.path === "/v1/chat/completions")!;
    };
    const meta = await run(new OpenAIModel(base, KEY, fetch, { reasoning: true }), "max");
    expect(meta.body?.reasoning_effort).toBe("xhigh");
    expect(meta.auth).toBe(`Bearer ${KEY}`);
    const plain = await run(new OpenAIModel(base, KEY), "max");
    expect(plain.body && "reasoning_effort" in plain.body).toBe(false);
  });
});
