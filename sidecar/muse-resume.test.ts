// When Muse cannot resume the session, the new one it starts still gets NovaCode's
// instructions and the carried-over thread with its first message.

import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

class FakeChild extends EventEmitter {
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  pid = undefined;
  stdin = {
    on: () => {},
    write: (line: string) => {
      const m = JSON.parse(line) as { id?: number; method?: string };
      if (m.id === undefined) return;
      const reply = m.method === "session/resume" ? { error: { code: -32001, message: "no such session" } } : m.method === "initialize" ? { result: {} } : { result: { session: { sessionId: "s2" }, models: [] } };
      setTimeout(() => this.stdout.emit("data", Buffer.from(JSON.stringify({ jsonrpc: "2.0", id: m.id, ...reply }) + "\n")), 1);
    },
  };
}

vi.mock("node:child_process", async (orig) => ({
  ...(await orig<typeof import("node:child_process")>()),
  spawn: () => new FakeChild(),
}));

describe("Muse resume fallback", () => {
  it("a session/start that replaces a failed resume still gets the instructions and the carried thread", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "nc-muse-"));
    mkdirSync(path.join(dir, "Programs", "muse"), { recursive: true });
    writeFileSync(path.join(dir, "Programs", "muse", "muse-bin-1.0.0.exe"), "");
    vi.stubEnv("LOCALAPPDATA", dir);
    try {
      const { MuseEngine } = await import("./muse.ts");
      const events: { t: string }[] = [];
      const eng = new MuseEngine({ provider: { id: "muse", kind: "muse" }, model: "meta/muse-spark-1.3", window: 100_000, effort: "high", approvals: "full auto", root: ".", compactAt: 0.85, resume: { muse: "s1" }, instructions: { global: "Answer in one line." }, carry: "Earlier thread about the parser" } as never, (e) => events.push(e));
      await (eng as unknown as { ensure(): Promise<unknown> }).ensure();
      expect(events.some((e) => e.t === "log")).toBe(true);
      const first = (eng as unknown as { withCarry(text: string): string }).withCarry("hello");
      expect(first).toContain("Answer in one line.");
      expect(first).toContain("Earlier thread about the parser");
      expect(first.endsWith("hello")).toBe(true);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
