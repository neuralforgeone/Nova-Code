// Drafts for review and ship, the pure part: prompts, cleaning a model's
// answer, and the scripted demo model's drafts (also NovaCode's fallback when
// no provider can draft). Shared by the sidecar and the UI.

import { checkSteps, countLines, jsonArray, newRange, parseDiff, promptDiff, type FileDiff, type WalkStep } from "./hunks.ts";

export type DraftKind = "commit" | "pr" | "walkthrough" | "title";

export interface DraftInput {
  /** Unified diff of the session's changes. */
  diff: string;
  /** Commit subjects on the branch, oldest first (pull requests). */
  commits?: string[];
  /** The conversation, as text, for the why and the testing notes. */
  thread?: string;
  branch?: string;
  base?: string;
}

const NO_TOOLS = "You have no tools. Reply with the requested text only, no preamble.";

export function draftPrompt(kind: DraftKind, input: DraftInput): { system: string; user: string } {
  const files = parseDiff(input.diff);
  const diff = promptDiff(files);
  switch (kind) {
    case "commit":
      return {
        system: `You write git commit messages. ${NO_TOOLS}`,
        user:
          "Write a commit message for this diff. First line: an imperative summary of at most 72 characters, no period. " +
          "Then, only if it helps, a blank line and at most four short lines of body.\n\n" +
          diff,
      };
    case "pr":
      return {
        system: `You write pull request descriptions for code review. ${NO_TOOLS}`,
        user:
          "Write a pull request for these changes. First line: the title, at most 72 characters. Then a blank line, then a Markdown body with three sections: " +
          "`## What changed` (short bullets), `## Why` (one or two sentences, from the conversation), `## Testing` (what was run and the result, from the conversation; say so if nothing was run).\n\n" +
          (input.commits?.length ? `Commits:\n${input.commits.map((c) => `- ${c}`).join("\n")}\n\n` : "") +
          (input.thread ? `Conversation:\n${input.thread.slice(-6000)}\n\n` : "") +
          `Diff (${input.branch ?? "branch"} into ${input.base ?? "main"}):\n${diff}`,
      };
    case "title":
      return {
        system: `You name coding sessions. ${NO_TOOLS}`,
        user: "Name this coding session in 3 to 6 words, from what the user asked for. Sentence case, no quotes, no period.\n\n" + (input.thread ?? "").slice(0, 3000),
      };
    case "walkthrough":
      return {
        system: `You guide a reviewer through a change. ${NO_TOOLS}`,
        user:
          "Walk a reviewer through these changes in the order that makes them easiest to understand: what is new first, then what uses it, then the tests. " +
          'Reply with only a JSON array of 2 to 8 steps: [{"file": "src/x.rs", "start": 10, "end": 18, "reason": "one sentence"}]. ' +
          "Use the file paths and line ranges from the ### headers (line numbers of the new file). Each reason is one plain sentence about why that part changed.\n\n" +
          diff,
      };
  }
}

