// The usage budget an agent can see: the session's cost and spend cap, and the plan's limit
// windows once the app pushes them (the `limits` command; this build pushes none). Read by the
// usage_limits tool, and by the note added to a turn's message when the budget is half used.

export interface LimitWindow {
  /** Shown as given, for example "5h" or "weekly". */
  name: string;
  usedPct: number;
  /** Shown as given, for example "14:30". */
  resetsAt?: string;
}

export interface Limits {
  windows: LimitWindow[];
  cost?: { usd: number; capUsd?: number };
}

let windows: LimitWindow[] = [];

/** Replaces the plan's limit windows. */
export function setLimitWindows(next: LimitWindow[]) {
  windows = next.map((w) => ({ ...w }));
}

/** A session's limits now: the windows set so far, and the cost the engine reports (if any). */
export function sessionLimits(cost?: Limits["cost"]): Limits {
  return { windows: windows.map((w) => ({ ...w })), ...(cost ? { cost } : {}) };
}

const dollars = (n: number) => `$${n.toFixed(2)}`;
const percent = (part: number, whole: number) => Math.round((part / whole) * 100);

/** What the usage_limits tool answers. */
export function usageText(l: Limits): string {
  const lines: string[] = [];
  const c = l.cost;
  if (c) {
    lines.push(c.capUsd && c.capUsd > 0 ? `Session cost ${dollars(c.usd)} of a ${dollars(c.capUsd)} cap (${percent(c.usd, c.capUsd)}%).` : `Session cost ${dollars(c.usd)}. No spend cap is set.`);
  }
  if (l.windows.length) lines.push(l.windows.map((w) => `${w.name}: ${Math.round(w.usedPct)}% used${w.resetsAt ? `, resets ${w.resetsAt}` : ""}.`).join(" "));
  return lines.length ? lines.join("\n") : "No limits are known for this session.";
}

/** The usage line for a turn, or null when no known window and the cap are above half used. */
export function usageNote(l: Limits): string | null {
  const cap = l.cost?.capUsd && l.cost.capUsd > 0 ? l.cost.capUsd : 0;
  const capUsed = cap ? (100 * l.cost!.usd) / cap : 0;
  if (!l.windows.some((w) => w.usedPct > 50) && !(cap && capUsed > 50)) return null;
  const parts = l.windows.map((w) => `${w.name} ${Math.round(w.usedPct)}%${w.resetsAt ? ` (resets ${w.resetsAt})` : ""}`);
  if (cap) parts.push(`cap ${percent(l.cost!.usd, cap)}%`);
  return `Usage: ${parts.join(", ")}.`;
}

/** A turn's message with the usage line added after it (unchanged when there is none to add). */
export function withUsageNote(text: string, cost?: Limits["cost"]): string {
  const note = usageNote(sessionLimits(cost));
  return note ? `${text}\n\n${note}` : text;
}

export const USAGE_TOOL = {
  name: "usage_limits",
  description: "How much of the usage budget is left: the session's cost and spend cap, and the plan's limit windows when known. Check it before starting a large task.",
  parameters: { type: "object", properties: {}, required: [] as string[] },
};

/** The rule for large tasks, in the system prompt of both engines. */
export const USAGE_PROMPT =
  "## Usage limits\nBefore a large task (many files, many subagents, a long run), check usage_limits and estimate what share of what is left it needs. If it would likely run past a limit or push one over about 90%, say so and ask first: offer a smaller first step, a cheaper model for subagents, or waiting for the reset. When a limit is above 90%, finish the current step cleanly, save or commit, and stop with a short summary instead of starting something new.";
