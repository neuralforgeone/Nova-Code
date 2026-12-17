import { describe, expect, it } from "vitest";
import { runEstimate } from "./multirun";

describe("multi-run estimate", () => {
  const history = {
    "Claude · Opus": { runs: 2, tokens: 10, usd: 1 },
    "Claude · Haiku": { runs: 4, tokens: 10, usd: 0.4 },
    Local: { runs: 3, tokens: 10 },
  };

  it("has no estimate without history", () => {
    expect(runEstimate({}, ["Claude · Opus"])).toBeNull();
    expect(runEstimate(history, ["Claude · Sonnet"])).toBeNull();
    expect(runEstimate(history, [])).toBeNull();
  });

  it("sums the average past cost of each chosen model", () => {
    const e = runEstimate(history, ["Claude · Opus", "Claude · Haiku"]);
    expect(e?.usd).toBeCloseTo(0.5 + 0.1);
    expect(e?.runs).toBe(6);
  });

  it("counts a model with runs but no cost at zero", () => {
    const e = runEstimate(history, ["Local", "Claude · Opus"]);
    expect(e?.usd).toBeCloseTo(0.5);
    expect(e?.runs).toBe(5);
  });
});
