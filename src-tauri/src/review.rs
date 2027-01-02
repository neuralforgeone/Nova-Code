//! Review, git side: one session's changed files, its test run, and a merge into
//! the base branch in the project folder. Every git call takes its paths after
//! `--`; nothing is built into a shell string except the user's test command.

use serde::Serialize;
use std::collections::{BTreeSet, HashMap};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Child, Stdio};
use std::sync::mpsc::{self, Receiver};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use crate::ship::{merge_base, session_folder};
use crate::util::{blocking, git, quiet_command, shell_command, run};

/// How long a test run may take before its process tree is killed.
pub const TEST_LIMIT: Duration = Duration::from_secs(10 * 60);

/// How long output is collected after a test run ends, for pipes a leftover process still holds open.
const PIPE_GRACE: Duration = Duration::from_secs(2);

/// The test runs in progress, by session folder, so Stop can reach them.
#[derive(Clone, Default)]
pub struct TestRuns(Arc<Mutex<HashMap<PathBuf, Arc<Mutex<Child>>>>>);

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum MergeResult {
    Merged { sha: String },
    Conflict { files: Vec<String> },
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TestRun {
    pub ok: bool,
    pub code: Option<i32>,
    pub tail: String,
    pub timed_out: bool,
}

/// A session's change against its base: files, line counts, and whether all of it is already in the base.
#[derive(Debug, Serialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ReviewChanges {
    pub files: Vec<String>,
    pub added: u32,
    pub removed: u32,
    pub merged: bool,
}

pub fn changes_against(root: &Path, base: &str) -> Result<ReviewChanges, String> {
    let mb = merge_base(root, base).ok_or_else(|| format!("no common history with {base}"))?;
    let mut c = git(root);
    c.args(["diff", "--numstat", "--no-renames", "-z", &mb, "--"]);
    let stats = crate::git::parse_numstat(&run(c)?);
    let mut out = ReviewChanges::default();
    let mut files = BTreeSet::new();
    for (path, (added, removed, _)) in stats {
        out.added += added;
        out.removed += removed;
        files.insert(path);
    }
    for f in crate::git::status(root)?.files.into_iter().filter(|f| f.x == '?') {
        out.added += f.added;
        files.insert(f.path);
    }
    out.merged = files.is_empty() && is_ancestor(root, "HEAD", base);
    out.files = files.into_iter().collect();
    Ok(out)
}

/// True when `ancestor` is `of` or one of its ancestors.
fn is_ancestor(root: &Path, ancestor: &str, of: &str) -> bool {
    let mut c = git(root);
    c.args(["merge-base", "--is-ancestor", ancestor, of]);
    run(c).is_ok()
}

fn nul_list(out: &[u8]) -> Vec<String> {
    String::from_utf8_lossy(out).split('\0').filter(|s| !s.is_empty()).map(str::to_string).collect()
}

fn rev(root: &Path, rev: &str) -> Option<String> {
    let mut c = git(root);
    c.args(["rev-parse", "--verify", "-q", rev]);
    run(c).ok().map(|o| String::from_utf8_lossy(&o).trim().to_string()).filter(|s| !s.is_empty())
}

/// Files with unresolved conflicts right now.
fn unmerged(root: &Path) -> Vec<String> {
    let mut c = git(root);
    c.args(["diff", "--name-only", "--diff-filter=U", "-z", "--"]);
    run(c).map(|o| nul_list(&o)).unwrap_or_default()
}

/// Files the branch adds or changes that exist as ignored files in the project folder: `status` does not
/// show them, and a merge would overwrite them.
fn ignored_in_the_way(root: &Path, from: &str) -> Result<Vec<String>, String> {
    let mut d = git(root);
    d.args(["diff", "--name-only", "--no-renames", "--diff-filter=AM", "-z", &format!("HEAD...{from}"), "--"]);
    let paths = nul_list(&run(d)?);
    if paths.is_empty() {
        return Ok(Vec::new());
    }
    let mut i = git(root);
    i.args(["ls-files", "--others", "--ignored", "--exclude-standard", "-z", "--"]).args(&paths);
    Ok(nul_list(&run(i)?))
}

fn valid_branch(root: &Path, name: &str) -> bool {
    let mut c = git(root);
    c.args(["check-ref-format", &format!("refs/heads/{name}")]);
    run(c).is_ok()
}

fn or_default(e: String) -> String {
    if e.is_empty() { "The merge failed.".to_string() } else { e }
}

