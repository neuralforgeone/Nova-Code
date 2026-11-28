// The core's review and ship commands (src-tauri/src/ship.rs, github.rs).
// The UI never sends or receives a GitHub token: it names the API base, and
// the core uses the token it stored for that base.

import type { AgentCommand, AgentEvent, Envelope, ProviderRef } from "../../sidecar/protocol.ts";
import type { DraftInput, DraftKind } from "../../sidecar/draftfmt.ts";
import { t } from "./i18n";
import { inTauri } from "./platform";

export interface Identity {
  name: string | null;
  email: string | null;
}
export interface Committed {
  sha: string;
  summary: string;
  files: number;
}
export interface BranchInfo {
  branch: string | null;
  head: string | null;
  upstream: string | null;
  ahead: number;
  sinceBase: number;
  mergeBase: string | null;
}
export interface RemoteRepo {
  remote: string;
  url: string;
  origin: string;
  owner: string | null;
  name: string | null;
}
export interface Pr {
  number: number;
  url: string;
  title: string;
  state: string;
  merged: boolean;
  draft: boolean;
  headRef: string;
  headSha: string;
  baseRef: string;
  mergeableState: string | null;
}
export interface Check {
  id: number;
  name: string;
  status: "queued" | "in_progress" | "completed" | string;
  conclusion: string | null;
  startedAt: string | null;
  completedAt: string | null;
  summary: string;
  url: string;
}
export interface ReviewComment {
  id: number;
  path: string;
  line: number | null;
  body: string;
  author: string;
  url: string;
}
export interface DeviceStart {
  userCode: string;
  verificationUri: string;
  interval: number;
  expiresIn: number;
}
export interface DevicePoll {
  status: "pending" | "slow_down" | "done" | "expired" | "denied" | "error";
  login: string | null;
  interval: number | null;
  message: string | null;
}

export interface ShipApi {
  fileDiff(folder: string, rel: string, cached: boolean): Promise<string>;
  apply(folder: string, patch: string, cached: boolean, reverse: boolean): Promise<void>;
  discard(folder: string, paths: string[]): Promise<void>;
  identity(folder: string): Promise<Identity>;
  setIdentity(folder: string, name: string, email: string): Promise<void>;
  commit(folder: string, message: string): Promise<Committed>;
  branchInfo(folder: string, base: string): Promise<BranchInfo>;
  rangeDiff(folder: string, base: string, worktree: boolean): Promise<string>;
  log(folder: string, base: string): Promise<string[]>;
  remote(folder: string, remote: string): Promise<RemoteRepo>;
  push(folder: string, remote: string, branch: string, api: string | null): Promise<string>;
  deleteBranch(repo: string, branch: string, mergedHead: string): Promise<void>;
  ghTokenSet(api: string, token: string): Promise<{ login: string }>;
  ghTokenDelete(api: string): Promise<void>;
  ghStatus(api: string): Promise<{ login: string } | null>;
  ghDeviceStart(api: string, clientId: string): Promise<DeviceStart>;
  ghDevicePoll(): Promise<DevicePoll>;
  ghDeviceCancel(): Promise<void>;
  prCreate(api: string, owner: string, repo: string, p: { title: string; body: string; head: string; base: string; draft: boolean }): Promise<Pr>;
  prGet(api: string, owner: string, repo: string, number: number): Promise<Pr>;
  prFind(api: string, owner: string, repo: string, branch: string): Promise<Pr | null>;
  checks(api: string, owner: string, repo: string, sha: string): Promise<Check[]>;
  checkLog(api: string, owner: string, repo: string, id: number): Promise<string>;
  comments(api: string, owner: string, repo: string, number: number): Promise<ReviewComment[]>;
  merge(api: string, owner: string, repo: string, number: number, method: string, sha: string): Promise<{ merged: boolean; sha: string | null; message: string }>;
  deleteRemoteBranch(api: string, owner: string, repo: string, branch: string): Promise<void>;
}

async function invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(cmd, args);
}

