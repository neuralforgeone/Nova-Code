import { describe, expect, it } from "vitest";
import { ctxBlocks } from "./ctxbar";

describe("ctxBlocks", () => {
  it("draws nothing at 0%", () => {
    expect(ctxBlocks(0)).toBe(0);
  });
  it("draws at least one block above 0%", () => {
    expect(ctxBlocks(0.4)).toBe(1);
  });
  it("scales to 24 blocks at 100%", () => {
    expect(ctxBlocks(50)).toBe(12);
    expect(ctxBlocks(100)).toBe(24);
  });
});