/// Puts a clean repository back to `before` (only called when nothing was there to lose).
fn reset_to(root: &Path, before: &str) {
    let mut c = git(root);
    c.args(["reset", "-q", "--hard", before]);
    let _ = run(c);
    let mut s = git(root);
    s.args(["rev-parse", "--git-path", "SQUASH_MSG"]);
    if let Ok(o) = run(s) {
        let p = PathBuf::from(String::from_utf8_lossy(&o).trim());
        let _ = std::fs::remove_file(root.join(p));
    }
}

/// Merges `branch` (checked out in the session folder `session`) into `base`, which
/// the project folder `main` must have checked out. Refuses a dirty folder; on a
/// conflict leaves the repository as it was and lists the conflicting files.
pub fn merge_session(main: &Path, session: &Path, branch: &str, base: &str, squash: bool, title: &str) -> Result<MergeResult, String> {
    if !valid_branch(main, branch) || !valid_branch(main, base) {
        return Err("That is not a branch name.".into());
    }
    let cur = crate::git::branch(main).unwrap_or_default();
    if cur != base {
        return Err(format!("The project folder is on {cur}, not {base}. Switch it to {base} first."));
    }
    if crate::worktree::dirty(main)? {
        return Err("The project folder has uncommitted changes. Commit or stash them first.".into());
    }
    if crate::worktree::dirty(session)? {
        return Err(format!("{branch} has uncommitted changes. Commit them first."));
    }
    let from = format!("refs/heads/{branch}");
    if rev(main, &from).is_none() {
        return Err(format!("The branch {branch} is gone."));
    }
    let ignored = ignored_in_the_way(main, &from)?;
    if !ignored.is_empty() {
        return Err(format!("The merge would overwrite ignored files in the project folder: {}. Move or delete them first.", ignored.join(", ")));
    }
    let before = rev(main, "HEAD").ok_or("The project folder has no commit yet.")?;
    if squash {
        squash_into(main, &from, &before, branch, title)
    } else if is_ancestor(main, &before, &from) {
        fast_forward(main, &from)
    } else {
        merge_no_ff(main, &from, branch, title)
    }
}

/// The base has not moved since the branch was cut: the branch's commits just go on top.
fn fast_forward(main: &Path, from: &str) -> Result<MergeResult, String> {
    let mut c = git(main);
    c.args(["merge", "--ff-only", from]);
    run(c).map_err(or_default)?;
    Ok(MergeResult::Merged { sha: rev(main, "HEAD").unwrap_or_default() })
}

fn merge_message(branch: &str, title: &str) -> String {
    let title = title.trim();
    if title.is_empty() { format!("Merge {branch}") } else { format!("Merge {branch}: {title}") }
}

fn merge_no_ff(main: &Path, from: &str, branch: &str, title: &str) -> Result<MergeResult, String> {
    let mut c = git(main);
    c.args(["merge", "--no-ff", "-m", &merge_message(branch, title), from]);
    match run(c) {
        Ok(_) => Ok(MergeResult::Merged { sha: rev(main, "HEAD").unwrap_or_default() }),
        Err(e) => {
            let files = unmerged(main);
            let mut a = git(main);
            a.args(["merge", "--abort"]);
            let _ = run(a);
            if files.is_empty() {
                Err(or_default(e))
            } else {
                Ok(MergeResult::Conflict { files })
            }
        }
    }
}

fn squash_into(main: &Path, from: &str, before: &str, branch: &str, title: &str) -> Result<MergeResult, String> {
    let mut c = git(main);
    c.args(["merge", "--squash", from]);
    if let Err(e) = run(c) {
        let files = unmerged(main);
        reset_to(main, before);
        return if files.is_empty() { Err(or_default(e)) } else { Ok(MergeResult::Conflict { files }) };
    }
    let staged = git(main).args(["diff", "--cached", "--quiet"]).status().map(|s| s.success()).unwrap_or(false);
    if staged {
        reset_to(main, before);
        return Err(format!("{branch} has no changes to merge."));
    }
    let title = if title.trim().is_empty() { format!("Merge {branch}") } else { title.trim().to_string() };
    let mut m = git(main);
    m.args(["commit", "-q", "-m", &title]);
    if let Err(e) = run(m) {
        reset_to(main, before);
        return Err(or_default(e));
    }
    Ok(MergeResult::Merged { sha: rev(main, "HEAD").unwrap_or_default() })
}

