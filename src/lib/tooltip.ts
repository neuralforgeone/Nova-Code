// The app's one tooltip, in place of the native Windows title tooltips.
// Call sites write data-tip="…" (the text may change while it shows; "" or no
// attribute means no tooltip, and \n starts a new line). One element and a few
// delegated listeners on the window serve the whole page: it shows after a
// short hover or on keyboard focus, and hides on leave, blur, click, scroll,
// Esc and window blur. A native `title` that still reaches the page (set by a
// library, say) is moved to data-tip the moment it is hovered, so it never shows.

import { placeTip } from "./menupos";

const DELAY = 400;
/** Moving straight from one tooltip to the next shows the next one at once. */
const WARM = 300;
const TIP_ID = "nova-tip";
/** Taller than this, a hovered anchor gets its tip by the pointer. */
const TALL = 48;
/** Esc in these belongs to them (close the dialog, the menu, the panel). */
const OVERLAY = ".scrim, .pop, .set, .lightbox, .onb, [role=dialog], [role=alertdialog]";

/** Mounts the tooltip on this page; returns the teardown. */
export function mountTooltips(): () => void {
  const tip = document.createElement("div");
  tip.id = TIP_ID;
  tip.className = "ntip";
  tip.setAttribute("role", "tooltip");
  tip.hidden = true;
  document.body.append(tip);

  /** The element the tooltip shows for, and the one waiting for its delay. */
  let anchor: HTMLElement | null = null;
  let pending: HTMLElement | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** Shown by keyboard focus (stays while the mouse wanders) rather than hover. */
  let viaFocus = false;
  let hiddenAt = 0;
  /** Pressed: no tooltip on it again until the pointer leaves it. */
  let pressed: HTMLElement | null = null;
  /** The last pointer position, for anchors too tall to sit the tip under. */
  let pointer: { x: number; y: number } | null = null;

  // While shown: the text follows the attribute, and a removed anchor takes the tooltip with it.
  const attrs = new MutationObserver(() => refresh());
  const tree = new MutationObserver(() => anchor && !anchor.isConnected && hide());

  const textOf = (el: HTMLElement) => el.getAttribute("data-tip") ?? "";

  /** The data-tip element for an event target, after moving a native title over. */
  const find = (n: EventTarget | null): HTMLElement | null => {
    if (!(n instanceof Element)) return null;
    const titled = n.closest("[title]");
    if (titled instanceof HTMLElement && !(titled instanceof HTMLIFrameElement) && titled !== document.documentElement) {
      const text = titled.getAttribute("title") ?? "";
      titled.removeAttribute("title");
      if (!titled.hasAttribute("data-tip")) titled.setAttribute("data-tip", text);
    }
    const el = n.closest("[data-tip]");
    return el instanceof HTMLElement && el !== tip ? el : null;
  };

  const link = (el: HTMLElement, text: string) => {
    anchor = el;
    // Screen readers get the text as a description, unless it only repeats the name.
    if (text.trim() !== (el.getAttribute("aria-label") ?? "").trim()) {
      const ids = (el.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean);
      if (!ids.includes(TIP_ID)) el.setAttribute("aria-describedby", [...ids, TIP_ID].join(" "));
    }
    attrs.observe(el, { attributes: true, attributeFilter: ["data-tip", "aria-expanded"] });
    tree.observe(document.body, { childList: true, subtree: true });
  };
  const unlink = () => {
    attrs.disconnect();
    tree.disconnect();
    const el = anchor;
    anchor = null;
    if (!el) return;
    const ids = (el.getAttribute("aria-describedby") ?? "").split(/\s+/).filter((x) => x && x !== TIP_ID);
    if (ids.length) el.setAttribute("aria-describedby", ids.join(" "));
    else el.removeAttribute("aria-describedby");
  };

  const place = () => {
    if (!anchor) return;
    let r: { left: number; top: number; right: number; bottom: number; width: number; height: number } = anchor.getBoundingClientRect();
    if (!r.width && !r.height) return hide();
    // A tall anchor (a divider, the boot screen) under the mouse: the tip goes by the pointer, not its far end.
    if (!viaFocus && r.height > TALL && pointer) r = { left: pointer.x, right: pointer.x, top: pointer.y - 8, bottom: pointer.y + 16, width: 0, height: 24 };
    // CSS pixels in the body are zoomed (compact density), as in the session menu.
    const zoom = (tip as HTMLElement & { currentCSSZoom?: number }).currentCSSZoom ?? (parseFloat(getComputedStyle(document.body).zoom) || 1);
    const p = placeTip({ w: tip.offsetWidth * zoom, h: tip.offsetHeight * zoom }, r, { w: innerWidth, h: innerHeight }, zoom);
    tip.style.left = `${p.left}px`;
    tip.style.top = `${p.top}px`;
    tip.style.visibility = "visible";
  };

  const show = (el: HTMLElement) => {
    clearTimeout(timer);
    pending = null;
    const text = textOf(el);
    // No tooltip over an open menu, nor for an empty text.
    if (!text.trim() || !el.isConnected || el.getAttribute("aria-expanded") === "true") return hide();
    if (anchor !== el) {
      unlink();
      link(el, text);
    }
    tip.textContent = text;
    tip.style.visibility = "hidden";
    tip.hidden = false;
    place();
  };
  const refresh = () => anchor && show(anchor);

  const hide = () => {
    clearTimeout(timer);
    pending = null;
    if (!anchor) return;
    unlink();
    tip.hidden = true;
    hiddenAt = performance.now();
  };

  const schedule = (el: HTMLElement, focus: boolean) => {
    if (el === anchor) return void (viaFocus = focus || viaFocus);
    clearTimeout(timer);
    viaFocus = focus;
    if (anchor || performance.now() - hiddenAt < WARM) return show(el);
    pending = el;
    timer = setTimeout(() => pending === el && show(el), DELAY);
  };

  const onMove = (e: PointerEvent) => {
    pointer = { x: e.clientX, y: e.clientY };
  };
  const onOver = (e: PointerEvent) => {
    if (e.pointerType === "touch") return;
    onMove(e);
    const el = find(e.target);
    if (el !== pressed) pressed = null;
    if (!el) {
      if (pending && !viaFocus) (clearTimeout(timer), (pending = null));
      if (anchor && !viaFocus) hide();
      return;
    }
    if (el !== pressed) schedule(el, false);
  };
  const onOut = (e: PointerEvent) => {
    // Leaving the window: nothing else gets a pointerover.
    const to = e.relatedTarget;
    if (to instanceof Node && document.documentElement.contains(to)) return;
    pressed = null;
    if (!viaFocus) hide();
  };
  const onDown = (e: PointerEvent) => {
    pressed = find(e.target);
    hide();
  };
  const onFocusIn = (e: FocusEvent) => {
    const target = e.target;
    if (!(target instanceof Element)) return;
    // Keyboard focus only: a click, or focus put back by a closing dialog, shows nothing.
    let keyboard = false;
    try {
      keyboard = target.matches(":focus-visible");
    } catch {
      keyboard = false;
    }
    const el = keyboard ? find(target) : null;
    if (el) schedule(el, true);
    else if (viaFocus) hide();
  };
  const onFocusOut = (e: FocusEvent) => {
    const target = e.target as Node;
    if (viaFocus && (anchor?.contains(target) || pending?.contains(target))) hide();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || !(anchor || pending)) return;
    // Esc on the focused control only closes its tooltip; anywhere else (a hover
    // tooltip, or one inside a dialog or menu) it also does what it did before.
    const own = !!anchor && viaFocus && anchor.contains(document.activeElement) && !anchor.closest(OVERLAY);
    hide();
    if (own) {
      e.preventDefault();
      e.stopPropagation();
    }
  };
  const onScroll = (e: Event) => {
    const t = e.target;
    if (anchor && (t === document || (t instanceof Node && t.contains(anchor)))) hide();
    else if (pending && t instanceof Node && t.contains(pending)) (clearTimeout(timer), (pending = null));
  };
  const onBlur = () => hide();

  const opts = { capture: true } as const;
  window.addEventListener("pointerover", onOver, opts);
  window.addEventListener("pointermove", onMove, { capture: true, passive: true });
  window.addEventListener("pointerout", onOut, opts);
  window.addEventListener("pointerdown", onDown, opts);
  window.addEventListener("focusin", onFocusIn, opts);
  window.addEventListener("focusout", onFocusOut, opts);
  window.addEventListener("keydown", onKey, opts);
  window.addEventListener("scroll", onScroll, { capture: true, passive: true });
  window.addEventListener("resize", onBlur);
  window.addEventListener("blur", onBlur);
  return () => {
    hide();
    clearTimeout(timer);
    window.removeEventListener("pointerover", onOver, opts);
    window.removeEventListener("pointermove", onMove, opts);
    window.removeEventListener("pointerout", onOut, opts);
    window.removeEventListener("pointerdown", onDown, opts);
    window.removeEventListener("focusin", onFocusIn, opts);
    window.removeEventListener("focusout", onFocusOut, opts);
    window.removeEventListener("keydown", onKey, opts);
    window.removeEventListener("scroll", onScroll, opts);
    window.removeEventListener("resize", onBlur);
    window.removeEventListener("blur", onBlur);
    tip.remove();
  };
}
