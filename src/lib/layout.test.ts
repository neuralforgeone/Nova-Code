import { describe, expect, it } from "vitest";
import {
  DEFAULT_LAYOUT,
  LIMITS,
  bottomMax,
  effectiveBottom,
  effectiveColumns,
  resetPanel,
  resetSizes,
  resizeBottom,
  resizeColumn,
  sanitizeLayout,
  toggle,
  type LayoutState,
} from "./layout";

const base = (): LayoutState => ({ ...DEFAULT_LAYOUT });

describe("toggles", () => {
  it("flip one panel and leave the others", () => {
    const s = toggle(base(), "sidebar");
    expect(s.sidebarOpen).toBe(false);
    expect(s.bottomOpen).toBe(true);
    expect(s.chatOpen).toBe(true);
    expect(toggle(s, "sidebar").sidebarOpen).toBe(true);
    expect(toggle(base(), "bottom").bottomOpen).toBe(false);
    expect(toggle(base(), "chat").chatOpen).toBe(false);
  });

  it("keep the desired size of a hidden panel", () => {
    const s = toggle({ ...base(), chatW: 700 }, "chat");
    expect(s.chatW).toBe(700);
    expect(effectiveColumns(s, 1400).chat).toBe(0);
    expect(effectiveColumns(toggle(s, "chat"), 1400).chat).toBe(700);
  });

  it("do not mutate the input", () => {
    const s = base();
    toggle(s, "bottom");
    expect(s).toEqual(DEFAULT_LAYOUT);
  });
});

describe("column clamps", () => {
  const avail = 1400;

  it("clamp the sidebar to 200..480", () => {
    expect(resizeColumn(base(), "sidebar", 50, avail).sidebarW).toBe(200);
    expect(resizeColumn(base(), "sidebar", 900, avail).sidebarW).toBe(480);
    expect(resizeColumn(base(), "sidebar", 333.4, avail).sidebarW).toBe(333);
  });

  it("let the chat grow wider than the other panes, up to 960", () => {
    const s = resizeColumn(base(), "chat", 2000, 1800);
    expect(s.chatW).toBe(960);
    expect(s.chatW).toBeGreaterThan(LIMITS.sidebar.max);
    expect(resizeColumn(base(), "chat", 100, avail).chatW).toBe(320);
  });

  it("never squeeze the editor under 360 px while dragging", () => {
    // 1400 - sidebar 272 - editor 360 = 768 left for the chat.
    const s = resizeColumn(base(), "chat", 960, avail);
    expect(s.chatW).toBe(768);
    expect(effectiveColumns(s, avail).editor).toBe(360);
  });

  it("give the chat more room when the sidebar is hidden", () => {
    const s = resizeColumn(toggle(base(), "sidebar"), "chat", 960, 1200);
    expect(s.chatW).toBe(1200 - 360);
  });
});

describe("effective columns on a small window", () => {
  it("shrink the chat first, then the sidebar, and never write back", () => {
    const s: LayoutState = { ...base(), sidebarW: 400, chatW: 900 };
    const a = effectiveColumns(s, 1200);
    expect(a.editor).toBe(360);
    expect(a.sidebar).toBe(400);
    expect(a.chat).toBe(1200 - 400 - 360);
    const b = effectiveColumns(s, 900);
    expect(b.chat).toBe(320);
    expect(b.sidebar).toBe(900 - 320 - 360);
    expect(s.chatW).toBe(900);
  });

  it("let the editor take what is left when even the minimums do not fit", () => {
    const c = effectiveColumns(base(), 700);
    expect(c.sidebar).toBe(200);
    expect(c.chat).toBe(320);
    expect(c.editor).toBe(180);
  });

  it("use the desired sizes when they fit", () => {
    expect(effectiveColumns(base(), 1600)).toEqual({ sidebar: 272, chat: 440, editor: 888 });
  });
});

describe("chat while no editor tab is open", () => {
  const idle = { idle: true };

  it("widens the chat up to its maximum", () => {
    expect(effectiveColumns(base(), 2000, idle).chat).toBe(LIMITS.chat.max);
  });

  it("keeps the bench at the editor minimum", () => {
    // 1200 - sidebar 272 leaves 928; the chat takes 568 and the editor keeps 360.
    const a = effectiveColumns(base(), 1200, idle);
    expect(a.chat).toBe(1200 - 272 - LIMITS.editorMin);
    expect(a.editor).toBe(LIMITS.editorMin);
    expect(effectiveColumns(base(), 1400, idle).editor).toBe(LIMITS.editorMin);
  });

  it("is unchanged when not idle", () => {
    expect(effectiveColumns(base(), 1600, { idle: false })).toEqual({ sidebar: 272, chat: 440, editor: 888 });
    expect(effectiveColumns(base(), 1600)).toEqual(effectiveColumns(base(), 1600, { idle: false }));
  });

  it("keeps a closed chat at 0", () => {
    expect(effectiveColumns(toggle(base(), "chat"), 2000, idle).chat).toBe(0);
  });

  it("keeps a desired width that does not fit in the state, and shrinks it on screen as before", () => {
    const s: LayoutState = { ...base(), chatW: 900 };
    const c = effectiveColumns(s, 1000, idle);
    expect(c.chat).toBe(1000 - 272 - LIMITS.editorMin);
    expect(c.editor).toBe(LIMITS.editorMin);
    expect(s.chatW).toBe(900);
  });
});

describe("bottom panel", () => {
  it("clamp to 110..max(160, bench - 180)", () => {
    expect(bottomMax(800)).toBe(620);
    expect(bottomMax(250)).toBe(160);
    expect(resizeBottom(base(), 20, 800).bottomH).toBe(110);
    expect(resizeBottom(base(), 9999, 800).bottomH).toBe(620);
  });

  it("is 0 when hidden and squeezed on a short window", () => {
    expect(effectiveBottom(toggle(base(), "bottom"), 800)).toBe(0);
    expect(effectiveBottom({ ...base(), bottomH: 600 }, 500)).toBe(320);
  });
});

describe("reset", () => {
  it("double-click resets one pane", () => {
    const s: LayoutState = { ...base(), sidebarW: 400, chatW: 800, bottomH: 400 };
    expect(resetPanel(s, "chat")).toEqual({ ...s, chatW: 440 });
    expect(resetPanel(s, "sidebar")).toEqual({ ...s, sidebarW: 272 });
    expect(resetPanel(s, "bottom")).toEqual({ ...s, bottomH: 210 });
  });

  it("reset sizes keeps visibility", () => {
    const s: LayoutState = { ...base(), sidebarW: 400, chatW: 800, bottomH: 400, chatOpen: false };
    expect(resetSizes(s)).toEqual({ ...DEFAULT_LAYOUT, chatOpen: false });
  });
});

describe("sanitize", () => {
  it("falls back per field and clamps to static limits", () => {
    expect(sanitizeLayout(undefined)).toEqual(DEFAULT_LAYOUT);
    expect(sanitizeLayout("garbage")).toEqual(DEFAULT_LAYOUT);
    expect(
      sanitizeLayout({ sidebarW: 9000, chatW: "wide", bottomH: -5, sidebarOpen: "no", bottomOpen: false, chatOpen: true }),
    ).toEqual({ ...DEFAULT_LAYOUT, sidebarW: 480, bottomH: 110, bottomOpen: false });
    expect(sanitizeLayout({ sidebarW: NaN, chatW: Infinity }).sidebarW).toBe(272);
  });
});
