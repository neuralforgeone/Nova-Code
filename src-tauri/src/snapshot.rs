//! Turn snapshots for /rewind, and session forks. Before each turn the folder's files
//! (tracked and untracked) are committed under `refs/nova/snap/<session>/<turn>` through
//! a temporary index, so the user's index, stash and branches are never touched.

use serde::Serialize;
use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU32, Ordering};
use tauri::{AppHandle, Manager};

use crate::util::{blocking, git, run};
use crate::worktree;

/// Snapshots kept per session (the newest ones).
pub const KEEP: usize = 5;
const NAME: &str = "NovaCode snapshot";
const EMAIL: &str = "snapshot@novacode.invalid";

/// Session and turn ids become ref names: letters, digits, `-` and `_` only.
pub fn id_ok(s: &str) -> bool {
    !s.is_empty() && s.len() <= 64 && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

fn session_prefix(session: &str) -> Result<String, String> {
    if !id_ok(session) {
        return Err("bad session id".into());
    }
    Ok(format!("refs/nova/snap/{session}/"))
}

pub fn snap_ref(session: &str, turn: &str) -> Result<String, String> {
    if !id_ok(turn) {
        return Err("bad turn id".into());
    }
    Ok(format!("{}{turn}", session_prefix(session)?))
}

/// A temporary index file outside the repository, removed when dropped.
struct TempIndex(PathBuf);

impl TempIndex {
    /// Starts as a copy of `seed` (the real index, for git's stat cache) when it exists.
    fn new(seed: Option<&Path>) -> Result<Self, String> {
        static N: AtomicU32 = AtomicU32::new(0);
        let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.subsec_nanos()).unwrap_or(0);
        let p = std::env::temp_dir().join(format!("nova-snap-{}-{nanos}-{}.idx", std::process::id(), N.fetch_add(1, Ordering::Relaxed)));
        if let Some(s) = seed.filter(|s| s.is_file()) {
            std::fs::copy(s, &p).map_err(|e| format!("could not copy the index: {e}"))?;
        }
        Ok(TempIndex(p))
    }
    fn git(&self, dir: &Path) -> Command {
        let mut c = git(dir);
        c.env("GIT_INDEX_FILE", &self.0);
        c
    }
}

impl Drop for TempIndex {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
        let _ = std::fs::remove_file(self.0.with_extension("idx.lock"));
    }
}

fn text(c: Command) -> Result<String, String> {
    Ok(String::from_utf8_lossy(&run(c)?).trim().to_string())
}

/// Runs a command with `input` on stdin; stdout, or stderr as the error.
fn run_input(mut c: Command, input: &[u8]) -> Result<Vec<u8>, String> {
    c.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child = c.spawn().map_err(|e| format!("could not run git: {e}"))?;
    if let Some(mut s) = child.stdin.take() {
        s.write_all(input).map_err(|e| e.to_string())?;
    }
    let out = child.wait_with_output().map_err(|e| e.to_string())?;
    if out.status.success() {
        Ok(out.stdout)
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
    }
}

/// The folder's own index file (a worktree keeps its own, not `.git/index`).
fn real_index(dir: &Path) -> Result<PathBuf, String> {
    let mut c = git(dir);
    c.args(["rev-parse", "--git-path", "index"]);
    let p = PathBuf::from(text(c)?);
    Ok(if p.is_relative() { dir.join(p) } else { p })
}

fn head(dir: &Path) -> Option<String> {
    let mut c = git(dir);
    c.args(["rev-parse", "-q", "--verify", "HEAD^{commit}"]);
    text(c).ok().filter(|s| !s.is_empty())
}

/// The work tree's top folder, as one comparable string.
fn toplevel(dir: &Path) -> Result<String, String> {
    let t = top_dir(dir)?.to_string_lossy().replace('\\', "/");
    Ok(if cfg!(any(windows, target_os = "macos")) { t.to_lowercase() } else { t })
}

fn top_dir(dir: &Path) -> Result<PathBuf, String> {
    let mut c = git(dir);
    c.args(["rev-parse", "--show-toplevel"]);
    Ok(PathBuf::from(text(c)?))
}

