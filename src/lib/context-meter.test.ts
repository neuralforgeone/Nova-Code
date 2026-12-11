// The composer's context meter: green under 60%, amber from 60 to 85%, red over 85%.
import { describe, expect, it } from "vitest";
import { contextPct, contextTone } from "./thread";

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
