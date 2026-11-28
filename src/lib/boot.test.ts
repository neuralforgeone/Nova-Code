import { describe, expect, it } from "vitest";
import { BOOT_MS, FADE_MS, FLARE_AT, LINE_AT, LINE_MS, bootPlays, bootStage, bootTime, decodeText } from "./boot";

describe("star boot animation", () => {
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

  it("grows the star with each loading line, then flares; all of it fits in about 2.5 s", () => {
    expect(LINE_AT.map((at) => bootStage(at).line)).toEqual([0, 1, 2]);
    expect(LINE_AT.map((at) => bootStage(at).grow)).toEqual([0.35, 0.7, 1]);
    expect(bootStage(FLARE_AT)).toEqual({ grow: 0.25, energy: 0, line: -1 });
    expect(LINE_AT[2] + LINE_MS).toBeLessThan(FLARE_AT);
    expect(BOOT_MS + FADE_MS).toBeLessThanOrEqual(2500);
  });

  it("types a line letter by letter over random glyphs and keeps the spaces", () => {
    expect(decodeText("opening nova-api", 0, () => "#")).toBe("####### ########");
    expect(decodeText("opening nova-api", 0.5, () => "#")).toBe("opening ########");
    expect(decodeText("opening nova-api", 1, () => "#")).toBe("opening nova-api");
  });
});
