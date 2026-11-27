import { createSignal } from "solid-js";

const [message, setMessage] = createSignal("");
const [visible, setVisible] = createSignal(false);
let timer: ReturnType<typeof setTimeout> | undefined;

/** Short confirmation at the bottom of the window, as in the mockup (1.9 s). */
export function toast(text: string): void {
  setMessage(text);
  setVisible(true);
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => setVisible(false), 1900);
}

export const toastState = { message, visible };