/// Where `dir` sits in its repo ("pkg/" for a subfolder, "" at the top).
fn prefix(dir: &Path) -> Result<String, String> {
    let mut c = git(dir);
    c.args(["rev-parse", "--show-prefix"]);
    text(c)
}

/// The checked-out branch, or None when HEAD is detached.
fn branch(dir: &Path) -> Option<String> {
    let mut c = git(dir);
    c.args(["symbolic-ref", "-q", "HEAD"]);
    text(c).ok().filter(|s| !s.is_empty())
}

/// The folder's files as a tree: tracked and untracked, .gitignore respected.
/// Built in a temporary index; the real one is only read.
pub fn state_tree(dir: &Path) -> Result<String, String> {
    let idx = TempIndex::new(Some(&real_index(dir)?))?;
    let mut a = idx.git(dir);
    a.args(["add", "-A"]);
    run(a)?;
    let mut w = idx.git(dir);
    w.arg("write-tree");
    text(w)
}

fn commit_tree(dir: &Path, tree: &str, parents: &[String], msg: &str) -> Result<String, String> {
    let mut c = git(dir);
    c.env("GIT_AUTHOR_NAME", NAME).env("GIT_AUTHOR_EMAIL", EMAIL).env("GIT_COMMITTER_NAME", NAME).env("GIT_COMMITTER_EMAIL", EMAIL);
    // An internal object, like a stash entry: no signing prompt on every turn.
    c.args(["commit-tree", "--no-gpg-sign"]);
    for p in parents {
        c.arg("-p").arg(p);
    }
    c.arg("-m").arg(msg).arg(tree);
    text(c)
}

/// Takes the snapshot before a turn and prunes the session's old ones. Its parents are
/// HEAD and a commit of the index as it was, which keeps both reachable.
pub fn take(dir: &Path, session: &str, turn: &str) -> Result<(), String> {
    let r = snap_ref(session, turn)?;
    if !crate::git::is_repo(dir)? {
        return Err("not a git repository".into());
    }
    let tree = state_tree(dir)?;
    let head = head(dir);
    let branch = branch(dir);
    // The index as it is now: a rewind of a turn that committed puts those entries back.
    let idx = TempIndex::new(Some(&real_index(dir)?))?;
    let mut w = idx.git(dir);
    w.arg("write-tree");
    let index = text(w).ok().and_then(|t| commit_tree(dir, &t, head.as_slice(), "nova snapshot index").ok());
    let parents: Vec<String> = head.iter().chain(index.iter()).cloned().collect();
    let msg = format!(
        "nova snapshot\n\nhead {}\nbranch {}\nindex {}\nfolder {}\n",
        head.as_deref().unwrap_or("none"),
        branch.as_deref().unwrap_or("none"),
        index.as_deref().unwrap_or("none"),
        toplevel(dir)?
    );
    let commit = commit_tree(dir, &tree, &parents, &msg)?;
    let mut u = git(dir);
    u.args(["update-ref", "-m", "nova snapshot", &r, &commit]);
    run(u)?;
    prune(dir, session, KEEP)
}

/// The session's snapshot refs, newest first.
fn list(dir: &Path, session: &str) -> Result<Vec<String>, String> {
    let mut c = git(dir);
    c.args(["for-each-ref", "--sort=-committerdate", "--format=%(refname)", &session_prefix(session)?]);
    Ok(text(c)?.lines().map(|l| l.trim().to_string()).filter(|l| !l.is_empty()).collect())
}

fn delete_refs(dir: &Path, refs: &[String]) -> Result<(), String> {
    if refs.is_empty() {
        return Ok(());
    }
    let input: String = refs.iter().map(|r| format!("delete {r}\n")).collect();
    let mut c = git(dir);
    c.args(["update-ref", "--stdin"]);
    run_input(c, input.as_bytes()).map(|_| ())
}

/// Keeps the newest `keep` snapshots of a session.
pub fn prune(dir: &Path, session: &str, keep: usize) -> Result<(), String> {
    let refs = list(dir, session)?;
    delete_refs(dir, refs.get(keep..).unwrap_or(&[]))
}

