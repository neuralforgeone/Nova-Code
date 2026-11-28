// Opt-in crash reports (Settings › Privacy), off by default, and no endpoint ships.
// The user sees each report and decides; nothing is sent otherwise. Home paths, keys,
// tokens and anything that looks like code are removed before the preview.

import { createSignal } from "solid-js";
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

const KEYISH = [
  /sk-ant-[A-Za-z0-9_-]{8,}/g,
  /sk-[A-Za-z0-9_-]{16,}/g,
  /gh[pousr]_[A-Za-z0-9]{20,}/g,
  /github_pat_[A-Za-z0-9_]{20,}/g,
  /xox[abprs]-[A-Za-z0-9-]{10,}/g,
  /AKIA[0-9A-Z]{16}/g,
  /(bearer|token|authorization|api[_-]?key|password|secret)(\s*[:=]\s*|\s+)["']?[^\s"',;]{6,}/gi,
  /-----BEGIN [A-Z ]+PRIVATE KEY-----[\s\S]*?-----END [A-Z ]+PRIVATE KEY-----/g,
];

const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** One path segment: no separators, spaces, quotes, brackets or the ":" before a line number. */
const SEG = String.raw`[^\\/\s"'<>|:*?()\[\]]+`;
/** An absolute path (drive, ~, /…, file:///…) where a word may start. */
const ABS = new RegExp(String.raw`(?<=^|[\s"'(\[=@])(?:file:\/\/\/?)?(?:[A-Za-z]:|~)?((?:[\\/]+` + SEG + String.raw`)+)`, "g");

/** Removes what must never leave the computer: home paths, project folder names, keys,
 * tokens, quoted file text. Paths under a project root become repo-relative
 * ("src/app.ts"); every other absolute path keeps only its file name. */
export function redact(text: string, home: string[], roots: string[] = []): string {
  let s = text;
  // Project roots first, longest first (a worktree inside a project wins): repo-relative.
  for (const r of [...new Set(roots.filter((x) => x && x.length > 3))].sort((a, b) => b.length - a.length)) {
    const base = r.replace(/[\\/]+$/, "");
    const forms = new Set([base, base.replace(/\\/g, "/"), base.replace(/\//g, "\\"), encodeURI(base.replace(/\\/g, "/"))]);
    for (const v of forms) {
      const re = new RegExp(String.raw`(?:file:\/\/\/?)?` + esc(v) + String.raw`((?:[\\/]` + SEG + String.raw`)*)`, "gi");
      s = s.replace(re, (_m, rest: string) => (rest ? rest.replace(/^[\\/]/, "").replace(/\\/g, "/") : "."));
    }
  }
  for (const h of home.filter((x) => x && x.length > 3)) {
    const variants = [h, h.replace(/\\/g, "/"), h.replace(/\//g, "\\")];
    for (const v of variants) s = s.split(v).join("~");
    // file:/// URLs and lower-case drive letters.
    s = s.split(encodeURI(h.replace(/\\/g, "/"))).join("~");
  }
  // Any other user folder that slipped through (another account, a URL-encoded one).
  s = s.replace(/[A-Za-z]:[\\/]+Users[\\/]+[^\\/\s"']+/gi, "~").replace(/\/(home|Users)\/[^/\s"']+/g, "~");
  // Every other absolute path keeps only its file name: folder names such as
  // "secret-project" never leave the computer.
  s = s.replace(ABS, (m, path: string) => {
    const parts = path.split(/[\\/]+/).filter(Boolean);
    return parts.length ? parts[parts.length - 1] : m;
  });
  for (const re of KEYISH) s = s.replace(re, (m, k?: string, sep?: string) => (typeof k === "string" && typeof sep === "string" && !m.startsWith("-----") ? `${k}${sep}[redacted]` : "[redacted]"));
  // Long quoted strings may be file contents or prompts: drop them.
  s = s.replace(/(["'`])(?:(?!\1)[^\n]){120,}\1/g, "[text removed]");
  return s.slice(0, 8000);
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
      message: redact(message, home, roots).slice(0, 1000),
      stack: redact(stack, home, roots).slice(0, 6000),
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
