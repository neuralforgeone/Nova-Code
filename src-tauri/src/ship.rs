//! Review and ship, git side: diffs for hunk staging, applying a hunk to the
//! index or the work tree, discard, the repo's identity, commit, ahead counts
//! and push. Every command takes the session's folder explicitly, so a
//! session that is not on screen can still push and clean up.
//!
//! Push credentials: never in .git/config, a remote URL, argv, a log or an
//! error. A token goes to git through `GIT_CONFIG_*` environment variables as
//! an `http.<web base>.extraHeader`, scoped to the GitHub host it belongs to,
//! for that one command. Credential helpers and prompts are switched off, so
//! git never asks another tool for a stored login.

use serde::Serialize;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use crate::redact::{b64, redact};
use crate::util::{git, resolve, run};

/// A folder the UI names as a session's working folder: an absolute
/// directory that is the top of a git work tree.
pub fn session_folder(p: &str) -> Result<PathBuf, String> {
    let pb = PathBuf::from(p);
    if !pb.is_absolute() || !pb.is_dir() {
        return Err(format!("{p} is not a folder"));
    }
    let mut c = git(&pb);
    c.args(["rev-parse", "--show-toplevel"]);
    let top = run(c).map_err(|_| format!("{p} is not a git repository"))?;
    let top = PathBuf::from(String::from_utf8_lossy(&top).trim());
    let same = std::fs::canonicalize(&top).ok() == std::fs::canonicalize(&pb).ok();
    if !same {
        return Err(format!("{p} is not the top of a git work tree"));
    }
    Ok(pb)
}

/// Runs git with `input` on stdin.
fn run_in(mut c: Command, input: &[u8]) -> Result<Vec<u8>, String> {
    c.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child = c.spawn().map_err(|e| format!("could not run git: {e}"))?;
    child.stdin.take().ok_or("no stdin")?.write_all(input).map_err(|e| e.to_string())?;
    let out = child.wait_with_output().map_err(|e| e.to_string())?;
    if out.status.success() {
        Ok(out.stdout)
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
    }
}

fn has_head(root: &Path) -> bool {
    let mut c = git(root);
    c.args(["rev-parse", "--verify", "-q", "HEAD"]);
    run(c).is_ok()
}

/// The unified diff of one file: the work tree against the index, or the
/// index against HEAD (`cached`). Three lines of context, no renames.
pub fn file_diff(root: &Path, rel: &str, cached: bool) -> Result<String, String> {
    resolve(root, rel)?;
    let mut c = git(root);
    c.args(["diff", "--no-color", "--no-ext-diff", "--no-renames", "-U3"]);
    if cached {
        c.arg("--cached");
    }
    c.arg("--").arg(rel);
    Ok(String::from_utf8_lossy(&run(c)?).into_owned())
}

/// Applies a patch (one or more hunks with their file header) to the index
/// (`cached`) or the work tree; `reverse` takes it back out.
pub fn apply(root: &Path, patch: &str, cached: bool, reverse: bool) -> Result<(), String> {
    if !patch.starts_with("diff --git ") {
        return Err("not a git patch".into());
    }
    for line in patch.lines().filter(|l| l.starts_with("--- ") || l.starts_with("+++ ")) {
        let p = line[4..].trim();
        if p != "/dev/null" {
            let rel = p.strip_prefix("a/").or_else(|| p.strip_prefix("b/")).ok_or("unexpected patch path")?;
            resolve(root, rel)?;
        }
    }
    let mut c = git(root);
    c.args(["apply", "--whitespace=nowarn"]);
    if cached {
        c.arg("--cached");
    }
    if reverse {
        c.arg("--reverse");
    }
    c.arg("-");
    run_in(c, patch.as_bytes()).map(|_| ())
}

