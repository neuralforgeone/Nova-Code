// The skills section is sent with every request: it fits a share of the window.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { LOAD_MAX_TOKENS, SKILLS_MAX_TOKENS, SKILLS_SHARE, loadSkill, skillsPrompt } from "./skills.ts";
import { NativeEngine } from "./native.ts";
import { sdkPlan } from "./sdk.ts";
import type { SkillRef } from "./protocol.ts";

let dirs: string[] = [];
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
});

/** `n` skills with long descriptions; each has a real SKILL.md. */
function skills(n: number): SkillRef[] {
  const root = mkdtempSync(path.join(tmpdir(), "nova-skills-"));
  dirs.push(root);
  return Array.from({ length: n }, (_, i) => {
    const name = `skill-${String(i).padStart(2, "0")}`;
    const dir = path.join(root, name);
    mkdirSync(dir);
    writeFileSync(path.join(dir, "SKILL.md"), `---\nname: ${name}\n---\nDo thing ${i}.\n`);
    return { name, description: `Use when the task needs thing ${i}. ` + "Long explanation of when it applies. ".repeat(8), dir, scope: "global" as const };
  });
}

const listed = (p: string) => (p.match(/^- /gm) ?? []).length;
const leftOut = (p: string) => Number(/^(\d+) more skills? (?:is|are) enabled but not listed/m.exec(p)?.[1] ?? 0);
const named = (p: string) => /^More skills, by name only[^:]*: (.*)$/m.exec(p)?.[1].split(", ") ?? [];

