// Right-click menu for paths and addresses. Never opens a file directly: it could be a program.

import { createSignal } from "solid-js";
import { t } from "./i18n";

/**
 * A full path: a Windows drive or share, or a Unix path with at least two parts. A Unix path may
 * have spaces inside its later parts ("/Users/ada/Library/Application Support"; macOS also uses
 * no-break ones in screenshot names), but not in the first: "/plugin install a/b" is a command.
 */
const WIN = /^[A-Za-z]:[\\/][^<>"|?*\n]*$/;
const UNC = /^\\\\[^\\\s]+\\[^<>"|?*\n]+$/;
const NIX = /^(?:~|\/[^\s/]+)(?:\/[^\s/]+(?:[   ]+[^\s/]+)*)+\/?$/;
/** A program with flags ("/usr/bin/git push --force"), not a path. */
const FLAG = /\s--?\w/;
export const isAbsPath = (s: string) => WIN.test(s) || UNC.test(s) || (NIX.test(s) && !FLAG.test(s));

/** A project path's line suffix (`src/a.ts:12`) apart from the path. */
export function splitLine(p: string): { path: string; line: number } {
  const m = /^(.*?):(\d+)$/.exec(p);
  return m && !/^[A-Za-z]$/.test(m[1]) ? { path: m[1], line: Number(m[2]) } : { path: p, line: 1 };
}

const slash = (s: string) => s.replace(/\\/g, "/").replace(/\/+$/, "");
const winLike = (s: string) => /^[A-Za-z]:/.test(s) || s.startsWith("\\\\");

/** A project-relative path as a full path, in the root's own style. */
export function absOf(root: string, rel: string): string {
  const sep = winLike(root) ? "\\" : "/";
  const r = root.replace(/[\\/]+$/, "");
  return `${r}${sep}${rel.replace(/^[\\/]+/, "").split(/[\\/]/).join(sep)}`;
}

/** A full path inside `root` as a project-relative path; null outside it. Windows paths compare without case. */
export function relOf(root: string | null, abs: string): string | null {
  if (!root) return null;
  const a = slash(abs);
  const r = slash(root);
  const fold = winLike(root) ? (s: string) => s.toLowerCase() : (s: string) => s;
  return fold(a).startsWith(fold(r) + "/") ? a.slice(r.length + 1) : null;
}

export type PathMenuState = { x: number; y: number } & ({
  abs: string;
  /** Set when the file is in the project: it can open in NovaCode's editor. */
  rel: string | null;
  line: number;
  url?: undefined;
} | { url: string });

const [state, setState] = createSignal<PathMenuState | null>(null);
export const pathMenu = state;
export const openPathMenu = (s: PathMenuState) => setState(s);
export const closePathMenu = () => setState(null);

async function invoke<T>(cmd: string, args: Record<string, unknown>): Promise<T> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(cmd, args);
}

/** `root`: the open project. Paths on other computers open only inside it. */
export const pathApi = {
  reveal: (path: string, root: string | null = null) => invoke<void>("path_reveal", { path, root }),
  openIn: (path: string, app: "vscode" | "notepad", root: string | null = null) => invoke<void>("path_open_in", { path, app, root }),
};

/** The core's refusal in the UI language. */
export function pathError(e: unknown): string {
  const m = String((e as Error)?.message ?? e);
  if (/does not exist$/.test(m)) return t("That file or folder does not exist.");
  if (m === "on another computer") return t("That is on another computer, so NovaCode does not open it.");
  if (m === "VS Code was not found on this computer") return t("VS Code was not found on this computer.");
  if (m === "that is a folder, not a file") return t("That is a folder, not a file.");
  return t("Could not open it: {err}", { err: m });
}