/// Runs the project's test command in `folder`, through the shell, for at most `limit`.
/// Past it, or when Stop reaches the run, the process tree is killed.
pub fn run_tests(runs: &TestRuns, folder: &Path, command: &str, limit: Duration) -> Result<TestRun, String> {
    let cmd = command.trim();
    if cmd.is_empty() {
        return Err("No test command is set.".into());
    }
    let mut c = shell_command(cmd);
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        c.process_group(0);
    }
    c.current_dir(folder).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child = c.spawn().map_err(|e| format!("could not run the tests: {e}"))?;
    let out = drain(child.stdout.take());
    let err = drain(child.stderr.take());
    let child = Arc::new(Mutex::new(child));
    runs.0.lock().unwrap().insert(folder.to_path_buf(), child.clone());
    let started = Instant::now();
    let finished = loop {
        let status = child.lock().unwrap().try_wait();
        match status {
            Ok(Some(s)) => break Ok((Some(s), false)),
            Err(e) => break Err(format!("could not run the tests: {e}")),
            Ok(None) if started.elapsed() >= limit => {
                kill_run(&mut child.lock().unwrap());
                break Ok((None, true));
            }
            Ok(None) => thread::sleep(Duration::from_millis(50)),
        }
    };
    runs.0.lock().unwrap().remove(folder);
    let (status, timed_out) = finished?;
    let deadline = Instant::now() + PIPE_GRACE;
    let text = format!("{}\n{}", collect(&out, deadline), collect(&err, deadline));
    Ok(TestRun {
        ok: !timed_out && status.is_some_and(|s| s.success()),
        code: status.and_then(|s| s.code()),
        tail: tail_lines(&text, 40),
        timed_out,
    })
}

/// The end of a pipe's output. The sender goes when the pipe closes.
struct Printed {
    tail: Arc<Mutex<Vec<u8>>>,
    closed: Receiver<()>,
}

/// How much output is kept. Only its last lines are shown, and a test run can print gigabytes.
const KEEP: usize = 256 * 1024;

/// Reads a pipe on its own thread and keeps the end of it.
fn drain<R: Read + Send + 'static>(pipe: Option<R>) -> Printed {
    let (tx, closed) = mpsc::channel();
    let tail = Arc::new(Mutex::new(Vec::new()));
    let kept = tail.clone();
    thread::spawn(move || {
        let _open: mpsc::Sender<()> = tx;
        if let Some(mut p) = pipe {
            let mut buf = [0u8; 8192];
            while let Ok(n @ 1..) = p.read(&mut buf) {
                let mut k = kept.lock().unwrap();
                k.extend_from_slice(&buf[..n]);
                if k.len() > 2 * KEEP {
                    let old = k.len() - KEEP;
                    k.drain(..old);
                }
            }
        }
    });
    Printed { tail, closed }
}

/// What a pipe printed last, once it closes or `deadline` passes, whichever is first.
fn collect(p: &Printed, deadline: Instant) -> String {
    let _ = p.closed.recv_timeout(deadline.saturating_duration_since(Instant::now()));
    crate::util::strip_ansi(&String::from_utf8_lossy(&p.tail.lock().unwrap()))
}

/// Ends a test run and everything it started: its process group on Unix, its process tree on Windows.
fn kill_run(child: &mut Child) {
    #[cfg(windows)]
    {
        let _ = quiet_command("taskkill").args(["/PID", &child.id().to_string(), "/T", "/F"]).output();
    }
    #[cfg(unix)]
    {
        let _ = quiet_command("kill").args(["-KILL", "--", &format!("-{}", child.id())]).output();
    }
    let _ = child.kill();
    let _ = child.wait();
}

/// Kills the test run in `folder`, if one is going.
pub fn stop_tests(runs: &TestRuns, folder: &Path) {
    let child = runs.0.lock().unwrap().get(folder).cloned();
    if let Some(child) = child {
        kill_run(&mut child.lock().unwrap());
    }
}

/// The last `n` lines of `text`.
pub fn tail_lines(text: &str, n: usize) -> String {
    let lines: Vec<&str> = text.lines().collect();
    lines[lines.len().saturating_sub(n)..].join("\n")
}

#[tauri::command]
pub async fn review_changed_files(folder: String, base: String) -> Result<ReviewChanges, String> {
    let f = session_folder(&folder)?;
    blocking(move || changes_against(&f, &base)).await
}

