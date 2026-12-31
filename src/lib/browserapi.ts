// The core's browser and dev-server commands (src-tauri/src/browser.rs, devserver.rs).

import type { BrowserApi, RunningDevServer } from "./browser";
import { t } from "./i18n";
import { inTauri } from "./platform";

async function invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(cmd, args);
}

export const tauriBrowserApi: BrowserApi = {
  open: (url, b, cookies) => invoke("browser_open", { url, b, cookies }),
  place: (b, shown, quiet) => invoke("browser_place", { b, shown, quiet }),
  close: () => invoke("browser_close"),
  cdp: (method, params) => invoke("browser_cdp", { method, params }),
  screenshot: (sid, clip) => invoke("browser_screenshot", { sid, clip: clip ?? null }),
  shotRead: (file) => invoke("shot_read", { file }),
  openExternal: (url) => invoke("browser_open_external", { url }),
  clearData: () => invoke("browser_clear_data"),
  testExternal: () => invoke("browser_test_external"),
  events: async (cb) => {
    const { Channel } = await import("@tauri-apps/api/core");
    const ch = new Channel<Record<string, unknown>>();
    ch.onmessage = cb;
    await invoke("browser_events", { channel: ch });
  },
  devStart: async (sid, cwd, command, vars, cb, env) => {
    const { Channel } = await import("@tauri-apps/api/core");
    const ch = new Channel<Record<string, unknown>>();
    ch.onmessage = cb;
    await invoke("devserver_start", { sid, cwd, command, vars, envId: env?.id ?? null, secrets: env?.secrets ?? null, channel: ch });
  },
  devStop: (sid) => invoke("devserver_stop", { sid }),
  devRunning: () => invoke<RunningDevServer[]>("devserver_running"),
};

/** Gives the keyboard back to NovaCode's window. */
export const leavePage = (): Promise<void> => (inTauri() ? invoke("browser_blur") : Promise.resolve());

const desktopOnly = async (): Promise<never> => {
  throw new Error(t("The browser needs the desktop app."));
};

export const browserBrowserApi: BrowserApi = new Proxy({} as BrowserApi, { get: (_t, k) => (k === "testExternal" ? async () => null : desktopOnly) });

export const browserApi = (): BrowserApi => (inTauri() ? tauriBrowserApi : browserBrowserApi);