/// Drops every snapshot of a session (the session is deleted).
pub fn drop_all(dir: &Path, session: &str) -> Result<(), String> {
    if !crate::git::is_repo(dir).unwrap_or(false) {
        return Ok(());
    }
    delete_refs(dir, &list(dir, session)?)
}

struct Info {
    head: Option<String>,
    branch: Option<String>,
    index: Option<String>,
    folder: Option<String>,
    time: i64,
}

fn read_info(dir: &Path, commit: &str) -> Result<Info, String> {
    let mut c = git(dir);
    c.args(["cat-file", "commit", commit]);
    let raw = String::from_utf8_lossy(&run(c)?).into_owned();
    let field = |k: &str| raw.lines().find_map(|l| l.strip_prefix(k)).map(|v| v.trim().to_string()).filter(|v| v != "none" && !v.is_empty());
    let time = raw
        .lines()
        .find_map(|l| l.strip_prefix("committer "))
        .and_then(|l| l.rsplit(' ').nth(1))
        .and_then(|t| t.parse().ok())
        .unwrap_or(0);
    Ok(Info { head: field("head "), branch: field("branch "), index: field("index "), folder: field("folder "), time })
}

/// Puts the work tree back to `tree`: changed and deleted files are written
/// from it, files that are not in it are deleted. Ignored files are left alone,
/// and so is the real index. Returns (files written, files deleted).
pub fn restore_tree(dir: &Path, tree: &str) -> Result<(u32, u32), String> {
    let cur = state_tree(dir)?;
    // Tree paths are repo-relative; a session folder inside a bigger repo only gets its own part back.
    let top = top_dir(dir)?;
    let pre = prefix(dir)?;
    // Folders the turn emptied are removed up to the session folder, never above it.
    let root = pre.split('/').filter(|s| !s.is_empty()).fold(top.clone(), |a, s| a.join(s));
    let mut c = git(&top);
    c.args(["diff-tree", "-r", "-z", "--no-renames", "--name-status", tree, &cur]);
    if !pre.is_empty() {
        c.arg("--").arg(&pre);
    }
    let out = run(c)?;
    let mut parts = out.split(|&b| b == 0).filter(|p| !p.is_empty());
    let (mut gone, mut back) = (Vec::new(), Vec::new());
    while let (Some(st), Some(p)) = (parts.next(), parts.next()) {
        let p = String::from_utf8_lossy(p).into_owned();
        if st.first() == Some(&b'A') {
            gone.push(p);
        } else {
            back.push(p);
        }
    }
    // Files the turn created go first, so a file can come back where a folder was.
    let mut removed = 0;
    for p in &gone {
        let abs = p.split('/').fold(top.clone(), |a, s| a.join(s));
        // Only files and links: a folder in the list is a nested repository, never deleted.
        if std::fs::symlink_metadata(&abs).map(|m| !m.is_dir()).unwrap_or(false) {
            std::fs::remove_file(&abs).map_err(|e| format!("could not delete {p}: {e}"))?;
            removed += 1;
            let mut d = abs.parent();
            while let Some(x) = d.filter(|x| *x != root.as_path() && x.starts_with(&root)) {
                if std::fs::remove_dir(x).is_err() {
                    break;
                }
                d = x.parent();
            }
        }
    }
    if !back.is_empty() {
        let idx = TempIndex::new(None)?;
        let mut r = idx.git(&top);
        r.args(["read-tree", tree]);
        run(r)?;
        let mut co = idx.git(&top);
        co.args(["checkout-index", "-f", "-z", "--stdin"]);
        let input: Vec<u8> = back.iter().flat_map(|p| p.bytes().chain([0u8])).collect();
        run_input(co, &input)?;
    }
    Ok((back.len() as u32, removed))
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Restored {
    pub written: u32,
    pub removed: u32,
    /// "none": the turn made no commit; "undone": its commits were taken off
    /// the branch; "pushed" or "moved": they stay, and only files were restored.
    pub commits: String,
}

/// Rewinds the folder to the snapshot taken before `turn`, then drops it.
pub fn restore(dir: &Path, session: &str, turn: &str) -> Result<Restored, String> {
    let r = snap_ref(session, turn)?;
    let mut c = git(dir);
    c.args(["rev-parse", "-q", "--verify", &format!("{r}^{{commit}}")]);
    let snap = text(c).map_err(|_| "the snapshot for that turn is gone".to_string())?;
    let info = read_info(dir, &snap)?;
    // Refs are shared by a repo and its worktrees: never put one folder's files into another.
    if info.folder.as_deref() != Some(toplevel(dir)?.as_str()) {
        return Err("the snapshot for that turn is gone (it was taken in another folder)".into());
    }
    let (written, removed) = restore_tree(dir, &format!("{snap}^{{tree}}"))?;
    let commits = undo_commits(dir, &info);
    let _ = delete_refs(dir, &[r]);
    Ok(Restored { written, removed, commits: commits.into() })
}

fn lines(c: Command) -> Vec<String> {
    text(c).map(|s| s.lines().map(|l| l.trim().to_string()).filter(|l| !l.is_empty()).collect()).unwrap_or_default()
}

/// Takes the turn's commits off the branch when they sit right on top of the recorded
/// HEAD on the same branch, were made after the snapshot and are on no remote. Otherwise
/// they stay and the result says why ("pushed" or "moved").
fn undo_commits(dir: &Path, info: &Info) -> &'static str {
    let now = head(dir);
    if now == info.head {
        return "none";
    }
    let (Some(h0), Some(now)) = (info.head.as_deref(), now.as_deref()) else { return "moved" };
    if branch(dir) != info.branch {
        return "moved";
    }
    let mut a = git(dir);
    a.args(["merge-base", "--is-ancestor", h0, now]);
    if run(a).is_err() {
        return "moved";
    }
    let range = format!("{h0}..{now}");
    let mut all = git(dir);
    all.args(["rev-list", &range]);
    let all = lines(all);
    let mut local = git(dir);
    local.args(["rev-list", &range, "--not", "--remotes"]);
    if lines(local).len() != all.len() {
        return "pushed";
    }
    // Made during the turn: none is older than the snapshot (a second of slack).
    let mut t = git(dir);
    t.args(["log", "--format=%ct", &range]);
    if lines(t).iter().any(|x| x.parse::<i64>().map(|v| v + 1 < info.time).unwrap_or(true)) {
        return "moved";
    }
    // Repo-relative paths, so both commands run from the top folder.
    let top = top_dir(dir).unwrap_or_else(|_| dir.to_path_buf());
    let mut d = git(&top);
    d.args(["diff", "--name-only", "-z", "--no-renames", h0, now]);
    let paths = run(d).unwrap_or_default();
    let mut u = git(dir);
    match info.branch.as_deref() {
        Some(b) => u.args(["update-ref", "-m", "NovaCode rewind", b, h0, now]),
        None => u.args(["update-ref", "--no-deref", "-m", "NovaCode rewind", "HEAD", h0, now]),
    };
    if run(u).is_err() {
        return "moved";
    }
    if !paths.is_empty() {
        let src = info.index.as_deref().unwrap_or(h0);
        let mut r = git(&top);
        r.args(["reset", "-q", src, "--pathspec-from-file=-", "--pathspec-file-nul"]);
        let _ = run_input(r, &paths);
    }
    "undone"
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Forked {
    pub path: String,
    pub branch: String,
    /// The commit the fork's branch starts at.
    pub head: String,
    /// The files came from the snapshot of that point (or are the session's files now).
    pub exact: bool,
}

/// A new worktree on `wanted` (made unique), cut from the session's HEAD, with
/// the session's files as they are now, or as they were before `turn` when
/// that snapshot is kept. Uncommitted work comes along uncommitted.
pub fn fork(data: &Path, repo: &Path, from: &Path, wanted: &str, session: &str, turn: Option<&str>) -> Result<Forked, String> {
    let mut h = head(from).ok_or("the session has no commit to branch from yet")?;
    let at = match turn {
        Some(t) => {
            let mut c = git(from);
            c.args(["rev-parse", "-q", "--verify", &format!("{}^{{commit}}", snap_ref(session, t)?)]);
            text(c).ok()
        }
        None => None,
    };
    let exact = turn.is_none() || at.is_some();
    let tree = match &at {
        Some(snap) => {
            // From an earlier point: the branch starts where HEAD was then, so later commits stay out.
            if let Some(h0) = read_info(from, snap)?.head {
                h = h0;
            }
            format!("{snap}^{{tree}}")
        }
        None => state_tree(from)?,
    };
    let w = worktree::create(data, repo, wanted, &h)?;
    let path = PathBuf::from(&w.path);
    if let Err(e) = restore_tree(&path, &tree) {
        let _ = worktree::remove(repo, &path, true);
        return Err(e);
    }
    Ok(Forked { path: w.path, branch: w.branch, head: h, exact })
}


/// Where a session's pictures lie: the ones of its messages and steps, and the browser's screenshots.
fn images_dirs(data: &Path, sid: &str) -> Result<[PathBuf; 2], String> {
    if !id_ok(sid) {
        return Err("bad session id".into());
    }
    Ok([data.join("chats").join("images").join(sid), data.join("shots").join(sid)])
}

/// A fork's thread points at its own copies, so deleting the source keeps them working.
pub fn copy_images(data: &Path, from: &str, to: &str) -> Result<u32, String> {
    let mut n = 0;
    for (a, b) in images_dirs(data, from)?.iter().zip(images_dirs(data, to)?) {
        let Ok(rd) = std::fs::read_dir(a) else { continue };
        std::fs::create_dir_all(&b).map_err(|e| e.to_string())?;
        for e in rd.flatten() {
            if e.file_type().map(|t| t.is_file()).unwrap_or(false) {
                std::fs::copy(e.path(), b.join(e.file_name())).map_err(|e| e.to_string())?;
                n += 1;
            }
        }
    }
    Ok(n)
}

/// A deleted session's images go with it.
pub fn drop_images(data: &Path, sid: &str) -> Result<(), String> {
    for d in images_dirs(data, sid)? {
        match std::fs::remove_dir_all(&d) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e.to_string()),
            _ => {}
        }
    }
    Ok(())
}


