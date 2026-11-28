// Settings › About: check for updates, download (the core verifies the
// signature), then restart to install. No endpoint or key ships with the app.

import { createSignal } from "solid-js";
import { t } from "./i18n";

export interface UpdateInfo {
  version: string;
  current: string;
  notes?: string | null;
  date?: string | null;
}

export interface UpdateApi {
  version(): Promise<string>;
  check(endpoint: string, channel: string): Promise<UpdateInfo | null>;
  download(): Promise<string>;
  ready(): Promise<string | null>;
  install(): Promise<void>;
}

async function invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(cmd, args);
}

/** The feed address the core asks, with {{channel}} filled in the same way
 * (any channel but "beta" is "stable"). */
export function feedUrl(endpoint: string, channel: string): string {
  return endpoint.split("{{channel}}").join(channel === "beta" ? "beta" : "stable");
}

export const tauriUpdateApi: UpdateApi = {
  version: () => invoke("app_version"),
  check: (endpoint, channel) => invoke("update_check", { endpoint, channel }),
  download: () => invoke("update_download"),
  ready: () => invoke("update_ready"),
  install: () => invoke("update_install"),
};

export type UpdateState = "idle" | "checking" | "none" | "available" | "downloading" | "ready" | "error";

export function createUpdates(d: {
  api: UpdateApi;
  endpoint: () => string;
  channel: () => string;
  ask: (title: string, body: string) => Promise<boolean>;
  /** The same checks as closing the window (unsaved files, sessions saved); false stops the install. */
  mayQuit?: () => Promise<boolean>;
  /** Writes pending settings before the app goes away. */
  flush?: () => Promise<void>;
}) {
  const [state, setState] = createSignal<UpdateState>("idle");
  const [info, setInfo] = createSignal<UpdateInfo | null>(null);
  const [error, setError] = createSignal("");
  const [version, setVersion] = createSignal("");
  void d.api.version().then(setVersion, () => setVersion("dev"));

  const fail = (e: unknown) => {
    setError(e instanceof Error ? e.message : String(e));
    setState("error");
  };

  async function check() {
    if (!d.endpoint()) {
      setError(t("No update endpoint is set."));
      setState("error");
      return;
    }
    setState("checking");
    setError("");
    try {
      const u = await d.api.check(d.endpoint(), d.channel());
      setInfo(u);
      setState(u ? "available" : "none");
    } catch (e) {
      fail(e);
    }
  }

  async function download() {
    setState("downloading");
    try {
      await d.api.download();
      setState("ready");
    } catch (e) {
      fail(e);
    }
  }

  async function installNow() {
    if (!(await d.ask(t("Restart to update?"), t("NovaCode closes, installs {version} and starts again. Running sessions stop; their threads are kept.", { version: info()?.version ?? "" })))) return;
    try {
      if (d.mayQuit && !(await d.mayQuit())) return;
      await d.flush?.();
      await d.api.install();
    } catch (e) {
      fail(e);
    }
  }

  const statusText = () => {
    switch (state()) {
      case "checking":
        return t("Checking…");
      case "none":
        return t("NovaCode is up to date.");
      case "available":
        return t("Version {version} is available.", { version: info()?.version ?? "" });
      case "downloading":
        return t("Downloading and checking the signature…");
      case "ready":
        return t("Version {version} is ready. It installs when NovaCode restarts.", { version: info()?.version ?? "" });
      case "error":
        return error();
      default:
        return d.endpoint() ? t("Not checked yet.") : t("No update endpoint is set.");
    }
  };

  return { state, info, error, version, check, download, installNow, statusText };
}

export type Updates = ReturnType<typeof createUpdates>;
