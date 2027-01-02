// A tool call of Muse in NovaCode's words: the kind of step, the file or command, and the diff.
// Names as in Muse's own schema (muse schema generate-ts).

import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { unified } from "./diff.ts";
import type { DiffLine, StatusKind, StepDetail, StepKind } from "./protocol.ts";
import { mcpStep } from "./sdkmap.ts";
import { MAX_FILE, leaves, summarizeRun } from "./tools.ts";

export interface MuseItem {
  itemId?: string;
  kind?: string;
  status?: string;
  text?: string;
  tool?: string;
  /** The arguments as the model wrote them: JSON, or nearly. */
  args?: unknown;
  commandText?: string;
  visibleOutput?: string;
  statusLine?: string;
  failureReason?: string;
  exitCode?: number;
  patchSummary?: { added: number; removed: number; files: number };
}

export interface MuseCall {
  kind: StepKind;
  status: StatusKind;
  target: string;
  /** The project file it reads or changes; a full path when it lies outside. */
  file?: string;
  command?: string;
  args: Record<string, unknown>;
}

function parsed(args: unknown): Record<string, unknown> {
  if (args && typeof args === "object") return args as Record<string, unknown>;
  try {
    const v: unknown = JSON.parse(String(args ?? ""));
    return v && typeof v === "object" ? (v as Record<string, unknown>) : { patch: v };
  } catch {
    return typeof args === "string" ? { patch: args } : {};
  }
}

/** The first of these arguments that holds text. */
const first = (a: Record<string, unknown>, ...names: string[]): string | undefined => names.map((n) => a[n]).find((v): v is string => typeof v === "string" && v !== "");

/** A path inside the project relative to it, any other as it is. */
export function inRoot(root: string, p: string): string {
  const rel = path.relative(path.resolve(root), path.resolve(root, p));
  return rel && !leaves(rel) ? rel.split(path.sep).join("/") : p;
}

const PATCHED = /^(?:\*\*\* (?:Update|Add|Delete) File: |\+\+\+ b\/)(.+)$/m;

export function callOf(item: Pick<MuseItem, "tool" | "args" | "commandText" | "statusLine">, root: string): MuseCall {
  const args = parsed(item.args);
  const tool = item.tool ?? "";
  const mcp = mcpStep(tool, args);
  if (mcp) return { ...mcp, args };
  const list = Array.isArray(args.command) ? args.command.join(" ") : undefined;
  const command = item.commandText ?? list ?? first(args, "command", "cmd");
  const given = first(args, "path", "file_path", "filePath", "filename") ?? PATCHED.exec(first(args, "patch", "input", "diff") ?? "")?.[1]?.trim();
  const file = given && inRoot(root, given);
  const other = item.statusLine || tool || "a step";
  const t = tool.toLowerCase();
  if (command || /bash|shell|exec|terminal/.test(t)) return { kind: "run", status: "run", target: command ?? other, command: command ?? "", args };
  if (/search|grep|glob|find|list/.test(t)) return { kind: "grep", status: "search", target: first(args, "pattern", "query", "glob") ?? file ?? other, args };
  if (/patch|edit|replace/.test(t)) return { kind: "edit", status: "edit", target: file ?? other, file, args };
  if (/write|create/.test(t)) return { kind: "write", status: "write", target: file ?? other, file, args };
  if (/read|view|open|cat/.test(t)) return { kind: "read", status: "read", target: file ?? other, file, args };
  return { kind: "run", status: "run", target: other, args };
}

/** How many lines of the file come before this text, 0 when it cannot be told. */
function linesBefore(root: string, file: string, text: string): number {
  try {
    const abs = path.resolve(root, file);
    if (!text || statSync(abs).size > MAX_FILE) return 0;
    const all = readFileSync(abs, "utf8").replace(/\r\n/g, "\n");
    const at = all.indexOf(text);
    return at < 0 ? 0 : all.slice(0, at).split("\n").length - 1;
  } catch {
    return 0;
  }
}

/** What an edit changes, from its arguments. Null when they do not say. */
export function diffOf(call: MuseCall, root: string, after = false): Extract<StepDetail, { kind: "diff" }> | null {
  if (!call.file || (call.kind !== "edit" && call.kind !== "write")) return null;
  const was = call.kind === "write" ? "" : first(call.args, "old_string", "old_str", "old_text", "oldText");
  const now = call.kind === "write" ? first(call.args, "content", "contents", "text") : (first(call.args, "new_string", "new_str", "new_text", "newText") ?? (was === undefined ? undefined : ""));
  if (was === undefined || now === undefined) return null;
  const d = unified(was, now);
  const skip = call.kind === "write" ? 0 : linesBefore(root, call.file, (after ? now : was).replace(/\r\n/g, "\n"));
  const moved = (n: number | null) => (n === null ? null : n + skip);
  const lines = d.lines.map(([s, o, n, text]): DiffLine => (s === "@" ? [s, o, n, text.replace(/([-+])(\d+)/g, (_, sign: string, k: string) => `${sign}${Number(k) + skip}`)] : [s, moved(o), moved(n), text]));
  return { kind: "diff", path: call.file, lines, added: d.added, removed: d.removed, created: false };
}

/** The end of a step: did it work, a few words, and what the card shows. */
export function endOf(call: MuseCall, item: MuseItem, root: string): { ok: boolean; meta: string; detail: StepDetail } {
  const bad = item.failureReason ?? (item.status && /^(failed|rejected|cancelled|timedOut)$/.test(item.status) ? item.status : "");
  const ok = !bad && !item.exitCode;
  const output = item.visibleOutput ?? "";
  if (call.kind === "run" && call.command !== undefined) return { ok, meta: bad ? "failed" : summarizeRun(output), detail: { kind: "run", command: call.command, output: output || bad, code: item.exitCode ?? (ok ? 0 : 1) } };
  const diff = ok ? diffOf(call, root, true) : null;
  if (!diff) return { ok, meta: ok ? "done" : "failed", detail: { kind: "text", text: output || bad } };
  const sum = item.patchSummary ?? diff;
  return { ok, meta: [sum.added ? `+${sum.added}` : "", sum.removed ? `−${sum.removed}` : ""].filter(Boolean).join(" ") || "no change", detail: { ...diff, added: sum.added, removed: sum.removed } };
}
