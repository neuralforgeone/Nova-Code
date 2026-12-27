// Command registry and the palette's fuzzy filter.

export interface Command {
  id: string;
  title: string;
  /** Extra words that should match, e.g. "theme" for looks. */
  keywords?: string;
  /** For pick-one commands (looks, accents): true when this option is the current one. */
  checked?: () => boolean;
  /**
   * "editor": the shortcut only fires outside a terminal, so keys like ctrl w
   * or ctrl s keep their shell meaning while a terminal has focus. Not on
   * macOS, where they are ⌘ keys and the shell has the ctrl ones.
   */
  scope?: "editor";
  run: () => void;
}

export class CommandRegistry {
  private cmds = new Map<string, Command>();

  register(...cmds: Command[]): void {
    for (const c of cmds) this.cmds.set(c.id, c);
  }

  get(id: string): Command | undefined {
    return this.cmds.get(id);
  }

  all(): Command[] {
    return [...this.cmds.values()];
  }

  run(id: string): boolean {
    const c = this.cmds.get(id);
    if (!c) return false;
    c.run();
    return true;
  }
}

const isBoundary = (s: string, i: number) => i === 0 || /[\s:/._-]/.test(s[i - 1]);

/**
 * Scores `text` against `query` as a subsequence match, case-insensitive.
 * Returns null when not every query character appears in order.
 * Higher is better: consecutive runs, word starts, and an early first hit score more.
 */
export function fuzzyScore(query: string, text: string): number | null {
  const q = query.toLowerCase().replace(/\s+/g, "");
  if (!q) return 0;
  const t = text.toLowerCase();
  let score = 0;
  let ti = 0;
  let prev = -2;
  for (const ch of q) {
    const i = t.indexOf(ch, ti);
    if (i < 0) return null;
    score += 1;
    if (i === prev + 1) score += 4;
    if (isBoundary(t, i)) score += 3;
    if (prev === -2) score -= Math.min(i, 10) * 0.25;
    prev = i;
    ti = i + 1;
  }
  // Prefer shorter titles when everything else ties.
  return score - t.length * 0.01;
}

export function filterCommands(query: string, cmds: Command[]): Command[] {
  if (!query.trim()) return cmds;
  return cmds
    .map((c) => {
      const s = fuzzyScore(query, c.title);
      const k = c.keywords ? fuzzyScore(query, c.keywords) : null;
      const best = s === null ? (k === null ? null : k - 2) : k === null ? s : Math.max(s, k - 2);
      return { c, s: best };
    })
    .filter((x): x is { c: Command; s: number } => x.s !== null)
    .sort((a, b) => b.s - a.s)
    .map((x) => x.c);
}
