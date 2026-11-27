// Settings › Git & GitHub. No token or device code is ever here: the token
// lives in the OS keychain, filed under the API base URL it was saved for.

export const MERGE_METHODS = ["squash", "merge", "rebase"] as const;
export type MergeMethod = (typeof MERGE_METHODS)[number];

export interface GitSettings {
  /** The GitHub OAuth app's client ID for the device flow. None ships with NovaCode. */
  clientId: string;
  /** REST API base: https://api.github.com, a GitHub Enterprise /api/v3, or a local mock. */
  api: string;
  /** Prefix for session branches. */
  prefix: string;
  /** The remote sessions push to. */
  remote: string;
  draftPrs: boolean;
  mergeMethod: MergeMethod;
  /** After a merge: delete the remote branch, the worktree and the local branch. */
  cleanupAfterMerge: boolean;
  /** Fetch the base branch before a new session's worktree. */
  fetchBase: boolean;
}

export const DEFAULT_GIT: Readonly<GitSettings> = Object.freeze({
  clientId: "",
  api: "https://api.github.com",
  prefix: "nova/",
  remote: "origin",
  draftPrs: false,
  mergeMethod: "squash",
  cleanupAfterMerge: true,
  fetchBase: true,
});

/** Same rule as the core's `worktree::prefix_ok`. */
export function prefixOk(p: string): boolean {
  return (
    p === "" ||
    (p.length <= 40 && /^[A-Za-z0-9._/-]+$/.test(p) && !p.includes("..") && !p.includes("//") && !/^[/.-]/.test(p) && /[/-]$/.test(p))
  );
}

/** https anywhere, http only to this computer (the same rule the core checks). */
export function apiOk(u: string): boolean {
  try {
    const x = new URL(u.trim());
    const local = ["127.0.0.1", "localhost", "[::1]"].includes(x.hostname);
    return (x.protocol === "https:" || (x.protocol === "http:" && local)) && !x.search && !x.hash && !x.username && !x.password;
  } catch {
    return false;
  }
}

export function sanitizeGit(v: unknown): GitSettings {
  const r = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const s = (k: string, d: string) => (typeof r[k] === "string" ? (r[k] as string).trim() : d);
  const api = s("api", DEFAULT_GIT.api).replace(/\/+$/, "");
  const prefix = s("prefix", DEFAULT_GIT.prefix);
  const remote = s("remote", DEFAULT_GIT.remote);
  return {
    clientId: /^[A-Za-z0-9._-]{0,64}$/.test(s("clientId", "")) ? s("clientId", "") : "",
    api: apiOk(api) ? api : DEFAULT_GIT.api,
    prefix: prefixOk(prefix) ? prefix : DEFAULT_GIT.prefix,
    remote: /^[A-Za-z0-9._-]{1,64}$/.test(remote) && !remote.startsWith("-") ? remote : DEFAULT_GIT.remote,
    draftPrs: r.draftPrs === true,
    mergeMethod: (MERGE_METHODS as readonly unknown[]).includes(r.mergeMethod) ? (r.mergeMethod as MergeMethod) : DEFAULT_GIT.mergeMethod,
    cleanupAfterMerge: r.cleanupAfterMerge !== false,
    fetchBase: r.fetchBase !== false,
  };
}

/** The web host that goes with an API base (the same rule as the core's `web_base`). */
export function webBase(api: string): string {
  try {
    const u = new URL(api);
    if (u.hostname === "api.github.com") return "https://github.com";
    return u.origin;
  } catch {
    return "";
  }
}
