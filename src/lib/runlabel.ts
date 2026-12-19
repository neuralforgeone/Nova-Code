// Shell command lines in short form: a session's status ("running git ls-files"), the
// programs of a step's chain ("cat, echo") and a test run with its result ("ran tests · 24 passed").
// The full line stays in the tooltip.

import { t } from "./i18n";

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

const RUNNERS = new Set(["vitest", "jest", "pytest"]);
const TEST_WORD = /^test(:|$)/;

/** A command that runs a test suite: a runner, or a test script of npm, pnpm, yarn, bun, cargo or go. */
function isTestWords(w: string[]): boolean {
  const p = prog(w[0]);
  const a = w[1] ?? "";
  const b = w[2] ?? "";
  if (RUNNERS.has(p)) return true;
  if (p === "cargo" || p === "go" || p === "bun") return a === "test";
  if (p === "npm" || p === "pnpm" || p === "yarn") return TEST_WORD.test(a) || (a === "run" && TEST_WORD.test(b)) || RUNNERS.has(a);
  if (p === "npx") return RUNNERS.has(a);
  if (p === "uv") return a === "run" && RUNNERS.has(b);
  if (p === "python" || p === "python3") return a === "-m" && b === "pytest";
  return false;
}

/** The passed and failed counts a test run's own output prints; null when it prints none. */
export function testCounts(output: string): { passed: number; failed: number } | null {
  let passed = 0;
  let failed = 0;
  // vitest "Tests  2 failed | 22 passed", jest "Tests:  …", pytest "=== 2 failed, 22 passed in 1.2s ===", cargo "test result: ok. 24 passed; 0 failed"
  for (const l of output.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "").split("\n")) {
    if (!/^\s*Tests(:|\s{2,})|^=+ .* in [\d.]+s|^test result: /.test(l)) continue;
    passed += Number(/(\d+) passed/.exec(l)?.[1] ?? 0);
    failed += Number(/(\d+) failed/.exec(l)?.[1] ?? 0);
  }
  return passed || failed ? { passed, failed } : null;
}

/** A step's label: its programs for a chain ("cat, echo"); for a test run, "ran tests" and its result. */
export function runLabel(line: string, output = ""): string {
  const cmds = commands(line);
  if (!cmds.length) return "";
  if (!cmds.some(isTestWords)) return programs(line);
  const c = testCounts(output);
  if (!c) return t("ran tests");
  const result = !c.failed ? t("{n} passed", { n: c.passed }) : c.passed ? t("{n} passed · {m} failed", { n: c.passed, m: c.failed }) : t("{n} failed", { n: c.failed });
  return `${t("ran tests")} · ${result}`;
}