/// Throws away changes to whole files: tracked files go back to HEAD (index
/// and work tree), new files are deleted.
pub fn discard(root: &Path, paths: &[String]) -> Result<(), String> {
    for p in paths {
        resolve(root, p)?;
    }
    let head = has_head(root);
    for p in paths {
        let tracked = head && {
            let mut c = git(root);
            c.args(["cat-file", "-e", &format!("HEAD:{p}")]);
            run(c).is_ok()
        };
        if tracked {
            let mut c = git(root);
            c.args(["restore", "--source=HEAD", "--staged", "--worktree", "--"]).arg(p);
            run(c)?;
        } else {
            // Not in HEAD: drop it from the index if staged, then delete the file.
            let mut c = git(root);
            c.args(["rm", "--cached", "-q", "--ignore-unmatch", "--"]).arg(p);
            run(c)?;
            let abs = resolve(root, p)?;
            if abs.is_file() {
                std::fs::remove_file(&abs).map_err(|e| e.to_string())?;
            }
        }
    }
    Ok(())
}

#[derive(Debug, Serialize, Default, PartialEq, Eq)]
pub struct Identity {
    pub name: Option<String>,
    pub email: Option<String>,
}

fn config_get(root: &Path, key: &str) -> Option<String> {
    let mut c = git(root);
    c.args(["config", "--get", key]);
    run(c).ok().map(|o| String::from_utf8_lossy(&o).trim().to_string()).filter(|s| !s.is_empty())
}

/// The identity git would commit with in this folder.
pub fn identity(root: &Path) -> Identity {
    Identity { name: config_get(root, "user.name"), email: config_get(root, "user.email") }
}

/// Saves a name and email in the repository's own config, never the global one.
pub fn set_identity(root: &Path, name: &str, email: &str) -> Result<(), String> {
    let (name, email) = (name.trim(), email.trim());
    if name.is_empty() || name.len() > 200 || name.contains(['\n', '<', '>']) {
        return Err("Enter a name.".into());
    }
    if !email.contains('@') || email.len() > 200 || email.contains([' ', '\n', '<', '>']) {
        return Err("Enter an email address.".into());
    }
    for (k, v) in [("user.name", name), ("user.email", email)] {
        let mut c = git(root);
        c.args(["config", "--local", k, v]);
        run(c)?;
    }
    Ok(())
}

#[derive(Debug, Serialize)]
pub struct Committed {
    pub sha: String,
    pub summary: String,
    pub files: usize,
}

