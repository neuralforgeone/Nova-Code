// Layout state for the four panes (sidebar | editor + bottom panel | chat), as pure functions.
// Desired sizes are what the user dragged to and persist; effective sizes fit the current
// window and never persist, so a small window never rewrites the desired ones.

export type Panel = "sidebar" | "bottom" | "chat";
/** The three columns, in the order they can be dragged into by their grip. */
export type Col = "sessions" | "bench" | "convo";
export const DEFAULT_ORDER: readonly Col[] = Object.freeze(["sessions", "bench", "convo"]);

export interface LayoutState {
  sidebarW: number;
  chatW: number;
  bottomH: number;
  sidebarOpen: boolean;
  bottomOpen: boolean;
  chatOpen: boolean;
  /** Left to right. */
  order: Col[];
}

// Numbers come from the v10 mockup (docs/design/novacode-v10.html, resize block).
export const LIMITS = {
  sidebar: { min: 200, max: 480, def: 272 },
  // The chat may grow wider than every other pane.
  chat: { min: 320, max: 960, def: 440 },
  bottom: { min: 110, def: 210, maxFloor: 160, benchReserve: 180 },
  editorMin: 360,
  /** Arrow-key step on a focused resize handle, in px. */
  step: 16,
} as const;

export const DEFAULT_LAYOUT: Readonly<LayoutState> = Object.freeze({
  sidebarW: LIMITS.sidebar.def,
  chatW: LIMITS.chat.def,
  bottomH: LIMITS.bottom.def,
  sidebarOpen: true,
  bottomOpen: true,
  chatOpen: true,
  order: [...DEFAULT_ORDER],
});

export function clamp(v: number, min: number, max: number): number {
  return Math.min(Math.max(v, min), Math.max(min, max));
}

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isBool = (v: unknown): v is boolean => typeof v === "boolean";

/** Turns anything read from disk into a valid state. Bad fields fall back to defaults. */
export function sanitizeLayout(raw: unknown): LayoutState {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const d = DEFAULT_LAYOUT;
  return {
    sidebarW: isNum(r.sidebarW) ? Math.round(clamp(r.sidebarW, LIMITS.sidebar.min, LIMITS.sidebar.max)) : d.sidebarW,
    chatW: isNum(r.chatW) ? Math.round(clamp(r.chatW, LIMITS.chat.min, LIMITS.chat.max)) : d.chatW,
    // Upper bound depends on the window, so only the floor is enforced here.
    bottomH: isNum(r.bottomH) ? Math.round(Math.max(r.bottomH, LIMITS.bottom.min)) : d.bottomH,
    sidebarOpen: isBool(r.sidebarOpen) ? r.sidebarOpen : d.sidebarOpen,
    bottomOpen: isBool(r.bottomOpen) ? r.bottomOpen : d.bottomOpen,
    chatOpen: isBool(r.chatOpen) ? r.chatOpen : d.chatOpen,
    order: sanitizeOrder(r.order),
  };
}

/** Each column exactly once; anything else is the default order. */
export function sanitizeOrder(raw: unknown): Col[] {
  if (!Array.isArray(raw) || raw.length !== DEFAULT_ORDER.length) return [...DEFAULT_ORDER];
  const seen = new Set(raw);
  return DEFAULT_ORDER.every((c) => seen.has(c)) ? (raw as Col[]).slice() : [...DEFAULT_ORDER];
}

/** Moves a column to position `to` (0 is leftmost). Out of range or no change returns null. */
export function moveCol(order: readonly Col[], col: Col, to: number): Col[] | null {
  const from = order.indexOf(col);
  if (from < 0 || to < 0 || to >= order.length || to === from) return null;
  const next = order.filter((c) => c !== col);
  next.splice(to, 0, col);
  return next;
}

/** How far into a neighbouring column the pointer goes before the dragged column takes its place. */
const SWAP_AT = (width: number) => Math.min(width / 4, 120);

/**
 * Where a dragged column lands, moved `dx` from where it was: the number of other columns it
 * ends up right of. Its leading edge decides, not the pointer (a grip can sit anywhere on the
 * column): moving right it passes a column once its right edge is SWAP_AT into it, moving left
 * once its left edge is, so a wide editor never has to be crossed halfway.
 */
export function dropIndex(order: readonly Col[], col: Col, dx: number, rects: Record<Col, { left: number; right: number }>): number {
  const from = order.indexOf(col);
  const self = rects[col];
  return order.filter((c, i) => {
    if (c === col) return false;
    const r = rects[c];
    const w = r.right - r.left;
    // A closed column (no width) keeps its place: there is nothing on screen to drag past.
    if (w <= 2) return i < from;
    return i > from ? self.right + dx > r.left + SWAP_AT(w) : self.left + dx > r.right - SWAP_AT(w);
  }).length;
}

/**
 * The grid's columns for an order: the sidebar and chat at their widths (--c1, --c3), the
 * workbench takes the rest. In chat focus mode only the chat shows, wherever it is.
 */
