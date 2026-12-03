// A select drawn like the app's own menus (.pop .menu), in place of the native
// <select> whose popup is the system's. Trigger button + listbox, the keys of a
// native select, and placement that stays inside the window (lib/menupos).

import { For, Show, createEffect, createSignal, createUniqueId, on, onCleanup, type JSX } from "solid-js";
import { Portal } from "solid-js/web";
import { Icon } from "./Icon";
import { placeMenu } from "../lib/menupos";
import { edgeIndex, stepIndex, typeAhead } from "../lib/selectnav";
import { locale } from "../lib/i18n";
import { layer } from "../lib/layers";

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

export function Select(props: {
  value: string;
  options: readonly SelectOption[];
  onChange: (value: string) => void;
  "aria-label"?: string;
  /** Trigger class; the input look (`sin`) by default. */
  class?: string;
  disabled?: boolean;
  /** Shown when the value matches no option. */
  placeholder?: string;
}): JSX.Element {
  const id = createUniqueId();
  const [open, setOpen] = createSignal(false);
  const [active, setActive] = createSignal(-1);
  let trigger!: HTMLButtonElement;
  let list: HTMLDivElement | undefined;

  const index = () => props.options.findIndex((o) => o.value === props.value);
  const shown = () => props.options[index()]?.label ?? props.placeholder ?? props.options[0]?.label ?? "";

  // Type-ahead collects letters typed within a short pause, like a native select.
  let typed = "";
  let typedAt = 0;
  const typeKey = (key: string, from: number) => {
    const now = Date.now();
    typed = now - typedAt > 700 ? key : typed + key;
    typedAt = now;
    return typeAhead(props.options, typed, from, locale());
  };

  const pick = (i: number) => {
    const o = props.options[i];
    if (!o || o.disabled) return;
    if (o.value !== props.value) props.onChange(o.value);
  };
  const show = () => {
    if (props.disabled || !props.options.length) return;
    setActive(index() >= 0 ? index() : edgeIndex(props.options, "first"));
    setOpen(true);
  };
  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) trigger.focus();
  };

  const place = () => {
    if (!list || !open()) return;
    const r = trigger.getBoundingClientRect();
    // Compact density zooms the body: offset sizes are in CSS pixels, rects in viewport pixels.
    const zoom = (list as HTMLElement & { currentCSSZoom?: number }).currentCSSZoom ?? (parseFloat(getComputedStyle(document.body).zoom) || 1);
    list.style.minWidth = `${r.width / zoom}px`;
    list.style.maxHeight = `${Math.max(120, Math.min(320, innerHeight - 16)) / zoom}px`;
    const p = placeMenu({ w: list.offsetWidth * zoom, h: list.offsetHeight * zoom }, { x: r.left, right: false, below: r.bottom + 4, above: r.top - 4 }, { w: innerWidth, h: innerHeight }, zoom);
    list.style.left = `${p.left}px`;
    list.style.top = `${p.top}px`;
    list.style.visibility = "visible";
    list.focus({ preventScroll: true });
    list.querySelector<HTMLElement>(`[data-i="${active()}"]`)?.scrollIntoView({ block: "nearest" });
  };
  createEffect(on(open, (o) => o && requestAnimationFrame(place)));
  createEffect(
    on(active, (i) => {
      if (open()) list?.querySelector<HTMLElement>(`[data-i="${i}"]`)?.scrollIntoView({ block: "nearest" });
    }),
  );

  // Window, capture phase: runs before the document-level Esc handlers that
  // close Settings, so Esc here only closes the list.
  const onWinKey = (e: KeyboardEvent) => {
    if (!open()) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close(true);
    } else if (e.key === "Tab") {
      e.preventDefault();
      close(true);
    }
  };
  const onWinDown = (e: MouseEvent) => {
    const t = e.target as Node;
    if (open() && !list?.contains(t) && !trigger.contains(t)) close(false);
  };
  // Only a scroll that moves the trigger closes the list; a chat streaming
  // elsewhere must not.
  const onWinScroll = (e: Event) => {
    const t = e.target;
    if (open() && (t === document || (t instanceof Node && t.contains(trigger)))) close(false);
  };
  // Resize, or a click in another window (no mousedown reaches this one).
  const onWinLeave = () => open() && close(false);
  createEffect(
    on(open, (o) => {
      if (!o) return;
      addEventListener("keydown", onWinKey, true);
      addEventListener("mousedown", onWinDown, true);
      addEventListener("scroll", onWinScroll, true);
      addEventListener("resize", onWinLeave);
      addEventListener("blur", onWinLeave);
      onCleanup(() => {
        removeEventListener("keydown", onWinKey, true);
        removeEventListener("mousedown", onWinDown, true);
        removeEventListener("scroll", onWinScroll, true);
        removeEventListener("resize", onWinLeave);
        removeEventListener("blur", onWinLeave);
      });
    }),
  );

  const onTriggerKey = (e: KeyboardEvent) => {
    if (open()) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      show();
    } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      // Closed, typing picks directly, as a native select does.
      const i = typeKey(e.key, index());
      if (i >= 0) pick(i);
    }
  };
  const onListKey = (e: KeyboardEvent) => {
    const opts = props.options;
    const k = e.key;
    let i = -1;
    if (k === "ArrowDown") i = stepIndex(opts, active(), 1);
    else if (k === "ArrowUp") i = stepIndex(opts, active(), -1);
    else if (k === "Home" || k === "PageUp") i = edgeIndex(opts, "first");
    else if (k === "End" || k === "PageDown") i = edgeIndex(opts, "last");
    else if (k === "Enter" || k === " ") {
      e.preventDefault();
      e.stopPropagation();
      pick(active());
      close(true);
      return;
    } else if (k.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) i = typeKey(k, active());
    else return;
    // Solid forwards events out of a Portal to where the Select sits; keys used here stop.
    e.preventDefault();
    e.stopPropagation();
    if (i >= 0) setActive(i);
  };

  return (
    <>
      <button
        type="button"
        ref={trigger}
        class={`${props.class ?? "sin"} ssel`}
        aria-haspopup="listbox"
        aria-expanded={open()}
        aria-controls={open() ? `${id}-list` : undefined}
        // The name holds the visible value too (WCAG "label in name"): "default role, Build".
        aria-label={props["aria-label"] ? `${props["aria-label"]}, ${shown()}` : undefined}
        disabled={props.disabled}
        onClick={() => (open() ? close(true) : show())}
        onKeyDown={onTriggerKey}
      >
        <span class="sv">{shown()}</span>
        <Icon name="chev" size={14} />
      </button>
      <Show when={open()}>
        {/* Inside the enclosing dialog when there is one, so the list stays in its landmark
            (the dialog has no transform, so fixed placement is unchanged). */}
        <Portal mount={trigger?.closest("[role=dialog], [role=alertdialog]") ?? document.body}>
          <div
            ref={(x) => ((list = x), layer())}
            id={`${id}-list`}
            class="pop menu selpop"
            role="listbox"
            tabindex="-1"
            aria-label={props["aria-label"]}
            aria-activedescendant={active() >= 0 ? `${id}-o${active()}` : undefined}
            style={{ left: "0px", top: "0px", visibility: "hidden" }}
            onKeyDown={onListKey}
          >
            <For each={props.options}>
              {(o, i) => (
                <div
                  id={`${id}-o${i()}`}
                  data-i={i()}
                  class="it2"
                  classList={{ act: active() === i(), dis: !!o.disabled }}
                  role="option"
                  aria-selected={o.value === props.value}
                  aria-disabled={o.disabled || undefined}
                  onMouseMove={() => !o.disabled && active() !== i() && setActive(i())}
                  // Keeps focus on the list, so the click does not blur and reopen anything.
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (o.disabled) return;
                    pick(i());
                    close(true);
                  }}
                >
                  {o.label}
                </div>
              )}
            </For>
          </div>
        </Portal>
      </Show>
    </>
  );
}
