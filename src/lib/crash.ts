// Opt-in crash reports (Settings › Privacy), off by default, and no endpoint ships.
// The user sees each report and decides; nothing is sent otherwise. Home paths, keys,
// tokens and anything that looks like code are removed before the preview.

import { createSignal } from "solid-js";
import { redactReport } from "../../sidecar/redact.ts";
import { t } from "./i18n";

export interface CrashReport {
  id: string;
  app: string;
  version: string;
  os: string;
  time: string;
  kind: "ui-error" | "unhandled-rejection" | "agent-exit" | "core-panic";
  message: string;
  stack: string;
}

/** OS name, version and web view version from a user agent, and nothing else from it:
 * "Windows NT 10.0 · WebView2 131.0", "macOS 10.15.7 · WebKit 605.1", "Linux · WebKitGTK 605.1". */
export function osLine(ua: string): string {
  const win = /Windows NT ([\d.]+)/.exec(ua);
  const mac = /Mac OS X ([\d_.]+)/.exec(ua);
  const edg = /Edg\/(\d+\.\d+)/.exec(ua);
  const wk = /AppleWebKit\/(\d+\.\d+)/.exec(ua);
  const os = win ? `Windows NT ${win[1]}` : mac ? `macOS ${mac[1].replace(/_/g, ".")}` : /Linux/.test(ua) ? "Linux" : "unknown OS";
  const view = edg ? `WebView2 ${edg[1]}` : wk ? `${win || mac ? "WebKit" : "WebKitGTK"} ${wk[1]}` : "unknown web view";
  return `${os} · ${view}`;
}

export interface CrashDeps {
  enabled: () => boolean;
  endpoint: () => string;
  version: () => string;
  home: () => string[];
  /** Open project folders and their worktrees: paths inside them become repo-relative. */
  roots?: () => string[];
  /** POST the report (the Rust core sends it; no browser CORS rules). */
  send: (endpoint: string, body: string) => Promise<void>;
}

export function createCrash(d: CrashDeps) {
  const [pending, setPending] = createSignal<CrashReport[]>([]);
  const [sent, setSent] = createSignal(0);

  function build(kind: CrashReport["kind"], message: string, stack = ""): CrashReport {
    const home = d.home();
    const roots = d.roots?.() ?? [];
    return {
      id: `cr-${Date.now().toString(36)}`,
      app: "NovaCode",
      version: d.version(),
      os: typeof navigator !== "undefined" ? osLine(navigator.userAgent) : "unknown",
      time: new Date().toISOString(),
      kind,
      message: redactReport(message, home, roots).slice(0, 1000),
      stack: redactReport(stack, home, roots).slice(0, 6000),
    };
  }

  /** An error happened. Only queued for the user's decision when reports are on. */
  function capture(kind: CrashReport["kind"], message: string, stack?: string): CrashReport | null {
    if (!d.enabled()) return null;
    const r = build(kind, message, stack);
    setPending([...pending().slice(-4), r]);
    return r;
  }

  /** Sends one report the user looked at. Never without an endpoint and the setting on. */
  async function sendReport(id: string): Promise<string | null> {
    const r = pending().find((x) => x.id === id);
    if (!r) return t("That report is gone.");
    if (!d.enabled()) return t("Crash reports are off.");
    const ep = d.endpoint();
    if (!ep) return t("No crash report endpoint is set (Settings › Privacy).");
    try {
      await d.send(ep, JSON.stringify(r));
      setPending(pending().filter((x) => x.id !== id));
      setSent(sent() + 1);
      return null;
    } catch (e) {
      return e instanceof Error ? e.message : String(e);
    }
  }

  const discard = (id: string) => setPending(pending().filter((x) => x.id !== id));

  /** A Rust-core panic the core saved (only while reports are on): redacted and
   * queued like any other report. Returns the report, or null when none waited. */
  async function takeCore(read: () => Promise<unknown>): Promise<CrashReport | null> {
    const p = (await read().catch(() => null)) as { message?: string; location?: string; thread?: string } | null;
    if (!p || typeof p.message !== "string") return null;
    // A crate-relative location ("src\crash.rs:9:5") reads the same on every OS; absolute
    // ones (dependencies) are cut to the file name by the redaction.
    const loc = p.location ? (/^[A-Za-z]:|^[\\/]/.test(p.location) ? p.location : p.location.replace(/\\/g, "/")) : "unknown";
    return capture("core-panic", `panic: ${p.message}`, `at ${loc} (thread ${p.thread ?? "unnamed"})`);
  }

  /** Window error hooks; returns a function that removes them. */
  function install(): () => void {
    const onErr = (e: ErrorEvent) => capture("ui-error", e.message || String(e.error), e.error?.stack ?? "");
    const onRej = (e: PromiseRejectionEvent) => capture("unhandled-rejection", String(e.reason?.message ?? e.reason), e.reason?.stack ?? "");
    window.addEventListener("error", onErr);
    window.addEventListener("unhandledrejection", onRej);
    return () => {
      window.removeEventListener("error", onErr);
      window.removeEventListener("unhandledrejection", onRej);
    };
  }

  return { pending, sent, capture, sendReport, discard, install, takeCore, preview: (kind: CrashReport["kind"], message: string, stack?: string) => build(kind, message, stack) };
}

export type Crash = ReturnType<typeof createCrash>;
