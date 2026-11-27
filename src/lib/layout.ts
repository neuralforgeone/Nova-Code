// Layout state for the four panes: left sidebar | editor (+ bottom panel) | right chat.
//
// Pure functions only, so the rules are unit-tested without a DOM.
// Two kinds of size live here:
// - desired sizes: what the user dragged to, persisted across restarts;
// - effective sizes: what fits the current window, derived and never persisted.
// A small window squeezes the effective sizes; it never rewrites the desired ones.

export type Panel = "sidebar" | "bottom" | "chat";

export interface LayoutState {
  sidebarW: number;
  chatW: number;
  bottomH: number;
  sidebarOpen: boolean;
  bottomOpen: boolean;
  chatOpen: boolean;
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
  };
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
 */
export function effectiveColumns(s: LayoutState, avail: number): Columns {
  let sidebar = s.sidebarOpen ? s.sidebarW : 0;
  let chat = s.chatOpen ? s.chatW : 0;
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
