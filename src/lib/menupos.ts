// Where a floating menu goes: next to its anchor and fully inside the window.

/**
 * The compact look zooms the page: an element's place on screen is in screen pixels, its style is
 * not. A place on screen must be divided by this to go into a style.
 */
export const zoomOf = (el: Element): number => (el as Element & { currentCSSZoom?: number }).currentCSSZoom ?? (parseFloat(getComputedStyle(document.body).zoom) || 1);

/** Under a point (right-click), or under a button with the menu's right edge on `x`. */
export interface MenuAnchor {
  /** Left edge, or the right edge to align to when `right`. */
  x: number;
  right: boolean;
  /** Top when it opens downwards; bottom of the space above when it flips up. */
  below: number;
  above: number;
}

/**
 * Clamped on every side and flipped above the anchor when there is no room
 * below. Works in viewport pixels and divides by the page zoom (compact
 * density zooms the body, so CSS pixels there are smaller).
 */
export function placeMenu(size: { w: number; h: number }, at: MenuAnchor, view: { w: number; h: number }, zoom = 1): { left: number; top: number } {
  const m = 8;
  const left = Math.max(m, Math.min(view.w - size.w - m, at.right ? at.x - size.w : at.x));
  let top = at.below;
  if (top + size.h > view.h - m && at.above - size.h >= m) top = at.above - size.h;
  top = Math.max(m, Math.min(view.h - size.h - m, top));
  return { left: left / zoom, top: top / zoom };
}

/** Puts a menu at a point on screen, or beside it where it would leave the window, and shows it. */
export function placeAt(pop: HTMLElement, x: number, y: number): void {
  const zoom = zoomOf(pop);
  const p = placeMenu({ w: pop.offsetWidth * zoom, h: pop.offsetHeight * zoom }, { x, right: false, below: y, above: y }, { w: innerWidth, h: innerHeight }, zoom);
  pop.style.left = `${p.left}px`;
  pop.style.top = `${p.top}px`;
  pop.style.visibility = "visible";
}

/** Where a menu goes that opens upwards: its bottom stays where it is while it grows. `w`: its width on screen. */
export function spotAbove(w: number, anchor: { left: number; right: number; top: number }, right: boolean, view: { w: number; h: number }, zoom = 1): { left: number; bottom: number } {
  const left = Math.max(8, Math.min(view.w - w - 8, right ? anchor.right - w : anchor.left));
  return { left: left / zoom, bottom: (view.h - anchor.top + 6) / zoom };
}

/** Puts a menu above its anchor. */
export function placeAbove(pop: HTMLElement, anchor: HTMLElement, right = false): void {
  const zoom = zoomOf(pop);
  const p = spotAbove((pop.offsetWidth || 280) * zoom, anchor.getBoundingClientRect(), right, { w: innerWidth, h: innerHeight }, zoom);
  pop.style.left = `${p.left}px`;
  pop.style.bottom = `${p.bottom}px`;
}

/**
 * Where a tooltip goes: centred under its anchor (a viewport rect), above it
 * when there is no room below, and inside the window, `gap` pixels away.
 */
export function placeTip(size: { w: number; h: number }, anchor: { left: number; top: number; right: number; bottom: number }, view: { w: number; h: number }, zoom = 1, gap = 6): { left: number; top: number } {
  return placeMenu(size, { x: (anchor.left + anchor.right) / 2 - size.w / 2, right: false, below: anchor.bottom + gap, above: anchor.top - gap }, view, zoom);
}
