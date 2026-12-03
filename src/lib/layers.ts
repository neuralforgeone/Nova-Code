// Floating layers the app draws: menus, popovers, the onboarding dialog. The
// browser's page is a native webview drawn above the app, so no app layer can
// cover it; it hides while one of these is open (see `covered` in state.ts).

import { createSignal, onCleanup } from "solid-js";

const [count, setCount] = createSignal(0);

/** True while any floating layer is on screen. */
export const layerOpen = () => count() > 0;

/** Counts a floating layer while it is on screen. Call it from the layer's ref. */
export function layer(_el?: HTMLElement): void {
  setCount((n) => n + 1);
  onCleanup(() => setCount((n) => n - 1));
}