export const tauriShipApi: ShipApi = {
  fileDiff: (folder, rel, cached) => invoke("ship_file_diff", { folder, rel, cached }),
  apply: (folder, patch, cached, reverse) => invoke("ship_apply", { folder, patch, cached, reverse }),
  discard: (folder, paths) => invoke("ship_discard", { folder, paths }),
  identity: (folder) => invoke("ship_identity", { folder }),
  setIdentity: (folder, name, email) => invoke("ship_set_identity", { folder, name, email }),
  commit: (folder, message) => invoke("ship_commit", { folder, message }),
  branchInfo: (folder, base) => invoke("ship_branch_info", { folder, base }),
  rangeDiff: (folder, base, worktree) => invoke("ship_range_diff", { folder, base, worktree }),
  log: (folder, base) => invoke("ship_log", { folder, base }),
  remote: (folder, remote) => invoke("ship_remote", { folder, remote }),
  push: (folder, remote, branch, api) => invoke("ship_push", { folder, remote, branch, api }),
  deleteBranch: (repo, branch, mergedHead) => invoke("ship_delete_branch", { repo, branch, mergedHead }),
  ghTokenSet: (api, token) => invoke("gh_token_set", { api, token }),
  ghTokenDelete: (api) => invoke("gh_token_delete", { api }),
  ghStatus: (api) => invoke("gh_status", { api }),
  ghDeviceStart: (api, clientId) => invoke("gh_device_start", { api, clientId }),
  ghDevicePoll: () => invoke("gh_device_poll"),
  ghDeviceCancel: () => invoke("gh_device_cancel"),
  prCreate: (api, owner, repo, p) => invoke("gh_pr_create", { api, owner, repo, ...p }),
  prGet: (api, owner, repo, number) => invoke("gh_pr_get", { api, owner, repo, number }),
  prFind: (api, owner, repo, branch) => invoke("gh_pr_find", { api, owner, repo, branch }),
  checks: (api, owner, repo, sha) => invoke("gh_checks", { api, owner, repo, sha }),
  checkLog: (api, owner, repo, id) => invoke("gh_check_log", { api, owner, repo, id }),
  comments: (api, owner, repo, number) => invoke("gh_comments", { api, owner, repo, number }),
  merge: (api, owner, repo, number, method, sha) => invoke("gh_merge", { api, owner, repo, number, method, sha }),
  deleteRemoteBranch: (api, owner, repo, branch) => invoke("gh_delete_branch", { api, owner, repo, branch }),
};

const desktopOnly = async (): Promise<never> => {
  throw new Error(t("Review and ship needs the desktop app."));
};

/** The browser preview has no git or keychain. */
export const browserShipApi: ShipApi = new Proxy({} as ShipApi, { get: () => desktopOnly });

export const shipApi = (): ShipApi => (inTauri() ? tauriShipApi : browserShipApi);

/**
 * Drafts from the session's model through the sidecar, on their own channel
 * (sid "draft"), so they never enter a thread.
 */
export function createDrafts(send: (cmd: Envelope<AgentCommand>) => Promise<void>) {
  const pending = new Map<string, { ok: (t: string) => void; fail: (e: Error) => void }>();
  let seq = 0;
  return {
    /** Routes a `draft` event; true when it was one. */
    onEvent(e: Envelope<AgentEvent>): boolean {
      if (e.t !== "draft") return false;
      const p = pending.get(e.id);
      if (p) {
        pending.delete(e.id);
        if (e.error !== undefined || e.text === undefined) p.fail(new Error(e.error ?? "no draft"));
        else p.ok(e.text);
      }
      return true;
    },
    request(provider: ProviderRef, model: string, kind: DraftKind, input: DraftInput, timeoutMs = 120_000): Promise<string> {
      const id = `d${++seq}-${Date.now().toString(36)}`;
      return new Promise<string>((ok, fail) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          fail(new Error(t("The draft took too long.")));
        }, timeoutMs);
        pending.set(id, {
          ok: (text) => {
            clearTimeout(timer);
            ok(text);
          },
          fail: (e) => {
            clearTimeout(timer);
            fail(e);
          },
        });
        send({ sid: "draft", c: "draft", id, provider, model, kind, input }).catch((e) => {
          clearTimeout(timer);
          pending.delete(id);
          fail(e instanceof Error ? e : new Error(String(e)));
        });
      });
    },
  };
}
