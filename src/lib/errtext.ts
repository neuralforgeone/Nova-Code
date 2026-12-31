// Rust errors (our own sentences, git, keychain, network, updater) arrive as English;
// errText shows them in the UI language, keeping the variable parts (branch, host, code).
// Unknown text goes through t() as is, so a fixed sentence needs only a dictionary entry.

import { t } from "./i18n";

type Rule = [RegExp, (m: RegExpExecArray) => string];

/** The host of a URL in an error ("https://api.github.com/x" → "api.github.com"), or the text itself. */
const hostOf = (u: string) => {
  try {
    return new URL(u).host || u;
  } catch {
    return u;
  }
};

const status = (s: string) => t("The server answered HTTP {status}.", { status: s });

// First match wins: specific sentences before the loose git and network patterns.
const RULES: Rule[] = [
  // NovaCode's own sentences with a variable part.
  [/^This repository has no remote named (.+?)\.?$/, (m) => t("This repository has no remote named {remote}.", { remote: m[1] })],
  [/^no common history with (.+)$/, (m) => t("no common history with {base}", { base: m[1] })],
  [/^(.+) has commits that were not in the merged pull request, so it was kept$/, (m) => t("{branch} has commits that were not in the merged pull request, so it was kept", { branch: m[1] })],
  [/^could not run git: ([\s\S]*)$/, (m) => t("Could not run git. Is it installed? ({err})", { err: m[1] })],
  [/^GitHub refused the request \(403\): ([\s\S]*)$/, (m) => t("GitHub refused the request (403): {msg}", { msg: t(m[1]) })],
  [/^GitHub answered (\d{3})[^:]*: ?([\s\S]*)$/, (m) => (m[2] ? t("GitHub answered {status}: {msg}", { status: m[1], msg: m[2] }) : t("GitHub answered {status}.", { status: m[1] }))],
  [/^Could not reach GitHub: ([\s\S]*)$/, (m) => t("Could not reach GitHub: {err}", { err: errText(m[1]) })],
  [/^The update was refused: ([\s\S]*)$/, (m) => t("The update was refused: {err}", { err: errText(m[1]) })],
  [/^The endpoint answered (\d{3})/, (m) => status(m[1])],

  // Keychain: Rust sends "keychain: " and the keyring's own text.
  [/^keychain: No matching credential found/, () => t("No key is saved in the system keychain.")],
  [/^keychain: No default store has been set/, () => t("The system keychain is not set up on this computer.")],
  [/^keychain: Couldn't access platform storage: ?([\s\S]*)/, (m) => t("Could not reach the system keychain: {err}", { err: m[1] })],
  [/^keychain: Platform failure: ?([\s\S]*)/, (m) => t("The system keychain failed: {err}", { err: m[1] })],
  [/^keychain: ([\s\S]*)/, (m) => t("The system keychain refused: {err}", { err: m[1] })],

  // Updater (tauri-plugin-updater, minisign).
  [/signature verification failed/i, () => t("The signature check failed: this update was not signed with NovaCode's key.")],
  [/Invalid encoding in minisign data|could not be decoded, please check if it is a valid base64/i, () => t("The update's signature is not valid.")],
  [/Could not fetch a valid release JSON from the remote/, () => t("The update endpoint did not send a valid release file.")],
  [/must use a secure protocol like `https`/, () => t("Update endpoints must use https (plain http only to this computer).")],
  [/the platform `([^`]+)` was not found in the response `platforms` object/, (m) => t("The update has no build for this computer ({platform}).", { platform: m[1] })],
  [/The update was signed for version (\S+) but the update endpoint announced version (\S+?)\./, (m) => t("The update was signed for version {signed}, but the endpoint announced {announced}. It was not installed.", { signed: m[1], announced: m[2] })],
  [/invalid updater binary format/i, () => t("The update file is not in a format this computer can install.")],

  // Git: authentication before the general push and remote errors.
  [/Authentication failed or was cancelled/, () => t("The install was cancelled, or signing in to install it failed.")],
  [/Authentication failed for|Invalid username or password|could not read Username|terminal prompts disabled|HTTP Basic: Access denied|Permission to \S+ denied|Permission denied \(publickey/i, () => t("Git could not sign in to the remote. Connect again in Settings › Git & GitHub.")],
  [/this folder is not a git repository, so it cannot have worktrees/i, () => t("This folder is not a git repository, so it cannot have worktrees.")],
  [/not a git repository/i, () => t("This folder is not a git repository.")],
  [/nothing to commit/i, () => t("Nothing to commit: there are no changes.")],
  [/CONFLICT \([^)]*\): Merge conflict in (\S+)/, (m) => t("Merge conflict in {file}. Resolve it, then commit.", { file: m[1] })],
  [/fix conflicts|unmerged (?:files|paths)/i, () => t("There is a merge conflict. Resolve it, then commit.")],
  [/a branch named '([^']+)' already exists/i, (m) => t("A branch named {branch} already exists.", { branch: m[1] })],
  [/'([^']+)' is already (?:checked out|used by worktree) at '([^']+)'/, (m) => t("{branch} is already checked out in another worktree: {path}", { branch: m[1], path: m[2] })],
  [/has no upstream branch/i, () => t("This branch has no upstream yet. Push it once to set one.")],
  [/non-fast-forward|\(fetch first\)|Updates were rejected because/i, () => t("The push was refused: the remote has commits this branch does not. Pull or rebase first.")],
  [/failed to push some refs to '([^']+)'/, (m) => t("Could not push to {remote}.", { remote: m[1] })],
  [/does not appear to be a git repository|Could not read from remote repository/i, () => t("Could not reach the remote repository. Check its address and your access.")],

  [/'([^']+)' contains modified or untracked files, use --force/, (m) => t("The worktree has uncommitted changes, so it was not removed: {path}", { path: m[1] })],
  [/'([^']+)' is not a working tree/, (m) => t("That folder is not a worktree of this repository: {path}", { path: m[1] })],
  [/fatal: '([^']+)' already exists/, (m) => t("That worktree folder already exists: {path}", { path: m[1] })],
  [/being used by another process|os error 32|resource busy|Directory not empty|Deletion of directory|unable to unlink|failed to delete '/i, () => t("The folder is in use by another program (a terminal or an editor). Close it and try again.")],

  // The text is in Windows' language, so check the number.
  [/^could not read [\s\S]*\(os error [23]\)/, () => t("That file or folder does not exist.")],

  // Network (reqwest's text, git's curl text).
  [/Could not resolve host: ([^\s'"]+)/i, (m) => t("Could not find {host}: the name did not resolve. Check your network.", { host: m[1] })],
  [/error resolving DNS|failed to lookup address|Name or service not known|No such host is known|getaddrinfo/i, () => t("The server name did not resolve. Check your network.")],
  [/SSL certificate problem|certificate verify failed|unable to get local issuer certificate|invalid peer certificate|certificate has expired|schannel|TLS handshake/i, () => t("The secure connection failed: the server's certificate was not trusted.")],
  [/timed out/i, () => t("The connection timed out. Check your network and try again.")],
  [/Failed to connect to (\S+) port (\d+)/i, (m) => t("Could not connect to {host}. Check your network.", { host: m[1] })],
  [/error sending request for url \(([^)\s]+)\)/, (m) => t("Could not connect to {host}. Check your network.", { host: hostOf(m[1]) })],
  [/The requested URL returned error: (\d{3})/, (m) => status(m[1])],
  [/HTTP status (?:client|server) error \((\d{3})/, (m) => status(m[1])],
  [/error decoding response body/, () => t("The server sent an answer NovaCode could not read.")],
];

const raw = (e: unknown): string => {
  if (typeof e === "string") return e;
  if (e instanceof Error) return e.message;
  if (e && typeof e === "object" && "message" in e && typeof (e as { message: unknown }).message === "string") return (e as { message: string }).message;
  return String(e);
};

/** An error from a Tauri command (or anywhere) as text in the UI language. */
export function errText(e: unknown): string {
  const s = raw(e).trim();
  if (!s) return s;
  for (const [re, f] of RULES) {
    const m = re.exec(s);
    if (m) return f(m);
  }
  return t(s);
}
