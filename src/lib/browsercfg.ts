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

/** The typed address, or null. http for local servers, https for others. */
export function addressOf(text: string): string | null {
  const t = text.trim();
  if (/^https?:\/\//i.test(t)) return originOf(t) ? t : null;
  const [, name = "", port] = /^(\[[\da-f:]+\]|[\p{L}\p{N}_-]+(?:\.[\p{L}\p{N}_-]+)*)(?::(\d{1,5}))?(?=[/?#]|$)/iu.exec(t) ?? [];
  const here = /^(\[.*|(.*\.)?localhost|\d+(\.\d+){3})$/i.test(name);
  // One word alone is no address, unless it has a port.
  if (!name || !(here || port || name.includes("."))) return null;
  const url = `${here || (port && !["443", "8443"].includes(port)) ? "http" : "https"}://${t}`;
  return originOf(url) ? url : null;
}

export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/**
 * The part of `r` that the boxes clipping it (its scrolling or overflow-hidden ancestors)
 * leave visible. The native browser webview cannot be clipped by CSS, so it is placed here.
 */
export function visibleBox(r: Box, clips: Box[]): Box | null {
  let { left, top, right, bottom } = r;
  for (const c of clips) {
    left = Math.max(left, c.left);
    top = Math.max(top, c.top);
    right = Math.min(right, c.right);
    bottom = Math.min(bottom, c.bottom);
  }
  return right - left > 4 && bottom - top > 4 ? { left, top, right, bottom } : null;
}

/** The boxes of the ancestors that clip `el` (any overflow but visible), nearest first. */
export function clipBoxes(el: { parentElement: Element | null }, style: (e: Element) => { overflowX: string; overflowY: string } = getComputedStyle): Box[] {
  const out: Box[] = [];
  for (let p = el.parentElement; p; p = p.parentElement) {
    const s = style(p);
    if (s.overflowX !== "visible" || s.overflowY !== "visible") out.push(p.getBoundingClientRect());
  }
  return out;
}

/**
 * A box as the webview's bounds, rounded inward on whole device pixels: the core turns the
 * position and the size into device pixels one by one, so a box rounded in CSS pixels could
 * still cover one device pixel of the panel next to it at 125% or 150% scaling.
 */
export function inward(r: Box, scale: number): { x: number; y: number; w: number; h: number } {
  const x = Math.ceil(r.left * scale) / scale;
  const y = Math.ceil(r.top * scale) / scale;
  return { x, y, w: Math.floor(r.right * scale) / scale - x, h: Math.floor(r.bottom * scale) / scale - y };
}