/// Commits what is staged. Hooks run as usual.
pub fn commit(root: &Path, message: &str) -> Result<Committed, String> {
    let message = message.trim();
    if message.is_empty() {
        return Err("Write a commit message, or generate one.".into());
    }
    let mut c = git(root);
    c.args(["diff", "--cached", "--name-only", "-z"]);
    let files = run(c)?.split(|b| *b == 0).filter(|s| !s.is_empty()).count();
    if files == 0 {
        return Err("Stage at least one file.".into());
    }
    let id = identity(root);
    if id.name.is_none() || id.email.is_none() {
        return Err("identity".into());
    }
    let mut c = git(root);
    c.args(["commit", "-q", "-F", "-"]);
    run_in(c, format!("{message}\n").as_bytes())?;
    let mut c = git(root);
    c.args(["rev-parse", "HEAD"]);
    let sha = String::from_utf8_lossy(&run(c)?).trim().to_string();
    Ok(Committed { sha, summary: message.lines().next().unwrap_or_default().to_string(), files })
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BranchInfo {
    pub branch: Option<String>,
    pub head: Option<String>,
    pub upstream: Option<String>,
    /// Commits not on the upstream yet (or not on the base when there is no upstream).
    pub ahead: u32,
    /// Commits on this branch since it left the base.
    pub since_base: u32,
    pub merge_base: Option<String>,
}

fn rev_count(root: &Path, range: &str) -> u32 {
    let mut c = git(root);
    c.args(["rev-list", "--count", range]);
    run(c).ok().and_then(|o| String::from_utf8_lossy(&o).trim().parse().ok()).unwrap_or(0)
}

pub fn branch_info(root: &Path, base: &str) -> BranchInfo {
    let branch = crate::git::branch(root).filter(|b| !b.starts_with("detached"));
    let head = config_rev(root, "HEAD");
    let upstream = {
        let mut c = git(root);
        c.args(["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]);
        run(c).ok().map(|o| String::from_utf8_lossy(&o).trim().to_string()).filter(|s| !s.is_empty())
    };
    let merge_base = merge_base(root, base);
    let since_base = merge_base.as_deref().map(|m| rev_count(root, &format!("{m}..HEAD"))).unwrap_or(0);
    let ahead = match &upstream {
        Some(u) => rev_count(root, &format!("{u}..HEAD")),
        None => since_base,
    };
    BranchInfo { branch, head, upstream, ahead, since_base, merge_base }
}

fn config_rev(root: &Path, rev: &str) -> Option<String> {
    let mut c = git(root);
    c.args(["rev-parse", "--verify", "-q", rev]);
    run(c).ok().map(|o| String::from_utf8_lossy(&o).trim().to_string())
}

pub fn merge_base(root: &Path, base: &str) -> Option<String> {
    if base.starts_with('-') {
        return None;
    }
    let mut c = git(root);
    c.args(["merge-base", base, "HEAD"]);
    run(c).ok().map(|o| String::from_utf8_lossy(&o).trim().to_string())
}

/// Everything this session changed since it left `base`: committed work, and
/// with `worktree` also what is not committed yet (tracked files).
pub fn range_diff(root: &Path, base: &str, worktree: bool) -> Result<String, String> {
    let mb = merge_base(root, base).ok_or_else(|| format!("no common history with {base}"))?;
    let mut c = git(root);
    c.args(["diff", "--no-color", "--no-ext-diff", "--no-renames", "-U3"]);
    if worktree {
        c.arg(&mb);
    } else {
        c.arg(format!("{mb}..HEAD"));
    }
    let mut out = String::from_utf8_lossy(&run(c)?).into_owned();
    if worktree {
        out.push_str(&untracked_diff(root));
    }
    Ok(out)
}

/// New files git does not track yet, as new-file diffs (an agent's new
/// module is part of its change). Big and binary files are left out.
pub fn untracked_diff(root: &Path) -> String {
    let mut c = git(root);
    c.args(["ls-files", "--others", "--exclude-standard", "-z"]);
    let Ok(list) = run(c) else { return String::new() };
    let mut out = String::new();
    for rel in String::from_utf8_lossy(&list).split('\0').filter(|s| !s.is_empty()).take(200) {
        let p = root.join(rel);
        let Ok(meta) = std::fs::metadata(&p) else { continue };
        if !meta.is_file() || meta.len() > 512 * 1024 {
            continue;
        }
        let mut d = git(root);
        // --no-index exits 1 when the files differ, which they always do here.
        d.args(["diff", "--no-color", "--no-ext-diff", "--no-index", "-U3", "--", "/dev/null", rel]);
        if let Ok(o) = d.output() {
            let text = String::from_utf8_lossy(&o.stdout);
            if !text.contains("Binary files") {
                out.push_str(&text);
            }
        }
    }
    out
}

/// Subjects of this branch's commits since `base`, oldest first.
pub fn log_since(root: &Path, base: &str) -> Vec<String> {
    let Some(mb) = merge_base(root, base) else { return vec![] };
    let mut c = git(root);
    c.args(["log", "--reverse", "--format=%s", &format!("{mb}..HEAD")]);
    run(c).map(|o| String::from_utf8_lossy(&o).lines().map(str::to_string).collect()).unwrap_or_default()
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RemoteRepo {
    pub remote: String,
    /// The URL with any credentials removed.
    pub url: String,
    /// scheme://host[:port] for http(s) remotes, `ssh` otherwise.
    pub origin: String,
    pub owner: Option<String>,
    pub name: Option<String>,
}

/// Owner and name from a remote URL: https://host/owner/name(.git),
/// git@host:owner/name(.git), ssh://git@host/owner/name.
pub fn parse_remote(remote: &str, url: &str) -> RemoteRepo {
    let clean = redact(url, &[]);
    let (origin, path) = if let Some(i) = url.find("://") {
        let rest = &url[i + 3..];
        let rest = rest.rsplit_once('@').map(|(_, r)| r).unwrap_or(rest);
        let (host, path) = rest.split_once('/').unwrap_or((rest, ""));
        let scheme = &url[..i];
        let origin = if scheme.starts_with("http") { format!("{scheme}://{host}") } else { "ssh".to_string() };
        (origin, path.to_string())
    } else if let Some((_, p)) = url.split_once(':').filter(|(h, _)| h.contains('@') || (h.len() > 1 && !h.contains(['/', '\\']))) {
        // scp-like host:path (a one-letter "host" is a Windows drive).
        ("ssh".to_string(), p.to_string())
    } else {
        ("file".to_string(), String::new())
    };
    let parts: Vec<&str> = path.trim_end_matches('/').trim_end_matches(".git").split('/').filter(|s| !s.is_empty()).collect();
    let (owner, name) = if parts.len() >= 2 { (Some(parts[parts.len() - 2].to_string()), Some(parts[parts.len() - 1].to_string())) } else { (None, None) };
    RemoteRepo { remote: remote.to_string(), url: clean, origin, owner, name }
}

pub fn remote_repo(root: &Path, remote: &str) -> Result<RemoteRepo, String> {
    if remote.is_empty() || remote.starts_with('-') {
        return Err("no remote".into());
    }
    let mut c = git(root);
    c.args(["remote", "get-url", remote]);
    let url = run(c).map_err(|_| format!("This repository has no remote named {remote}."))?;
    Ok(parse_remote(remote, String::from_utf8_lossy(&url).trim()))
}

/// The environment a credential-free git network command runs with.
fn network_env(c: &mut Command) {
    for k in ["GIT_ASKPASS", "SSH_ASKPASS", "GIT_TRACE", "GIT_TRACE_CURL", "GIT_TRACE_PACKET", "GIT_CURL_VERBOSE", "GIT_CONFIG_PARAMETERS", "GIT_CONFIG_COUNT"] {
        c.env_remove(k);
    }
    c.env("GIT_TERMINAL_PROMPT", "0").env("GCM_INTERACTIVE", "never").env("GIT_SSH_COMMAND", "ssh -o BatchMode=yes");
}

/// The `GIT_CONFIG_*` variables that give git a token for one host only.
pub fn auth_env(web_origin: &str, token: &str) -> Vec<(String, String)> {
    let basic = b64(format!("x-access-token:{token}").as_bytes());
    vec![
        ("GIT_CONFIG_COUNT".into(), "1".into()),
        ("GIT_CONFIG_KEY_0".into(), format!("http.{}/.extraHeader", web_origin.trim_end_matches('/'))),
        ("GIT_CONFIG_VALUE_0".into(), format!("Authorization: Basic {basic}")),
    ]
}

/// Pushes HEAD to `remote` as `branch` and sets it as the upstream. The token,
/// if any, is only attached when the remote's host is the GitHub web host.
/// Returns git's output with every token removed.
pub fn push(root: &Path, remote: &str, branch: &str, auth: Option<(&str, &str)>) -> Result<String, String> {
    if branch.is_empty() || branch.starts_with('-') || branch.contains(['\n', ' ', ':', '\\']) {
        return Err("not a branch name".into());
    }
    let r = remote_repo(root, remote)?;
    let mut c = git(root);
    // Empty credential.helper resets the list: no stored login from another tool is asked.
    c.args(["-c", "credential.helper=", "-c", "core.askPass=", "push", "--porcelain", "-u", remote, &format!("HEAD:refs/heads/{branch}")]);
    network_env(&mut c);
    let mut secrets: Vec<&str> = vec![];
    if let Some((web, token)) = auth {
        if r.origin.eq_ignore_ascii_case(web.trim_end_matches('/')) {
            for (k, v) in auth_env(web, token) {
                c.env(k, v);
            }
            secrets.push(token);
        }
    }
    let out = c.output().map_err(|e| format!("could not run git: {e}"))?;
    let text = format!("{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
    let clean = redact(text.trim(), &secrets);
    if out.status.success() {
        Ok(clean)
    } else {
        Err(clean)
    }
}

/// Fetches `base` from `remote` into `refs/remotes/<remote>/<base>`, with the
/// same credential rules as push. Returns the remote-tracking ref to cut from.
pub fn fetch_base(root: &Path, remote: &str, base: &str, auth: Option<(&str, &str)>) -> Result<String, String> {
    if base.is_empty() || base.starts_with('-') || base.contains(['\n', ' ', ':', '\\']) {
        return Err("not a branch name".into());
    }
    let r = remote_repo(root, remote)?;
    let mut c = git(root);
    c.args(["-c", "credential.helper=", "-c", "core.askPass=", "-c", "http.lowSpeedLimit=1000", "-c", "http.lowSpeedTime=15", "fetch", "--no-tags", "--quiet", remote, &format!("+refs/heads/{base}:refs/remotes/{remote}/{base}")]);
    network_env(&mut c);
    let mut secrets: Vec<&str> = vec![];
    if let Some((web, token)) = auth {
        if r.origin.eq_ignore_ascii_case(web.trim_end_matches('/')) {
            for (k, v) in auth_env(web, token) {
                c.env(k, v);
            }
            secrets.push(token);
        }
    }
    let out = c.output().map_err(|e| format!("could not run git: {e}"))?;
    if out.status.success() {
        Ok(format!("{remote}/{base}"))
    } else {
        Err(redact(String::from_utf8_lossy(&out.stderr).trim(), &secrets))
    }
}

/// Deletes a local branch after its pull request was merged. A squash or
/// rebase merge leaves it "unmerged" for git, so `-D` is used, but only
/// when the branch still points at the commit the pull request merged:
/// nothing that was not pushed and merged can be lost.
pub fn delete_merged_branch(repo: &Path, branch: &str, merged_head: &str) -> Result<(), String> {
    let at = config_rev(repo, &format!("refs/heads/{branch}")).ok_or("the branch is already gone")?;
    if at != merged_head {
        return Err(format!("{branch} has commits that were not in the merged pull request, so it was kept"));
    }
    let mut c = git(repo);
    c.args(["branch", "-D", "--", branch]);
    run(c).map(|_| ())
}

// ── commands ─────────────────────────────────────────────────

use crate::util::blocking;

#[tauri::command]
pub async fn ship_file_diff(folder: String, rel: String, cached: bool) -> Result<String, String> {
    let f = session_folder(&folder)?;
    blocking(move || file_diff(&f, &rel, cached)).await
}

#[tauri::command]
pub async fn ship_apply(folder: String, patch: String, cached: bool, reverse: bool) -> Result<(), String> {
    let f = session_folder(&folder)?;
    blocking(move || apply(&f, &patch, cached, reverse)).await
}

#[tauri::command]
pub async fn ship_discard(folder: String, paths: Vec<String>) -> Result<(), String> {
    let f = session_folder(&folder)?;
    blocking(move || discard(&f, &paths)).await
}

#[tauri::command]
pub async fn ship_identity(folder: String) -> Result<Identity, String> {
    let f = session_folder(&folder)?;
    blocking(move || Ok(identity(&f))).await
}

#[tauri::command]
pub async fn ship_set_identity(folder: String, name: String, email: String) -> Result<(), String> {
    let f = session_folder(&folder)?;
    blocking(move || set_identity(&f, &name, &email)).await
}

#[tauri::command]
pub async fn ship_commit(folder: String, message: String) -> Result<Committed, String> {
    let f = session_folder(&folder)?;
    blocking(move || commit(&f, &message).map_err(|e| redact(&e, &[]))).await
}

#[tauri::command]
pub async fn ship_branch_info(folder: String, base: String) -> Result<BranchInfo, String> {
    let f = session_folder(&folder)?;
    blocking(move || Ok(branch_info(&f, &base))).await
}

#[tauri::command]
pub async fn ship_range_diff(folder: String, base: String, worktree: bool) -> Result<String, String> {
    let f = session_folder(&folder)?;
    blocking(move || range_diff(&f, &base, worktree)).await
}

#[tauri::command]
pub async fn ship_log(folder: String, base: String) -> Result<Vec<String>, String> {
    let f = session_folder(&folder)?;
    blocking(move || Ok(log_since(&f, &base))).await
}

#[tauri::command]
pub async fn ship_remote(folder: String, remote: String) -> Result<RemoteRepo, String> {
    let f = session_folder(&folder)?;
    blocking(move || remote_repo(&f, &remote)).await
}

/// Pushes the session branch. With `api`, the GitHub token saved for that API
/// base is attached for this one command (only to that GitHub's host).
#[tauri::command]
pub async fn ship_push(folder: String, remote: String, branch: String, api: Option<String>) -> Result<String, String> {
    let f = session_folder(&folder)?;
    let auth = match api {
        Some(a) => crate::github::push_auth(&a)?,
        None => None,
    };
    blocking(move || push(&f, &remote, &branch, auth.as_ref().map(|(w, t)| (w.as_str(), t.as_str())))).await
}

/// Fetches the base before a new session's worktree. With `api`, the GitHub
/// token saved for it is attached for this one command.
#[tauri::command]
pub async fn ship_fetch_base(folder: String, remote: String, base: String, api: Option<String>) -> Result<String, String> {
    let f = session_folder(&folder)?;
    let auth = match api {
        Some(a) => crate::github::push_auth(&a)?,
        None => None,
    };
    blocking(move || fetch_base(&f, &remote, &base, auth.as_ref().map(|(w, t)| (w.as_str(), t.as_str())))).await
}

#[tauri::command]
pub async fn ship_delete_branch(repo: String, branch: String, merged_head: String) -> Result<(), String> {
    let r = session_folder(&repo)?;
    blocking(move || delete_merged_branch(&r, &branch, &merged_head)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sh(dir: &Path, args: &[&str]) -> String {
        let mut c = git(dir);
        c.args(args);
        String::from_utf8_lossy(&run(c).unwrap_or_else(|e| panic!("git {args:?}: {e}"))).into_owned()
    }

    fn repo() -> tempfile::TempDir {
        let d = tempfile::tempdir().unwrap();
        let p = d.path();
        sh(p, &["init", "-q", "-b", "main"]);
        sh(p, &["config", "user.name", "Test"]);
        sh(p, &["config", "user.email", "test@example.com"]);
        sh(p, &["config", "core.autocrlf", "false"]);
        let body: String = (1..=40).map(|i| format!("line {i}\n")).collect();
        std::fs::write(p.join("a.txt"), body).unwrap();
        std::fs::write(p.join("crlf.txt"), "one\r\ntwo\r\nthree\r\n").unwrap();
        std::fs::write(p.join("nonl.txt"), "first\nlast").unwrap();
        sh(p, &["add", "-A"]);
        sh(p, &["commit", "-q", "-m", "init"]);
        d
    }

    /// Splits a one-file diff into its header and hunks.
    fn hunks(diff: &str) -> (String, Vec<String>) {
        let mut head = String::new();
        let mut out: Vec<String> = vec![];
        for line in diff.split_inclusive('\n') {
            if line.starts_with("@@") {
                out.push(line.to_string());
            } else if let Some(h) = out.last_mut() {
                h.push_str(line);
            } else {
                head.push_str(line);
            }
        }
        (head, out)
    }

    #[test]
    fn stages_only_the_middle_hunk() {
        let r = repo();
        let p = r.path();
        let body: String = (1..=40).map(|i| if [3, 20, 37].contains(&i) { format!("CHANGED {i}\n") } else { format!("line {i}\n") }).collect();
        std::fs::write(p.join("a.txt"), body).unwrap();
        let (head, hs) = hunks(&file_diff(p, "a.txt", false).unwrap());
        assert_eq!(hs.len(), 3);
        apply(p, &format!("{head}{}", hs[1]), true, false).unwrap();
        let staged = file_diff(p, "a.txt", true).unwrap();
        assert!(staged.contains("+CHANGED 20") && !staged.contains("CHANGED 3\n") && !staged.contains("CHANGED 37"), "{staged}");
        // Unstage it again.
        let (h2, s2) = hunks(&staged);
        apply(p, &format!("{h2}{}", s2[0]), true, true).unwrap();
        assert_eq!(file_diff(p, "a.txt", true).unwrap(), "");
        // Discard one hunk from the work tree.
        let (head, hs) = hunks(&file_diff(p, "a.txt", false).unwrap());
        apply(p, &format!("{head}{}", hs[0]), false, true).unwrap();
        let left = std::fs::read_to_string(p.join("a.txt")).unwrap();
        assert!(left.contains("line 3\n") && left.contains("CHANGED 20"));
    }

    #[test]
    fn crlf_and_no_trailing_newline_hunks_apply() {
        let r = repo();
        let p = r.path();
        std::fs::write(p.join("crlf.txt"), "one\r\nTWO\r\nthree\r\n").unwrap();
        std::fs::write(p.join("nonl.txt"), "first\nLAST").unwrap();
        for f in ["crlf.txt", "nonl.txt"] {
            let d = file_diff(p, f, false).unwrap();
            let (head, hs) = hunks(&d);
            apply(p, &format!("{head}{}", hs[0]), true, false).unwrap();
            assert_eq!(file_diff(p, f, false).unwrap(), "", "{f} fully staged");
        }
        assert!(file_diff(p, "nonl.txt", true).unwrap().contains("No newline at end of file"));
    }

    #[test]
    fn discards_new_deleted_and_changed_files() {
        let r = repo();
        let p = r.path();
        std::fs::write(p.join("new.txt"), "fresh\n").unwrap();
        std::fs::remove_file(p.join("nonl.txt")).unwrap();
        std::fs::write(p.join("a.txt"), "gone\n").unwrap();
        sh(p, &["add", "new.txt"]);
        discard(p, &["new.txt".into(), "nonl.txt".into(), "a.txt".into()]).unwrap();
        assert!(!p.join("new.txt").exists());
        assert!(p.join("nonl.txt").is_file());
        assert_eq!(sh(p, &["status", "--porcelain"]), "");
        assert!(discard(p, &["../x".into()]).is_err());
    }

    #[test]
    fn identity_is_saved_in_the_repo_only() {
        let r = repo();
        let p = r.path();
        sh(p, &["config", "--unset", "user.name"]);
        assert!(set_identity(p, "", "a@b").is_err());
        assert!(set_identity(p, "Ada", "not-an-email").is_err());
        set_identity(p, "Ada Lovelace", "ada@example.com").unwrap();
        assert_eq!(sh(p, &["config", "--local", "user.name"]).trim(), "Ada Lovelace");
        assert_eq!(identity(p).email.as_deref(), Some("ada@example.com"));
    }

    #[test]
    fn commits_staged_work_and_counts_ahead() {
        let r = repo();
        let p = r.path();
        sh(p, &["switch", "-q", "-c", "nova/x"]);
        assert_eq!(commit(p, "nothing").unwrap_err(), "Stage at least one file.");
        std::fs::write(p.join("b.txt"), "b\n").unwrap();
        sh(p, &["add", "b.txt"]);
        assert!(commit(p, "  ").is_err());
        let c = commit(p, "Add b\n\nbody").unwrap();
        assert_eq!(c.summary, "Add b");
        assert_eq!(c.files, 1);
        let b = branch_info(p, "main");
        assert_eq!(b.branch.as_deref(), Some("nova/x"));
        assert_eq!((b.ahead, b.since_base, b.upstream), (1, 1, None));
        assert!(range_diff(p, "main", false).unwrap().contains("+b"));
        // The worktree diff also shows files git does not track yet.
        std::fs::write(p.join("new.rs"), "fn fresh() {}\n").unwrap();
        let wt = range_diff(p, "main", true).unwrap();
        assert!(wt.contains("+++ b/new.rs") && wt.contains("+fn fresh() {}"), "{wt}");
        assert_eq!(log_since(p, "main"), vec!["Add b".to_string()]);
    }

    #[test]
    fn remote_urls_parse_without_credentials() {
        let r = parse_remote("origin", "https://x-access-token:ghp_abcdefghijklmnopqrstuv@github.com/nova/nova-api.git");
        assert_eq!((r.owner.as_deref(), r.name.as_deref(), r.origin.as_str()), (Some("nova"), Some("nova-api"), "https://github.com"));
        assert!(!r.url.contains("ghp_"));
        let r = parse_remote("origin", "git@github.com:nova/nova-api.git");
        assert_eq!((r.owner.as_deref(), r.name.as_deref(), r.origin.as_str()), (Some("nova"), Some("nova-api"), "ssh"));
        let r = parse_remote("origin", "http://127.0.0.1:5999/nova/nova-api.git");
        assert_eq!(r.origin, "http://127.0.0.1:5999");
        assert_eq!(parse_remote("origin", "C:/scratch/remote.git").owner, None);
    }

    #[test]
    fn push_sets_upstream_and_never_writes_the_token() {
        let r = repo();
        let p = r.path();
        let bare = tempfile::tempdir().unwrap();
        sh(bare.path(), &["init", "-q", "--bare"]);
        sh(p, &["remote", "add", "origin", &bare.path().to_string_lossy()]);
        sh(p, &["switch", "-q", "-c", "nova/push-test"]);
        std::fs::write(p.join("c.txt"), "c\n").unwrap();
        sh(p, &["add", "c.txt"]);
        commit(p, "Add c").unwrap();
        // A token for another host is not attached to a file remote.
        let out = push(p, "origin", "nova/push-test", Some(("https://github.com", "ghp_neverusedneverusedneverused"))).unwrap();
        assert!(!out.contains("ghp_"));
        let b = branch_info(p, "main");
        assert_eq!(b.upstream.as_deref(), Some("origin/nova/push-test"));
        assert_eq!(b.ahead, 0);
        let cfg = std::fs::read_to_string(p.join(".git").join("config")).unwrap();
        assert!(!cfg.contains("ghp_") && !cfg.contains("extraHeader") && !cfg.contains("Authorization"));
        assert!(push(p, "origin", "-x", None).is_err());
        assert!(push(p, "nope", "nova/push-test", None).is_err());
    }

    #[test]
    fn fetch_base_brings_the_remote_base_up_to_date() {
        let r = repo();
        let p = r.path();
        let bare = tempfile::tempdir().unwrap();
        sh(bare.path(), &["init", "-q", "--bare"]);
        sh(p, &["remote", "add", "origin", &bare.path().to_string_lossy()]);
        sh(p, &["push", "-q", "origin", "main"]);
        // Someone else moves main on the remote.
        let other = tempfile::tempdir().unwrap();
        sh(other.path(), &["clone", "-q", "-b", "main", &bare.path().to_string_lossy(), "."]);
        sh(other.path(), &["-c", "user.name=o", "-c", "user.email=o@o.invalid", "commit", "-q", "--allow-empty", "-m", "remote work"]);
        sh(other.path(), &["push", "-q", "origin", "main"]);
        let remote_head = sh(other.path(), &["rev-parse", "HEAD"]).trim().to_string();
        assert_eq!(fetch_base(p, "origin", "main", None).unwrap(), "origin/main");
        assert_eq!(sh(p, &["rev-parse", "origin/main"]).trim(), remote_head);
        assert!(fetch_base(p, "nope", "main", None).is_err());
        assert!(fetch_base(p, "origin", "no-such-branch", None).is_err());
        assert!(fetch_base(p, "origin", "-x", None).is_err());
    }

    #[test]
    fn auth_env_is_scoped_to_one_host() {
        let e = auth_env("http://127.0.0.1:5999/", "tok123456");
        assert_eq!(e[1].1, "http.http://127.0.0.1:5999/.extraHeader");
        assert!(e[2].1.starts_with("Authorization: Basic ") && !e[2].1.contains("tok123456"));
    }

    #[test]
    fn merged_branch_is_deleted_only_at_the_merged_commit() {
        let r = repo();
        let p = r.path();
        sh(p, &["branch", "nova/done"]);
        let head = sh(p, &["rev-parse", "HEAD"]).trim().to_string();
        assert!(delete_merged_branch(p, "nova/done", "0000000000000000000000000000000000000000").is_err());
        delete_merged_branch(p, "nova/done", &head).unwrap();
        assert!(delete_merged_branch(p, "nova/done", &head).is_err());
    }

    #[test]
    fn session_folder_must_be_a_work_tree_top() {
        let r = repo();
        std::fs::create_dir(r.path().join("sub")).unwrap();
        assert!(session_folder(&r.path().to_string_lossy()).is_ok());
        assert!(session_folder(&r.path().join("sub").to_string_lossy()).is_err());
        assert!(session_folder("relative/path").is_err());
    }
}
