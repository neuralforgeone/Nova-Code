import { describe, expect, it } from "vitest";
import { createUsage, dayOf, restoreUsage } from "./usage";

const noop = async () => {};
const at = new Date(2026, 11, 17, 10).getTime();

describe("cost totals", () => {
  it("adds a cost to its model, project and day", () => {
    const u = createUsage({ load: async () => null, save: noop, now: () => at });
    u.addCost("Claude · Opus", "/work/a", 0.25, at);
    u.addCost("Claude · Opus", "/work/a", 0.5, at);
    u.addCost("Claude · Haiku", "/work/b", 0.1, at);
    expect(u.state().models["Claude · Opus"].usd).toBeCloseTo(0.75);
    expect(u.state().models["Claude · Opus"].runs).toBe(0);
    expect(u.state().projects).toEqual({ "/work/a": 0.75, "/work/b": 0.1 });
    expect(u.state().days).toEqual({ [dayOf(at)]: 0.85 });
  });

  it("ignores costs that are not positive numbers", () => {
    const u = createUsage({ load: async () => null, save: noop, now: () => at });
    u.addCost("m", "/p", 0, at);
    u.addCost("m", "/p", -1, at);
    u.addCost("m", "/p", Number.NaN, at);
    expect(u.state().projects).toEqual({});
    expect(u.state().days).toEqual({});
  });

  it("keeps a run's cost with its finished run count", () => {
    const u = createUsage({ load: async () => null, save: noop, now: () => at });
    u.addCost("m", "/p", 0.4, at);
    u.add("m", 100);
    u.addCost("m", "/p", 0.2, at);
    u.add("m", 50);
    expect(u.state().models.m).toEqual({ runs: 2, tokens: 150, usd: expect.closeTo(0.6) });
  });

  it("clears the costs on reset", () => {
    const u = createUsage({ load: async () => null, save: noop, now: () => at });
    u.addCost("m", "/p", 1, at);
    u.reset();
    expect(u.state().projects).toEqual({});
    expect(u.state().days).toEqual({});
  });
});

describe("cost persistence", () => {
  it("restores the saved costs", () => {
    const saved = JSON.parse(
      JSON.stringify({ since: 5, models: { m: { runs: 2, tokens: 9, usd: 0.6 } }, projects: { "/p": 0.6 }, days: { "2026-12-17": 0.6 } }),
    );
    const s = restoreUsage(saved);
    expect(s.models.m).toEqual({ runs: 2, tokens: 9, usd: 0.6 });
    expect(s.projects).toEqual({ "/p": 0.6 });
    expect(s.days).toEqual({ "2026-12-17": 0.6 });
  });

  it("reads an older save without costs as no costs", () => {
    const s = restoreUsage({ since: 5, models: { m: { runs: 1, tokens: 2 } } });
    expect(s.models.m).toEqual({ runs: 1, tokens: 2 });
    expect(s.projects).toEqual({});
    expect(s.days).toEqual({});
  });

  it("drops negative or non-numeric saved costs", () => {
    const s = restoreUsage({ since: 5, models: {}, projects: { "/p": -3, "/q": "x", "/r": 2 }, days: { d: -1 } });
    expect(s.projects).toEqual({ "/r": 2 });
    expect(s.days).toEqual({});
  });
});