#[tauri::command]
pub async fn session_images_copy(app: AppHandle, from: String, to: String) -> Result<u32, String> {
    let data = app.path().app_data_dir().map_err(|e| e.to_string())?;
    blocking(move || copy_images(&data, &from, &to)).await
}

#[tauri::command]
pub async fn session_images_drop(app: AppHandle, sid: String) -> Result<(), String> {
    let data = app.path().app_data_dir().map_err(|e| e.to_string())?;
    blocking(move || drop_images(&data, &sid)).await
}

fn folder(p: &str) -> Result<PathBuf, String> {
    let pb = PathBuf::from(p);
    if !pb.is_absolute() || !pb.is_dir() {
        return Err(format!("{p} is not a folder"));
    }
    Ok(pb)
}

#[tauri::command]
pub async fn snap_take(folder: String, session: String, turn: String) -> Result<(), String> {
    let d = self::folder(&folder)?;
    blocking(move || take(&d, &session, &turn)).await
}

#[tauri::command]
pub async fn snap_restore(folder: String, session: String, turn: String) -> Result<Restored, String> {
    let d = self::folder(&folder)?;
    blocking(move || restore(&d, &session, &turn)).await
}

#[tauri::command]
pub async fn snap_drop(folder: String, session: String) -> Result<(), String> {
    let Ok(d) = self::folder(&folder) else { return Ok(()) };
    blocking(move || drop_all(&d, &session)).await
}

