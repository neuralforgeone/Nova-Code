// A session as a Markdown file (row menu › Export as Markdown, /export), and
// the local bug report /bug opens. Both are written only where the user
// picks in the save dialog; nothing is sent anywhere.

import { goalLabel, threadNote } from "./notes";
import { redactReport } from "../../sidecar/redact.ts";
import { fmtDate, t } from "./i18n";
import { stepMeta, stepTarget } from "./stepmeta";
import type { Item } from "./thread";

export interface ExportMeta {
  title: string;
  branch: string | null;
  envName: string;
  createdAt: number;
  tags?: string[];
}

const quote = (s: string) =>
  s
    .trim()
    .split("\n")
    .map((l) => `> ${l}`)
    .join("\n");

/** The thread as Markdown: what was said, one line per tool step, questions, notes and errors. */
export function sessionMarkdown(m: ExportMeta, items: Item[], now = Date.now()): string {
  const out: string[] = [`# ${m.title === "New session" ? t("New session") : m.title}`, ""];
  const facts = [t("Exported from NovaCode on {date}", { date: fmtDate(now) }), t("started {date}", { date: fmtDate(m.createdAt) }), m.envName];
  if (m.branch) facts.push(`\`${m.branch}\``);
  if (m.tags?.length) facts.push(m.tags.map((x) => `#${x}`).join(" "));
  out.push(`_${facts.join(" · ")}_`, "");
  let steps = false;
  const endSteps = () => {
    if (steps) out.push("");
    steps = false;
  };
  for (const it of items) {
    if (it.k === "step") {
      const meta = it.meta ? ` · ${stepMeta(it.meta)}` : "";
      out.push(`- ${t(it.kind)} \`${stepTarget(it.kind, it.target) || it.target}\`${meta}${it.state === "fail" ? ` (${t("failed")})` : ""}`);
      steps = true;
      continue;
    }
    endSteps();
    switch (it.k) {
      case "user":
        out.push(`## ${t("You")}`, "", it.text.trim(), "");
        if (it.atts.length) out.push(`_${t("attached")}: ${it.atts.join(", ")}_`, "");
        break;
      case "text":
        if (it.text.trim()) out.push(it.narration ? `_${it.text.trim()}_` : `## NovaCode\n\n${it.text.trim()}`, "");
        break;
      case "goalturn":
        out.push(`_${goalLabel(it.text)}_`, "");
        break;
      case "question":
        out.push(quote(`**${t("Question")}:** ${it.question}\n**${t("Answer")}:** ${it.answer ?? t("no answer")}`), "");
        break;
      case "divider":
        out.push("---", "", `_${t("older turns were compacted here")}_`, "");
        break;
      case "error":
        out.push(quote(`**${t("Error")}:** ${it.message}`), "");
        break;
      case "note":
        out.push(quote(threadNote(it.text)), "");
        break;
      case "memory":
        out.push(`_${it.updated ? t("memory updated") : t("memory saved")}: ${it.name}_`, "");
        break;
      case "comment":
        out.push(quote(`**${it.path}:${it.line}** ${it.body}`), "");
        break;
      case "shot":
        out.push(`_${t("screenshot")}: ${it.caption}${it.url ? ` (${it.url})` : ""}_`, "");
        break;
      default:
        break;
    }
  }
  endSteps();
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd() + "\n";
}

export interface BugFacts {
  version: string;
  os: string;
  provider: string;
  env: string;
  last: string;
  messages: number;
  /** Recent errors from the thread and the error hooks; redacted here. */
  errors: string[];
  home: string[];
  roots: string[];
}

/** /bug: a local Markdown report to fill in. Paths, keys and tokens are removed from the diagnostics. */
export function bugMarkdown(f: BugFacts, now = Date.now()): string {
  const errs = f.errors.slice(-5).map((e) => `- ${redactReport(e, f.home, f.roots).replace(/\s+/g, " ").slice(0, 400)}`);
  return [
    `# ${t("NovaCode bug report")}`,
    "",
    `_${t("Nothing was sent. Fill in the parts below, then share this file where you report bugs.")}_`,
    "",
    `## ${t("What happened")}`,
    "",
    "",
    `## ${t("What you expected")}`,
    "",
    "",
    `## ${t("Steps to reproduce")}`,
    "",
    "1. ",
    "",
    `## ${t("Diagnostics")}`,
    "",
    `- NovaCode ${f.version}`,
    `- ${f.os}`,
    `- ${t("model")}: ${f.provider}`,
    `- ${t("environment")}: ${f.env}`,
    `- ${t("last run")}: ${f.last}, ${t("{n} messages", { n: f.messages })}`,
    `- ${t("written")}: ${new Date(now).toISOString()}`,
    "",
    `### ${t("Recent errors")}`,
    "",
    ...(errs.length ? errs : [`- ${t("none")}`]),
    "",
  ].join("\n");
}
