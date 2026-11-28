import { describe, expect, it } from "vitest";
import { BOOT_MS, bootPlays, bootTime } from "./boot";

describe("boot animation timing", () => {
  it("counts from the first frame on screen, not from when the page started", () => {
    // The page ran for 2.5 s before its first frame reached the screen: the animation still starts at 0.
    expect(bootTime(2500, null, false)).toBe(0);
    expect(bootTime(2500, 2500, false)).toBe(0);
    expect(bootTime(3400, 2500, false)).toBe(900);
    expect(bootTime(9000, 2500, false)).toBe(BOOT_MS);
  });

  it("any key jumps to the end", () => {
    expect(bootTime(100, 50, true)).toBe(BOOT_MS);
    expect(bootTime(100, null, true)).toBe(BOOT_MS);
  });

  it("plays only when turned on and motion is not reduced", () => {
    expect(bootPlays(true, false)).toBe(true);
    expect(bootPlays(true, true)).toBe(false);
    expect(bootPlays(false, false)).toBe(false);
  });
});
