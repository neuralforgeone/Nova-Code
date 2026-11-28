import { describe, expect, it } from "vitest";
import { DEFAULT_LAYOUT, DEFAULT_ORDER, dropIndex, gridTemplate, moveCol, resetLayout, resizeEdge, sanitizeLayout, sanitizeOrder } from "./layout";

describe("pane order", () => {
  it("defaults to sidebar, editor, chat and keeps a saved order across a restart", () => {
    expect(DEFAULT_LAYOUT.order).toEqual(["sessions", "bench", "convo"]);
    const saved = JSON.parse(JSON.stringify({ ...DEFAULT_LAYOUT, order: ["convo", "sessions", "bench"] }));
    expect(sanitizeLayout(saved).order).toEqual(["convo", "sessions", "bench"]);
  });

  it("falls back to the default order for anything that is not each column once", () => {
    for (const bad of [undefined, "x", [], ["convo", "convo", "bench"], ["sessions", "bench"], ["sessions", "bench", "convo", "x"], ["a", "b", "c"]]) expect(sanitizeOrder(bad)).toEqual([...DEFAULT_ORDER]);
  });

  it("moves a column to any position, and refuses moves past the ends", () => {
    expect(moveCol(DEFAULT_ORDER, "convo", 0)).toEqual(["convo", "sessions", "bench"]);
    expect(moveCol(DEFAULT_ORDER, "sessions", 2)).toEqual(["bench", "convo", "sessions"]);
    expect(moveCol(DEFAULT_ORDER, "bench", 0)).toEqual(["bench", "sessions", "convo"]);
    expect(moveCol(DEFAULT_ORDER, "sessions", -1)).toBeNull();
    expect(moveCol(DEFAULT_ORDER, "convo", 3)).toBeNull();
    expect(moveCol(DEFAULT_ORDER, "bench", 1)).toBeNull();
  });

  it("drops a dragged column after every other column whose middle is left of the pointer", () => {
    const mids = { sessions: 150, bench: 700, convo: 1500 };
    expect(dropIndex(DEFAULT_ORDER, "convo", 100, mids)).toBe(0);
    expect(dropIndex(DEFAULT_ORDER, "convo", 400, mids)).toBe(1);
    expect(dropIndex(DEFAULT_ORDER, "convo", 900, mids)).toBe(2);
    expect(dropIndex(DEFAULT_ORDER, "sessions", 1600, mids)).toBe(2);
  });

  it("builds the grid columns for any order; chat focus shows only the chat wherever it is", () => {
    expect(gridTemplate(DEFAULT_ORDER, false)).toBe("var(--c1) minmax(0,1fr) var(--c3)");
    expect(gridTemplate(["convo", "bench", "sessions"], false)).toBe("var(--c3) minmax(0,1fr) var(--c1)");
    expect(gridTemplate(["convo", "sessions", "bench"], true)).toBe("minmax(0,1fr) 0px 0px");
    expect(gridTemplate(DEFAULT_ORDER, true)).toBe("0px 0px minmax(0,1fr)");
  });

  it("puts each resize handle on the edge that faces the editor", () => {
    expect([resizeEdge(DEFAULT_ORDER, "sessions"), resizeEdge(DEFAULT_ORDER, "convo")]).toEqual(["r", "l"]);
    expect([resizeEdge(["convo", "bench", "sessions"], "sessions"), resizeEdge(["convo", "bench", "sessions"], "convo")]).toEqual(["l", "r"]);
    expect([resizeEdge(["convo", "sessions", "bench"], "sessions"), resizeEdge(["convo", "sessions", "bench"], "convo")]).toEqual(["r", "r"]);
  });

  it("reset layout restores the default order, sizes and visibility", () => {
    expect(resetLayout()).toEqual({ ...DEFAULT_LAYOUT, order: ["sessions", "bench", "convo"] });
  });
});
