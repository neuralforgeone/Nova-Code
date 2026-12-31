// Motion helpers for the chat: a frame ticker that only runs while something
// animates and the window is visible, and the text decode effect. Reduced
// motion turns both off.

import { createSignal, onCleanup, createEffect, type Accessor } from "solid-js";

const [motionPref, setMotionPref] = createSignal<"system" | "reduce" | "full">("system");
/** Settings › General › Motion: "reduce" and "full" override the OS setting. */
export function applyMotion(m: "system" | "reduce" | "full") {
  setMotionPref(m);
  if (typeof document !== "undefined") document.documentElement.dataset.motion = m;
}
const osReduce = () => typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;
export const reducedMotion = () => (motionPref() === "reduce" ? true : motionPref() === "full" ? false : osReduce());

/** Least time between frames of small motions. Saves work on fast screens. */
export const CALM_MS = 12;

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

type Dec = HTMLElement & { _dec?: number; _decText?: string };

/** Types `text` into `el`, scrambling the part not revealed yet. The latest call wins. */
export function decode(el: HTMLElement, text: string, ms = 240): void {
  const d = el as Dec;
  if (d._dec) cancelAnimationFrame(d._dec);
  d._dec = 0;
  d._decText = text;
  if (reducedMotion() || !text) {
    el.textContent = text;
    return;
  }
  const t0 = performance.now();
  let last = -Infinity;
  const step = (now: number) => {
    if (d._decText !== text) return;
    const p = Math.min(1, (now - t0) / ms);
    if (p < 1 && now - last < CALM_MS) {
      d._dec = requestAnimationFrame(step);
      return;
    }
    last = now;
    const n = Math.floor(p * text.length);
    let s = text.slice(0, n);
    for (let i = n; i < text.length; i++) s += text[i] === " " ? " " : GLYPHS[(Math.random() * GLYPHS.length) | 0];
    el.textContent = s;
    d._dec = p < 1 ? requestAnimationFrame(step) : 0;
  };
  d._dec = requestAnimationFrame(step);
  // A hidden or throttled window may never run the frames: the real text lands anyway,
  // unless a newer call replaced this one.
  setTimeout(() => {
    if (d._decText !== text) return;
    if (d._dec) cancelAnimationFrame(d._dec);
    d._dec = 0;
    el.textContent = text;
  }, ms + 120);
}
