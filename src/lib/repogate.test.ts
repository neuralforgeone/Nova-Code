import { describe, expect, it } from "vitest";
import { mayOpen, type GateDeps } from "./repogate";

function gate(found: string[], answer = false, known: string[] = []) {
  const asked: string[] = [];
  const trusted: string[] = [];
  const looked: string[] = [];
  const d: GateDeps = { known: () => [...known, ...trusted], programs: async (p) => (looked.push(p), found), ask: async (title, body) => (asked.push(`${title}\n${body}`), answer), trust: (p) => void trusted.push(p) };
  return { d, asked, trusted, looked };
}

describe("opening a folder for the first time", () => {
  it("asks nothing when git would start nothing", async () => {
    const g = gate([]);
    expect(await mayOpen(g.d, "C:/work/shop")).toBe(true);
    expect(g.asked).toEqual([]);
    expect(g.trusted).toEqual([]);
  });

  it("names the programs, and a no opens nothing", async () => {
    const g = gate(["core.fsmonitor: ./watch.exe", "hook: post-checkout"]);
    expect(await mayOpen(g.d, "C:\\Downloads\\shop")).toBe(false);
    expect(g.asked[0]).toMatch(/^Open shop\?\n/);
    expect(g.asked[0]).toContain("- core.fsmonitor: ./watch.exe\n- hook: post-checkout");
    expect(g.trusted).toEqual([]);
  });

  it("asks once: a yes counts for this folder from then on, however it is written", async () => {
    const g = gate(["core.fsmonitor: ./watch.exe"], true);
    expect(await mayOpen(g.d, "C:\\Work\\Shop")).toBe(true);
    expect(await mayOpen(g.d, "c:/work/shop/")).toBe(true);
    expect(g.asked).toHaveLength(1);
  });

  it("does not ask for a folder that was open before or that NovaCode just cloned", async () => {
    const g = gate(["hook: pre-commit"], false, ["C:/work/shop"]);
    expect(await mayOpen(g.d, "C:/work/shop")).toBe(true);
    expect(await mayOpen(g.d, "C:/work/new", true)).toBe(true);
    expect(g.looked).toEqual([]);
  });

  it("cuts a long list and long lines", async () => {
    const g = gate(Array.from({ length: 20 }, (_, i) => `filter.f${i}.clean: ${"x".repeat(300)}`));
    await mayOpen(g.d, "/home/a/shop");
    expect(g.asked[0].length).toBeLessThan(1500);
    expect(g.asked[0]).toContain("- and 12 more");
  });
});
