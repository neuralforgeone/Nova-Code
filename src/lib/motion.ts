// Motion helpers for the chat: a frame ticker that only runs while something
// animates and the window is visible, and the text decode effect. Reduced
// motion turns both off.

import { createSignal, onCleanup, createEffect, type Accessor } from "solid-js";

export const reducedMotion = () => typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;

const [hidden, setHidden] = createSignal(typeof document !== "undefined" ? document.hidden : false);
if (typeof document !== "undefined") document.addEventListener("visibilitychange", () => setHidden(document.hidden));
export const pageHidden = hidden;

/**
 * A frame counter that ticks every `ms` while `active()` is true and the page
 * is visible. Stops its timer otherwise, so an idle app uses no CPU.
 */
export function createTicker(ms: number, active: Accessor<boolean>): Accessor<number> {
  const [frame, setFrame] = createSignal(0);
  let t: ReturnType<typeof setInterval> | undefined;
  createEffect(() => {
    const run = active() && !hidden();
    clearInterval(t);
    t = undefined;
    if (run) t = setInterval(() => setFrame((f) => f + 1), ms);
  });
  onCleanup(() => clearInterval(t));
  return frame;
}

export const GLYPHS = "▖▘▝▗▚▞█▓▒░<>/\\|=+*#%@&$";

/** Types `text` into `el`, scrambling the part not revealed yet. */
export function decode(el: HTMLElement, text: string, ms = 240): void {
  const prev = (el as HTMLElement & { _dec?: number })._dec;
  if (prev) cancelAnimationFrame(prev);
  if (reducedMotion() || !text) {
    el.textContent = text;
    return;
  }
  const t0 = performance.now();
  const step = (now: number) => {
    const p = Math.min(1, (now - t0) / ms);
    const n = Math.floor(p * text.length);
    let s = text.slice(0, n);
    for (let i = n; i < text.length; i++) s += text[i] === " " ? " " : GLYPHS[(Math.random() * GLYPHS.length) | 0];
    el.textContent = s;
    if (p < 1) (el as HTMLElement & { _dec?: number })._dec = requestAnimationFrame(step);
    else (el as HTMLElement & { _dec?: number })._dec = 0;
  };
  (el as HTMLElement & { _dec?: number })._dec = requestAnimationFrame(step);
}
