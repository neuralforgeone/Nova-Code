import { describe, expect, it } from "vitest";
import { placeTip } from "./menupos";

describe("placeTip", () => {
  const view = { w: 1000, h: 700 };
  const size = { w: 120, h: 24 };

  it("centres under the anchor, gap pixels below", () => {
    expect(placeTip(size, { left: 400, top: 100, right: 440, bottom: 120 }, view)).toEqual({ left: 360, top: 126 });
  });
  it("flips above when there is no room below", () => {
    expect(placeTip(size, { left: 400, top: 670, right: 440, bottom: 690 }, view)).toEqual({ left: 360, top: 670 - 6 - 24 });
  });
  it("stays inside the window on the left and right", () => {
    expect(placeTip(size, { left: 0, top: 10, right: 20, bottom: 30 }, view).left).toBe(8);
    expect(placeTip(size, { left: 980, top: 10, right: 1000, bottom: 30 }, view).left).toBe(1000 - 120 - 8);
  });
  it("stays below, clamped, when neither side has room", () => {
    expect(placeTip({ w: 120, h: 400 }, { left: 400, top: 300, right: 440, bottom: 320 }, view).top).toBe(700 - 400 - 8);
  });
  it("divides by the page zoom", () => {
    expect(placeTip({ w: 92, h: 23 }, { left: 92, top: 0, right: 184, bottom: 40 }, view, 0.92)).toEqual({ left: 100, top: 50 });
  });
});
