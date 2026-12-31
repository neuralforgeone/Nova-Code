import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createReplay } from "./mapreplay";
import type { Stop } from "./maproute";

const stop = (kind: Stop["kind"], path: string | null = null): Stop => ({ kind, target: path ?? "x", path, state: "ok", times: 1, lines: [0, 0] });

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("the replay of a route", () => {
  it("goes through the stops one after the other, then is over", () => {
    const r = createReplay(() => [stop("read", "a.ts"), stop("grep"), stop("edit", "b.ts")]);
    expect(r.at()).toBeNull();
    r.play();
    const seen = [r.at()];
    for (let i = 0; i < 2000 && r.at() !== null; i++) {
      vi.advanceTimersByTime(10);
      if (r.at() !== seen.at(-1)) seen.push(r.at());
    }
    expect(seen).toEqual([0, 1, 2, null]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("stops where it is told to, and starts from the beginning again", () => {
    const r = createReplay(() => [stop("read", "a.ts"), stop("read", "b.ts"), stop("read", "c.ts")]);
    r.play();
    vi.advanceTimersByTime(1000);
    expect(r.at()).toBe(1);
    r.stop();
    expect(r.at()).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
    r.play();
    expect(r.at()).toBe(0);
  });

  it("shows a long route in about 24 seconds, however long it is", () => {
    const stops = Array.from({ length: 200 }, (_, i) => stop("read", `f${i}.ts`));
    const r = createReplay(() => stops);
    r.play();
    expect(r.pace()).toBeLessThan(0.2);
    vi.advanceTimersByTime(22_000);
    expect(r.at()).not.toBeNull();
    vi.advanceTimersByTime(4_000);
    expect(r.at()).toBeNull();
  });

  it("plays nothing without stops", () => {
    const r = createReplay(() => []);
    r.play();
    expect(r.at()).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });
});