#[tauri::command]
pub async fn worktree_fork(app: AppHandle, repo: String, from: String, branch: String, session: String, turn: Option<String>) -> Result<Forked, String> {
    let r = self::folder(&repo)?;
    let f = self::folder(&from)?;
    let data = app.path().app_data_dir().map_err(|e| e.to_string())?;
    blocking(move || fork(&data, &r, &f, &branch, &session, turn.as_deref())).await
}

/// Writes a Markdown file the user picked in the save dialog (/export, /bug).
#[tauri::command]
pub async fn export_markdown(path: String, text: String) -> Result<(), String> {
    let p = PathBuf::from(&path);
    let md = p.extension().map(|e| e.eq_ignore_ascii_case("md")).unwrap_or(false);
    if !p.is_absolute() || !md || p.is_dir() {
        return Err("pick a .md file to save to".into());
    }
    if !p.parent().map(|d| d.is_dir()).unwrap_or(false) {
        return Err(format!("{} is not a folder", p.parent().map(|d| d.display().to_string()).unwrap_or_default()));
    }
    blocking(move || crate::chats::write_atomic(&p, &text)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn g(dir: &Path, args: &[&str]) -> String {
        let mut c = git(dir);
        c.args(args);
        String::from_utf8_lossy(&run(c).unwrap()).trim().to_string()
    }

    fn commit(dir: &Path, msg: &str) {
        g(dir, &["-c", "user.name=t", "-c", "user.email=t@t.invalid", "commit", "-qm", msg]);
    }

    /// A repo with a tracked file, a staged change, an ignored file and a stash entry.
    fn repo() -> tempfile::TempDir {
        let t = tempfile::tempdir().unwrap();
        let r = t.path();
        g(r, &["init", "-q", "-b", "main"]);
        g(r, &["config", "core.autocrlf", "false"]);
        fs::write(r.join(".gitignore"), "*.log\n").unwrap();
        fs::write(r.join("a.txt"), "a\n").unwrap();
        fs::write(r.join("b.txt"), "b\n").unwrap();
        g(r, &["add", "."]);
        commit(r, "init");
        fs::write(r.join("a.txt"), "stash me\n").unwrap();
        g(r, &["-c", "user.name=t", "-c", "user.email=t@t.invalid", "stash", "push", "-q", "-m", "user stash"]);
        t
    }

    fn read(p: PathBuf) -> String {
        fs::read_to_string(p).unwrap_or_else(|_| "<gone>".into())
    }

    #[test]
    fn session_images_are_copied_for_a_fork_and_dropped_with_the_session() {
        let d = tempfile::tempdir().unwrap();
        let src = d.path().join("chats/images/s1");
        fs::create_dir_all(&src).unwrap();
        fs::write(src.join("1.png"), "png").unwrap();
        let shots = d.path().join("shots/s1");
        fs::create_dir_all(&shots).unwrap();
        fs::write(shots.join("2.png"), "shot").unwrap();
        assert_eq!(copy_images(d.path(), "s1", "s2").unwrap(), 2);
        assert_eq!(read(d.path().join("chats/images/s2/1.png")), "png");
        assert_eq!(read(d.path().join("shots/s2/2.png")), "shot");
        assert_eq!(copy_images(d.path(), "none", "s3").unwrap(), 0);
        drop_images(d.path(), "s1").unwrap();
        assert!(!src.exists() && !shots.exists());
        assert!(d.path().join("chats/images/s2/1.png").exists() && d.path().join("shots/s2/2.png").exists());
        drop_images(d.path(), "s1").unwrap();
        assert!(drop_images(d.path(), "../x").is_err());
        assert!(copy_images(d.path(), "s1", "a/b").is_err());
    }

    #[test]
    fn ids_are_checked() {
        assert!(snap_ref("s1abc", "u-lx2-0").is_ok());
        for bad in ["", "a/b", "..", "x y", "a:b", &"x".repeat(65)] {
            assert!(snap_ref("s1", bad).is_err(), "{bad}");
            assert!(snap_ref(bad, "u1").is_err(), "{bad}");
        }
    }

    #[test]
    fn rewind_restores_files_and_leaves_index_and_stash_alone() {
        let t = repo();
        let r = t.path();
        // The user's own state before the turn: a staged edit, an unstaged edit,
        // an untracked file and an ignored file.
        fs::write(r.join("b.txt"), "b staged\n").unwrap();
        g(r, &["add", "b.txt"]);
        fs::write(r.join("a.txt"), "a mine\n").unwrap();
        fs::write(r.join("notes.txt"), "untracked\n").unwrap();
        fs::write(r.join("debug.log"), "ignored\n").unwrap();
        let index = fs::read(r.join(".git/index")).unwrap();
        let stash = g(r, &["stash", "list"]);
        let status = g(r, &["status", "--porcelain"]);

        take(r, "s1", "u1").unwrap();
        assert_eq!(fs::read(r.join(".git/index")).unwrap(), index, "taking a snapshot never writes the index");
        assert!(!g(r, &["rev-parse", "refs/nova/snap/s1/u1"]).is_empty());

        // The turn: edits a file, deletes one, creates files (one in a new folder), touches the log.
        fs::write(r.join("a.txt"), "agent\n").unwrap();
        fs::remove_file(r.join("notes.txt")).unwrap();
        fs::remove_file(r.join("b.txt")).unwrap();
        fs::write(r.join("new.txt"), "new\n").unwrap();
        fs::create_dir_all(r.join("src/deep")).unwrap();
        fs::write(r.join("src/deep/made.rs"), "fn x() {}\n").unwrap();
        fs::write(r.join("debug.log"), "ignored, changed by the turn\n").unwrap();

        let out = restore(r, "s1", "u1").unwrap();
        assert_eq!(out.commits, "none");
        assert_eq!((out.written, out.removed), (3, 2));
        assert_eq!(read(r.join("a.txt")), "a mine\n");
        assert_eq!(read(r.join("b.txt")), "b staged\n");
        assert_eq!(read(r.join("notes.txt")), "untracked\n");
        assert!(!r.join("new.txt").exists());
        assert!(!r.join("src").exists(), "the folder the turn made is gone too");
        // Ignored files are in no snapshot: left as they are.
        assert_eq!(read(r.join("debug.log")), "ignored, changed by the turn\n");
        assert_eq!(g(r, &["stash", "list"]), stash);
        assert_eq!(g(r, &["status", "--porcelain"]), status);
        assert_eq!(g(r, &["diff", "--cached", "--name-only"]), "b.txt", "the staged edit is still staged");
        assert_eq!(fs::read(r.join(".git/index")).unwrap(), index, "a restore never writes the index either");
        // Used up: the snapshot ref is gone.
        assert!(restore(r, "s1", "u1").is_err());
    }

    #[test]
    fn a_session_in_a_subfolder_only_gets_its_own_part_back() {
        let t = repo();
        let r = t.path();
        fs::create_dir_all(r.join("pkg")).unwrap();
        fs::write(r.join("pkg/x.txt"), "x\n").unwrap();
        g(r, &["add", "-A"]);
        commit(r, "pkg");
        let pkg = r.join("pkg");
        take(&pkg, "s1", "u1").unwrap();
        fs::write(pkg.join("x.txt"), "agent\n").unwrap();
        fs::create_dir_all(pkg.join("deep")).unwrap();
        fs::write(pkg.join("deep/new.txt"), "new\n").unwrap();
        // Outside the session folder: someone else's edit, left alone.
        fs::write(r.join("b.txt"), "edited elsewhere\n").unwrap();
        restore(&pkg, "s1", "u1").unwrap();
        assert_eq!(read(pkg.join("x.txt")), "x\n");
        assert!(!pkg.join("deep").exists());
        assert!(pkg.exists(), "the session folder itself stays");
        assert_eq!(read(r.join("b.txt")), "edited elsewhere\n");
    }

    #[test]
    fn a_turn_that_committed_is_undone_when_safe() {
        let t = repo();
        let r = t.path();
        let h0 = g(r, &["rev-parse", "HEAD"]);
        take(r, "s1", "u1").unwrap();
        fs::write(r.join("a.txt"), "agent\n").unwrap();
        fs::write(r.join("c.txt"), "c\n").unwrap();
        g(r, &["add", "-A"]);
        commit(r, "agent commit");
        let out = restore(r, "s1", "u1").unwrap();
        assert_eq!(out.commits, "undone");
        assert_eq!(g(r, &["rev-parse", "HEAD"]), h0);
        assert_eq!(read(r.join("a.txt")), "a\n");
        assert!(!r.join("c.txt").exists());
        assert_eq!(g(r, &["status", "--porcelain"]), "", "index, HEAD and files agree again");
        assert_eq!(g(r, &["stash", "list"]).lines().count(), 1);
    }

    #[test]
    fn a_pushed_commit_stays_and_only_files_come_back() {
        let t = repo();
        let r = t.path();
        let remote = tempfile::tempdir().unwrap();
        g(remote.path(), &["init", "-q", "--bare"]);
        g(r, &["remote", "add", "origin", &remote.path().to_string_lossy()]);
        take(r, "s1", "u1").unwrap();
        fs::write(r.join("a.txt"), "agent\n").unwrap();
        g(r, &["add", "-A"]);
        commit(r, "agent commit");
        let pushed = g(r, &["rev-parse", "HEAD"]);
        g(r, &["push", "-q", "origin", "main"]);
        let out = restore(r, "s1", "u1").unwrap();
        assert_eq!(out.commits, "pushed");
        assert_eq!(g(r, &["rev-parse", "HEAD"]), pushed);
        assert_eq!(read(r.join("a.txt")), "a\n");
    }

    #[test]
    fn old_snapshots_are_pruned_and_dropped() {
        let t = repo();
        let r = t.path();
        for i in 0..(KEEP + 2) {
            take(r, "s1", &format!("u{i}")).unwrap();
        }
        take(r, "s2", "u0").unwrap();
        assert_eq!(list(r, "s1").unwrap().len(), KEEP);
        drop_all(r, "s1").unwrap();
        assert!(list(r, "s1").unwrap().is_empty());
        assert_eq!(list(r, "s2").unwrap().len(), 1, "other sessions keep theirs");
        assert_eq!(g(r, &["stash", "list"]).lines().count(), 1);
        // Not a repository: nothing to take, nothing to drop.
        let plain = tempfile::tempdir().unwrap();
        assert!(take(plain.path(), "s1", "u1").is_err());
        assert!(drop_all(plain.path(), "s1").is_ok());
    }

    #[test]
    fn a_fork_gets_its_own_worktree_with_the_sessions_files() {
        let t = repo();
        let r = t.path();
        let data = tempfile::tempdir().unwrap();
        let w = worktree::create(data.path(), r, "nova/thing", "main").unwrap();
        let src = PathBuf::from(&w.path);
        g(&src, &["config", "core.autocrlf", "false"]);
        fs::write(src.join("a.txt"), "turn one\n").unwrap();
        let h_then = g(&src, &["rev-parse", "HEAD"]);
        take(&src, "s1", "u2").unwrap();
        // Turn two commits one file and leaves the rest uncommitted.
        fs::write(src.join("c.txt"), "committed in turn two\n").unwrap();
        g(&src, &["add", "c.txt"]);
        commit(&src, "turn two");
        fs::write(src.join("a.txt"), "turn two\n").unwrap();
        fs::write(src.join("late.txt"), "x\n").unwrap();

        let now = fork(data.path(), r, &src, "nova/thing-fork", "s1", None).unwrap();
        assert_eq!(now.branch, "nova/thing-fork");
        assert!(now.exact);
        let p = PathBuf::from(&now.path);
        assert_eq!(read(p.join("a.txt")), "turn two\n");
        assert_eq!(read(p.join("late.txt")), "x\n");
        assert_eq!(crate::git::branch(&p).as_deref(), Some("nova/thing-fork"));
        // The fork shares the repo's refs, but never restores another folder's snapshot.
        assert!(restore(&p, "s1", "u2").unwrap_err().contains("gone"));
        assert_eq!(read(p.join("a.txt")), "turn two\n");

        // From an earlier point: the files as they were before turn u2.
        let then = fork(data.path(), r, &src, "nova/thing-fork", "s1", Some("u2")).unwrap();
        assert_eq!(then.branch, "nova/thing-fork-2");
        assert!(then.exact);
        let q = PathBuf::from(&then.path);
        assert_eq!(read(q.join("a.txt")), "turn one\n");
        assert!(!q.join("late.txt").exists());
        // Its branch starts where HEAD was then: turn two's commit is not on it.
        assert_eq!(then.head, h_then);
        assert_eq!(g(&q, &["rev-parse", "HEAD"]), h_then);
        assert!(!q.join("c.txt").exists());
        assert_eq!(g(&q, &["status", "--porcelain"]), "M a.txt");
        // The source session is untouched.
        assert_eq!(read(src.join("a.txt")), "turn two\n");
        // A snapshot that is gone: the files as they are now, and it says so.
        let gone = fork(data.path(), r, &src, "nova/thing-fork", "s1", Some("nope")).unwrap();
        assert!(!gone.exact);
    }
}
