// Find in this conversation: matching items, moving between them, the count.

import { describe, expect, it } from "vitest";
import { findCount, matchItems, stepMatch, textSpans } from "./findchat";

const ITEMS = ["add rate limiting to login", "Reading src/login.rs", "Wrote src/limiter.rs", "All tests pass.\nLogin   is limited."];

describe("find in this conversation", () => {
  it("matches items regardless of case and spacing", () => {
    expect(matchItems(ITEMS, "login")).toEqual([0, 1, 3]);
    expect(matchItems(ITEMS, "LOGIN IS")).toEqual([3]);
    expect(matchItems(ITEMS, "  ")).toEqual([]);
    expect(matchItems(ITEMS, "nothing here")).toEqual([]);
  });
  it("moves with wrap-round both ways (enter, shift enter, the arrows)", () => {
    expect(stepMatch(0, 3, 1)).toBe(1);
    expect(stepMatch(2, 3, 1)).toBe(0);
    expect(stepMatch(0, 3, -1)).toBe(2);
    expect(stepMatch(0, 0, 1)).toBe(0);
  });
  it("shows 1 of N, no matches, or nothing for an empty box", () => {
    expect(findCount(0, 3, "login")).toEqual({ key: "{i} of {n}", vars: { i: 1, n: 3 } });
    expect(findCount(0, 0, "zzz")).toEqual({ key: "no matches" });
    expect(findCount(0, 0, " ")).toBeNull();
  });
  it("finds the words inside a text for the highlight", () => {
    expect(textSpans("Login and login", "login")).toEqual([
      [0, 5],
      [10, 15],
    ]);
    expect(textSpans("aaaa", "aa")).toEqual([
      [0, 2],
      [2, 4],
    ]);
    expect(textSpans("x", "")).toEqual([]);
  });
});