/** Cleans a model's session title: first line, no quotes or Markdown, 60 characters at most. */
export function cleanTitle(text: string): string {
  const line = text.replace(/^```[a-z]*\s*|```\s*$/gim, "").trim().split("\n")[0] ?? "";
  const t = line.replace(/^(?:#+|[-*])\s+/, "").replace(/(\*\*|`)(.+?)\1/g, "$2").replace(/^(title|name)\s*:\s*/i, "").replace(/^["'“”‘’`*]+|["'“”‘’`*]+$/g, "").replace(/\.$/, "").trim();
  return t.length > 60 ? t.slice(0, 59).trimEnd() + "…" : t;
}

/** A commit message from a model's answer: no fences or quotes, subject cut to 72. */
export function cleanCommit(text: string): string {
  const lines = text
    .replace(/^```[a-z]*\s*|```\s*$/gim, "")
    .trim()
    .split("\n");
  let subject = (lines[0] ?? "").replace(/^["'`]|["'`]$/g, "").replace(/^(commit message|subject):\s*/i, "").replace(/\.$/, "").trim();
  if (subject.length > 72) subject = subject.slice(0, 72).replace(/\s+\S*$/, "");
  const body = lines.slice(1).join("\n").trim();
  return body ? `${subject}\n\n${body}` : subject;
}

/** Title and body from a model's pull request answer. */
export function splitPr(text: string): { title: string; body: string } {
  const t = text.replace(/^```[a-z]*\s*|```\s*$/gim, "").trim();
  const [first, ...rest] = t.split("\n");
  const title = (first ?? "").replace(/^#+\s*/, "").replace(/^title:\s*/i, "").trim().slice(0, 120);
  return { title, body: rest.join("\n").trim() };
}

const base = (p: string) => p.split("/").pop() ?? p;

/** Names a hunk adds: functions, types, consts and tests. */
function symbols(lines: string[]): string[] {
  const out: string[] = [];
  for (const l of lines) {
    if (!l.startsWith("+")) continue;
    const m = /\b(?:fn|struct|enum|trait|const|mod|class|function|interface|type)\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(l);
    if (m && !out.includes(m[1])) out.push(m[1]);
  }
  return out;
}

const isTest = (p: string) => /(^|\/)(tests?|__tests__)\/|_test\.|\.test\.|\.spec\./.test(p);

function scriptedSubject(files: FileDiff[]): string {
  // Code only: a README line about rate limits is not the limiter.
  const text = files.filter((f) => !/\.(md|txt|rst)$/i.test(f.path)).flatMap((f) => f.hunks.flatMap((h) => h.lines)).join("\n");
  if (/limiter|rate.?limit/i.test(text) && /LOGIN_WINDOW/.test(text) && !/\+pub struct Limiter/.test(text)) return "Name the sign-in window as a const";
  if (/limiter|rate.?limit/i.test(text)) return "Add per-IP rate limiting to login";
  const added = files.filter((f) => f.isNew).map((f) => base(f.path));
  if (added.length && added.length === files.length) return `Add ${added.slice(0, 3).join(", ")}`;
  return `Update ${files.slice(0, 3).map((f) => base(f.path)).join(", ")}${files.length > 3 ? " and more" : ""}`;
}

function scriptedSteps(files: FileDiff[]): WalkStep[] {
  const lock = /(^|\/)(Cargo\.lock|package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?)$/;
  const order = [...files].filter((f) => !f.binary && f.hunks.length && !lock.test(f.path)).sort((a, b) => Number(isTest(a.path)) - Number(isTest(b.path)) || Number(b.isNew) - Number(a.isNew));
  const steps: WalkStep[] = [];
  for (const f of order) {
    for (const h of f.hunks) {
      const [start, end] = newRange(h);
      const syms = symbols(h.lines);
      const add = h.lines.filter((l) => l.startsWith("+")).length;
      const del = h.lines.filter((l) => l.startsWith("-")).length;
      const name = syms.length ? syms.slice(0, 2).map((s) => `\`${s}\``).join(" and ") : null;
      let reason: string;
      if (isTest(f.path)) reason = name ? `The tests: ${name} check the new behavior end to end.` : `The tests change to cover the new behavior (${add} lines).`;
      else if (f.isNew) reason = name ? `A new file, ${base(f.path)}, adds ${name}; the rest of the change builds on it.` : `A new file, ${base(f.path)}, with ${add} lines.`;
      else if (name) reason = `${base(f.path)} adds ${name} and wires it into the existing code.`;
      else reason = `${base(f.path)} changes ${add} line${add === 1 ? "" : "s"}${del ? ` and removes ${del}` : ""} to use the new code.`;
      steps.push({ file: f.path, start, end, reason });
      if (steps.length >= 8) return steps;
    }
  }
  return steps;
}

function firstUser(thread: string | undefined): string {
  const m = /(?:^|\n)(?:user|you):\s*(.+)/i.exec(thread ?? "");
  return m ? m[1].trim() : "";
}

export function scriptedDraft(kind: DraftKind, input: DraftInput): string {
  // The demo model has nothing better than the first message, which is already the title.
  if (kind === "title") return "";
  const files = parseDiff(input.diff);
  if (kind === "commit") return scriptedSubject(files);
  if (kind === "walkthrough") return JSON.stringify(scriptedSteps(files));
  const { added, removed } = countLines(files);
  const title = input.commits?.[0] ?? scriptedSubject(files);
  const asked = firstUser(input.thread);
  const tested = /(\d+) passed/.exec(input.thread ?? "");
  const body = [
    "## What changed",
    ...files.map((f) => `- \`${f.path}\`${f.isNew ? " (new)" : ""}: ${symbols(f.hunks.flatMap((h) => h.lines)).slice(0, 3).map((s) => `\`${s}\``).join(", ") || "updated"}`),
    `- ${added} lines added, ${removed} removed`,
    "",
    "## Why",
    asked ? `Asked in the session: “${asked.slice(0, 160)}”.` : "See the commits above.",
    "",
    "## Testing",
    tested ? `\`cargo test\` in the session: ${tested[0]}.` : "Nothing was run in the session.",
  ].join("\n");
  return `${title}\n\n${body}`;
}

/** The final text the UI gets for each kind (walkthrough: checked JSON steps). */
export function finishDraft(kind: DraftKind, text: string, input: DraftInput): string {
  if (kind === "commit") return cleanCommit(text);
  if (kind === "title") return cleanTitle(text);
  if (kind === "pr") {
    const p = splitPr(text);
    return `${p.title}\n\n${p.body}`;
  }
  return JSON.stringify(checkSteps(jsonArray(text), parseDiff(input.diff)));
}
