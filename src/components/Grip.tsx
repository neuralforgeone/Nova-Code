// The ⠿ grip of a column. Drag it, or use the left and right arrow keys.

import { createSignal, type JSX } from "solid-js";
import { t } from "../lib/i18n";
import { dropIndex, type Col } from "../lib/layout";
import { zoomOf } from "../lib/menupos";
import { reducedMotion } from "../lib/motion";
import type { AppState } from "../state";

const NAMES: Record<Col, string> = { sessions: "sidebar", bench: "editor", convo: "chat" };
const SLIDE_MS = 320;

let landing: ReturnType<typeof setTimeout> | undefined;
/** True until the columns stop sliding. */
function moving(app: AppState, on: boolean) {
  clearTimeout(landing);
  const set = () => {
    document.querySelector(".grid")?.classList.toggle("open", on);
    app.setMoving(on);
  };
  if (on || reducedMotion()) set();
  else landing = setTimeout(set, SLIDE_MS);
}

/** The column elements on screen, by name. */
function columns(): Partial<Record<Col, HTMLElement>> {
  const out: Partial<Record<Col, HTMLElement>> = {};
  for (const c of ["sessions", "bench", "convo"] as Col[]) {
    const el = document.querySelector<HTMLElement>(`.grid > .col.${c}`);
    if (el) out[c] = el;
  }
  return out;
}

/** Moves the columns with a short slide from where they were (none under reduced motion). `skip` follows the pointer instead. */
function slide(change: () => void, after?: () => void, skip?: HTMLElement) {
  const els = columns();
  const before = new Map(Object.entries(els).map(([k, el]) => [k, el!.getBoundingClientRect().left]));
  const app = document.querySelector(".app");
  app?.classList.add("noanim");
  change();
  // A column dropped mid-drag slides from where it was dropped, not from its old slot.
  after?.();
  if (!reducedMotion())
    for (const [k, el] of Object.entries(els)) {
      if (el === skip) continue;
      const dx = ((before.get(k) ?? 0) - el!.getBoundingClientRect().left) / zoomOf(el!);
      if (Math.abs(dx) > 1) el!.animate([{ transform: `translateX(${dx}px)` }, { transform: "none" }], { duration: SLIDE_MS, easing: "cubic-bezier(.22,1,.36,1)" });
    }
  requestAnimationFrame(() => app?.classList.remove("noanim"));
}

export function Grip(props: { app: AppState; col: Col }): JSX.Element {
  const app = props.app;
  const name = () => t(NAMES[props.col]);
  const order = () => app.layout().order;
  const [lifted, setLifted] = createSignal(false);
  const move = (to: number) => {
    moving(app, true);
    slide(() => app.actions.moveCol(props.col, to));
    moving(app, false);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const to = order().indexOf(props.col) + (e.key === "ArrowLeft" ? -1 : 1);
    if (to >= 0 && to < order().length) move(to);
  };

  const onPointerDown = (e: PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const g = e.currentTarget as HTMLElement;
    g.focus();
    g.setPointerCapture(e.pointerId);
    const els = columns();
    const self = els[props.col];
    // Where each column was when the drag began: the landing place is worked out against these.
    const rects = Object.fromEntries(Object.entries(els).map(([k, el]) => [k, el!.getBoundingClientRect()])) as Record<Col, DOMRect>;
    const order0 = order().slice();
    const from = order0.indexOf(props.col);
    // Nothing else on screen (chat focus): nowhere to move to.
    const alone = !order0.some((c) => c !== props.col && rects[c]?.width > 1);
    const left0 = self?.offsetLeft ?? 0;
    const x0 = e.clientX;
    let x = x0;
    let to = from;
    self?.classList.add("lifted");
    document.body.classList.add("moving");
    setLifted(true);
    moving(app, true);
    const grid = self?.parentElement;
    const box = grid?.getBoundingClientRect();
    /** Marks the drop place. */
    const mark = () => {
      if (!self || !grid) return;
      grid.dataset.slot = `[ ${name()} ]`;
      grid.style.setProperty("--slotx", `${self.offsetLeft}px`);
      grid.style.setProperty("--slotw", `${self.offsetWidth}px`);
    };
    mark();
    // The lifted column stays under the pointer, wherever its slot is now, and inside the grid.
    const zoom = zoomOf(g);
    const follow = () => {
      if (!self) return;
      const shift = (self.offsetLeft - left0) * zoom;
      const slot = rects[props.col].left + shift;
      let tx = x - x0 - shift;
      if (box) tx = Math.min(Math.max(tx, box.left - slot), box.right - rects[props.col].width - slot);
      self.style.transform = `translateX(${tx / zoom}px)`;
    };
    const place = (i: number) => {
      if (i === to) return;
      to = i;
      slide(() => app.actions.moveCol(props.col, i, false), follow, self);
      mark();
    };
    const onMove = (ev: PointerEvent) => {
      x = ev.clientX;
      follow();
      if (!alone) place(dropIndex(order0, props.col, x - x0, rects));
    };
    const done = (commit: boolean) => {
      g.removeEventListener("pointermove", onMove);
      g.removeEventListener("pointerup", onUp);
      g.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("keydown", onEsc, true);
      self?.classList.remove("lifted");
      document.body.classList.remove("moving");
      setLifted(false);
      if (!commit) place(from);
      // Saves the order, and the column settles into its slot from where it was let go.
      slide(() => app.actions.moveCol(props.col, to), () => self && (self.style.transform = ""));
      delete grid?.dataset.slot;
      moving(app, false);
    };
    const onUp = () => done(true);
    const onCancel = () => done(false);
    const onEsc = (ev: KeyboardEvent) => {
      if (ev.key !== "Escape") return;
      ev.preventDefault();
      ev.stopPropagation();
      done(false);
    };
    g.addEventListener("pointermove", onMove);
    g.addEventListener("pointerup", onUp);
    g.addEventListener("pointercancel", onCancel);
    window.addEventListener("keydown", onEsc, true);
  };

  return (
    <button
      class="grip"
      type="button"
      aria-label={t("move the {pane} pane, drag or use the arrow keys", { pane: name() })}
      data-tip={lifted() ? "" : t("drag to move the {pane}; arrow keys move it too", { pane: name() })}
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
    >
      ⠿
    </button>
  );
}
