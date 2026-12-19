// Provider secrets stay out of the error and log text the engines emit.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { secretsOf } from "./engine.ts";
import { redactSecrets as redact } from "./redact.ts";
import { NativeEngine, type ChatModel } from "./native.ts";
import { SdkEngine } from "./sdk.ts";
import type { AgentEvent } from "./protocol.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});
const root = () => {
  const d = mkdtempSync(path.join(tmpdir(), "nova-redact-"));
  dirs.push(d);
  return d;
};

describe("shared redaction fixtures", () => {
  const cases = JSON.parse(readFileSync(new URL("../test-fixtures/redact.json", import.meta.url), "utf8")) as { name: string; secrets: string[]; input: string; output: string }[];
  it.each(cases.map((c) => [c.name, c] as const))("%s", (_name, c) => {
    expect(redact(c.input, c.secrets)).toBe(c.output);
  });
});

describe("redacting provider secrets", () => {
  it("replaces the key and the secrets in the base URL as literal text", () => {
    const secrets = secretsOf({ key: "sk-a.b+c", baseUrl: "https://u:pw1234@api.example.com/v1?token=tok5678" });
    expect(redact("bad key sk-a.b+c, pw1234 and tok5678", secrets)).toBe("bad key [redacted], [redacted] and [redacted]");
  });

  it("keeps the other secrets when one value has a bare percent sign", () => {
    const secrets = secretsOf({ key: "sk-a.b+c", baseUrl: "https://user:pw%zz9X@api.example.com/v1?token=tok5678" });
    expect(redact("sk-a.b+c pw%zz9X tok5678", secrets)).toBe("[redacted] [redacted] [redacted]");
  });

  it("redacts the username of a user@host URL", () => {
    const secrets = secretsOf({ baseUrl: "https://alice9000@proxy.example.com/v1" });
    expect(redact("login alice9000 failed", secrets)).toBe("login [redacted] failed");
  });

  it("ignores values shorter than six characters", () => {
    const secrets = secretsOf({ key: "sk-x", baseUrl: "https://api.example.com/v1?v=1&k=abcdef12" });
    expect(secrets).toEqual(["abcdef12"]);
    expect(redact("version 1 of abcdef12", secrets)).toBe("version 1 of [redacted]");
  });

  it("ignores a missing key and a base URL without secrets", () => {
    expect(secretsOf({ baseUrl: "https://api.example.com/v1" })).toEqual([]);
    expect(redact("nothing here", secretsOf(undefined))).toBe("nothing here");
  });

  it("a native turn's provider error text has the key redacted", async () => {
    const events: AgentEvent[] = [];
    const model: ChatModel = {
      async *stream() {
        throw new Error("rejected key sk-secret-key");
      },
    };
    const e = new NativeEngine(model, { model: "m", window: 100_000, effort: "high", approvals: "full auto", root: root(), compactAt: 0.85, env: {}, secrets: ["sk-secret-key"], retryDelaysMs: [] }, (x) => events.push(x));
    await e.send("hi", []);
    expect(events.find((x) => x.t === "error")).toMatchObject({ message: "rejected key [redacted]" });
  });

  it("the SDK engine's error and log text has the key redacted", () => {
    const events: AgentEvent[] = [];
    const e = new SdkEngine({ provider: { id: "anthropic", kind: "anthropic", key: "sk-secret-key" }, model: "m", window: 1, effort: "high", approvals: "full auto", root: root(), compactAt: 0.85 } as never, (x) => events.push(x));
    (e as unknown as { emit(x: AgentEvent): void }).emit({ t: "log", level: "warn", message: "CLI saw sk-secret-key" });
    expect(events).toEqual([{ t: "log", level: "warn", message: "CLI saw [redacted]" }]);
  });
});
