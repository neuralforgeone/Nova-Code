import { describe, expect, it } from "vitest";
import { placeTip, spotAbove } from "./menupos";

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

describe("a menu above its button", () => {
  const view = { w: 1000, h: 700 };
  const button = { left: 500, right: 600, top: 600 };
  it("starts at the button's left edge, or ends at its right one", () => {
    expect(spotAbove(200, button, false, view)).toEqual({ left: 500, bottom: 106 });
    expect(spotAbove(200, button, true, view)).toEqual({ left: 400, bottom: 106 });
  });
  it("stays inside the window", () => {
    expect(spotAbove(600, button, false, view).left).toBe(392);
    expect(spotAbove(700, button, true, view).left).toBe(8);
  });
  it("stands at the button in the zoomed look too", () => {
    const { left, bottom } = spotAbove(184, button, false, view, 0.92);
    expect(left * 0.92).toBeCloseTo(500);
    expect(700 - bottom * 0.92).toBeCloseTo(594);
  });
});

