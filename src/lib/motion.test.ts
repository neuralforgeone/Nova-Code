import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CALM_MS, applyMotion, decode } from "./motion";

/** Runs frames at this rate for this long. */
let frames: ((now: number) => void)[] = [];
const run = (hz: number, ms: number) => {
  for (const end = performance.now() + ms; performance.now() < end; ) {
    vi.advanceTimersByTime(1000 / hz);
    for (const f of frames.splice(0)) f(performance.now());
  }
};
/** An element that records its texts. */
const element = () => {
  const texts: string[] = [];
  return { texts, el: { set textContent(s: string) { texts.push(s); } } as unknown as HTMLElement };
};

beforeEach(() => {
  frames = [];
  vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
  vi.stubGlobal("requestAnimationFrame", (f: (now: number) => void) => frames.push(f));
  vi.stubGlobal("cancelAnimationFrame", () => {});
  applyMotion("full");
});
afterEach(() => {
  applyMotion("system");
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("a text that types itself in", () => {
  it("is not written on every frame of a fast screen", () => {
    const { el, texts } = element();
    decode(el, "reading state.ts", 240);
    run(320, 300);
    expect(texts.at(-1)).toBe("reading state.ts");
    expect(texts.length).toBeLessThanOrEqual(240 / CALM_MS + 2);
    expect(texts.length).toBeGreaterThan(10);
  });

  it("takes every frame of a slow one", () => {
    const { el, texts } = element();
    decode(el, "reading state.ts", 240);
    run(60, 300);
    expect(texts.length).toBeGreaterThanOrEqual(14);
  });

  it("stands there at once with reduced motion, and also when no frame ever comes", () => {
    const { el, texts } = element();
    applyMotion("reduce");
    decode(el, "a");
    expect(texts).toEqual(["a"]);
    applyMotion("full");
    decode(el, "reading");
    vi.advanceTimersByTime(400);
    expect(texts.at(-1)).toBe("reading");
  });
});
