import { describe, expect, it } from "vitest";
import { NO_TICKS, isTicked, ticksOf, toggleTick } from "./ticks";

describe("ticks on a multi-select question", () => {
  it("toggles options and lists them in the options' order", () => {
    let t = toggleTick(NO_TICKS, "q1", "Types");
    t = toggleTick(t, "q1", "Tests");
    expect(ticksOf(t, "q1", ["Tests", "Lint", "Types"])).toEqual(["Tests", "Types"]);
    t = toggleTick(t, "q1", "Types");
    expect(isTicked(t, "q1", "Types")).toBe(false);
  });

  it("starts clear for a new question", () => {
    const t = toggleTick(NO_TICKS, "q1", "Tests");
    expect(isTicked(t, "q2", "Tests")).toBe(false);
    expect(ticksOf(t, "q2", ["Tests"])).toEqual([]);
    expect(toggleTick(t, "q2", "Lint")).toEqual({ id: "q2", picks: ["Lint"] });
  });
});
