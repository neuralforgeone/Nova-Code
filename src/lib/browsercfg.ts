// Settings › Browser, and the site rules the agent's browsing follows.

export const COOKIE_MODES = ["session", "always", "never"] as const;
export type CookieMode = (typeof COOKIE_MODES)[number];
export const COOKIE_LABEL: Record<CookieMode, string> = { session: "until quit", always: "always", never: "never" };

export const VIEWPORTS = [
  { id: "responsive", label: "Responsive", width: 0 },
  { id: "mobile", label: "Mobile 375", width: 375 },
  { id: "tablet", label: "Tablet 768", width: 768 },
  { id: "desktop", label: "Desktop 1280", width: 1280 },
] as const;
export type Viewport = (typeof VIEWPORTS)[number]["id"];

export interface BrowserSettings {
  /** Master switch: the agent gets the browser tools. */
  enabled: boolean;
  /** The agent asks before opening a site that is not on this computer. */
  askNewSites: boolean;
  /** Origin → rule, from "always allow" and "block". */
  sites: Record<string, "allow" | "block">;
  cookies: CookieMode;
  /** Where links that open a new window go. */
  openLinks: "novacode" | "default";
  viewport: Viewport;
}

export const DEFAULT_BROWSER: Readonly<BrowserSettings> = Object.freeze({
  enabled: true,
  askNewSites: true,
  sites: {},
  cookies: "session",
  openLinks: "novacode",
  viewport: "responsive",
});

export function originOf(url: string): string | null {
  try {
    const u = new URL(url);
    return u.protocol === "http:" || u.protocol === "https:" ? u.origin : null;
  } catch {
    return null;
  }
}

/** localhost, 127.0.0.1, [::1] and *.localhost: always allowed. */
export function isLocalOrigin(origin: string, testExternal?: string | null): boolean {
  if (testExternal && origin === testExternal) return false;
  try {
    const h = new URL(origin).hostname.toLowerCase();
    return h === "localhost" || h === "127.0.0.1" || h === "[::1]" || h === "::1" || h.endsWith(".localhost");
  } catch {
    return false;
  }
}

export type SiteVerdict = "allow" | "block" | "ask";

/** What happens when the agent opens `url`. */
export function siteVerdict(url: string, s: BrowserSettings, testExternal?: string | null): SiteVerdict {
  const o = originOf(url);
  if (!o) return "block";
  if (isLocalOrigin(o, testExternal)) return "allow";
  const rule = s.sites[o];
  if (rule) return rule;
  return s.askNewSites ? "ask" : "allow";
}

export function sanitizeBrowser(v: unknown): BrowserSettings {
  const r = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const sites: Record<string, "allow" | "block"> = {};
  if (r.sites && typeof r.sites === "object")
    for (const [k, val] of Object.entries(r.sites as Record<string, unknown>)) {
      const o = originOf(k);
      if (o && o === k && (val === "allow" || val === "block")) sites[k] = val;
    }
  return {
    enabled: r.enabled !== false,
    askNewSites: r.askNewSites !== false,
    sites,
    cookies: (COOKIE_MODES as readonly unknown[]).includes(r.cookies) ? (r.cookies as CookieMode) : DEFAULT_BROWSER.cookies,
    openLinks: r.openLinks === "default" ? "default" : "novacode",
    viewport: VIEWPORTS.some((x) => x.id === r.viewport) ? (r.viewport as Viewport) : "responsive",
  };
}

/** Normalizes what the user types in the address bar. */
export function addressOf(text: string): string | null {
  const t = text.trim();
  if (!t) return null;
  if (/^https?:\/\//i.test(t)) return originOf(t) ? t : null;
  if (/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(t)) return `http://${t}`;
  if (/^[\w-]+(\.[\w-]+)+(:\d+)?(\/|$)/.test(t)) return `https://${t}`;
  return null;
}
