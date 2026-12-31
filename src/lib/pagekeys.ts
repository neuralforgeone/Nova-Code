// NovaCode's shortcuts inside pages. The page gets each key first.

import type { KeyLike } from "./keybindings";

export const KEY_WORLD = "novacode";
export const KEY_BINDING = "novaKey";

/** Passes on shortcuts the page did not use. */
export const keysJs = (combos: readonly string[]) => `(() => {
  if (self.__novaKeys) return;
  self.__novaKeys = true;
  const combos = new Set(${JSON.stringify(combos)});
  addEventListener("keydown", (e) => {
    if (!e.isTrusted || e.defaultPrevented) return;
    const key = e.key === " " ? "space" : e.key === "+" ? "plus" : e.key.toLowerCase();
    if (!combos.has([e.ctrlKey && "ctrl", e.altKey && "alt", e.shiftKey && "shift", key].filter(Boolean).join("+"))) return;
    e.preventDefault();
    ${KEY_BINDING}(JSON.stringify({ key: e.key, code: e.code, ctrlKey: e.ctrlKey, metaKey: e.metaKey, altKey: e.altKey, shiftKey: e.shiftKey }));
  });
})()`;

/** The key press in a call, or null. */
export function keyPress(p: Record<string, unknown>): KeyLike | null {
  if (p.name !== KEY_BINDING) return null;
  try {
    const e = JSON.parse(String(p.payload)) as KeyLike;
    return typeof e?.key === "string" ? e : null;
  } catch {
    return null;
  }
}
