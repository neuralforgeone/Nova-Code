// Japanese, Chinese and Korean are typed through an input method: Enter picks the word there and must not send it.

/** Does this key belong to a word still being composed? */
export const composing = (e: Pick<KeyboardEvent, "isComposing" | "keyCode">) => e.isComposing || e.keyCode === 229;

/** Keeps those keys from every handler of the window. The editor and the terminal handle them on their own. */
export function guardComposing() {
  window.addEventListener(
    "keydown",
    (e) => {
      if (composing(e) && !(e.target as Element | null)?.closest?.(".cm-editor, .xterm")) e.stopImmediatePropagation();
    },
    true,
  );
}
