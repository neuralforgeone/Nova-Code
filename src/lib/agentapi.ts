// Calls into the Rust core for the agent: the sidecar channel, the keychain
// (store, check and delete only: a key is never read back into the UI), chat
// files and the project file list for @ mentions.

import type { AgentCommand, AgentEvent, Envelope } from "../../sidecar/protocol.ts";
import { inTauri } from "./platform";

export interface AgentApi {
  attach(cb: (e: Envelope<AgentEvent>) => void): Promise<void>;
  send(cmd: Envelope<AgentCommand>): Promise<void>;
  secretSet(provider: string, key: string): Promise<void>;
  secretDelete(provider: string): Promise<void>;
  secretHas(provider: string): Promise<boolean>;
  chatLoad(root: string): Promise<string | null>;
  chatSave(root: string, data: string): Promise<void>;
  /** Removes parts of chats (lib/chatfile.ts). */
  chatDrop?(roots: string[]): Promise<void>;
  /** Renames the chat file aside (kept, never overwritten) so the chat can start empty. */
  chatSetAside(root: string): Promise<void>;
  listFiles(): Promise<string[]>;
}

async function invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import("@tauri-apps/api/core");
  try {
    return await invoke<T>(cmd, args);
  } catch (e) {
    throw new Error(typeof e === "string" ? e : e instanceof Error ? e.message : String(e));
  }
}

export const tauriAgentApi: AgentApi = {
  async attach(cb) {
    const { Channel } = await import("@tauri-apps/api/core");
    const ch = new Channel<Envelope<AgentEvent>>();
    ch.onmessage = cb;
    await invoke("agent_attach", { channel: ch });
  },
  send: (cmd) => invoke("agent_send", { cmd }),
  secretSet: (provider, key) => invoke("secret_set", { provider, key }),
  secretDelete: (provider) => invoke("secret_delete", { provider }),
  secretHas: (provider) => invoke("secret_has", { provider }),
  chatLoad: (root) => invoke("chat_load", { root }),
  chatSave: (root, data) => invoke("chat_save", { root, data }),
  chatDrop: (roots) => invoke("chat_drop", { roots }),
  chatSetAside: (root) => invoke("chat_set_aside", { root }),
  listFiles: () => invoke("list_files"),
};

const notInApp = () => Promise.reject(new Error("The agent runs in the NovaCode desktop app, not in a browser preview"));

export const browserAgentApi: AgentApi = {
  attach: async () => {},
  send: notInApp,
  secretSet: notInApp,
  secretDelete: async () => {},
  secretHas: async () => false,
  chatLoad: async () => null,
  chatSave: async () => {},
  chatSetAside: async () => {},
  listFiles: async () => [],
};

export const agentApi = (): AgentApi => (inTauri() ? tauriAgentApi : browserAgentApi);

import type { SessionApi } from "./sessions";

/** Rust commands for sessions and environments (src-tauri/src/sessions.rs). */
export const tauriSessionApi: SessionApi = {
  stateLoad: (name) => invoke("state_load", { name }),
  stateSave: (name, data) => invoke("state_save", { name, data }),
  branchName: (text, prefix) => invoke("branch_name", { text, prefix: prefix ?? null }),
  deleteMergedBranch: (repo, branch, mergedHead) => invoke("ship_delete_branch", { repo, branch, mergedHead }),
  branches: (repo) => invoke("git_branches", { repo }),
  worktreeCreate: (repo, branch, base, copyFiles) => invoke("worktree_create", { repo, branch, base, copyFiles: copyFiles ?? null }),
  worktreeDirty: (path) => invoke("worktree_dirty", { path }),
  ignoredWork: (path, project) => invoke("worktree_ignored", { path, project }),
  worktreeRemove: (repo, path, force) => invoke("worktree_remove", { repo, path, force }),
  worktreeReconnect: (repo, sessions) => invoke("worktree_reconnect", { repo, sessions }),
  folderChanges: (path, base) => invoke("folder_changes", { path, base: base ?? null }),
  fetchBase: (repo, remote, base, api) => invoke("ship_fetch_base", { folder: repo, remote, base, api }),
  isRepo: (path) => invoke("is_repo", { path }),
};

/** Mirrors worktree::slug in src-tauri/src/worktree.rs: the words a branch name keeps. */
const FILLER = new Set(["the", "a", "an", "in", "on", "of", "to", "for", "and", "or", "with", "from", "at", "by", "into", "about", "please", "can", "could", "would", "you", "i", "we", "it", "this", "that", "these", "those", "is", "are", "be", "so", "just", "some", "my", "our", "your", "me", "us", "make", "add"]);
export function branchSlug(text: string): string {
  const words = text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  const kept = words.filter((w) => !FILLER.has(w));
  let out = "";
  for (const w of (kept.length ? kept : words).slice(0, 5)) {
    if (out.length + w.length + 1 > 40) break;
    out = out ? `${out}-${w}` : w;
  }
  return out || "session";
}

const mem = new Map<string, string>();
/** Browser preview: state lives in memory; nothing touches git. */
export const browserSessionApi: SessionApi = {
  stateLoad: async (name) => mem.get(name) ?? null,
  stateSave: async (name, data) => void mem.set(name, data),
  branchName: async (text, prefix) => `${prefix ?? "nova/"}${branchSlug(text)}`,
  branches: async () => ({ branches: [], current: null, default: null }),
  worktreeCreate: notInApp,
  worktreeDirty: async () => false,
  worktreeRemove: async () => {},
  folderChanges: async () => ({ added: 0, removed: 0, files: 0 }),
  isRepo: async () => false,
};

export const sessionApi = (): SessionApi => (inTauri() ? tauriSessionApi : browserSessionApi);

/** Other Rust calls the settings pages use. */
export const envApi = {
  detect: (root: string) =>
    invoke<{ name: string; kind: string; setup: string; dev: string; vars: string[]; secrets: string[]; sources: string[]; target: string; copyFiles: string[] }>("env_detect", { root }),
  tools: () => invoke<{ git: boolean; docker: boolean; devcontainer: boolean; ssh: boolean }>("env_tools"),
  secretSet: (env: string, name: string, value: string) => invoke<void>("env_secret_set", { env, name, value }),
  secretDelete: (env: string, name: string) => invoke<void>("env_secret_delete", { env, name }),
  secretHas: (env: string, names: string[]) => invoke<Record<string, boolean>>("env_secret_has", { env, names }),
  memoryList: (project: string | null) => invoke<{ file: string; text: string }[]>("memory_list", { project }),
  memoryWrite: (project: string | null, file: string, text: string) => invoke<void>("memory_write", { project, file, text }),
  memoryDelete: (project: string | null, file: string) => invoke<void>("memory_delete", { project, file }),
  miniOpen: () => invoke<void>("mini_open"),
  miniClose: () => invoke<void>("mini_close"),
};
