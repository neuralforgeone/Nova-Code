// Step results in the UI language. The sidecar writes them in English ("8 passed", "exit 1")
// and the thread keeps that English, since it also goes back to the model. Unknown text
// goes through t() as is: a known word is translated, model or tool text is not.

import type { StepDetail } from "../../sidecar/protocol.ts";
import { t, tn } from "./i18n";
import { runLabel } from "./runlabel";

type Rule = [RegExp, (m: RegExpExecArray) => string];

const num = (s: string) => Number(s);

const META: Rule[] = [
  [/^(\d+) passed · (\d+) failed$/, (m) => t("{n} passed · {m} failed", { n: num(m[1]), m: num(m[2]) })],
  [/^(\d+) passed$/, (m) => t("{n} passed", { n: num(m[1]) })],
  [/^(\d+) failed$/, (m) => t("{n} failed", { n: num(m[1]) })],
  [/^exit (-?\d+|null|none|\?)$/, (m) => t("exit {code}", { code: m[1] })],
  [/^(\d+) lines?$/, (m) => tn(num(m[1]), "{n} line", "{n} lines")],
  [/^(\d+) pictures$/, (m) => tn(num(m[1]), "{n} picture", "{n} pictures")],
  [/^(\d+)\+ match(?:es)?$/, (m) => t("{n}+ matches", { n: num(m[1]) })],
  [/^(\d+) match(?:es)?$/, (m) => tn(num(m[1]), "{n} match", "{n} matches")],
  [/^(\d+) files?$/, (m) => tn(num(m[1]), "{n} file", "{n} files")],
  // "5 files, 2 notes". Turkish nouns stay singular after a number.
  [/^(\d+) files?, (\d+) notes?$/, (m) => t("{files}, {notes}", { files: tn(num(m[1]), "{n} file", "{n} files"), notes: tn(num(m[2]), "{n} note", "{n} notes") })],
  [/^(\d+) notes?$/, (m) => tn(num(m[1]), "{n} note", "{n} notes")],
  [/^about (\d+) tokens$/, (m) => t("about {n} tokens", { n: num(m[1]) })],
  [/^timed out after (\d+) s$/, (m) => t("timed out after {n} s", { n: num(m[1]) })],
  [/^not allowed in (.+)$/, (m) => t("not allowed in {role}", { role: t(m[1]) })],
  [/^not signed in: local (.+)$/, (m) => t("not signed in: local {base}", { base: m[1] })],
  [/^offline: local (.+)$/, (m) => t("offline: local {base}", { base: m[1] })],
  [/^(\d+(?:\.\d+)?) s$/, (m) => t("{n} s", { n: num(m[1]) })],
  [/^(\d+) ms$/, (m) => t("{n} ms", { n: num(m[1]) })],
  [/^(.+) is outside the project folder$/, (m) => t("{path} is outside the project folder", { path: m[1] })],
  [/^old_string appears (\d+) times; add context or set replace_all$/, (m) => t("old_string appears {n} times; add context or set replace_all", { n: num(m[1]) })],
  [/^bad regular expression: (.*)$/, (m) => t("bad regular expression: {err}", { err: m[1] })],
];

/** Fixed English results whose plain key would read wrong here ("blocked" is an adjective in Settings). */
const WORD: Record<string, string> = {
  blocked: "blocked by the hook",
};

/** A step's result line ("8 passed", "exit 1", "done") in the UI language. */
export function stepMeta(meta: string): string {
  if (!meta) return meta;
  for (const [re, f] of META) {
    const m = re.exec(meta);
    if (m) return f(m);
  }
  return t(WORD[meta] ?? meta);
}

/** A step that read a picture. Old chats say "0 lines". */
export const isPicture = (d: StepDetail | undefined): boolean => d?.kind === "read" && !d.lines.length && (!!d.pics?.length || /\.(?:png|jpe?g|gif|webp)$/i.test(d.path));
/** Picture files of a step. */
export const picsOf = (d: StepDetail | undefined): string[] | undefined => (d?.kind === "read" || d?.kind === "text" ? d.pics : undefined);

const TARGET: Rule[] = [
  [/^worktree (\S+) from (\S+)$/, (m) => t("worktree {branch} from {base}", { branch: m[1], base: m[2] })],
  [/^fetch (\S+\/\S+)$/, (m) => t("fetch {ref}", { ref: m[1] })],
  [/^(\d+) variables? loaded$/, (m) => tn(num(m[1]), "{n} variable loaded", "{n} variables loaded")],
  [/^container from (.+)$/, (m) => t("container from {config}", { config: m[1] })],
  [/^(\S+) over SSH$/, (m) => t("{host} over SSH", { host: m[1] })],
  [/^loaded instructions: (.+)$/, (m) => t("loaded instructions: {files}", { files: m[1].split(", ").map((f) => (f === "global instructions" ? t(f) : f)).join(", ") })],
];

/** A setup step's target ("worktree nova/x from main") in the UI language; other targets are names and paths. */
export function stepTarget(kind: string, target: string): string {
  // The target is a file count, like "9 files".
  if (kind === "map") return stepMeta(target);
  if (kind !== "setup") return target;
  for (const [re, f] of TARGET) {
    const m = re.exec(target);
    if (m) return f(m);
  }
  return t(target);
}

/** The text a tool row shows: a run's short label (programs or test result), otherwise its target. */
export function stepLabel(kind: string, target: string, output = ""): string {
  return kind === "run" ? runLabel(target, output) : stepTarget(kind, target);
}
