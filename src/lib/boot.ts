// Timing rules of the star boot animation (src/components/Boot.tsx), kept apart so they
// can be tested. Times are milliseconds from the first frame on screen.

/** The star and the wordmark run this long; the fade into the real UI follows. */
export const BOOT_MS = 2100;
export const FADE_MS = 400;

/** Sent by the core (lib.rs, single instance) when a second launch shows the hidden window again. */
export const LAUNCH_EVENT = "nova-launch";

/** When each loading line starts typing, and how long it types. */
export const LINE_AT = [0, 450, 900];
export const LINE_MS = 260;
/** The star flares, the lines clear and the wordmark builds. */
export const FLARE_AT = 1200;

/** Animation time, counted from the first frame on screen, so a late first paint does not use it up. */
export function bootTime(now: number, first: number | null, skip: boolean): number {
  if (skip) return BOOT_MS;
  return first === null ? 0 : Math.max(0, Math.min(BOOT_MS, now - first));
}

/** Whether a launch plays the animation. */
export const bootPlays = (enabled: boolean, reduced: boolean) => enabled && !reduced;

/** Where the star is heading at time `t`: its size, its energy, and which loading line shows (-1: none). */
export function bootStage(t: number): { grow: number; energy: number; line: number } {
  if (t >= FLARE_AT) return { grow: 0.25, energy: 0, line: -1 };
  const line = LINE_AT.filter((at) => t >= at).length - 1;
  return { grow: [0.35, 0.7, 1][line], energy: [0.25, 0.5, 0.85][line], line };
}

/** A loading line part way through typing: typed letters, then random glyphs for the rest (spaces stay). */
export function decodeText(text: string, p: number, glyph: () => string): string {
  const n = Math.floor(Math.max(0, Math.min(1, p)) * text.length);
  let s = text.slice(0, n);
  for (let i = n; i < text.length; i++) s += text[i] === " " ? " " : glyph();
  return s;
}
