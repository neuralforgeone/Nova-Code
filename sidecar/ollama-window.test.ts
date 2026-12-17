// Ollama takes at most OLLAMA_NUM_CTX of context, so the engine works within that window everywhere.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { OLLAMA_NUM_CTX } from "./adapters.ts";
import { makeEngine } from "./session.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

const windowOf = (e: unknown) => (e as { o: { window: number } }).o.window;

describe("the window of an Ollama engine", () => {
  const dir = () => {
    const d = mkdtempSync(path.join(tmpdir(), "nova-ollama-win-"));
    dirs.push(d);
    return d;
  };
  const start = (kind: "ollama" | "openai") =>
    makeEngine({ provider: { id: kind, kind, baseUrl: "http://127.0.0.1:9" }, model: "m", window: 200_000, effort: "high", approvals: "full auto", root: dir(), compactAt: 0.85 } as never, () => {});

  it("is capped at the Ollama context, also after a window is set later", async () => {
    const eng = await start("ollama");
    expect(windowOf(eng)).toBe(OLLAMA_NUM_CTX);
    (eng as unknown as { set(o: { window: number }): void }).set({ window: 200_000 });
    expect(windowOf(eng)).toBe(OLLAMA_NUM_CTX);
  });

  it("is the model's full window for other providers", async () => {
    expect(windowOf(await start("openai"))).toBe(200_000);
  });
});
