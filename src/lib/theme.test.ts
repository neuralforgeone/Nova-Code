import { describe, expect, it } from "vitest";
import { resolveLook, sanitizeAccent, sanitizeLook, watchOsScheme } from "./theme";

describe("resolveLook", () => {
  it("passes fixed looks through, whatever the OS says", () => {
    for (const os of [true, false]) {
      expect(resolveLook("soft", os)).toBe("soft");
      expect(resolveLook("hard", os)).toBe("hard");
      expect(resolveLook("paper", os)).toBe("paper");
    }
  });

  it("system follows the OS setting", () => {
    expect(resolveLook("system", true)).toBe("paper");
    expect(resolveLook("system", false)).toBe("soft");
  });
});

describe("sanitize", () => {
  it("falls back to soft and amber", () => {
    expect(sanitizeLook("neon")).toBe("soft");
    expect(sanitizeLook(undefined)).toBe("soft");
    expect(sanitizeLook("system")).toBe("system");
    expect(sanitizeAccent("pink")).toBe("amber");
    expect(sanitizeAccent("ice")).toBe("ice");
  });
});

describe("watchOsScheme", () => {
  it("reports the current value, then every change, until unsubscribed", () => {
    let handler: ((e: { matches: boolean }) => void) | undefined;
    const mq = {
      matches: false,
      addEventListener: (_: string, h: (e: { matches: boolean }) => void) => (handler = h),
      removeEventListener: () => (handler = undefined),
    };
    const seen: boolean[] = [];
    const stop = watchOsScheme((v) => seen.push(v), mq as never);
    handler?.({ matches: true });
    handler?.({ matches: false });
    stop();
    expect(handler).toBeUndefined();
    expect(seen).toEqual([false, true, false]);
    // What the look becomes at each step for a user on "system":
    expect(seen.map((v) => resolveLook("system", v))).toEqual(["soft", "paper", "soft"]);
  });
});
