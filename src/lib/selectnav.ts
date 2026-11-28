// Keyboard moves for the Select listbox, kept pure so they can be tested.

export interface NavOption {
  label: string;
  disabled?: boolean;
}

/** The next enabled option from `from` in `dir`; stays put at either end (no wrap, like a native select). */
export function stepIndex(opts: readonly NavOption[], from: number, dir: 1 | -1): number {
  for (let i = from + dir; i >= 0 && i < opts.length; i += dir) if (!opts[i].disabled) return i;
  return from >= 0 && from < opts.length && !opts[from].disabled ? from : edgeIndex(opts, dir === 1 ? "last" : "first");
}

/** The first or last enabled option, or -1 when none is. */
export function edgeIndex(opts: readonly NavOption[], edge: "first" | "last"): number {
  if (edge === "first") return opts.findIndex((o) => !o.disabled);
  for (let i = opts.length - 1; i >= 0; i--) if (!opts[i].disabled) return i;
  return -1;
}

/**
 * Type-ahead: the option whose label starts with what was typed, searching after
 * `from` and wrapping. Typing one letter again and again cycles through the
 * options that start with it. Returns -1 when nothing matches.
 */
export function typeAhead(opts: readonly NavOption[], typed: string, from: number, locale?: string): number {
  const low = (s: string) => s.trim().toLocaleLowerCase(locale);
  const q = low(typed);
  if (!q || !opts.length) return -1;
  const same = [...q].every((c) => c === q[0]);
  // A repeated single letter moves on from the current option; a word starts at it.
  const needle = same ? q[0] : q;
  const start = same ? from + 1 : Math.max(from, 0);
  for (let k = 0; k < opts.length; k++) {
    const i = (((start + k) % opts.length) + opts.length) % opts.length;
    if (!opts[i].disabled && low(opts[i].label).startsWith(needle)) return i;
  }
  return -1;
}
