// Drag handle between panes. Pointer drag, arrow keys when focused, double-click
// to reset. Sizes are clamped by the layout module; this only turns input into
// "new desired size" calls.

import type { JSX } from "solid-js";
import { t } from "../lib/i18n";
import { LIMITS } from "../lib/layout";
import { zoomOf } from "../lib/menupos";

interface Props {
  /** Which edge of the pane the handle sits on. */
  edge: "r" | "l" | "top";
  label: string;
  /** Current rendered size in px. */
  size: () => number;
  min: number;
  max: () => number;
  /** Called with a desired size while dragging (commit=false) and on release or key press (commit=true). */
  onResize: (v: number, commit: boolean) => void;
  onReset: () => void;
  onDragging: (on: boolean) => void;
  hidden?: boolean;
}

export function Resizer(props: Props): JSX.Element {
  const vertical = () => props.edge === "top";
  // Moving the pointer right grows a pane whose handle is on its right edge,
  // and shrinks one whose handle is on its left edge. Up grows the bottom panel.
  const sign = () => (props.edge === "l" || props.edge === "top" ? -1 : 1);

  const onPointerDown = (e: PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const el = e.currentTarget as HTMLElement;
    // preventDefault above also stops the browser focusing the handle; focus it
    // so arrow keys work right after a click, without the keyboard focus ring.
    el.focus({ preventScroll: true, focusVisible: false } as FocusOptions);
    el.setPointerCapture(e.pointerId);
    el.classList.add("drag");
    document.body.classList.add(vertical() ? "resizing-v" : "resizing");
    // Read the size before onDragging: it can change the size on screen (the idle chat).
    const start = vertical() ? e.clientY : e.clientX;
    const zoom = zoomOf(el);
    const s0 = props.size();
    props.onDragging(true);
    let last = s0;
    let moved = false;
    const move = (ev: PointerEvent) => {
      last = s0 + (sign() * ((vertical() ? ev.clientY : ev.clientX) - start)) / zoom;
      moved = true;
      props.onResize(last, false);
    };
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
      el.classList.remove("drag");
      document.body.classList.remove("resizing", "resizing-v");
      // A click without movement saves nothing: on a squeezed window the size on
      // screen is smaller than the saved one and must not overwrite it.
      if (moved) props.onResize(last, true);
      props.onDragging(false);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    const grow = vertical() ? "ArrowUp" : props.edge === "r" ? "ArrowRight" : "ArrowLeft";
    const shrink = vertical() ? "ArrowDown" : props.edge === "r" ? "ArrowLeft" : "ArrowRight";
    if (e.key !== grow && e.key !== shrink) return;
    e.preventDefault();
    props.onResize(props.size() + (e.key === grow ? LIMITS.step : -LIMITS.step), true);
  };

  return (
    <div
      class={vertical() ? "rzh" : `rz ${props.edge}`}
      role="separator"
      tabIndex={props.hidden ? -1 : 0}
      hidden={props.hidden}
      aria-orientation={vertical() ? "horizontal" : "vertical"}
      aria-label={t("{label}: drag or use arrow keys, double-click to reset", { label: props.label })}
      aria-valuenow={Math.round(props.size())}
      aria-valuemin={props.min}
      aria-valuemax={Math.round(props.max())}
      data-tip={t("drag to resize · double-click to reset")}
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
      onDblClick={() => props.onReset()}
    />
  );
}
