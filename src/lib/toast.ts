import { createSignal } from "solid-js";

export interface ToastAction {
  label: string;
  run: () => void;
}

const [message, setMessage] = createSignal("");
const [visible, setVisible] = createSignal(false);
const [action, setAction] = createSignal<ToastAction | null>(null);
let timer: ReturnType<typeof setTimeout> | undefined;

/** Short confirmation at the bottom of the window, as in the mockup (1.9 s).
 * With an action (a link-like button such as "open") it stays 6 s and can be clicked.
 * `ms` keeps a notice the user must read on screen longer. */
export function toast(text: string, act?: ToastAction, ms?: number): void {
  setMessage(text);
  setAction(act ?? null);
  setVisible(true);
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => setVisible(false), ms ?? (act ? 6000 : 1900));
}

function runAction() {
  const a = action();
  setVisible(false);
  a?.run();
}

export const toastState = { message, visible, action, runAction };
