// The ⠿ grip on each of the three columns. Dragging it moves the column to another
// position, with an accent line where it will land; with the grip focused, the left and
// right arrow keys move it one place. The order is saved in the layout settings.

import { Portal } from "solid-js/web";
import { Show, createSignal, type JSX } from "solid-js";
import { t } from "../lib/i18n";
import { dropIndex, type Col } from "../lib/layout";
import { reducedMotion } from "../lib/motion";
import type { AppState } from "../state";

const NAMES: Record<Col, string> = { sessions: "sidebar", bench: "editor", convo: "chat" };

/** The column elements on screen, by name. */
function columns(): Partial<Record<Col, HTMLElement>> {
  const out: Partial<Record<Col, HTMLElement>> = {};
  for (const c of ["sessions", "bench", "convo"] as Col[]) {
    const el = document.querySelector<HTMLElement>(`.grid > .col.${c}`);
    if (el) out[c] = el;
  }
  return out;
}

/** Moves the columns with a short slide from where they were (none under reduced motion). */
function slide(change: () => void, after?: () => void) {
  const els = columns();
  const before = new Map(Object.entries(els).map(([k, el]) => [k, el!.getBoundingClientRect().left]));
  const app = document.querySelector(".app");
  app?.classList.add("noanim");
  change();
  // A column dropped mid-drag slides from where it was dropped, not from its old slot.
  after?.();
  if (!reducedMotion())
    for (const [k, el] of Object.entries(els)) {
      const dx = (before.get(k) ?? 0) - el!.getBoundingClientRect().left;
      if (Math.abs(dx) > 1) el!.animate([{ transform: `translateX(${dx}px)` }, { transform: "none" }], { duration: 420, easing: "cubic-bezier(.22,1,.36,1)" });
    }
  requestAnimationFrame(() => app?.classList.remove("noanim"));
}

export function Grip(props: { app: AppState; col: Col }): JSX.Element {
  const app = props.app;
  const name = () => t(NAMES[props.col]);
  const [mark, setMark] = createSignal<{ x: number; top: number; h: number } | null>(null);
  const order = () => app.layout().order;
  const move = (to: number, after?: () => void) => slide(() => app.actions.moveCol(props.col, to), after);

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
    // Where each column is now; the line goes into the gap the column would land in.
    const rects = Object.fromEntries(Object.entries(els).map(([k, el]) => [k, el!.getBoundingClientRect()])) as Record<Col, DOMRect>;
    const others = order().filter((c) => c !== props.col && rects[c]?.width > 1);
    const grid = self?.parentElement?.getBoundingClientRect();
    const lineAt = (i: number) => ({ x: i === 0 ? rects[others[0]].left - 4 : rects[others[i - 1]].right + 4, top: grid?.top ?? 0, h: grid?.height ?? innerHeight });
    // The line goes in the gap among the columns on screen; a closed column (width 0) has none.
    const visibleBefore = (to: number) => order().filter((c) => c !== props.col).slice(0, to).filter((c) => rects[c]?.width > 1).length;
    self?.classList.add("lifted");
    document.body.classList.add("moving");
    let to = order().indexOf(props.col);
    const x0 = e.clientX;
    const onMove = (ev: PointerEvent) => {
      // The lifted column follows the pointer, so the drag shows from the first pixel.
      if (self) self.style.transform = `translateX(${ev.clientX - x0}px)`;
      // Nothing else on screen (chat focus): nowhere to move to.
      if (!others.length) return;
      to = dropIndex(order(), props.col, ev.clientX - x0, rects);
      setMark(to === order().indexOf(props.col) ? null : lineAt(visibleBefore(to)));
    };
    const done = (commit: boolean) => {
      g.removeEventListener("pointermove", onMove);
      g.removeEventListener("pointerup", onUp);
      g.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("keydown", onEsc, true);
      self?.classList.remove("lifted");
      document.body.classList.remove("moving");
      setMark(null);
      const clear = () => self && (self.style.transform = "");
      if (commit && to !== order().indexOf(props.col)) move(to, clear);
      else clear();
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
    <>
      <button
        class="grip"
        type="button"
        aria-label={t("move the {pane} pane, drag or use the arrow keys", { pane: name() })}
        data-tip={t("drag to move the {pane}; arrow keys move it too", { pane: name() })}
        onPointerDown={onPointerDown}
        onKeyDown={onKeyDown}
      >
        ⠿
      </button>
      <Show when={mark() !== null}>
        <Portal>
          <div class="dropmark" style={{ left: `${mark()!.x}px`, top: `${mark()!.top}px`, height: `${mark()!.h}px` }} aria-hidden="true" />
        </Portal>
      </Show>
    </>
  );
}
