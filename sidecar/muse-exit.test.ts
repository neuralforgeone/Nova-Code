// A Muse process that was already replaced exits late (it was killed by close(), and a new
// one started meanwhile): the new process and its turn stay as they are.

import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

const children: FakeChild[] = [];

class FakeChild extends EventEmitter {
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  pid = undefined;
  stdin = {
    write: (line: string) => {
      const m = JSON.parse(line) as { id?: number };
      if (m.id === undefined) return;
      const result = { session: { sessionId: "s1" }, models: [] };
      setTimeout(() => this.stdout.emit("data", Buffer.from(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }) + "\n")), 1);
    },
  };
}

vi.mock("node:child_process", async (orig) => ({
  ...(await orig<typeof import("node:child_process")>()),
  spawn: () => {
    const c = new FakeChild();
    children.push(c);
    return c;
  },
}));

describe("Muse exit", () => {
  it("a late exit of a replaced process leaves the new one and its turn alone", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "nc-muse-"));
    const bin = path.join(dir, "Programs", "muse");
    mkdirSync(bin, { recursive: true });
    writeFileSync(path.join(bin, "muse-bin-1.0.0.exe"), "");
    vi.stubEnv("LOCALAPPDATA", dir);
    const { MuseEngine } = await import("./muse.ts");
    const eng = new MuseEngine({ provider: { id: "muse", kind: "muse" }, model: "meta/muse-spark-1.3", window: 100_000, effort: "high", approvals: "full auto", root: ".", compactAt: 0.85 } as never, () => {});
    const inner = eng as unknown as { ensure(): Promise<unknown>; c: unknown; turnDone: (() => void) | null; turnError: string | null };
    await inner.ensure();
    eng.close();
    const second = await inner.ensure();
    inner.turnDone = () => {};
    children[0].emit("exit", 1);
    expect(inner.c).toBe(second);
    expect(inner.turnError).toBeNull();
    vi.unstubAllEnvs();
  });
});
