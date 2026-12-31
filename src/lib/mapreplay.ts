// Replays the agent's route on the map.

import { createSignal } from "solid-js";
import type { Stop } from "./maproute";

/** How long each stop shows. */
const STAY: Partial<Record<Stop["kind"], number>> = { read: 900, edit: 1150, write: 1150, run: 850 };
const SEARCH = 750;
/** Longest replay. Long routes play faster. */
const MOST_MS = 24_000;
/** The last stop shows longer. */
const END_MS = 900;
const stay = (s: Stop) => STAY[s.kind] ?? SEARCH;

export function createReplay(stops: () => readonly Stop[]) {
  const [at, setAt] = createSignal<number | null>(null);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pace = 1;
  const stop = () => {
    clearTimeout(timer);
    setAt(null);
  };
  function go(i: number) {
    const s = stops()[i];
    if (!s) return stop();
    setAt(i);
    timer = setTimeout(() => go(i + 1), stay(s) * pace + (i === stops().length - 1 ? END_MS : 0));
  }
  return {
    /** Current stop, or null. */
    at,
    /** 1 is normal speed, less is faster. */
    pace: () => pace,
    play() {
      clearTimeout(timer);
      pace = Math.min(1, MOST_MS / stops().reduce((ms, s) => ms + stay(s), 0));
      go(0);
    },
    stop,
  };
}
