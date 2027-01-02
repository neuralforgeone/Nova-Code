// Muse runs its own tools, so NovaCode enforces a role's limits where Muse asks for approval.

import { describe, expect, it } from "vitest";
import { MuseEngine } from "./muse.ts";
import type { AgentEvent, RoleSpec } from "./protocol.ts";

const PLAN: RoleSpec = { id: "plan", name: "Plan", prompt: "Plan only. Do not change anything.", tools: { read: true, edit: false, shell: false, browser: true, mcp: [] }, subagents: false, comments: false };

describe("roles on Muse", () => {
  it("asks in Plan whatever the mode, and NovaCode refuses edits and commands", async () => {
    const events: AgentEvent[] = [];
    const eng = new MuseEngine({ provider: { id: "muse", kind: "muse" }, model: "x", window: 100_000, effort: "high", approvals: "full auto", root: ".", compactAt: 0.85, role: PLAN, commands: { allow: [], deny: [] } } as never, (e) => events.push(e));
    expect(eng.museMode("full auto")).toBe(eng.museMode("ask"));
    expect(eng.withInstructions("hi")).toContain("Plan only.");
    const answers: string[] = [];
    Object.assign(eng, { c: { request: async (_m: string, p: { choiceId: string }) => void answers.push(p.choiceId) } });
    const availableChoices = [{ choiceId: "allow_once", decision: "approved", scope: "once" }, { choiceId: "deny", decision: "denied", scope: "once" }];
    const decide = (p: object) => (eng as unknown as { decide(p: object): Promise<void> }).decide({ availableChoices, ...p });
    await decide({ subject: { kind: "shell", command: "rm a.txt" } });
    await decide({ subject: { kind: "fileAccess", access: "write", path: "a.ts" }, toolName: "apply_patch" });
    await decide({ subject: { kind: "tool" }, toolName: "do_something" });
    await decide({ subject: { kind: "fileAccess", access: "read", path: "b.ts" }, toolName: "read_file" });
    expect(answers).toEqual(["deny", "deny", "deny", "allow_once"]);
    expect(events.filter((e) => e.t === "step_end").map((e) => (e as { meta: string }).meta)).toEqual(Array(3).fill("not allowed in Plan"));
  });
});
