// Thin wrapper over the Tauri APIs, so the UI also runs in a plain browser
// (vite dev without Tauri) where window controls are no-ops and settings go to
// localStorage.

import { isTauri } from "@tauri-apps/api/core";
import { localStorageBackend, type Settings, type SettingsBackend, type SettingsNotice } from "./settings";

export const inTauri = (): boolean => isTauri();

export const isMac = (): boolean => /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

/**
 * settings.json through the core (src-tauri/src/settings_guard.rs): saved to a temp
 * file and renamed over the old one, with the last good copy kept as a backup.
 */
function tauriFileBackend(): SettingsBackend {
  const b: SettingsBackend = {
    notice: null,
    async load() {
      const { invoke } = await import("@tauri-apps/api/core");
      const r = await invoke<{ settings: unknown; notice: SettingsNotice | null }>("settings_load");
      b.notice = r.notice;
      return r.settings;
    },
    async save(s: Settings) {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("settings_save", { settings: s });
    },
  };
  return b;
}

export function settingsBackend(): SettingsBackend {
  return inTauri() ? tauriFileBackend() : localStorageBackend();
}

async function win() {
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  return getCurrentWindow();
}

export const windowControls = {
  async minimize() {
    if (inTauri()) await (await win()).minimize();
  },
  async toggleMaximize() {
    if (inTauri()) await (await win()).toggleMaximize();
  },
  async setMaximized(on: boolean) {
    if (!inTauri()) return;
    const w = await win();
    await (on ? w.maximize() : w.unmaximize());
  },
  async close() {
    if (inTauri()) await (await win()).close();
  },
  async isMaximized(): Promise<boolean> {
    return inTauri() ? (await win()).isMaximized() : false;
  },
  /** Calls `cb` after every window resize (maximize and restore included). */
  async onResized(cb: () => void): Promise<() => void> {
    if (!inTauri()) return () => {};
    return (await win()).onResized(cb);
  },
  /**
   * OS light/dark from the native window, now and on every change. A second
   * source next to matchMedia, in case a webview does not fire its change event.
   */
  async onOsTheme(cb: (light: boolean) => void): Promise<() => void> {
    if (!inTauri()) return () => {};
    const w = await win();
    const now = await w.theme().catch(() => null);
    if (now) cb(now === "light");
    return w.onThemeChanged(({ payload }) => cb(payload === "light"));
  },
  /** Runs `beforeClose` (e.g. a settings flush) before the window closes, for every close path. */
  async onCloseRequested(beforeClose: () => Promise<void>, mayClose: () => Promise<boolean> = async () => true): Promise<() => void> {
    if (!inTauri()) {
      const h = () => void beforeClose();
      addEventListener("beforeunload", h);
      return () => removeEventListener("beforeunload", h);
    }
    // `mayClose` can ask the user (unsaved edits); false keeps the window open.
    return (await win()).onCloseRequested(async (e) => {
      if (!(await mayClose())) {
        e.preventDefault();
        return;
      }
      await beforeClose();
    });
  },
};
