import { beforeEach, describe, expect, it } from "vitest";
import { setLimitWindows, sessionLimits, usageNote, usageText, withUsageNote } from "./limits.ts";
import { Session } from "./session.ts";
import { classOf } from "./sdk.ts";

beforeEach(() => setLimitWindows([]));

describe("usage_limits text", () => {
  it("says so when nothing is known", () => {
    expect(usageText(sessionLimits())).toBe("No limits are known for this session.");
  });

  it("gives the cost against the cap, or says no cap is set", () => {
    expect(usageText(sessionLimits({ usd: 1.24, capUsd: 5 }))).toBe("Session cost $1.24 of a $5.00 cap (25%).");
    expect(usageText(sessionLimits({ usd: 1.24 }))).toBe("Session cost $1.24. No spend cap is set.");
  });

  it("gives the windows with their reset times, and the cost above them", () => {
    setLimitWindows([
      { name: "5h", usedPct: 72, resetsAt: "14:30" },
      { name: "weekly", usedPct: 41.4 },
    ]);
    expect(usageText(sessionLimits({ usd: 1.24, capUsd: 5 }))).toBe(
      "Session cost $1.24 of a $5.00 cap (25%).\n5h: 72% used, resets 14:30. weekly: 41% used.",
    );
    expect(usageText(sessionLimits())).toBe("5h: 72% used, resets 14:30. weekly: 41% used.");
  });
});

describe("the turn's usage note", () => {
  it("is absent while every known window and the cap are at half or less", () => {
    setLimitWindows([{ name: "5h", usedPct: 50 }]);
    expect(usageNote(sessionLimits({ usd: 2.5, capUsd: 5 }))).toBeNull();
    expect(usageNote(sessionLimits({ usd: 1, capUsd: 5 }))).toBeNull();
    expect(withUsageNote("hello", { usd: 1, capUsd: 5 })).toBe("hello");
  });

  it("lists every known window and the cap once one is above half", () => {
    setLimitWindows([
      { name: "5h", usedPct: 72, resetsAt: "14:30" },
      { name: "weekly", usedPct: 41 },
    ]);
    expect(usageNote(sessionLimits({ usd: 1.25, capUsd: 5 }))).toBe("Usage: 5h 72% (resets 14:30), weekly 41%, cap 25%.");
  });

  it("appears when only the cap is above half", () => {
    expect(usageNote(sessionLimits({ usd: 3, capUsd: 5 }))).toBe("Usage: cap 60%.");
    expect(withUsageNote("go", { usd: 3, capUsd: 5 })).toBe("go\n\nUsage: cap 60%.");
  });
});

describe("limits command and tool class", () => {
  it("sets the windows the limits read", async () => {
    await new Session("s1", () => {}).handle({ c: "limits", windows: [{ name: "5h", usedPct: 12 }] });
    expect(sessionLimits().windows).toEqual([{ name: "5h", usedPct: 12 }]);
    await new Session("s1", () => {}).handle({ c: "limits", windows: [] });
    expect(sessionLimits().windows).toEqual([]);
  });

  it("needs no approval on the Claude engine", () => {
    expect(classOf("mcp__nova__usage_limits")).toBe("other");
  });
});
