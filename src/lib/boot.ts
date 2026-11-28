// Timing rules of the boot animation (src/components/Boot.tsx), kept apart so they can be tested.

export const BOOT_MS = 1800;

/** Sent by the core (lib.rs, single instance) when a second launch shows the hidden window again. */
export const LAUNCH_EVENT = "nova-launch";

/** Animation time, counted from the first frame on screen, so a late first paint does not use it up. */
export function bootTime(now: number, first: number | null, skip: boolean): number {
  if (skip) return BOOT_MS;
  return first === null ? 0 : Math.max(0, Math.min(BOOT_MS, now - first));
}

/** Whether a launch plays the animation. */
export const bootPlays = (enabled: boolean, reduced: boolean) => enabled && !reduced;
