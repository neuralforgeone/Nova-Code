//! One git worktree per session, kept in app data (never inside the user's repo):
//! `<data>/wt/<hash>/<branch-slug>` (older ones in `<data>/worktrees/<repo>-<hash>`).
//! The branch is named from the session's first message and cut from the base
//! branch the user picked.

use serde::Serialize;
use std::path::{Component, Path, PathBuf};
use std::process::Command;

use crate::util::{git, run};

/// The folders worktrees live in under app data: the current one first.
const ROOTS: [&str; 2] = ["wt", "worktrees"];

/// git that may write and delete paths past Windows' 260 characters. A worktree
/// in app data sits deeper than the repo, so a path that fits there may not here.
fn wgit(dir: &Path) -> Command {
    let mut c = git(dir);
    c.args(["-c", "core.longpaths=true"]);
    c
}

/// A branch prefix from settings: empty, or letters, digits, `-`, `_`, `.` and `/`,
/// with no `..`, no leading `/` or `-`, and ending in `/` or `-`.
pub fn prefix_ok(p: &str) -> bool {
    p.is_empty()
        || (p.len() <= 40
            && p.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | '/'))
            && !p.contains("..")
            && !p.contains("//")
            && !p.starts_with(['/', '-', '.'])
            && (p.ends_with('/') || p.ends_with('-')))
}

/// Words a branch name does not need. `add` and `make` go only while other words
/// remain, so a message that is just "Add" keeps its verb.
const FILLER: &[&str] = &[
    "the", "a", "an", "in", "on", "of", "to", "for", "and", "or", "with", "from", "at", "by", "into", "about", "please", "can", "could", "would", "you", "i", "we", "it", "this", "that", "these", "those", "is", "are", "be", "so", "just", "some", "my", "our", "your", "me", "us", "make", "add",
];

/// A branch-safe slug from a message: lowercase words joined by dashes, without
/// filler words, at most five words and 40 characters. A message of only filler
/// words keeps them all.
pub fn slug(text: &str) -> String {
    let mut words: Vec<String> = Vec::new();
    let mut cur = String::new();
    for c in text.chars() {
        if c.is_ascii_alphanumeric() {
            cur.push(c.to_ascii_lowercase());
        } else if !cur.is_empty() {
            words.push(std::mem::take(&mut cur));
        }
    }
    if !cur.is_empty() {
        words.push(cur);
    }
    let kept: Vec<String> = words.iter().filter(|w| !FILLER.contains(&w.as_str())).cloned().collect();
    let words = if kept.is_empty() { words } else { kept };
    let mut out = String::new();
    for w in words.into_iter().take(5) {
        if out.len() + w.len() + 1 > 40 {
            break;
        }
        if !out.is_empty() {
            out.push('-');
        }
        out.push_str(&w);
    }
    if out.is_empty() {
        "session".into()
    } else if device_name(&out) {
        format!("{out}-session")
    } else {
        out
    }
}

/// A name Windows keeps for a device (`con`, `nul`, `com1`…, any case, any
/// extension): no file or folder can have it, so neither can a ref or a worktree.
fn device_name(s: &str) -> bool {
    let base = s.split('.').next().unwrap_or(s).to_ascii_lowercase();
    matches!(base.as_str(), "con" | "prn" | "aux" | "nul")
        || (base.len() == 4 && (base.starts_with("com") || base.starts_with("lpt")) && base.as_bytes()[3].is_ascii_digit())
}

/// True when `a` is a folder of `b` in ref terms (`nova` of `nova/x`). Loose
/// refs are files, so case does not count on Windows and macOS.
fn ref_parent(a: &str, b: &str) -> bool {
    b.len() > a.len() && b.as_bytes()[a.len()] == b'/' && b.as_bytes()[..a.len()].eq_ignore_ascii_case(a.as_bytes())
}

/// True when git cannot add a branch `name` next to `existing`: the same name,
/// or one is a folder of the other (`nova` blocks `nova/x`, `nova/x/y` blocks `nova/x`).
fn clashes(existing: &[String], name: &str) -> bool {
    existing.iter().any(|b| b.eq_ignore_ascii_case(name) || ref_parent(b, name) || ref_parent(name, b))
}

/// Picks `name`, or `name-2`, `name-3`… when it clashes with a branch. When a
/// branch is a folder of `name` (`nova` for `nova/x`), no suffix helps, so the
/// slashes become dashes (`nova-x`).
pub fn unique_branch(existing: &[String], name: &str) -> String {
    let name = if existing.iter().any(|b| ref_parent(b, name)) { name.replace('/', "-") } else { name.to_string() };
    if !clashes(existing, &name) {
        return name;
    }
    (2..).map(|i| format!("{name}-{i}")).find(|n| !clashes(existing, n)).unwrap()
}

