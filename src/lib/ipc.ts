// Typed calls into the Rust workspace commands (src-tauri/src/commands.rs).
// Paths are always forward-slash and relative to the project root.
// The workspace store takes this as an interface, so tests use a fake.

import { inTauri } from "./platform";

export interface ProjectInfo {
  root: string;
  name: string;
  repo: boolean;
  branch: string | null;
  watching: boolean;
  /** Set when git could not say whether this is a repository (not installed, untrusted folder). */
  gitError?: string | null;
}

export interface Entry {
  name: string;
  path: string;
  dir: boolean;
}

export interface FileText {
  text: string;
  eol: "\n" | "\r\n";
  bom: boolean;
}

export type ChangeKind = "new" | "M" | "D" | "U";
export type StageState = "all" | "none" | "partial";

export interface FileStatus {
  path: string;
  x: string;
  y: string;
  kind: ChangeKind;
  staged: StageState;
  added: number;
  deleted: number;
  binary: boolean;
}

export interface RepoStatus {
  repo: boolean;
  branch: string | null;
  files: FileStatus[];
}

export interface FindQuery {
  text: string;
  regex: boolean;
  caseSensitive: boolean;
}

export interface FindHit {
  path: string;
  line: number;
  /** UTF-16 offsets of the match inside `preview`. */
  start: number;
  end: number;
  preview: string;
}

export interface FindResults {
  hits: FindHit[];
  files: number;
  truncated: boolean;
  cancelled: boolean;
}

/** What the file watcher reports (src-tauri/src/watch.rs). */
export interface FsChanges {
  root: string;
  paths: string[];
  git: boolean;
  rescan: boolean;
}

export interface WorkspaceApi {
  pickFolder(): Promise<string | null>;
  openProject(path: string): Promise<ProjectInfo>;
  closeProject(): Promise<void>;
  branch(): Promise<string | null>;
  listDir(rel: string): Promise<Entry[]>;
  readFile(rel: string): Promise<FileText>;
  writeFile(rel: string, text: string, eol: string, bom: boolean): Promise<void>;
  createPath(parent: string, name: string, dir: boolean): Promise<string>;
  renamePath(rel: string, newName: string): Promise<string>;
  deletePath(rel: string): Promise<void>;
  status(): Promise<RepoStatus>;
  headText(rel: string): Promise<string | null>;
  stage(paths: string[]): Promise<void>;
  unstage(paths: string[]): Promise<void>;
  find(q: FindQuery): Promise<FindResults>;
  onChanged(cb: (c: FsChanges) => void): Promise<() => void>;
}

async function invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import("@tauri-apps/api/core");
  try {
    return await invoke<T>(cmd, args);
  } catch (e) {
    // Rust commands return plain strings as errors.
    throw new Error(typeof e === "string" ? e : e instanceof Error ? e.message : String(e));
  }
}

export const tauriApi: WorkspaceApi = {
  async pickFolder() {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const r = await open({ directory: true, multiple: false, title: "Open folder" });
    return typeof r === "string" ? r : null;
  },
  openProject: (path) => invoke("open_project", { path }),
  closeProject: () => invoke("close_project"),
  branch: () => invoke("project_branch"),
  listDir: (rel) => invoke("list_dir", { rel }),
  readFile: (rel) => invoke("read_file", { rel }),
  writeFile: (rel, text, eol, bom) => invoke("write_file", { rel, text, eol, bom }),
  createPath: (parent, name, dir) => invoke("create_path", { parent, name, dir }),
  renamePath: (rel, newName) => invoke("rename_path", { rel, newName }),
  deletePath: (rel) => invoke("delete_path", { rel }),
  status: () => invoke("git_status"),
  headText: (rel) => invoke("git_head_text", { rel }),
  stage: (paths) => invoke("git_stage", { paths }),
  unstage: (paths) => invoke("git_unstage", { paths }),
  find: (query) => invoke("find_in_files", { query }),
  async onChanged(cb) {
    const { listen } = await import("@tauri-apps/api/event");
    return listen<FsChanges>("ws-changed", (e) => cb(e.payload));
  },
};

const notInApp = () => Promise.reject(new Error("Projects open in the NovaCode desktop app, not in a browser preview"));

/** Plain-browser preview (vite dev without Tauri): nothing can be opened. */
export const browserApi: WorkspaceApi = {
  pickFolder: notInApp,
  openProject: notInApp,
  closeProject: async () => {},
  branch: async () => null,
  listDir: notInApp,
  readFile: notInApp,
  writeFile: notInApp,
  createPath: notInApp,
  renamePath: notInApp,
  deletePath: notInApp,
  status: async () => ({ repo: false, branch: null, files: [] }),
  headText: async () => null,
  stage: notInApp,
  unstage: notInApp,
  find: notInApp,
  onChanged: async () => () => {},
};

export const workspaceApi = (): WorkspaceApi => (inTauri() ? tauriApi : browserApi);
