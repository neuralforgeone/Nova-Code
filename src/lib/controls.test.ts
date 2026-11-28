import { describe, expect, it } from "vitest";
import { edgeIndex, stepIndex, typeAhead } from "./selectnav";
import { dayPattern, formatDay, localStamp, parseDay, splitStamp } from "./datefield";

const opts = (...l: string[]) => l.map((label) => ({ label, disabled: label.startsWith("-") }));

describe("select keyboard", () => {
  const o = opts("Alpha", "-Beta", "Gamma", "Delta");
  it("steps over disabled options and stops at the ends", () => {
    expect(stepIndex(o, 0, 1)).toBe(2);
    expect(stepIndex(o, 2, -1)).toBe(0);
    expect(stepIndex(o, 3, 1)).toBe(3);
    expect(stepIndex(o, 0, -1)).toBe(0);
    expect(stepIndex(o, -1, 1)).toBe(0);
  });
  it("finds the first and last enabled option", () => {
    expect(edgeIndex(o, "first")).toBe(0);
    expect(edgeIndex(opts("-a", "b", "-c"), "last")).toBe(1);
    expect(edgeIndex(opts("-a"), "first")).toBe(-1);
  });
  it("type-ahead matches a prefix, cycles on a repeated letter and skips disabled", () => {
    const w = opts("daily", "weekdays", "weekly", "-wow", "cron");
    expect(typeAhead(w, "w", 0)).toBe(1);
    expect(typeAhead(w, "w", 1)).toBe(2);
    expect(typeAhead(w, "ww", 2)).toBe(1);
    expect(typeAhead(w, "weekl", 1)).toBe(2);
    expect(typeAhead(w, "cr", 0)).toBe(4);
    expect(typeAhead(w, "x", 0)).toBe(-1);
    expect(typeAhead(w, "D", 4)).toBe(0);
  });
  it("lowercases with the locale, so Turkish İ matches i", () => {
    expect(typeAhead(opts("ilk", "İkinci"), "i", 0, "tr-TR")).toBe(1);
  });
});

describe("date field", () => {
  it("writes and reads days in the locale's order", () => {
    expect(formatDay(2026, 3, 7, "en-US")).toBe("03/07/2026");
    expect(formatDay(2026, 3, 7, "tr-TR")).toBe("07.03.2026");
    expect(parseDay("3/7/2026", "en-US")).toEqual({ y: 2026, m: 3, d: 7 });
    expect(parseDay("7.3.2026", "tr-TR")).toEqual({ y: 2026, m: 3, d: 7 });
    expect(dayPattern("tr-TR", { day: "GG", month: "AA", year: "YYYY" })).toBe("GG.AA.YYYY");
  });
  it("rejects days that do not exist and short years", () => {
    expect(parseDay("02/30/2026", "en-US")).toBeNull();
    expect(parseDay("31.04.2026", "tr-TR")).toBeNull();
    expect(parseDay("1/2/26", "en-US")).toBeNull();
    expect(parseDay("1/2", "en-US")).toBeNull();
  });
  it("builds the datetime-local string, padded", () => {
    expect(localStamp("28.11.2026", "9:05", "tr-TR")).toBe("2026-11-28T09:05");
    expect(localStamp("28.11.2026", "25:00", "tr-TR")).toBe("");
    expect(Number.isFinite(new Date(localStamp("11/28/2026", "9:05", "en-US")).getTime())).toBe(true);
    expect(splitStamp("2026-11-28T09:05", "en-US")).toEqual({ date: "11/28/2026", time: "09:05" });
  });
});
