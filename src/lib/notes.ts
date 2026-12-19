// Thread lines NovaCode writes itself (notes, goal turns). Stored in English because the
// thread also goes to the model and into PR text; shown translated by threadNote and
// goalLabel. A note saved in another language shows as it was saved.

import { errText } from "./errtext";
import { t, tn } from "./i18n";

/** Fills {name} markers without translating: the English stored form of a note. */
export function en(key: string, vars: Record<string, string | number> = {}): string {
  return key.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m));
}

export const GOAL_MET_ONE = "**Goal met** after {n} turn: {goal}";
export const GOAL_MET_MANY = "**Goal met** after {n} turns: {goal}";
export const GOAL_LIMIT_NOTE = "**Stopped at the turn limit** ({limit}) before the goal was met.\n\nWhat is left: {left}";
export const GOAL_TURN = "goal · turn {turn} of {limit} · continuing";
export const MUSE_INSTRUCTIONS = "Muse takes no system prompt, so NovaCode sends the instructions with the first message of a new Muse session. Muse may drop them when it shortens a long session.";
export const NO_LEFT ="The agent did not say what is left.";
export const CACHE_REBUILT = "The prompt cache was rebuilt this turn, so it cost more. Editing AGENTS.md, memory or skills mid-session does this.";
const KEPT_ONE = "**Kept r{run} · {model}** on `{branch}`. {n} other run was discarded with its branch.";
const KEPT_MANY = "**Kept r{run} · {model}** on `{branch}`. {n} other runs were discarded with their branches.";
const CLEANUP = "Some cleanup failed:";
const SKIP_MCP = "Skipped this project's .nova/{kind}.json: it is not trusted yet. Trust it in Settings › MCP.";
const SKIP_HOOKS = "Skipped this project's .nova/{kind}.json: it is not trusted yet. Trust it in Settings › Hooks.";
const SKIP_INSTRUCTIONS = "Skipped this project's {files}: not trusted yet. Trust it in Settings › Agent.";
const HELP_TAIL ="Type **@** to attach a project file. **Enter** sends, **shift enter** adds a line, **esc** stops a run.";

/** Lines of a stored "Some cleanup failed:" list, with each error in the UI language. */
const cleanupLines = (s: string) =>
  s
    .split("\n")
    .map((l) => {
      const m = /^- ([^:]+): ([\s\S]*)$/.exec(l);
      return m ? `- ${m[1]}: ${errText(m[2])}` : l;
    })
    .join("\n");

type Rule = [RegExp, (m: RegExpExecArray) => string];

const RULES: Rule[] = [
  [
    /^\*\*Kept r(\d+) · ([^\n]+?)\*\* on `([^`]*)`\. (\d+) other runs? (?:was|were) discarded with (?:its branch|their branches)\.(?:\n\nSome cleanup failed:\n([\s\S]*))?$/,
    (m) => {
      const head = tn(Number(m[4]), KEPT_ONE, KEPT_MANY, { run: m[1], model: m[2], branch: m[3] });
      return m[5] !== undefined ? `${head}\n\n${t(CLEANUP)}\n${cleanupLines(m[5])}` : head;
    },
  ],
  [/^\*\*Goal met\*\* after (\d+) turns?: ([\s\S]*)$/, (m) => tn(Number(m[1]), GOAL_MET_ONE, GOAL_MET_MANY, { goal: m[2] })],
  [/^\*\*Stopped at the turn limit\*\* \((\d+)\) before the goal was met\.\n\nWhat is left: ([\s\S]*)$/, (m) => t(GOAL_LIMIT_NOTE, { limit: m[1], left: t(m[2]) })],
  [/^Skipped this project's \.nova\/(\w+)\.json: it is not trusted yet\. Trust it in Settings › (MCP|Hooks)\.$/, (m) => t(m[2] === "MCP" ? SKIP_MCP : SKIP_HOOKS, { kind: m[1] })],
  [/^Skipped this project's (.+?): not trusted yet\. Trust it in Settings › Agent\.$/, (m) => t(SKIP_INSTRUCTIONS, { files: m[1].replace(" and ", ` ${t("and")} `) })],
  [/^\*\*Commands\*\*\n/, (m) => helpText(m.input)],
];

/** The /help note: "**Commands**", one "- `/name` what it does" line per command, then a tip. */
function helpText(s: string): string {
  return s
    .split("\n")
    .map((l) => {
      if (l === "**Commands**") return `**${t("Commands")}**`;
      const c = /^- `([^`]+)` (.*?)( \(not in 1\.0\))?$/.exec(l);
      if (c) return `- \`${c[1]}\` ${t(c[2])}${c[3] ? ` (${t("not in 1.0")})` : ""}`;
      return l ? t(l) : l;
    })
    .join("\n");
}

/** A stored note in the UI language (markdown, rendered by the thread). */
export function threadNote(text: string): string {
  for (const [re, f] of RULES) {
    const m = re.exec(text);
    if (m) return f(m);
  }
  return t(text);
}

/** A stored goal-turn label ("goal · turn 2 of 10 · continuing") in the UI language. */
export function goalLabel(text: string): string {
  const m = /^goal · turn (\d+) of (\d+) · continuing$/.exec(text);
  return m ? t(GOAL_TURN, { turn: m[1], limit: m[2] }) : t(text);
}

export { HELP_TAIL };