describe("skills budget", () => {
  it("a few skills are all listed with their descriptions", () => {
    const s = skills(3);
    const p = skillsPrompt(s, 128_000);
    expect(listed(p)).toBe(3);
    expect(p).not.toMatch(/not listed/);
  });

  it("87 skills stay within the share of the window, and every skill is accounted for", () => {
    const s = skills(87);
    for (const w of [2_048, 8_192, 32_768]) {
      const p = skillsPrompt(s, w);
      // The closing note may go past the budget by its own length.
      expect(p.length).toBeLessThanOrEqual(w * SKILLS_SHARE * 4 + 250);
      expect(listed(p) + named(p).length + leftOut(p)).toBe(87);
    }
    expect(leftOut(skillsPrompt(s, 2_048))).toBeGreaterThan(0);
  });

  it("names are dropped last: descriptions give way first", () => {
    const s = skills(87);
    const p = skillsPrompt(s, 32_768);
    expect(listed(p)).toBeGreaterThan(0);
    expect(leftOut(p)).toBe(0);
    expect(named(p)[0]).toBe(s[listed(p)].name);
    expect(listed(skillsPrompt(s, 8_192))).toBeLessThan(listed(p));
    expect(leftOut(skillsPrompt(s, 8_192))).toBe(0);
  });

  it("a large or unknown window is capped", () => {
    const s = skills(87);
    for (const w of [1_000_000, 0, undefined]) expect(skillsPrompt(s, w).length).toBeLessThanOrEqual(SKILLS_MAX_TOKENS * 4 + 250);
    expect(skillsPrompt(s, 0)).toBe(skillsPrompt(s, undefined));
  });

  it("load_skill still loads a skill that was left out of the list", async () => {
    const s = skills(87);
    const last = s[86];
    expect(skillsPrompt(s, 2_048)).not.toContain(last.name);
    const r = await loadSkill(s, last.name);
    expect(r.ok).toBe(true);
    expect(r.text).toContain("Do thing 86.");
    const miss = await loadSkill(s, "no-such-skill");
    expect(miss.text).toContain(last.name);
  });

  it("load_skill output is capped by the window, and says so when cut", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "nova-skills-load-"));
    dirs.push(root);
    const dir = path.join(root, "huge");
    mkdirSync(dir);
    writeFileSync(path.join(dir, "SKILL.md"), `---\nname: huge\n---\n${"x".repeat(200_000)}`);
    writeFileSync(path.join(dir, "big.txt"), "y".repeat(150_000));
    writeFileSync(path.join(dir, "small.txt"), "short");
    const s: SkillRef[] = [{ name: "huge", description: "", dir, scope: "global" }];
    const body = await loadSkill(s, "huge", undefined, 8_192);
    expect(body.text.length).toBeLessThan(4_000);
    expect(body.text).toContain("(cut");
    expect((await loadSkill(s, "huge")).text.length).toBeLessThan(LOAD_MAX_TOKENS * 4 + 1_000);
    const file = await loadSkill(s, "huge", "big.txt", 8_192);
    expect(file.text.length).toBeLessThan(4_000);
    expect(file.text).toContain("(cut");
    expect((await loadSkill(s, "huge", "small.txt", 8_192)).text).not.toContain("(cut");
  });

  it("load_skill in a native turn caps its output by the engine's window", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "nova-skills-win-"));
    dirs.push(root);
    const dir = path.join(root, "huge");
    mkdirSync(dir);
    writeFileSync(path.join(dir, "SKILL.md"), `---\nname: huge\n---\n${"x".repeat(30_000)}`);
    const s: SkillRef[] = [{ name: "huge", description: "", dir, scope: "global" }];
    const reqs: { messages: { role: string; content: unknown }[] }[] = [];
    let turn = 0;
    const model = {
      async *stream(r: { messages: { role: string; content: unknown }[] }) {
        reqs.push({ messages: r.messages });
        const k = turn++;
        if (k === 0) yield { type: "tool_call", call: { id: "c1", name: "load_skill", args: { name: "huge", reason: "test" } } };
        else yield { type: "text", delta: "done" };
      },
    };
    const eng = new NativeEngine(model as never, { model: "m", window: 8_192, effort: "high", approvals: "full auto", root, compactAt: 0.85, env: {}, skills: s }, () => {});
    await eng.send("go", []);
    expect(String(reqs[1].messages.find((m) => m.role === "tool")?.content)).toContain("(cut");
  });

  it("the native system prompt and the SDK prompt use the window", () => {
    const s = skills(87);
    const root = mkdtempSync(path.join(tmpdir(), "nova-skills-root-"));
    dirs.push(root);
    const eng = new NativeEngine({ async *stream() {} } as never, { model: "m", window: 2_048, effort: "high", approvals: "ask", root, compactAt: 0.85, env: {}, skills: s }, () => {});
    const small = String(eng.messages[0].content);
    expect(leftOut(small)).toBeGreaterThan(0);
    eng.set({ window: 200_000 });
    expect(listed(String(eng.messages[0].content))).toBeGreaterThan(listed(small));
    expect(leftOut(sdkPlan({ skills: s, window: 2_048 }, false).prompt)).toBeGreaterThan(0);
    expect(listed(sdkPlan({ skills: s, window: 1_000_000 }, false).prompt)).toBeGreaterThan(0);
  });

  it("rebuilding the system prompt for a new window or model keeps the memory section", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "nova-skills-root-"));
    dirs.push(root);
    const model = {
      async *stream() {
        yield { type: "text", delta: "ok" };
      },
    };
    const memory = { store: { index: async () => "- prefers tabs" }, read: true, write: false };
    const eng = new NativeEngine(model as never, { model: "m", provider: { id: "p" }, window: 2_048, effort: "high", approvals: "ask", root, compactAt: 0.85, env: {}, skills: skills(5), memory: memory as never }, () => {});
    await eng.send("hi", []);
    eng.set({ window: 200_000 });
    eng.set({ model: "m2" });
    const sys = String(eng.messages[0].content);
    expect(sys).toContain("model m2");
    expect(sys.match(/## Memory\nWhat you remembered from earlier sessions:\n- prefers tabs/g)).toHaveLength(1);
  });
});
