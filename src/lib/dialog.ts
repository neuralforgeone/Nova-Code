// One modal question at a time (delete confirmation, unsaved changes). The
// Dialog component renders it; callers await the chosen option's id.

import { createSignal } from "solid-js";
import { t } from "./i18n";

export interface DialogOption {
  id: string;
  label: string;
  /** The primary (amber) button. Enter picks it. */
  primary?: boolean;
  /** Shown in red, for destructive choices. */
  danger?: boolean;
}

export interface DialogRequest {
  title: string;
  body?: string;
  options: DialogOption[];
  /** Returned when the dialog is dismissed with Esc or a click outside. */
  cancelId: string;
  resolve: (id: string) => void;
}

const [current, setCurrent] = createSignal<DialogRequest | null>(null);

export function ask(req: Omit<DialogRequest, "resolve">): Promise<string> {
  current()?.resolve(current()!.cancelId);
  return new Promise((resolve) => setCurrent({ ...req, resolve }));
}

export function answer(id: string) {
  const r = current();
  if (!r) return;
  setCurrent(null);
  r.resolve(id);
}

export const dialogState = { current };

/** Yes/no confirmation; true when the user picks the confirm button. */
export async function confirmAction(title: string, body: string, confirm: string, danger = false): Promise<boolean> {
  const id = await ask({
    title,
    body,
    cancelId: "cancel",
    options: [
      { id: "cancel", label: t("cancel") },
      { id: "ok", label: confirm, primary: !danger, danger },
    ],
  });
  return id === "ok";
}
