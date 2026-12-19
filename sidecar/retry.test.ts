// A model call that fails before any of its reply is shown is tried again; the error
// card names the real network reason instead of a bare "fetch failed".

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { errorText } from "./engine.ts";
import { NativeEngine, isTransient, type Chunk } from "./native.ts";
import type { AgentEvent } from "./protocol.ts";

let dirs: string[] = [];
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
});

const dropped = () => Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("other side closed"), { code: "UND_ERR_SOCKET" }) });

/** Each call runs the next script; a script either throws or yields chunks. */
function scripted(scripts: (() => AsyncGenerator<Chunk>)[]) {
  let calls = 0;
  return {
    model: {
      stream(): AsyncGenerator<Chunk> {
        return (scripts[calls++] ?? scripts[scripts.length - 1])();
      },
    },
    calls: () => calls,
  };
}

function engine(model: unknown) {
  const root = mkdtempSync(path.join(tmpdir(), "nova-retry-"));
  dirs.push(root);
  const events: AgentEvent[] = [];
  const eng = new NativeEngine(model as never, { model: "m", window: 100_000, effort: "high", approvals: "full auto", root, compactAt: 0.85, env: process.env, retryDelaysMs: [1, 1] }, (e) => events.push(e));
  return { eng, events };
}

const fail = (e: unknown) =>
  async function* (): AsyncGenerator<Chunk> {
    throw e;
  };
const reply = (text: string) =>
  async function* (): AsyncGenerator<Chunk> {
    yield { type: "text", delta: text };
  };

describe("a reply that stops the task too early", () => {
  const empty = async function* (): AsyncGenerator<Chunk> {
    yield { type: "thinking", delta: "next I will wire the stream" };
    yield { type: "finish", reason: "stop" };
  };
  const cut = async function* (): AsyncGenerator<Chunk> {
    yield { type: "text", delta: "Here is the first half of the" };
    yield { type: "finish", reason: "length" };
  };

  it("asks the model to continue after an empty reply instead of finishing", async () => {
    const s = scripted([empty, reply("Done: the stream is wired.")]);
    const { eng, events } = engine(s.model);
    await eng.send("go", []);
    expect(s.calls()).toBe(2);
    expect(events.some((e) => e.t === "error")).toBe(false);
    expect(eng.messages.some((m) => m.role === "user" && /last reply was empty/.test(String(m.content)))).toBe(true);
    expect(eng.messages.some((m) => m.role === "assistant" && !m.content && !m.toolCalls)).toBe(false);
  });

  it("asks it to go on after a reply cut at the output limit", async () => {
    const s = scripted([cut, reply(" sentence.")]);
    const { eng } = engine(s.model);
    await eng.send("go", []);
    expect(s.calls()).toBe(2);
    expect(eng.messages.some((m) => m.role === "user" && /cut off at the output limit/.test(String(m.content)))).toBe(true);
  });

  it("a reasoning-only reply cut at the output limit is asked to go on as cut", async () => {
    const thinkingCut = async function* (): AsyncGenerator<Chunk> {
      yield { type: "thinking", delta: "next I will wire the stream" };
      yield { type: "finish", reason: "length" };
    };
    const s = scripted([thinkingCut, reply(" Done.")]);
    const { eng, events } = engine(s.model);
    await eng.send("go", []);
    expect(s.calls()).toBe(2);
    expect(eng.messages.some((m) => m.role === "user" && /cut off at the output limit/.test(String(m.content)))).toBe(true);
    expect(events.some((e) => e.t === "log" && /cut off/.test(e.message))).toBe(true);
  });

  it("warns when a reply is still cut after the continues run out", async () => {
    const s = scripted([cut]);
    const { eng, events } = engine(s.model);
    await eng.send("go", []);
    expect(s.calls()).toBe(3);
    expect(events.some((e) => e.t === "log" && e.level === "warn" && /still cut off at the output limit/.test(e.message))).toBe(true);
    expect(events.at(-1)).toMatchObject({ t: "done", reason: "end" });
  });

  it("says the task may not be finished when the replies stay empty", async () => {
    const s = scripted([empty]);
    const { eng, events } = engine(s.model);
    await eng.send("go", []);
    expect(s.calls()).toBe(3);
    expect((events.find((e) => e.t === "error") as { message: string }).message).toMatch(/stopped without a reply 3 times/);
    expect(events.at(-1)).toMatchObject({ t: "done", reason: "error" });
  });

  it("a normal final answer ends the turn at once", async () => {
    const s = scripted([reply("All done.")]);
    const { eng } = engine(s.model);
    await eng.send("go", []);
    expect(s.calls()).toBe(1);
  });
});

describe("model calls after a dropped connection", () => {
  it("names the reason Node keeps in cause", () => {
    expect(errorText(dropped())).toBe("fetch failed (UND_ERR_SOCKET: other side closed)");
    expect(errorText(new Error("plain"))).toBe("plain");
  });

  it("knows which errors are worth another try", () => {
    expect(isTransient(dropped())).toBe(true);
    expect(isTransient(new Error("chat request failed: HTTP 503 Service Unavailable"))).toBe(true);
    expect(isTransient(new Error("The model failed to generate a response."))).toBe(true);
    expect(isTransient(new Error("Internal server error"))).toBe(true);
    expect(isTransient(new Error("chat request failed: HTTP 400 bad tool schema"))).toBe(false);
    expect(isTransient(new Error("The provider rejected the key (HTTP 401)"))).toBe(false);
    expect(isTransient(new Error("chat request failed: HTTP 404 The requested model was not found."))).toBe(false);
    expect(isTransient(new Error("chat request failed: HTTP 429 context length exceeded"))).toBe(false);
  });

  it("tries again and finishes the turn", async () => {
    const s = scripted([fail(dropped()), reply("Done.")]);
    const { eng, events } = engine(s.model);
    await eng.send("go", []);
    expect(s.calls()).toBe(2);
    expect(events.some((e) => e.t === "error")).toBe(false);
    expect(events.some((e) => e.t === "status" && /trying again 1 of 2/.test(e.target ?? ""))).toBe(true);
    expect(events.filter((e) => e.t === "text").map((e) => (e as { delta: string }).delta)).toEqual(["Done."]);
  });

  it("tries again when the provider reports a failed generation inside the stream", async () => {
    const s = scripted([fail(new Error("The model failed to generate a response.")), reply("Done.")]);
    const { eng, events } = engine(s.model);
    await eng.send("go", []);
    expect(s.calls()).toBe(2);
    expect(events.some((e) => e.t === "error")).toBe(false);
  });

  it("gives up after three tries with the reason and the count", async () => {
    const s = scripted([fail(dropped())]);
    const { eng, events } = engine(s.model);
    await eng.send("go", []);
    expect(s.calls()).toBe(3);
    const err = events.find((e) => e.t === "error") as { kind: string; message: string };
    expect(err.kind).toBe("offline");
    expect(err.message).toBe("fetch failed (UND_ERR_SOCKET: other side closed). Tried 3 times.");
  });

  it("does not try again once part of the reply is on screen", async () => {
    const s = scripted([
      async function* () {
        yield { type: "text", delta: "Half a" };
        throw dropped();
      },
      reply("never"),
    ]);
    const { eng, events } = engine(s.model);
    await eng.send("go", []);
    expect(s.calls()).toBe(1);
    expect((events.find((e) => e.t === "error") as { message: string }).message).toBe("fetch failed (UND_ERR_SOCKET: other side closed)");
  });
});
