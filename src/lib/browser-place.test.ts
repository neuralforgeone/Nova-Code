// The native browser webview is placed over the visible part of its pane only: when the
// pane is wider than its column, the webview must not cover the chat next to it.
import { describe, expect, it } from "vitest";
import { clipBoxes, inward, visibleBox } from "./browsercfg";

describe("where the browser webview goes", () => {
  it("is cut to the column that scrolls it", () => {
    // Host 0..700 wide; the editor column shows 0..390; the chat starts at 390.
    expect(visibleBox({ left: 0, top: 80, right: 700, bottom: 660 }, [{ left: 0, top: 40, right: 390, bottom: 670 }])).toEqual({ left: 0, top: 80, right: 390, bottom: 660 });
  });

  it("follows every clipping box, scrolled or not", () => {
    const r = visibleBox({ left: -50, top: 0, right: 500, bottom: 900 }, [
      { left: 0, top: 0, right: 600, bottom: 800 },
      { left: 10, top: 20, right: 450, bottom: 1000 },
    ]);
    expect(r).toEqual({ left: 10, top: 20, right: 450, bottom: 800 });
  });

  it("hides the webview when nothing of the pane shows", () => {
    expect(visibleBox({ left: 400, top: 0, right: 700, bottom: 500 }, [{ left: 0, top: 0, right: 390, bottom: 500 }])).toBeNull();
  });

  it("collects every clipping ancestor, so the scrolling editor column cuts the webview", () => {
    const box = (right: number) => ({ left: 0, top: 0, right, bottom: 500 });
    type El = { parentElement: El | null; getBoundingClientRect: () => ReturnType<typeof box>; o: string };
    const app: El = { parentElement: null, getBoundingClientRect: () => box(1400), o: "hidden" };
    const editor: El = { parentElement: app, getBoundingClientRect: () => box(390), o: "auto" };
    const bview: El = { parentElement: editor, getBoundingClientRect: () => box(700), o: "visible" };
    const host = { parentElement: bview };
    const style = (e: Element) => ({ overflowX: (e as unknown as El).o, overflowY: (e as unknown as El).o });
    const clips = clipBoxes(host as unknown as Element, style);
    expect(clips.map((c) => c.right)).toEqual([390, 1400]);
    expect(visibleBox({ left: 0, top: 40, right: 700, bottom: 480 }, clips)?.right).toBe(390);
  });

  it("never reaches past the edge in device pixels, at any display scale", () => {
    // The core turns position and size into device pixels one by one, each rounded half away from zero.
    for (const k of [1, 1.25, 1.5, 1.75, 2]) {
      for (const [left, right] of [[1, 390], [3, 390], [0.6, 390.4], [200.3, 517.7]]) {
        const b = inward({ left, top: 10, right, bottom: 400 }, k);
        const px = Math.round(b.x * k) + Math.round(b.w * k);
        expect(px, `scale ${k}, ${left}..${right}`).toBeLessThanOrEqual(Math.floor(right * k));
        expect(Math.round(b.x * k)).toBeGreaterThanOrEqual(Math.ceil(left * k));
      }
    }
  });
});