#[tauri::command]
pub async fn review_merge(project: String, session: String, branch: String, base: String, squash: bool, title: String) -> Result<MergeResult, String> {
    let main = session_folder(&project)?;
    let s = session_folder(&session)?;
    blocking(move || merge_session(&main, &s, &branch, &base, squash, &title)).await
}

#[tauri::command]
pub async fn review_run_tests(runs: tauri::State<'_, TestRuns>, folder: String, command: String) -> Result<TestRun, String> {
    let f = session_folder(&folder)?;
    let runs = runs.inner().clone();
    blocking(move || run_tests(&runs, &f, &command, TEST_LIMIT)).await
}

#[tauri::command]
pub async fn review_stop_tests(runs: tauri::State<'_, TestRuns>, folder: String) -> Result<(), String> {
    let f = session_folder(&folder)?;
    let runs = runs.inner().clone();
    blocking(move || {
        stop_tests(&runs, &f);
        Ok(())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn g(dir: &Path, args: &[&str]) -> String {
        let mut c = git(dir);
        c.args(args);
        String::from_utf8_lossy(&run(c).unwrap()).into_owned()
    }

    fn repo() -> tempfile::TempDir {
        let t = tempfile::tempdir().unwrap();
        let r = t.path();
        g(r, &["init", "-q", "-b", "main"]);
        g(r, &["config", "user.name", "t"]);
        g(r, &["config", "user.email", "t@t.invalid"]);
        g(r, &["config", "core.autocrlf", "false"]);
        fs::write(r.join("a.txt"), "a\n").unwrap();
        fs::write(r.join("b.txt"), "b\n").unwrap();
        g(r, &["add", "."]);
        g(r, &["commit", "-qm", "init"]);
        t
    }

    /// Branch `nova/x` with one commit that writes `text` to `file`, checked out in its own worktree.
    fn add_session(main: &Path, file: &str, text: &str) -> tempfile::TempDir {
        g(main, &["branch", "nova/x"]);
        let wt = tempfile::tempdir().unwrap();
        g(main, &["worktree", "add", "-q", wt.path().to_str().unwrap(), "nova/x"]);
        fs::write(wt.path().join(file), text).unwrap();
        g(wt.path(), &["commit", "-qam", "session"]);
        wt
    }

    fn status(dir: &Path) -> String {
        g(dir, &["status", "--porcelain"])
    }

    fn head(dir: &Path) -> String {
        g(dir, &["rev-parse", "HEAD"]).trim().to_string()
    }

    fn parents(dir: &Path) -> usize {
        g(dir, &["rev-list", "--parents", "-n1", "HEAD"]).split_whitespace().count() - 1
    }

    #[test]
    fn changes_cover_commits_uncommitted_and_new_files() {
        let main = repo();
        let wt = add_session(main.path(), "a.txt", "changed\n");
        fs::write(wt.path().join("b.txt"), "edited\n").unwrap();
        fs::write(wt.path().join("c.txt"), "new\n").unwrap();
        let c = changes_against(wt.path(), "main").unwrap();
        assert_eq!(c.files, vec!["a.txt", "b.txt", "c.txt"]);
        assert_eq!((c.added, c.removed), (3, 2));
        assert!(!c.merged);
    }

    #[test]
    fn changes_empty_without_changes() {
        let main = repo();
        g(main.path(), &["branch", "nova/x"]);
        let c = changes_against(main.path(), "main").unwrap();
        assert!(c.files.is_empty());
        assert_eq!((c.added, c.removed), (0, 0));
        assert!(c.merged);
    }

    #[test]
    fn work_that_is_not_committed_is_not_merged() {
        let main = repo();
        let wt = add_session(main.path(), "a.txt", "x\n");
        merge_session(main.path(), wt.path(), "nova/x", "main", false, "Add x").unwrap();
        fs::write(wt.path().join("b.txt"), "more\n").unwrap();
        let c = changes_against(wt.path(), "main").unwrap();
        assert_eq!(c.files, vec!["b.txt"]);
        assert!(!c.merged);
    }

    #[test]
    fn merge_without_ff_makes_a_merge_commit() {
        let main = repo();
        let wt = add_session(main.path(), "a.txt", "x\n");
        fs::write(main.path().join("b.txt"), "main\n").unwrap();
        g(main.path(), &["commit", "-qam", "main side"]);
        let r = merge_session(main.path(), wt.path(), "nova/x", "main", false, "Add x").unwrap();
        assert!(matches!(r, MergeResult::Merged { .. }));
        assert_eq!(parents(main.path()), 2);
        assert_eq!(g(main.path(), &["log", "-1", "--format=%s"]).trim(), "Merge nova/x: Add x");
        assert_eq!(fs::read_to_string(main.path().join("a.txt")).unwrap(), "x\n");
        assert_eq!(status(main.path()), "");
    }

    #[test]
    fn merge_without_a_title_names_the_branch() {
        let main = repo();
        let wt = add_session(main.path(), "a.txt", "x\n");
        fs::write(main.path().join("b.txt"), "main\n").unwrap();
        g(main.path(), &["commit", "-qam", "main side"]);
        merge_session(main.path(), wt.path(), "nova/x", "main", false, "  ").unwrap();
        assert_eq!(g(main.path(), &["log", "-1", "--format=%s"]).trim(), "Merge nova/x");
    }

    #[test]
    fn merge_fast_forwards_when_the_base_has_not_moved() {
        let main = repo();
        let wt = add_session(main.path(), "a.txt", "x\n");
        let branch_tip = g(main.path(), &["rev-parse", "nova/x"]).trim().to_string();
        let r = merge_session(main.path(), wt.path(), "nova/x", "main", false, "Add x").unwrap();
        assert_eq!(r, MergeResult::Merged { sha: branch_tip.clone() });
        assert_eq!(head(main.path()), branch_tip);
        assert_eq!(parents(main.path()), 1);
        assert_eq!(fs::read_to_string(main.path().join("a.txt")).unwrap(), "x\n");
        assert_eq!(status(main.path()), "");
    }

    #[test]
    fn merged_branch_reports_merged_with_no_changes() {
        let main = repo();
        let wt = add_session(main.path(), "a.txt", "x\n");
        merge_session(main.path(), wt.path(), "nova/x", "main", false, "Add x").unwrap();
        let c = changes_against(wt.path(), "main").unwrap();
        assert!(c.merged);
        assert!(c.files.is_empty());
        assert_eq!((c.added, c.removed), (0, 0));
    }

    #[test]
    fn squash_makes_one_commit_with_the_title() {
        let main = repo();
        let wt = add_session(main.path(), "a.txt", "x\n");
        let r = merge_session(main.path(), wt.path(), "nova/x", "main", true, "Add x").unwrap();
        assert!(matches!(r, MergeResult::Merged { .. }));
        assert_eq!(parents(main.path()), 1);
        assert_eq!(g(main.path(), &["log", "-1", "--format=%s"]).trim(), "Add x");
        assert_eq!(status(main.path()), "");
    }

    #[test]
    fn conflict_aborts_and_leaves_the_repo_clean() {
        let main = repo();
        let wt = add_session(main.path(), "a.txt", "session\n");
        fs::write(main.path().join("a.txt"), "main\n").unwrap();
        g(main.path(), &["commit", "-qam", "main side"]);
        let before = head(main.path());
        let r = merge_session(main.path(), wt.path(), "nova/x", "main", false, "Add x").unwrap();
        assert_eq!(r, MergeResult::Conflict { files: vec!["a.txt".into()] });
        assert_eq!(head(main.path()), before);
        assert_eq!(status(main.path()), "");
        assert!(!main.path().join(".git").join("MERGE_HEAD").exists());
    }

    #[test]
    fn squash_conflict_leaves_the_repo_clean() {
        let main = repo();
        let wt = add_session(main.path(), "a.txt", "session\n");
        fs::write(main.path().join("a.txt"), "main\n").unwrap();
        g(main.path(), &["commit", "-qam", "main side"]);
        let before = head(main.path());
        let r = merge_session(main.path(), wt.path(), "nova/x", "main", true, "Add x").unwrap();
        assert_eq!(r, MergeResult::Conflict { files: vec!["a.txt".into()] });
        assert_eq!(head(main.path()), before);
        assert_eq!(status(main.path()), "");
        assert!(!main.path().join(".git").join("SQUASH_MSG").exists());
    }

    #[test]
    fn refuses_a_dirty_project_folder() {
        let main = repo();
        let wt = add_session(main.path(), "a.txt", "x\n");
        fs::write(main.path().join("b.txt"), "dirty\n").unwrap();
        let e = merge_session(main.path(), wt.path(), "nova/x", "main", false, "Add x").unwrap_err();
        assert!(e.contains("uncommitted"), "{e}");
        assert_eq!(fs::read_to_string(main.path().join("b.txt")).unwrap(), "dirty\n");
    }

    #[test]
    fn refuses_a_project_folder_on_another_branch() {
        let main = repo();
        let wt = add_session(main.path(), "a.txt", "x\n");
        g(main.path(), &["checkout", "-q", "-b", "other"]);
        let e = merge_session(main.path(), wt.path(), "nova/x", "main", false, "Add x").unwrap_err();
        assert!(e.contains("other"), "{e}");
    }

    #[test]
    fn refuses_a_dirty_session_folder() {
        let main = repo();
        let wt = add_session(main.path(), "a.txt", "x\n");
        fs::write(wt.path().join("c.txt"), "new\n").unwrap();
        let e = merge_session(main.path(), wt.path(), "nova/x", "main", false, "Add x").unwrap_err();
        assert!(e.contains("uncommitted"), "{e}");
    }

    #[test]
    fn refuses_a_merge_that_would_overwrite_an_ignored_file() {
        let main = repo();
        fs::write(main.path().join(".gitignore"), "*.local\n").unwrap();
        g(main.path(), &["add", ".gitignore"]);
        g(main.path(), &["commit", "-qm", "ignore local"]);
        fs::write(main.path().join("note.local"), "mine\n").unwrap();
        g(main.path(), &["branch", "nova/x"]);
        let wt = tempfile::tempdir().unwrap();
        g(main.path(), &["worktree", "add", "-q", wt.path().to_str().unwrap(), "nova/x"]);
        fs::write(wt.path().join("note.local"), "theirs\n").unwrap();
        g(wt.path(), &["add", "-f", "note.local"]);
        g(wt.path(), &["commit", "-qm", "session"]);
        let e = merge_session(main.path(), wt.path(), "nova/x", "main", false, "Add x").unwrap_err();
        assert!(e.contains("note.local"), "{e}");
        assert_eq!(fs::read_to_string(main.path().join("note.local")).unwrap(), "mine\n");
    }

    #[test]
    fn tail_keeps_the_last_lines() {
        let text = (1..=50).map(|i| i.to_string()).collect::<Vec<_>>().join("\n");
        let t = tail_lines(&text, 40);
        assert_eq!(t.lines().count(), 40);
        assert!(t.starts_with("11\n"));
        assert!(t.ends_with("\n50"));
    }

    #[test]
    fn tests_report_exit_code_and_output() {
        let dir = tempfile::tempdir().unwrap();
        let runs = TestRuns::default();
        let fail = run_tests(&runs, dir.path(), "exit 3", TEST_LIMIT).unwrap();
        assert!(!fail.ok);
        assert_eq!(fail.code, Some(3));
        let pass = run_tests(&runs, dir.path(), "echo novahi", TEST_LIMIT).unwrap();
        assert!(pass.ok);
        assert!(pass.tail.contains("novahi"));
        assert!(run_tests(&runs, dir.path(), "   ", TEST_LIMIT).is_err());
    }

    #[test]
    fn only_the_end_of_a_long_output_is_kept() {
        let long: Vec<u8> = (0..400_000).flat_map(|i| format!("line {i}\n").into_bytes()).collect();
        let p = drain(Some(std::io::Cursor::new(long)));
        let text = collect(&p, Instant::now() + Duration::from_secs(20));
        assert!(text.len() <= 2 * KEEP && text.len() >= KEEP, "{}", text.len());
        assert!(text.ends_with("line 399998\nline 399999\n"));
    }

    #[test]
    fn test_command_keeps_its_quotes() {
        let dir = tempfile::tempdir().unwrap();
        let r = run_tests(&TestRuns::default(), dir.path(), "echo \"a b\"", TEST_LIMIT).unwrap();
        assert!(r.ok);
        assert_eq!(r.tail.trim(), if cfg!(windows) { "\"a b\"" } else { "a b" });
    }

    #[test]
    fn a_test_run_past_its_limit_is_killed_and_reported() {
        let dir = tempfile::tempdir().unwrap();
        // A plain loop: ping can fail at once where ICMP is blocked (CI runners).
        let slow = if cfg!(windows) { "for /l %i in (1,1,2000000000) do @rem" } else { "sleep 30" };
        let started = Instant::now();
        let r = run_tests(&TestRuns::default(), dir.path(), slow, Duration::from_millis(300)).unwrap();
        assert!(r.timed_out);
        assert!(!r.ok);
        assert!(started.elapsed() < Duration::from_secs(20));
    }
}
