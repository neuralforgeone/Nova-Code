// Shell command lines in short form: a session's status ("running git ls-files"), the
// programs of a step's chain ("cat, echo") and a test run with its result ("ran tests · 24 passed").
// The full line stays in the tooltip.

/** The words of each command in a line, split at && || ; | and newlines; leading NAME=value pairs dropped. */
export function commands(line: string): string[][] {
  return line
    .split(/&&|\|\||;|\||\n/)
    .map((seg) => {
      const w = seg.trim().split(/\s+/).filter(Boolean);
      let i = 0;
      while (i < w.length && /^[A-Za-z_]\w*=/.test(w[i])) i++;
      return w.slice(i);
    })
    .filter((w) => w.length);
}

/** The program's name: its folder and .exe dropped. */
const prog = (word: string) => word.replace(/^.*[\\/]/, "").replace(/\.exe$/i, "");

/** The programs of a line, each once: "cat, echo". */
export function programs(line: string): string {
  return [...new Set(commands(line).map((w) => prog(w[0])))].join(", ");
}

/** The first command with its first argument: "git ls-files". A flag or a long argument leaves the program alone. */
export function shortCommand(line: string): string {
  const w = commands(line)[0];
  if (!w) return "";
  const p = prog(w[0]);
  const a = w[1];
  if (!a || a.startsWith("-") || `${p} ${a}`.length > 24) return p;
  return `${p} ${a}`;
}
