// The composer's context meter: green under 60%, amber from 60 to 85%, red over 85%.
import { describe, expect, it } from "vitest";
import { cacheRebuilt, contextPct, contextTone } from "./thread";

describe("prompt cache rebuilt", () => {
  const big = (cached: number) => ({ context: 60_000, window: 200_000, output: 0, cached });
  const HOUR = 60 * 60 * 1000;

  it("is a sharp drop from over half cached to under a tenth, on a large prompt", () => {
    expect(cacheRebuilt(90, big(3_000), null, 0)).toBe(true);
    expect(cacheRebuilt(51, big(5_000), null, 0)).toBe(true);
    expect(cacheRebuilt(50, big(3_000), null, 0)).toBe(false);
    expect(cacheRebuilt(90, big(6_000), null, 0)).toBe(false);
  });

  it("needs a reading before it and a cache count on this one", () => {
    expect(cacheRebuilt(null, big(3_000), null, 0)).toBe(false);
    expect(cacheRebuilt(90, { context: 60_000, window: 200_000, output: 0 }, null, 0)).toBe(false);
  });

  it("is not a note for a small prompt", () => {
    expect(cacheRebuilt(90, { ...big(1_000), context: 20_000 }, null, 0)).toBe(false);
    expect(cacheRebuilt(90, { ...big(1_000), context: 20_001 }, null, 0)).toBe(true);
  });

  it("shows at most once an hour", () => {
    expect(cacheRebuilt(90, big(3_000), 0, HOUR - 1)).toBe(false);
    expect(cacheRebuilt(90, big(3_000), 0, HOUR)).toBe(true);
  });
});

describe("context meter", () => {
  it("colors by how full the context is", () => {
    expect([0, 59, 60, 85, 86, 100].map(contextTone)).toEqual(["var(--add)", "var(--add)", "var(--warn)", "var(--warn)", "var(--del)", "var(--del)"]);
  });

  it("reads the share of the window, capped at 100", () => {
    expect(contextPct({ context: 120_000, window: 200_000, output: 0 })).toBe(60);
    expect(contextPct({ context: 300_000, window: 200_000, output: 0 })).toBe(100);
    expect(contextPct(null)).toBe(0);
  });
});
