// Looks and accents. The CSS for each lives in src/styles/tokens.css as
// :root[data-look=…] and :root[data-accent=…] rules lifted from the v10 mockup.

export const LOOKS = ["soft", "hard", "paper", "system"] as const;
export const ACCENTS = ["amber", "mint", "ice"] as const;

export type Look = (typeof LOOKS)[number];
/** A look the CSS can render. "system" always resolves to one of these. */
export type ResolvedLook = Exclude<Look, "system">;
export type Accent = (typeof ACCENTS)[number];

export const DEFAULT_LOOK: Look = "soft";
export const DEFAULT_ACCENT: Accent = "amber";

export function sanitizeLook(v: unknown): Look {
  return (LOOKS as readonly unknown[]).includes(v) ? (v as Look) : DEFAULT_LOOK;
}

export function sanitizeAccent(v: unknown): Accent {
  return (ACCENTS as readonly unknown[]).includes(v) ? (v as Accent) : DEFAULT_ACCENT;
}

/** System follows the OS: light mode shows paper, dark mode shows soft. */
export function resolveLook(look: Look, osPrefersLight: boolean): ResolvedLook {
  if (look === "system") return osPrefersLight ? "paper" : "soft";
  return look;
}

/** Window background per look, so the native window matches before the page paints. */
export const LOOK_BG: Record<ResolvedLook, string> = {
  soft: "#0c0c0e",
  hard: "#000000",
  paper: "#e8e2d5",
};

export function applyTheme(root: HTMLElement, look: ResolvedLook, accent: Accent): void {
  root.dataset.look = look;
  root.dataset.accent = accent;
}

type MQ = Pick<MediaQueryList, "matches" | "addEventListener" | "removeEventListener">;

/**
 * Calls `cb` with the OS light/dark preference now and whenever it changes.
 * Returns an unsubscribe function. `mq` is injectable for tests.
 */
export function watchOsScheme(
  cb: (prefersLight: boolean) => void,
  mq: MQ | undefined = typeof matchMedia === "function" ? matchMedia("(prefers-color-scheme: light)") : undefined,
): () => void {
  if (!mq) {
    cb(false);
    return () => {};
  }
  const on = (e: { matches: boolean }) => cb(e.matches);
  cb(mq.matches);
  mq.addEventListener("change", on as (e: MediaQueryListEvent) => void);
  return () => mq.removeEventListener("change", on as (e: MediaQueryListEvent) => void);
}