export function gridTemplate(order: readonly Col[], focus: boolean): string {
  return order.map((c) => (focus ? (c === "convo" ? "minmax(0,1fr)" : "0px") : c === "sessions" ? "var(--c1)" : c === "convo" ? "var(--c3)" : "minmax(0,1fr)")).join(" ");
}

/** A fixed-width column's resize handle sits on the edge that faces the workbench. */
export function resizeEdge(order: readonly Col[], col: "sessions" | "convo"): "r" | "l" {
  return order.indexOf(col) < order.indexOf("bench") ? "r" : "l";
}

/** "Reset layout": the default order, sizes and visibility. */
export function resetLayout(): LayoutState {
  return { ...DEFAULT_LAYOUT, order: [...DEFAULT_ORDER] };
}

export function isOpen(s: LayoutState, p: Panel): boolean {
  return p === "sidebar" ? s.sidebarOpen : p === "bottom" ? s.bottomOpen : s.chatOpen;
}

export function setOpen(s: LayoutState, p: Panel, open: boolean): LayoutState {
  if (p === "sidebar") return { ...s, sidebarOpen: open };
  if (p === "bottom") return { ...s, bottomOpen: open };
  return { ...s, chatOpen: open };
}

export function toggle(s: LayoutState, p: Panel): LayoutState {
  return setOpen(s, p, !isOpen(s, p));
}

export interface Columns {
  sidebar: number;
  chat: number;
  editor: number;
}

/**
 * Column widths that fit `avail` px (the grid width minus padding and gaps).
 * When the desired sizes leave the editor under its minimum, the chat gives way
 * first, down to its minimum, then the sidebar. If even the minimums do not fit,
 * the editor takes what is left; the window's minWidth keeps that from happening.
 * `idle` (no editor tab open) lets the chat widen into the room the editor would
 * have had, up to its maximum, never under the editor minimum.
 */
export function effectiveColumns(s: LayoutState, avail: number, opts: { idle?: boolean } = {}): Columns {
  let sidebar = s.sidebarOpen ? s.sidebarW : 0;
  let chat = s.chatOpen ? s.chatW : 0;
  if (opts.idle && s.chatOpen) chat = Math.max(chat, Math.min(LIMITS.chat.max, avail - sidebar - LIMITS.editorMin));
  let over = sidebar + chat + LIMITS.editorMin - avail;
  if (over > 0 && s.chatOpen) {
    const give = Math.min(over, chat - LIMITS.chat.min);
    chat -= give;
    over -= give;
  }
  if (over > 0 && s.sidebarOpen) {
    const give = Math.min(over, sidebar - LIMITS.sidebar.min);
    sidebar -= give;
    over -= give;
  }
  return { sidebar, chat, editor: Math.max(0, avail - sidebar - chat) };
}

/** Largest bottom panel height for a bench (editor column) of `benchH` px. */
export function bottomMax(benchH: number): number {
  return Math.max(LIMITS.bottom.maxFloor, benchH - LIMITS.bottom.benchReserve);
}

export function effectiveBottom(s: LayoutState, benchH: number): number {
  return s.bottomOpen ? clamp(s.bottomH, LIMITS.bottom.min, bottomMax(benchH)) : 0;
}

/**
 * Sets the desired width of a column from a drag or arrow key.
 * The value is clamped to the pane's own limits and to the room left after the
 * other column (at its effective width) and the editor minimum.
 */
export function resizeColumn(s: LayoutState, p: "sidebar" | "chat", v: number, avail: number): LayoutState {
  const eff = effectiveColumns(s, avail);
  const other = p === "sidebar" ? eff.chat : eff.sidebar;
  const lim = LIMITS[p];
  const room = avail - other - LIMITS.editorMin;
  const w = Math.round(clamp(v, lim.min, Math.min(lim.max, room)));
  return p === "sidebar" ? { ...s, sidebarW: w } : { ...s, chatW: w };
}

export function resizeBottom(s: LayoutState, v: number, benchH: number): LayoutState {
  return { ...s, bottomH: Math.round(clamp(v, LIMITS.bottom.min, bottomMax(benchH))) };
}

/** Double-click on a handle: back to the default size for that pane. */
export function resetPanel(s: LayoutState, p: Panel): LayoutState {
  if (p === "sidebar") return { ...s, sidebarW: DEFAULT_LAYOUT.sidebarW };
  if (p === "chat") return { ...s, chatW: DEFAULT_LAYOUT.chatW };
  return { ...s, bottomH: DEFAULT_LAYOUT.bottomH };
}

/** "Reset panel sizes": every size back to default, visibility unchanged. */
export function resetSizes(s: LayoutState): LayoutState {
  return { ...s, sidebarW: DEFAULT_LAYOUT.sidebarW, chatW: DEFAULT_LAYOUT.chatW, bottomH: DEFAULT_LAYOUT.bottomH };
}
