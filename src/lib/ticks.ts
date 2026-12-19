// The options ticked on a multi-select question. Ticks belong to one question:
// a question with another id starts with none ticked.

export interface Ticks {
  id: string;
  picks: string[];
}

export const NO_TICKS: Ticks = { id: "", picks: [] };

/** Whether `label` is ticked for question `id`. */
export function isTicked(t: Ticks, id: string, label: string): boolean {
  return t.id === id && t.picks.includes(label);
}

/** The ticks after clicking `label` on question `id`. */
export function toggleTick(t: Ticks, id: string, label: string): Ticks {
  const base = t.id === id ? t.picks : [];
  return { id, picks: base.includes(label) ? base.filter((x) => x !== label) : [...base, label] };
}

/** The ticked labels of question `id`, in the options' order. */
export function ticksOf(t: Ticks, id: string, options: readonly string[]): string[] {
  return options.filter((o) => isTicked(t, id, o));
}