pub fn local_branches(repo: &Path) -> Result<Vec<String>, String> {
    let mut c = git(repo);
    c.args(["for-each-ref", "--format=%(refname:short)", "refs/heads"]);
    let out = run(c)?;
    Ok(String::from_utf8_lossy(&out).lines().map(|l| l.trim().to_string()).filter(|l| !l.is_empty()).collect())
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Branches {
    pub branches: Vec<String>,
    pub current: Option<String>,
    /// The repo's default branch (origin/HEAD, else main or master), when known.
    /// With a detached HEAD and neither of those, the commit id HEAD is at.
    pub default: Option<String>,
    /// No commit yet: a worktree has nothing to start from.
    pub unborn: bool,
}

/// The commit id HEAD is at, or None when the repository has no commit yet.
fn head_commit(repo: &Path) -> Option<String> {
    let mut c = git(repo);
    c.args(["rev-parse", "--verify", "-q", "HEAD^{commit}"]);
    run(c).ok().map(|o| String::from_utf8_lossy(&o).trim().to_string()).filter(|s| !s.is_empty())
}

pub fn branches(repo: &Path) -> Result<Branches, String> {
    let branches = local_branches(repo)?;
    let head = head_commit(repo);
    // Only a branch that exists: not "detached at 1a2b3c4" (git::branch says that
    // for display, it is no ref) and not the name of a branch with no commit yet.
    let mut c = git(repo);
    c.args(["symbolic-ref", "--quiet", "--short", "HEAD"]);
    let current = run(c).ok().map(|o| String::from_utf8_lossy(&o).trim().to_string()).filter(|b| branches.contains(b));
    let mut c = git(repo);
    c.args(["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]);
    let origin = run(c).ok().map(|o| String::from_utf8_lossy(&o).trim().trim_start_matches("origin/").to_string()).filter(|s| !s.is_empty());
    let default = origin
        .filter(|d| branches.contains(d))
        .or_else(|| ["main", "master"].iter().map(|s| s.to_string()).find(|d| branches.contains(d)))
        .or_else(|| current.clone())
        .or_else(|| head.clone());
    Ok(Branches { branches, current, default, unborn: head.is_none() })
}

/// `<data>/wt/<hash>`: one folder per repo for new worktrees, kept short so
/// that deep paths in the repo still fit.
pub fn repo_dir(data: &Path, repo: &Path) -> PathBuf {
    let key = repo.to_string_lossy().replace('\\', "/").to_lowercase();
    data.join(ROOTS[0]).join(format!("{:08x}", crate::chats::fnv(&key) as u32))
}

/// True for a worktree folder NovaCode made: at least two levels inside one of
/// its roots, with no `..`. The hash in the path is not checked, so a session
/// keeps working after the root moved or the project folder did.
pub fn owned(data: &Path, path: &Path) -> bool {
    path.is_absolute()
        && !path.components().any(|c| matches!(c, Component::ParentDir | Component::CurDir))
        && ROOTS.iter().any(|r| path.strip_prefix(data.join(r)).map(|rest| rest.components().count() >= 2).unwrap_or(false))
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Created {
    pub path: String,
    pub branch: String,
    pub base: String,
    /// Ignored files copied in by the environment's patterns; empty unless the caller copies.
    pub copied: crate::copyfiles::Copied,
}

/// Creates a worktree on a new branch `wanted` (made unique) from `base`.
pub fn create(data: &Path, repo: &Path, wanted: &str, base: &str) -> Result<Created, String> {
    if !crate::git::is_repo(repo)? {
        return Err("this folder is not a git repository, so it cannot have worktrees".into());
    }
    if base.is_empty() || base.starts_with('-') || wanted.starts_with('-') {
        return Err("bad branch name".into());
    }
    if head_commit(repo).is_none() {
        return Err("this repository has no commit yet, so a worktree has nothing to start from: make a first commit, or run the session in this folder".into());
    }
    let mut c = git(repo);
    c.args(["rev-parse", "--verify", "-q", &format!("{base}^{{commit}}")]);
    if run(c).is_err() {
        return Err(format!("{base} is not a branch or commit in this repository"));
    }
    // One at a time: parallel sessions would pick the same free name and folder,
    // and the cleanup of a failed add must never touch another session's.
    static ONE: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _one = ONE.lock().unwrap_or_else(|e| e.into_inner());
    let existing = local_branches(repo)?;
    // Clashes are checked here, so the branch git makes below never fails on its name.
    let branch = unique_branch(&existing, wanted);
    let dir = repo_dir(data, repo);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    // The last part of the branch only (`add-thing` for `nova/add-thing`), to keep the path short.
    let leaf = branch.rsplit('/').next().unwrap_or(&branch).to_string();
    let mut path = dir.join(&leaf);
    let mut n = 2;
    while path.exists() {
        path = dir.join(format!("{leaf}-{n}"));
        n += 1;
    }
    let mut c = wgit(repo);
    // No upstream: cut from origin/main, the branch would track it and read as pushed.
    c.args(["worktree", "add", "--no-track", "-b"]).arg(&branch).arg(&path).arg(base);
    if let Err(e) = run(c) {
        discard_failed(repo, &path, &branch);
        return Err(e);
    }
    Ok(Created { path: path.to_string_lossy().into_owned(), branch, base: base.to_string(), copied: Default::default() })
}

/// After a failed `worktree add`: git made the branch before it checked out the
/// files, and may have left part of the folder. Both are new and hold nothing
/// of the user's, so both go.
fn discard_failed(repo: &Path, path: &Path, branch: &str) {
    let mut c = wgit(repo);
    c.args(["worktree", "remove", "--force"]).arg(path);
    let _ = run(c);
    let _ = std::fs::remove_dir_all(path);
    prune(repo);
    let mut c = wgit(repo);
    c.args(["branch", "-D", branch]);
    let _ = run(c);
}

fn prune(repo: &Path) {
    let mut c = wgit(repo);
    c.args(["worktree", "prune"]);
    let _ = run(c);
}

/// Uncommitted changes (tracked or untracked) in a worktree, its submodules too
/// whatever `.gitmodules` says to ignore: removing the worktree removes them.
pub fn dirty(path: &Path) -> Result<bool, String> {
    // Plain git counts a file past 260 characters as deleted.
    let mut c = wgit(path);
    c.args(["status", "--porcelain", "--ignore-submodules=none"]);
    Ok(!run(c)?.is_empty())
}

/// Folders that tools fill, besides the ones that start with a dot.
const MADE: &[&str] = &["node_modules", "target", "dist", "build", "out", "bin", "obj", "coverage", "venv", "env", "vendor", "__pycache__", "logs", "tmp", "temp", "pods"];

/// Files and folders git ignores that removing a worktree would lose: no build output, and no
/// file that is the same in the project (NovaCode copied those from there).
pub fn ignored_work(path: &Path, project: &Path) -> Result<Vec<String>, String> {
    let mut c = wgit(path);
    c.args(["status", "--porcelain", "-z", "--ignored", "--ignore-submodules=all"]);
    let out = run(c)?;
    let out = String::from_utf8_lossy(&out);
    let mut names: Vec<String> = out.split('\0').filter_map(|l| l.strip_prefix("!! ")).filter(|n| !made(n) && !same_files(&path.join(n), &project.join(n))).map(String::from).collect();
    names.sort();
    Ok(names)
}

fn made(name: &str) -> bool {
    let last = name.trim_end_matches('/').rsplit('/').next().unwrap_or_default().to_lowercase();
    if name.ends_with('/') {
        return last.starts_with('.') || MADE.contains(&last.as_str()) || last.ends_with(".egg-info");
    }
    matches!(last.as_str(), ".ds_store" | "thumbs.db" | "desktop.ini") || matches!(last.rsplit_once('.'), Some((_, "log" | "pyc" | "tsbuildinfo" | "pid" | "tmp")))
}

/// The same bytes in both places, for a folder in every file of it.
fn same_files(a: &Path, b: &Path) -> bool {
    let (Ok(x), Ok(y)) = (std::fs::symlink_metadata(a), std::fs::symlink_metadata(b)) else { return false };
    if x.is_dir() && y.is_dir() {
        return std::fs::read_dir(a).is_ok_and(|d| d.flatten().all(|e| same_files(&e.path(), &b.join(e.file_name()))));
    }
    x.is_file() && y.is_file() && x.len() == y.len() && x.len() < 8 << 20 && matches!((std::fs::read(a), std::fs::read(b)), (Ok(p), Ok(q)) if p == q)
}

/// True when no submodule in the worktree has a commit that is on no remote.
/// Any doubt (git fails) counts as unpushed.
fn submodules_pushed(path: &Path) -> bool {
    let mut c = wgit(path);
    c.args(["submodule", "foreach", "--quiet", "--recursive", "git log --oneline -1 HEAD --branches --not --remotes"]);
    matches!(run(c), Ok(out) if String::from_utf8_lossy(&out).trim().is_empty())
}

/// A path as git and Windows may both spell it: for comparing, not for use.
fn same_path(a: &Path, b: &Path) -> bool {
    if let (Ok(x), Ok(y)) = (std::fs::canonicalize(a), std::fs::canonicalize(b)) {
        return x == y;
    }
    let norm = |p: &Path| {
        let s = p.to_string_lossy().replace('\\', "/");
        let s = s.trim_start_matches("//?/").trim_end_matches('/').to_string();
        if cfg!(any(windows, target_os = "macos")) { s.to_lowercase() } else { s }
    };
    norm(a) == norm(b)
}

/// The worktrees git lists for `repo`, each with the branch it has out.
fn worktree_list(repo: &Path) -> Result<Vec<(PathBuf, Option<String>)>, String> {
    let mut c = git(repo);
    c.args(["worktree", "list", "--porcelain"]);
    let out = run(c)?;
    let mut v: Vec<(PathBuf, Option<String>)> = Vec::new();
    for l in String::from_utf8_lossy(&out).lines() {
        if let Some(w) = l.strip_prefix("worktree ") {
            v.push((PathBuf::from(w), None));
        } else if let (Some(b), Some(last)) = (l.strip_prefix("branch refs/heads/"), v.last_mut()) {
            last.1 = Some(b.to_string());
        }
    }
    Ok(v)
}

/// The repo's record of the worktree at `path`: None when git does not list it,
/// else the branch it has out. Read from the repo, so it still answers once the
/// folder's own `.git` is gone.
fn listed(repo: &Path, path: &Path) -> Result<Option<Option<String>>, String> {
    Ok(worktree_list(repo)?.into_iter().find(|(w, _)| same_path(w, path)).map(|(_, b)| b))
}

/// After `git worktree remove` failed: true when the folder is gone or could be
/// cleared, and git no longer lists it. Unforced, only an empty leftover goes
/// (a shell that is still exiting can hold the folder a moment after git let go).
/// Forced, the user chose to remove the folder whatever is in it: what a half
/// done removal left (its `.git` file may be gone, so git refuses it) is
/// deleted here, and prune drops git's record of it.
fn leftover_cleared(repo: &Path, path: &Path, force: bool) -> bool {
    let still = !matches!(listed(repo, path), Ok(None));
    if still && !force {
        return false;
    }
    for wait in [0u64, 300, 800, 1500] {
        std::thread::sleep(std::time::Duration::from_millis(wait));
        if !path.exists() {
            break;
        }
        let empty = std::fs::read_dir(path).map(|mut d| d.next().is_none()).unwrap_or(false);
        if empty && std::fs::remove_dir(path).is_ok() {
            break;
        }
        if force && !empty && std::fs::remove_dir_all(path).is_ok() {
            break;
        }
    }
    if path.exists() {
        return false;
    }
    if still {
        prune(repo);
        return matches!(listed(repo, path), Ok(None));
    }
    true
}

/// Removes a worktree; `force` drops uncommitted changes. The branch is
/// deleted only when it is fully merged (`git branch -d`), so no commit is lost.
pub fn remove(repo: &Path, path: &Path, force: bool) -> Result<(), String> {
    let branch = match listed(repo, path) {
        Ok(Some(b)) => b,
        _ => crate::git::branch(path).filter(|b| !b.starts_with("detached at ")),
    };
    let attempt = |force: bool| {
        let mut c = wgit(repo);
        c.args(["worktree", "remove"]);
        if force {
            c.arg("--force");
        }
        c.arg(path);
        run(c)
    };
    let mut res = attempt(force);
    // git never removes a worktree with a submodule in it without --force, even
    // a clean one. With nothing uncommitted and every submodule commit pushed,
    // --force loses nothing (the submodule's repository goes with the worktree).
    if res.is_err() && !force && dirty(path) == Ok(false) && submodules_pushed(path) {
        res = attempt(true);
    }
    if let Err(e) = res {
        if !leftover_cleared(repo, path, force) {
            // Forced and still there: a program holds a file in it.
            if force && path.exists() {
                return Err(format!("{e}\nA program may still have a file in {} open: close it, then try again", path.display()));
            }
            return Err(e);
        }
    }
    if let Some(b) = branch {
        let mut d = wgit(repo);
        d.args(["branch", "-d", &b]);
        let _ = run(d);
    }
    prune(repo);
    Ok(())
}

/// The removal a session asks for, of a folder NovaCode made. When the project
/// folder is gone (moved or deleted), git cannot remove the worktree from there:
/// forced (the user chose to remove the folder anyway), only the folder goes.
pub fn remove_session(data: &Path, repo: &Path, path: &Path, force: bool) -> Result<(), String> {
    if !owned(data, path) {
        return Err("that folder is not a NovaCode worktree".into());
    }
    let here = repo.is_dir();
    if !path.exists() {
        if here {
            prune(repo);
        }
        return Ok(());
    }
    if !here {
        if !force {
            return Err(format!("the project folder {} is gone. If you moved it, open it from its new place and its sessions follow it", repo.display()));
        }
        return match std::fs::remove_dir_all(path) {
            Err(e) if path.exists() => Err(format!("could not remove {}: {e}", path.display())),
            _ => Ok(()),
        };
    }
    remove(repo, path, force)
}

/// The project folder moved: git's records of its worktrees moved with it, but
/// each worktree's `.git` file still points at the old place. For the pairs of
/// (old project, worktree) whose old project is gone and whose worktree this repo
/// lists, `git worktree repair` points them back here. Returns the worktrees
/// that work again. A worktree whose old project still exists is left alone:
/// that repo was copied, not moved.
pub fn reconnect(repo: &Path, items: &[(PathBuf, PathBuf)]) -> Vec<PathBuf> {
    let gone: Vec<&PathBuf> = items.iter().filter(|(old, w)| !old.exists() && w.is_dir()).map(|(_, w)| w).collect();
    if gone.is_empty() {
        return Vec::new();
    }
    let Ok(list) = worktree_list(repo) else { return Vec::new() };
    let mine: Vec<&PathBuf> = gone.into_iter().filter(|w| list.iter().any(|(l, _)| same_path(l, w))).collect();
    if mine.is_empty() {
        return Vec::new();
    }
    let mut c = wgit(repo);
    c.args(["worktree", "repair"]).args(&mine);
    let _ = run(c);
    mine.into_iter().filter(|w| crate::git::is_repo(w) == Ok(true)).cloned().collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn repo() -> tempfile::TempDir {
        let t = tempfile::tempdir().unwrap();
        let r = t.path();
        let g = |args: &[&str]| {
            let mut c = git(r);
            c.args(args);
            run(c).unwrap();
        };
        g(&["init", "-q", "-b", "main"]);
        fs::write(r.join("a.txt"), "a\n").unwrap();
        g(&["add", "."]);
        g(&["-c", "user.name=t", "-c", "user.email=t@t.invalid", "commit", "-qm", "init"]);
        t
    }

    /// The uninstaller asks before it deletes sessions, so it has to know every folder they live in.
    #[test]
    fn the_uninstaller_knows_every_worktree_folder() {
        let hook = include_str!("../windows/hooks.nsh");
        for r in ROOTS {
            assert!(hook.contains(&format!("${{BUNDLEID}}\\{r}")), "{r}");
        }
    }

    #[test]
    fn slugs_and_unique_names() {
        assert_eq!(slug("Add rate limiting to login, please!"), "rate-limiting-login");
        assert_eq!(slug("In the habit tracker, the color swatches next to the list"), "habit-tracker-color-swatches-next");
        assert_eq!(slug("Add"), "add");
        assert_eq!(slug("the a an"), "the-a-an");
        assert_eq!(slug("   ???  "), "session");
        assert_eq!(slug("Fix the ÜBER bug"), "fix-ber-bug");
        assert!(slug(&"word ".repeat(30)).len() <= 40);
        let ex = vec!["nova/x".to_string(), "nova/x-2".to_string()];
        assert_eq!(unique_branch(&ex, "nova/x"), "nova/x-3");
        assert_eq!(unique_branch(&ex, "nova/y"), "nova/y");
    }

    #[test]
    fn branch_names_that_clash_as_folders_are_avoided() {
        // `nova` is a branch, so no `nova/...` can be: the slash goes.
        let ex = vec!["nova".to_string(), "nova-x".to_string()];
        assert_eq!(unique_branch(&ex, "nova/x"), "nova-x-2");
        assert_eq!(unique_branch(&["Nova".to_string()], "nova/x"), "nova-x");
        // `nova/x/y` is a branch, so `nova/x` cannot be.
        assert_eq!(unique_branch(&["nova/x/y".to_string()], "nova/x"), "nova/x-2");
        assert_eq!(unique_branch(&["NOVA/X".to_string()], "nova/x"), "nova/x-2");
        assert_eq!(unique_branch(&["nova/xy".to_string(), "nov".to_string()], "nova/x"), "nova/x");
        // And git takes the name it is given.
        let r = repo();
        let data = tempfile::tempdir().unwrap();
        let mut c = git(r.path());
        c.args(["branch", "nova"]);
        run(c).unwrap();
        let w = create(data.path(), r.path(), "nova/x", "main").unwrap();
        assert_eq!(w.branch, "nova-x");
        assert_eq!(crate::git::branch(Path::new(&w.path)).as_deref(), Some("nova-x"));
    }

    #[test]
    fn an_empty_leftover_folder_is_cleared() {
        let r = repo();
        let data = tempfile::tempdir().unwrap();
        let w = create(data.path(), r.path(), "nova/left", "main").unwrap();
        let p = PathBuf::from(&w.path);
        // git dropped the worktree, but the folder stayed behind (a shell held it).
        let mut c = git(r.path());
        c.args(["worktree", "remove", "--force"]).arg(&p);
        run(c).unwrap();
        std::fs::create_dir_all(&p).unwrap();
        remove(r.path(), &p, false).unwrap();
        assert!(!p.exists());
        // A folder with files that git does not know is not touched.
        std::fs::create_dir_all(&p).unwrap();
        std::fs::write(p.join("keep.txt"), "x").unwrap();
        assert!(remove(r.path(), &p, false).is_err());
        assert!(p.join("keep.txt").exists());
        // Forced (the user chose to discard), such debris goes as well.
        remove(r.path(), &p, true).unwrap();
        assert!(!p.exists());
    }

    #[test]
    fn detached_and_unborn_heads_give_refs_git_takes() {
        let r = repo();
        let g = |args: &[&str]| {
            let mut c = git(r.path());
            c.args(args);
            String::from_utf8_lossy(&run(c).unwrap()).trim().to_string()
        };
        // Detached, and no main or master to fall back on: the commit id.
        g(&["branch", "-m", "main", "trunk"]);
        let sha = g(&["rev-parse", "HEAD"]);
        g(&["checkout", "-q", "--detach"]);
        let b = branches(r.path()).unwrap();
        assert_eq!((b.current.as_deref(), b.default.as_deref(), b.unborn), (None, Some(sha.as_str()), false));
        let data = tempfile::tempdir().unwrap();
        let w = create(data.path(), r.path(), "nova/x", b.default.as_deref().unwrap()).unwrap();
        assert!(Path::new(&w.path).join("a.txt").is_file());
        // The display text is never taken as a ref.
        let e = create(data.path(), r.path(), "nova/y", &crate::git::branch(r.path()).unwrap()).unwrap_err();
        assert!(e.contains("is not a branch or commit"), "{e}");

        // No commit yet: said plainly, before git fails on "main".
        let u = tempfile::tempdir().unwrap();
        let mut c = git(u.path());
        c.args(["init", "-q", "-b", "main"]);
        run(c).unwrap();
        let b = branches(u.path()).unwrap();
        assert!(b.unborn);
        assert_eq!(b.current, None);
        let e = create(data.path(), u.path(), "nova/x", "main").unwrap_err();
        assert!(e.contains("no commit yet"), "{e}");
    }

    /// Commits a file at `rel` without making it on disk (it may not fit there).
    fn commit_path(r: &Path, rel: &str) {
        let g = |args: &[&str]| {
            let mut c = git(r);
            c.args(args);
            String::from_utf8_lossy(&run(c).unwrap()).trim().to_string()
        };
        let blob = g(&["hash-object", "-w", "a.txt"]);
        g(&["update-index", "--add", "--cacheinfo", &format!("100644,{blob},{rel}")]);
        g(&["-c", "user.name=t", "-c", "user.email=t@t.invalid", "commit", "-qm", "deep"]);
    }

    #[test]
    fn deep_paths_fit_and_a_failed_create_leaves_no_branch() {
        let r = repo();
        let data = tempfile::tempdir().unwrap();
        // Past 260 characters once it sits in the worktree folder.
        let deep = format!("{}/{}/{}.txt", "d".repeat(100), "e".repeat(100), "f".repeat(80));
        commit_path(r.path(), &deep);
        let w = create(data.path(), r.path(), "nova/deep-thing", "main").unwrap();
        let p = PathBuf::from(&w.path);
        assert!(p.join(&deep).is_file());
        assert!(p.starts_with(data.path().join("wt")));
        assert_eq!(p.file_name().unwrap(), "deep-thing");
        assert!(!dirty(&p).unwrap());
        remove(r.path(), &p, false).unwrap();
        assert!(!p.exists());
        // A one-word message can be a name Windows keeps for devices: no file,
        // ref or folder can have it.
        for dev in ["con", "Nul", "aux", "com1", "lpt9"] {
            assert!(!device_name(&slug(dev)), "{dev}");
            let w = create(data.path(), r.path(), &format!("nova/{}", slug(dev)), "main").unwrap();
            let p = PathBuf::from(&w.path);
            assert!(p.join("a.txt").is_file(), "{dev}");
            remove(r.path(), &p, false).unwrap();
        }

        // A name no file system takes: git made the branch, then the checkout failed.
        commit_path(r.path(), &format!("{}.txt", "n".repeat(300)));
        assert!(create(data.path(), r.path(), "nova/broken", "main").is_err());
        assert!(!local_branches(r.path()).unwrap().contains(&"nova/broken".to_string()));
        assert!(!repo_dir(data.path(), r.path()).join("broken").exists());
        let mut c = git(r.path());
        c.args(["worktree", "list", "--porcelain"]);
        assert_eq!(String::from_utf8_lossy(&run(c).unwrap()).matches("worktree ").count(), 1);
    }

    #[test]
    fn a_half_removed_worktree_goes_once_the_user_confirms() {
        let r = repo();
        let data = tempfile::tempdir().unwrap();
        let w = create(data.path(), r.path(), "nova/half", "main").unwrap();
        let p = PathBuf::from(&w.path);
        fs::write(p.join("b.txt"), "b\n").unwrap();
        // What a removal stopped by a held file leaves: the .git file went first.
        fs::remove_file(p.join(".git")).unwrap();
        let e = remove(r.path(), &p, true);
        assert!(e.is_ok(), "{e:?}");
        assert!(!p.exists());
        assert_eq!(listed(r.path(), &p), Ok(None));
        // The branch came from the repo's list, and it was merged, so it went too.
        assert!(!local_branches(r.path()).unwrap().contains(&"nova/half".to_string()));

        // Not forced, a broken worktree with files is left for the user to decide.
        let w = create(data.path(), r.path(), "nova/half", "main").unwrap();
        let p = PathBuf::from(&w.path);
        fs::remove_file(p.join(".git")).unwrap();
        assert!(remove(r.path(), &p, false).is_err());
        assert!(p.join("a.txt").is_file());
    }

    #[cfg(windows)]
    #[test]
    fn a_held_file_is_named_and_the_worktree_goes_once_it_is_closed() {
        use std::os::windows::fs::OpenOptionsExt;
        let r = repo();
        let data = tempfile::tempdir().unwrap();
        let w = create(data.path(), r.path(), "nova/held", "main").unwrap();
        let p = PathBuf::from(&w.path);
        fs::write(p.join("z.txt"), "z\n").unwrap();
        let held = fs::OpenOptions::new().read(true).share_mode(0).open(p.join("z.txt")).unwrap();
        let e = remove(r.path(), &p, true).unwrap_err();
        assert!(e.contains("may still have a file"), "{e}");
        drop(held);
        remove(r.path(), &p, true).unwrap();
        assert!(!p.exists());
        assert_eq!(listed(r.path(), &p), Ok(None));
    }

    #[test]
    fn a_moved_project_gets_its_worktrees_back() {
        let r = repo();
        let top = tempfile::tempdir().unwrap();
        let old = top.path().join("proj");
        fs::rename(r.path(), &old).unwrap();
        let data = tempfile::tempdir().unwrap();
        let w = create(data.path(), &old, "nova/moved", "main").unwrap();
        let p = PathBuf::from(&w.path);
        let new = top.path().join("proj-moved");
        fs::rename(&old, &new).unwrap();
        assert!(crate::git::is_repo(&p).is_err(), "the worktree should be cut off");
        // Another worktree, not this repo's, is not taken.
        let other = repo();
        let o = create(data.path(), other.path(), "nova/other", "main").unwrap();
        let items = vec![(old.clone(), p.clone()), (top.path().join("gone"), PathBuf::from(&o.path))];
        assert_eq!(reconnect(&new, &items), vec![p.clone()]);
        assert_eq!(crate::git::is_repo(&p), Ok(true));
        assert_eq!(crate::git::branch(&p).as_deref(), Some("nova/moved"));
        // A copy: the old project is still there, so nothing moves.
        let w2 = create(data.path(), &new, "nova/copied", "main").unwrap();
        assert!(reconnect(&new, &[(new.clone(), PathBuf::from(&w2.path))]).is_empty());
        remove_session(data.path(), &new, &p, false).unwrap();
        assert!(!p.exists());
        let _ = fs::rename(&new, r.path());
    }

    #[test]
    fn a_session_whose_project_is_gone_can_still_be_removed() {
        let r = repo();
        let top = tempfile::tempdir().unwrap();
        let proj = top.path().join("proj");
        fs::rename(r.path(), &proj).unwrap();
        let data = tempfile::tempdir().unwrap();
        let w = create(data.path(), &proj, "nova/orphan", "main").unwrap();
        let p = PathBuf::from(&w.path);
        fs::rename(&proj, top.path().join("elsewhere")).unwrap();
        let e = remove_session(data.path(), &proj, &p, false).unwrap_err();
        assert!(e.contains("is gone"), "{e}");
        assert!(p.exists());
        remove_session(data.path(), &proj, &p, true).unwrap();
        assert!(!p.exists());
        // Never a folder outside the worktree roots.
        let t = tempfile::tempdir().unwrap();
        assert!(remove_session(data.path(), &proj, t.path(), true).is_err());
        assert!(t.path().exists());
        let _ = fs::rename(top.path().join("elsewhere"), r.path());
    }

    #[test]
    fn a_clean_worktree_with_a_submodule_is_removed() {
        let sub = repo();
        let r = repo();
        let g = |dir: &Path, args: &[&str]| {
            let mut c = git(dir);
            c.args(["-c", "protocol.file.allow=always", "-c", "user.name=t", "-c", "user.email=t@t.invalid"]).args(args);
            run(c).unwrap();
        };
        g(r.path(), &["submodule", "add", "-q", &sub.path().to_string_lossy(), "lib"]);
        g(r.path(), &["commit", "-qm", "sub"]);
        let data = tempfile::tempdir().unwrap();
        let w = create(data.path(), r.path(), "nova/with-sub", "main").unwrap();
        let p = PathBuf::from(&w.path);
        g(&p, &["submodule", "update", "--init", "-q"]);
        assert!(p.join("lib").join("a.txt").is_file());
        assert!(!dirty(&p).unwrap());
        remove(r.path(), &p, false).unwrap();
        assert!(!p.exists());
        // A change inside the submodule counts as uncommitted, so nothing is forced past it.
        let w = create(data.path(), r.path(), "nova/with-sub", "main").unwrap();
        let p = PathBuf::from(&w.path);
        g(&p, &["submodule", "update", "--init", "-q"]);
        fs::write(p.join("lib").join("a.txt"), "changed\n").unwrap();
        assert!(dirty(&p).unwrap());
        assert!(remove(r.path(), &p, false).is_err());
        assert!(p.join("lib").join("a.txt").is_file());
        // A submodule commit that is on no remote, with the pointer committed: clean, but
        // forcing would delete the only copy, so it is not forced either.
        g(&p.join("lib"), &["commit", "-qam", "local only"]);
        g(&p, &["commit", "-qam", "bump lib"]);
        assert!(!dirty(&p).unwrap());
        assert!(!submodules_pushed(&p));
        assert!(remove(r.path(), &p, false).is_err());
        assert!(p.join("lib").join("a.txt").is_file());
    }

    #[test]
    fn only_folders_inside_the_worktree_roots_are_owned() {
        let d = if cfg!(windows) { Path::new("C:\\data") } else { Path::new("/data") };
        assert!(owned(d, &d.join("wt").join("1a2b3c4d").join("x")));
        assert!(owned(d, &d.join("worktrees").join("nova-1a2b3c4d").join("x")));
        assert!(!owned(d, &d.join("wt").join("1a2b3c4d")));
        assert!(!owned(d, &d.join("wt")));
        assert!(!owned(d, &d.join("state").join("a").join("b")));
        assert!(!owned(d, &d.join("wt").join("..").join("state").join("x")));
        assert!(!owned(d, Path::new("wt/a/b")));
    }

    #[test]
    fn a_branch_cut_from_a_remote_base_has_no_upstream() {
        let r = repo();
        let mut c = git(r.path());
        c.args(["remote", "add", "origin"]).arg(r.path());
        run(c).unwrap();
        let mut c = git(r.path());
        c.args(["fetch", "-q", "origin"]);
        run(c).unwrap();
        let data = tempfile::tempdir().unwrap();
        let w = create(data.path(), r.path(), "nova/x", "origin/main").unwrap();
        let mut c = git(Path::new(&w.path));
        c.args(["rev-parse", "--abbrev-ref", "@{u}"]);
        assert!(run(c).is_err(), "the new branch tracks origin/main");
    }

    #[test]
    fn branch_prefixes_are_checked() {
        for ok in ["nova/", "", "ai-", "team/nova/"] {
            assert!(prefix_ok(ok), "{ok}");
        }
        for bad in ["nova", "/x/", "../", "a b/", "-x/", "x//", ".x/", "nova~/"] {
            assert!(!prefix_ok(bad), "{bad}");
        }
    }

    #[test]
    fn creates_lists_and_removes_worktrees() {
        let r = repo();
        let data = tempfile::tempdir().unwrap();
        let b = branches(r.path()).unwrap();
        assert_eq!(b.default.as_deref(), Some("main"));
        let w = create(data.path(), r.path(), "nova/add-thing", "main").unwrap();
        assert_eq!(w.branch, "nova/add-thing");
        let p = PathBuf::from(&w.path);
        assert!(p.join("a.txt").is_file());
        assert!(p.starts_with(data.path()));
        assert_eq!(crate::git::branch(&p).as_deref(), Some("nova/add-thing"));
        // A second session with the same first message gets its own branch and folder.
        let w2 = create(data.path(), r.path(), "nova/add-thing", "main").unwrap();
        assert_eq!(w2.branch, "nova/add-thing-2");
        assert_ne!(w2.path, w.path);

        assert!(!dirty(&p).unwrap());
        fs::write(p.join("new.txt"), "x").unwrap();
        assert!(dirty(&p).unwrap());
        // Without force, git refuses to drop the uncommitted file.
        assert!(remove(r.path(), &p, false).is_err());
        remove(r.path(), &p, true).unwrap();
        assert!(!p.exists());
        // The unmerged-but-empty branch was merged (same commit), so it is gone too.
        assert!(!local_branches(r.path()).unwrap().contains(&"nova/add-thing".to_string()));
    }

    #[test]
    fn names_ignored_files_that_a_delete_would_lose() {
        let r = repo();
        let data = tempfile::tempdir().unwrap();
        fs::write(r.path().join(".gitignore"), "*.db\n.env*\nnode_modules/\n.next/\ncerts/\nnotes/\n*.log\n").unwrap();
        for a in [vec!["add", "."], vec!["-c", "user.name=t", "-c", "user.email=t@t.invalid", "commit", "-qm", "ignore"]] {
            let mut c = git(r.path());
            c.args(a);
            run(c).unwrap();
        }
        let p = PathBuf::from(create(data.path(), r.path(), "nova/x", "main").unwrap().path);
        assert!(ignored_work(&p, r.path()).unwrap().is_empty());
        for (rel, text) in [(".env", "A=1"), ("certs/a.pem", "pem"), ("certs/old/b.pem", "pem")] {
            for root in [r.path(), &p] {
                fs::create_dir_all(root.join(rel).parent().unwrap()).unwrap();
                fs::write(root.join(rel), text).unwrap();
            }
        }
        for rel in ["node_modules/x/index.js", ".next/a.js", "run.log"] {
            fs::create_dir_all(p.join(rel).parent().unwrap()).unwrap();
            fs::write(p.join(rel), "x").unwrap();
        }
        assert!(ignored_work(&p, r.path()).unwrap().is_empty(), "copies and build output do not count");
        fs::write(p.join(".env"), "A=2").unwrap();
        fs::write(p.join("sonuç ı.db"), "rows").unwrap();
        fs::create_dir_all(p.join("notes")).unwrap();
        fs::write(p.join("notes").join("a.md"), "x").unwrap();
        fs::write(p.join("certs").join("new.pem"), "pem").unwrap();
        assert_eq!(ignored_work(&p, r.path()).unwrap(), [".env", "certs/", "notes/", "sonuç ı.db"]);
    }

    #[test]
    fn refuses_plain_folders_and_bad_names() {
        let t = tempfile::tempdir().unwrap();
        let data = tempfile::tempdir().unwrap();
        assert!(create(data.path(), t.path(), "nova/x", "main").is_err());
        let r = repo();
        assert!(create(data.path(), r.path(), "nova/x", "--upload-pack=evil").is_err());
    }
}
