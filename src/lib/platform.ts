// Thin wrapper over the Tauri APIs, so the UI also runs in a plain browser
// (vite dev without Tauri) where window controls are no-ops and settings go to
// localStorage.

import { isTauri } from "@tauri-apps/api/core";
import { localStorageBackend, type Settings, type SettingsBackend } from "./settings";

export const inTauri = (): boolean => isTauri();

export const isMac = (): boolean => /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

/** Same file name the Rust startup guard checks (src-tauri/src/lib.rs). */
const STORE_FILE = "settings.json";

function tauriStoreBackend(): SettingsBackend {
  const storeP = import("@tauri-apps/plugin-store").then((m) => m.load(STORE_FILE, { autoSave: false, defaults: {} }));
  return {
    async load() {
      const store = await storeP;
      const out: Record<string, unknown> = {};
      for (const [k, v] of await store.entries()) out[k] = v;
      return out;
    },
    async save(s: Settings) {
      const store = await storeP;
      for (const [k, v] of Object.entries(s)) await store.set(k, v);
      await store.save();
    },
  };
}

export function settingsBackend(): SettingsBackend {
  return inTauri() ? tauriStoreBackend() : localStorageBackend();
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
