// Rust calls for turn snapshots (/rewind), forks and Markdown files
// (src-tauri/src/snapshot.rs). Outside the desktop app there is no git, so
// sessions get null and rewind the thread only.

import { inTauri } from "./platform";

export interface Restored {
  written: number;
  removed: number;
  /** "none": no commit to undo; "undone": taken off the branch; "pushed" / "moved": they stay. */
  commits: "none" | "undone" | "pushed" | "moved";
}

export interface Forked {
  path: string;
  branch: string;
  head: string;
  /** False when the snapshot for that point is gone and the files are as they are now. */
  exact: boolean;
}

export interface SnapApi {
  take(folder: string, session: string, turn: string): Promise<void>;
  restore(folder: string, session: string, turn: string): Promise<Restored>;
  drop(folder: string, session: string): Promise<void>;
  fork(repo: string, from: string, branch: string, session: string, turn: string | null): Promise<Forked>;
  /** Copies a session's attached images (app data chats/images/<sid>/) to another session. */
  copyImages?(from: string, to: string): Promise<number>;
  dropImages?(sid: string): Promise<void>;
}

async function invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import("@tauri-apps/api/core");
  try {
    return await invoke<T>(cmd, args);
  } catch (e) {
    throw new Error(typeof e === "string" ? e : e instanceof Error ? e.message : String(e));
  }
}

export const tauriSnapApi: SnapApi = {
  take: (folder, session, turn) => invoke("snap_take", { folder, session, turn }),
  restore: (folder, session, turn) => invoke("snap_restore", { folder, session, turn }),
  drop: (folder, session) => invoke("snap_drop", { folder, session }),
  fork: (repo, from, branch, session, turn) => invoke("worktree_fork", { repo, from, branch, session, turn }),
  copyImages: (from, to) => invoke("session_images_copy", { from, to }),
  dropImages: (sid) => invoke("session_images_drop", { sid }),
};

export const snapApi = (): SnapApi | null => (inTauri() ? tauriSnapApi : null);

/** A file name from a title: "Add rate limiting" → "add-rate-limiting.md". */
export function mdName(title: string): string {
  const s = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60).replace(/-+$/, "");
  return `${s || "session"}.md`;
}

/**
 * Asks where to save a Markdown file (the native save dialog) and writes it.
 * Resolves to the path, or null when the user cancelled. Outside the desktop
 * app the browser downloads it.
 */
export async function saveMarkdownFile(name: string, text: string, folder?: string): Promise<string | null> {
  if (!inTauri()) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([text], { type: "text/markdown" }));
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    return name;
  }
  const { save } = await import("@tauri-apps/plugin-dialog");
  const sep = folder && folder.includes("\\") ? "\\" : "/";
  const path = await save({ defaultPath: folder ? `${folder.replace(/[\\/]+$/, "")}${sep}${name}` : name, filters: [{ name: "Markdown", extensions: ["md"] }] });
  if (!path) return null;
  const file = /\.md$/i.test(path) ? path : `${path}.md`;
  await invoke("export_markdown", { path: file, text });
  return file;
}
