// A steer the engine cannot take (no turn running, or an engine without steering) comes back as unsteered.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { AgentEvent } from "./protocol.ts";
import { Session } from "./session.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("a steer the engine refuses", () => {
  it("is reported as unsteered with its id", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "nova-steer-refused-"));
    dirs.push(dir);
    process.env.NOVA_DATA_DIR = path.join(dir, "agent");
    const out: AgentEvent[] = [];
    const s = new Session("s", (_sid, e) => out.push(e));
    await s.handle({ c: "start", provider: { id: "scripted", kind: "scripted" }, model: "scripted-demo", window: 200000, effort: "high", approvals: "ask", root: dir, compactAt: 0.85 });
    await s.handle({ c: "steer", id: "s9", text: "too late" });
    expect(out).toContainEqual({ t: "unsteered", id: "s9" });
    s.close();
  });
});
