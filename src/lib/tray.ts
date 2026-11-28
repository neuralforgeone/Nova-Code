// "Keep running in the tray when closed" (Settings › General). Rust (tray.rs) owns
// the icon; this keeps it in step with the setting, hides the window instead of closing
// it, and runs the tray's Quit through the same unsaved-files question as closing.

import { t } from "./i18n";

async function core() {
  const m = await import("@tauri-apps/api/core");
  return m.isTauri() ? m.invoke : null;
}

export function createTray(d: {
  on: () => boolean;
  /** Unsaved files: the window must be on screen for the question. */
  dirty: () => boolean;
  mayQuit: () => Promise<boolean>;
  flush: () => Promise<void>;
  /** After the window first hides to the tray: says once that NovaCode is still running. */
  hint: () => void;
}) {
  /** Shows or removes the icon (menu text in the UI language). */
  async function sync(on: boolean) {
    const invoke = await core();
    await invoke?.("tray_set", { on, open: t("Open NovaCode"), quit: t("Quit"), tip: "NovaCode" }).catch((e) => console.error("novacode: tray", e));
  }

  /** For the window's close: false keeps it open. With the tray on, it hides instead. */
  async function mayClose(): Promise<boolean> {
    if (!d.on()) return d.mayQuit();
    const invoke = await core();
    if (!invoke) return d.mayQuit();
    await d.flush();
    await invoke("window_hide");
    d.hint();
    return false;
  }

  async function quit() {
    const invoke = await core();
    if (!invoke) return;
    if (d.dirty()) await invoke("window_show");
    if (!(await d.mayQuit())) return;
    await d.flush();
    await invoke("app_quit");
  }

  async function listen(): Promise<() => void> {
    if (!(await core())) return () => {};
    const { listen } = await import("@tauri-apps/api/event");
    return listen("nova-quit", () => void quit());
  }

  return { sync, mayClose, quit, listen };
}

export type Tray = ReturnType<typeof createTray>;
