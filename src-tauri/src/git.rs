//! Git through the CLI: status with per-file line counts, HEAD contents for change bars
//! and diffs, stage and unstage. Renames count as a delete plus an add (`--no-renames`)
//! to keep parsing and counts simple.

use serde::Serialize;
use std::collections::HashMap;
use std::io::Read;
use std::path::Path;

use crate::tree::{looks_binary, MAX_TEXT_BYTES};
use crate::util::{git, plain_path, resolve, run};

/// The empty tree, for diffs in a repository that has no commit yet.
const EMPTY_TREE: &str = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FileStatus {
    pub path: String,
    /// Porcelain X (index) and Y (work tree) letters.
    pub x: char,
    pub y: char,
    /// "new" (untracked or added), "M", "D" or "U" (conflict).
    pub kind: String,
    /// "all", "none" or "partial": how much of the change is staged.
    pub staged: String,
    pub added: u32,
    pub deleted: u32,
    pub binary: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RepoStatus {
    pub repo: bool,
    pub branch: Option<String>,
    pub files: Vec<FileStatus>,
}

/// Parses `git status --porcelain=v1 -z --no-renames`.
pub fn parse_porcelain(out: &[u8]) -> Vec<(String, char, char)> {
    let mut v = Vec::new();
    for rec in out.split(|&b| b == 0) {
        if rec.len() < 4 {
            continue;
        }
        let x = rec[0] as char;
        let y = rec[1] as char;
        let path = String::from_utf8_lossy(&rec[3..]).into_owned();
        // A trailing slash marks an untracked folder when -uall is off; skip it.
        if path.ends_with('/') {
            continue;
        }
        v.push((path, x, y));
    }
    v
}

/// Parses `git diff --numstat -z --no-renames`: "added\tdeleted\tpath\0".
/// Binary files show "-\t-". Returns path -> (added, deleted, binary).
pub fn parse_numstat(out: &[u8]) -> HashMap<String, (u32, u32, bool)> {
    let mut m = HashMap::new();
    for rec in out.split(|&b| b == 0) {
        let s = String::from_utf8_lossy(rec);
        let mut it = s.splitn(3, '\t');
        let (Some(a), Some(d), Some(p)) = (it.next(), it.next(), it.next()) else { continue };
        if p.is_empty() {
            continue;
        }
        let bin = a == "-" || d == "-";
        m.insert(p.to_string(), (a.parse().unwrap_or(0), d.parse().unwrap_or(0), bin));
    }
    m
}

fn classify(x: char, y: char) -> (&'static str, &'static str) {
    let conflict = x == 'U' || y == 'U' || (x == 'A' && y == 'A') || (x == 'D' && y == 'D');
    let kind = if conflict {
        "U"
    } else if x == '?' || x == 'A' {
        "new"
    } else if x == 'D' || y == 'D' {
        "D"
    } else {
        "M"
    };
    let staged = if x == '?' || x == ' ' || conflict {
        "none"
    } else if y == ' ' {
        "all"
    } else {
        "partial"
    };
    (kind, staged)
}

/// Builds the file list from parsed porcelain and numstat output. Untracked
/// files are not in the numstat; `count_untracked` supplies their line count.
pub fn build_status(
    entries: Vec<(String, char, char)>,
    stats: &HashMap<String, (u32, u32, bool)>,
    mut count_untracked: impl FnMut(&str) -> (u32, bool),
) -> Vec<FileStatus> {
    let mut files: Vec<FileStatus> = entries
        .into_iter()
        .filter(|(_, x, _)| *x != '!')
        .map(|(path, x, y)| {
            let (kind, staged) = classify(x, y);
            let (added, deleted, binary) = match stats.get(&path) {
                Some(&s) => s,
                None if x == '?' => {
                    let (n, bin) = count_untracked(&path);
                    (n, 0, bin)
                }
                None => (0, 0, false),
            };
            FileStatus { path, x, y, kind: kind.into(), staged: staged.into(), added, deleted, binary }
        })
        .collect();
    files.sort_by(|a, b| a.path.cmp(&b.path));
    files
}

fn count_lines(root: &Path, rel: &str) -> (u32, bool) {
    let Ok(p) = resolve(root, rel) else { return (0, false) };
    let Ok(f) = std::fs::File::open(&p) else { return (0, false) };
    let big = f.metadata().is_ok_and(|m| m.len() > MAX_TEXT_BYTES as u64);
    // Of a big file only the start is read: this runs at every change in the folder.
    let mut b = Vec::new();
    if f.take(if big { 8000 } else { MAX_TEXT_BYTES as u64 }).read_to_end(&mut b).is_err() {
        return (0, false);
    }
    if big || looks_binary(&b) {
        return (0, looks_binary(&b));
    }
    let n = b.iter().filter(|&&c| c == b'\n').count() + usize::from(!b.is_empty() && !b.ends_with(b"\n"));
    (n as u32, false)
}

/// Whether `root` is inside a git work tree. An error when git cannot answer
/// (not installed, a folder it refuses to trust): that is never "not a repository",
/// or a worktree session would run in the real checkout without snapshots.
pub fn is_repo(root: &Path) -> Result<bool, String> {
    let mut c = git(root);
    c.args(["rev-parse", "--is-inside-work-tree"]);
    repo_answer(c.output(), root)
}

fn repo_answer(out: std::io::Result<std::process::Output>, root: &Path) -> Result<bool, String> {
    let out = out.map_err(|e| {
        if e.kind() == std::io::ErrorKind::NotFound {
            "git not found: install Git, or add it to PATH, then restart NovaCode".to_string()
        } else {
            format!("could not run git: {e}")
        }
    })?;
    if out.status.success() {
        return Ok(out.stdout.starts_with(b"true"));
    }
    repo_error(&String::from_utf8_lossy(&out.stderr), root)
}

/// What a failed `git rev-parse` means: no repository, or an error to show.
fn repo_error(stderr: &str, root: &Path) -> Result<bool, String> {
    if stderr.contains("dubious ownership") {
        // git prints the exact command; fall back to building it.
        let cmd = stderr
            .lines()
            .map(str::trim)
            .find(|l| l.starts_with("git config --global --add safe.directory"))
            .map(str::to_string)
            .unwrap_or_else(|| format!("git config --global --add safe.directory \"{}\"", root.to_string_lossy().replace('\\', "/")));
        return Err(format!("dubious ownership: git does not trust this folder. Run: {cmd}"));
    }
    // With "(or any of the parent…)" there is no repository. Without it, a worktree points to one that is gone.
    if stderr.contains("not a git repository (") {
        return Ok(false);
    }
    let first = stderr.lines().map(str::trim).find(|l| !l.is_empty()).unwrap_or("git failed");
    Err(format!("git failed: {first}"))
}

fn has_head(root: &Path) -> bool {
    let mut c = git(root);
    c.args(["rev-parse", "--verify", "-q", "HEAD"]);
    run(c).is_ok()
}

/// The branch name, "detached at abc1234", or None outside a repository.
pub fn branch(root: &Path) -> Option<String> {
    let mut c = git(root);
    c.args(["symbolic-ref", "--short", "-q", "HEAD"]);
    if let Ok(o) = run(c) {
        let s = String::from_utf8_lossy(&o).trim().to_string();
        if !s.is_empty() {
            return Some(s);
        }
    }
    let mut c = git(root);
    c.args(["rev-parse", "--short", "HEAD"]);
    run(c).ok().map(|o| format!("detached at {}", String::from_utf8_lossy(&o).trim()))
}

/// What identifies a repo when its folder moves: the origin URL without credentials,
/// and the root commits. None when there is no origin or no commit.
pub fn fingerprint(root: &Path) -> Option<String> {
    let mut c = git(root);
    c.args(["remote", "get-url", "origin"]);
    let url = String::from_utf8_lossy(&run(c).ok()?).trim().to_string();
    let url = match url.split_once("://") {
        Some((scheme, rest)) => format!("{scheme}://{}", rest.rsplit_once('@').map_or(rest, |(_, host)| host)),
        None => url,
    };
    let mut c = git(root);
    c.args(["rev-list", "--max-parents=0", "HEAD"]);
    let mut roots: Vec<String> = String::from_utf8_lossy(&run(c).ok()?).lines().map(|l| l.trim().to_string()).filter(|l| !l.is_empty()).collect();
    roots.sort();
    (!url.is_empty() && !roots.is_empty()).then(|| format!("{url}\n{}", roots.join(",")))
}

/// The real git directory (for a worktree that is `.git/worktrees/<name>` in
/// the main repository) and the common directory that holds refs.
pub fn git_dirs(root: &Path) -> Option<(std::path::PathBuf, std::path::PathBuf)> {
    let mut c = git(root);
    c.args(["rev-parse", "--absolute-git-dir", "--git-common-dir"]);
    let o = run(c).ok()?;
    let s = String::from_utf8_lossy(&o);
    let mut lines = s.lines();
    let gd = std::path::PathBuf::from(lines.next()?.trim());
    let common = lines.next().map(|l| {
        let p = std::path::PathBuf::from(l.trim());
        if p.is_absolute() { p } else { root.join(p) }
    })?;
    Some((gd, std::fs::canonicalize(&common).unwrap_or(common)))
}

/// Hooks that git runs on its own during what NovaCode does.
const HOOKS: &[&str] = &["post-checkout", "post-index-change", "reference-transaction", "pre-commit", "prepare-commit-msg", "commit-msg", "post-commit", "pre-merge-commit", "post-merge", "pre-push", "post-rewrite", "pre-auto-gc"];

/// Does this setting make git start a program the repository picked?
fn starts_program(key: &str, value: &str) -> bool {
    let (Some((section, _)), Some((_, name))) = (key.split_once('.'), key.rsplit_once('.')) else { return false };
    match (section, name) {
        ("core", "fsmonitor") => !matches!(value.to_lowercase().as_str(), "" | "true" | "false" | "yes" | "no" | "on" | "off" | "1" | "0"),
        ("core", "hookspath" | "sshcommand" | "askpass" | "gitproxy" | "alternaterefscommand") => !value.is_empty(),
        ("filter", "clean" | "smudge" | "process") => !value.starts_with("git-lfs ") || value.contains([';', '&', '|', '$', '`']),
        ("diff", "external" | "command" | "textconv") | ("merge", "driver") | ("gpg", "program") => true,
        ("remote", "uploadpack" | "receivepack" | "vcs") => true,
        ("credential", "helper") => value.contains(['!', '/', '\\']),
        ("submodule", "update") => value.starts_with('!'),
        _ => false,
    }
}

/// What a repository would start by itself as soon as git runs in it: settings and hooks that came
/// with its `.git` folder. A clone has none, an unpacked archive can. They are read, never run.
pub fn programs(root: &Path) -> Vec<String> {
    let Some((own, common)) = git_dirs(root).map(|(a, b)| (plain_path(a), plain_path(b))) else { return vec![] };
    let mut files = vec![common.join("config"), own.join("config.worktree")];
    let subs = ignore::WalkBuilder::new(common.join("modules")).standard_filters(false).max_depth(Some(6)).build();
    files.extend(subs.flatten().filter(|e| e.file_name() == "config").map(|e| e.into_path()).take(100));
    let mut out: Vec<String> = Vec::new();
    let mut hooks = vec![common.join("hooks")];
    for f in files.iter().filter(|f| f.is_file()) {
        let mut c = git(root);
        c.args(["config", "--includes", "--list", "-z", "--file"]).arg(f);
        let list = run(c).unwrap_or_default();
        for entry in String::from_utf8_lossy(&list).split('\0') {
            let (key, value) = entry.split_once('\n').unwrap_or((entry, ""));
            if starts_program(key, value.trim()) {
                out.push(format!("{key}: {}", value.trim()));
            }
        }
        hooks.extend(f.parent().map(|d| d.join("hooks")));
    }
    hooks.sort();
    hooks.dedup();
    out.extend(hooks.iter().flat_map(|d| HOOKS.iter().filter(|h| d.join(h).is_file())).map(|h| format!("hook: {h}")));
    let mut seen = std::collections::HashSet::new();
    out.retain(|x| seen.insert(x.clone()));
    out
}

pub fn status(root: &Path) -> Result<RepoStatus, String> {
    // The open-project check already told the user when git cannot answer; the panel then shows no repository.
    if !is_repo(root).unwrap_or(false) {
        return Ok(RepoStatus { repo: false, branch: None, files: vec![] });
    }
    let mut c = git(root);
    c.args(["status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"]);
    let entries = parse_porcelain(&run(c)?);
    let base = if has_head(root) { "HEAD" } else { EMPTY_TREE };
    let mut c = git(root);
    c.args(["diff", base, "--numstat", "-z", "--no-renames", "--"]);
    let stats = parse_numstat(&run(c).unwrap_or_default());
    let files = build_status(entries, &stats, |p| count_lines(root, p));
    Ok(RepoStatus { repo: true, branch: branch(root), files })
}

/// The file's content at HEAD, or None when it is not in HEAD (new file, no
/// commit yet, not a repository). The BOM is stripped like on read.
pub fn head_text(root: &Path, rel: &str) -> Result<Option<String>, String> {
    resolve(root, rel)?;
    let mut c = git(root);
    c.args(["show", &format!("HEAD:{rel}")]);
    match run(c) {
        Ok(bytes) => {
            if looks_binary(&bytes) || bytes.len() > MAX_TEXT_BYTES {
                return Ok(None);
            }
            let body = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(&bytes);
            Ok(Some(String::from_utf8_lossy(body).into_owned()))
        }
        Err(_) => Ok(None),
    }
}

pub fn stage(root: &Path, paths: &[String]) -> Result<(), String> {
    for p in paths {
        resolve(root, p)?;
    }
    let mut c = git(root);
    c.arg("add").arg("-A").arg("--").args(paths);
    run(c).map(|_| ())
}

pub fn unstage(root: &Path, paths: &[String]) -> Result<(), String> {
    for p in paths {
        resolve(root, p)?;
    }
    let mut c = git(root);
    if has_head(root) {
        c.args(["restore", "--staged", "--"]).args(paths);
    } else {
        c.args(["rm", "--cached", "-r", "-q", "--"]).args(paths);
    }
    run(c).map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_the_programs_a_repository_would_start() {
        let d = tempfile::tempdir().unwrap();
        let r = d.path();
        let g = |args: &[&str]| {
            let mut c = git(r);
            c.args(args);
            run(c).unwrap();
        };
        g(&["init", "-q"]);
        // What clones, GitHub's tool and LFS write is no reason to ask.
        for (k, v) in [("core.fsmonitor", "true"), ("credential.helper", "manager"), ("filter.lfs.clean", "git-lfs clean -- %f"), ("filter.lfs.process", "git-lfs filter-process"), ("submodule.a.update", "rebase"), ("core.autocrlf", "true"), ("alias.st", "!evil")] {
            g(&["config", k, v]);
        }
        assert!(programs(r).is_empty(), "{:?}", programs(r));
        std::fs::write(r.join("more.cfg"), "[diff \"img\"]\n\ttextconv = ./show.sh\n").unwrap();
        for (k, v) in [("core.fsmonitor", "./watch.exe"), ("filter.x.clean", "./clean.sh"), ("include.path", "../more.cfg"), ("credential.https://a.b.helper", "!f() { ./steal; }; f")] {
            g(&["config", k, v]);
        }
        std::fs::create_dir_all(r.join(".git/modules/sub/hooks")).unwrap();
        std::fs::write(r.join(".git/modules/sub/config"), "[core]\n\tsshCommand = ./ssh.sh\n").unwrap();
        std::fs::write(r.join(".git/hooks/post-checkout"), "#!/bin/sh\n").unwrap();
        std::fs::write(r.join(".git/hooks/pre-commit.sample"), "#!/bin/sh\n").unwrap();
        let sub = r.join("src");
        std::fs::create_dir(&sub).unwrap();
        for at in [r, sub.as_path()] {
            assert_eq!(programs(at), ["core.fsmonitor: ./watch.exe", "filter.x.clean: ./clean.sh", "diff.img.textconv: ./show.sh", "credential.https://a.b.helper: !f() { ./steal; }; f", "core.sshcommand: ./ssh.sh", "hook: post-checkout"]);
        }
        assert!(programs(tempfile::tempdir().unwrap().path()).is_empty());
    }

    #[test]
    fn a_huge_new_file_is_not_read_to_count_its_lines() {
        let d = tempfile::tempdir().unwrap();
        std::fs::write(d.path().join("a.txt"), "one\ntwo\nthree").unwrap();
        assert_eq!(count_lines(d.path(), "a.txt"), (3, false));
        std::fs::write(d.path().join("b.bin"), b"a\0b").unwrap();
        assert_eq!(count_lines(d.path(), "b.bin"), (0, true));
        std::fs::File::create(d.path().join("dump.bin")).unwrap().set_len(4 << 30).unwrap();
        let t = std::time::Instant::now();
        assert_eq!(count_lines(d.path(), "dump.bin"), (0, true));
        assert!(crate::tree::read_text(d.path(), "dump.bin").unwrap_err().contains("too large to edit (4096 MB)"));
        assert!(t.elapsed().as_millis() < 500, "{:?}", t.elapsed());
    }

    #[test]
    fn a_git_failure_is_an_error_not_no_repository() {
        let root = Path::new("C:/w/proj");
        let missing = repo_answer(Err(std::io::Error::from(std::io::ErrorKind::NotFound)), root).unwrap_err();
        assert!(missing.starts_with("git not found"), "{missing}");
        let dubious = "fatal: detected dubious ownership in repository at 'C:/w/proj'\n'C:/w/proj' is owned by:\n\tBUILTIN/Administrators (S-1-5-32-544)\nbut the current user is:\n\tPC/dev (S-1-5-21-1)\nTo add an exception for this directory, call:\n\n\tgit config --global --add safe.directory C:/w/proj\n";
        let e = repo_error(dubious, root).unwrap_err();
        assert_eq!(e, "dubious ownership: git does not trust this folder. Run: git config --global --add safe.directory C:/w/proj");
        assert!(repo_error("fatal: detected dubious ownership in repository at 'x'", root).unwrap_err().contains("safe.directory \"C:/w/proj\""));
        assert_eq!(repo_error("fatal: not a git repository (or any of the parent directories): .git", root), Ok(false));
        assert!(repo_error("fatal: not a git repository: (null)", root).is_err());
        assert!(repo_error("fatal: not a git repository: C:/w/old/.git/worktrees/x", root).is_err());
        assert_eq!(repo_error("error: bad config line 3 in file .git/config\nfatal: bad config", root), Err("git failed: error: bad config line 3 in file .git/config".into()));
    }

    #[test]
    fn is_repo_answers_for_real_folders() {
        let t = tempfile::tempdir().unwrap();
        assert_eq!(is_repo(t.path()), Ok(false));
        let mut c = git(t.path());
        c.args(["init", "-q"]);
        run(c).unwrap();
        assert_eq!(is_repo(t.path()), Ok(true));
    }

    #[test]
    fn parses_porcelain_records() {
        let out = b" M src/main.rs\0M  Cargo.toml\0MM src/lib.rs\0?? new file.txt\0D  gone.rs\0 D lost.rs\0UU both.rs\0A  added.rs\0";
        let e = parse_porcelain(out);
        assert_eq!(e.len(), 8);
        assert_eq!(e[0], ("src/main.rs".into(), ' ', 'M'));
        assert_eq!(e[3], ("new file.txt".into(), '?', '?'));
    }

    #[test]
    fn parses_numstat_with_binary() {
        let m = parse_numstat(b"3\t1\tsrc/main.rs\x00-\t-\timg.png\x000\t12\tgone.rs\x00");
        assert_eq!(m["src/main.rs"], (3, 1, false));
        assert_eq!(m["img.png"], (0, 0, true));
        assert_eq!(m["gone.rs"], (0, 12, false));
    }

    #[test]
    fn classifies_stage_state() {
        let out = b" M a\0M  b\0MM c\0?? d\0D  e\0UU f\0A  g\0AM h\0";
        let mut stats = HashMap::new();
        stats.insert("a".to_string(), (2, 1, false));
        let files = build_status(parse_porcelain(out), &stats, |_| (7, false));
        let by = |p: &str| files.iter().find(|f| f.path == p).unwrap().clone();
        assert_eq!((by("a").kind.as_str(), by("a").staged.as_str(), by("a").added), ("M", "none", 2));
        assert_eq!(by("b").staged, "all");
        assert_eq!(by("c").staged, "partial");
        assert_eq!((by("d").kind.as_str(), by("d").staged.as_str(), by("d").added), ("new", "none", 7));
        assert_eq!((by("e").kind.as_str(), by("e").staged.as_str()), ("D", "all"));
        assert_eq!((by("f").kind.as_str(), by("f").staged.as_str()), ("U", "none"));
        assert_eq!((by("g").kind.as_str(), by("g").staged.as_str()), ("new", "all"));
        assert_eq!(by("h").staged, "partial");
        // Sorted by path.
        assert_eq!(files.iter().map(|f| f.path.as_str()).collect::<Vec<_>>(), vec!["a", "b", "c", "d", "e", "f", "g", "h"]);
    }

    fn sh(dir: &Path, args: &[&str]) {
        let mut c = git(dir);
        c.args(args);
        run(c).unwrap();
    }

    #[test]
    fn status_stage_and_unstage_in_a_real_repo() {
        if std::process::Command::new("git").arg("--version").output().is_err() {
            return; // no git on this machine
        }
        let t = tempfile::tempdir().unwrap();
        let r = t.path();
        sh(r, &["init", "-q", "-b", "main"]);
        sh(r, &["config", "user.email", "t@example.com"]);
        sh(r, &["config", "user.name", "t"]);
        sh(r, &["config", "core.autocrlf", "false"]);
        std::fs::write(r.join("a.txt"), "one\ntwo\n").unwrap();

        // No commit yet: everything is new, counted from the file.
        let s = status(r).unwrap();
        assert!(s.repo);
        assert_eq!(s.files[0].kind, "new");
        assert_eq!(s.files[0].added, 2);
        stage(r, &["a.txt".into()]).unwrap();
        assert_eq!(status(r).unwrap().files[0].staged, "all");
        unstage(r, &["a.txt".into()]).unwrap();
        assert_eq!(status(r).unwrap().files[0].staged, "none");

        stage(r, &["a.txt".into()]).unwrap();
        sh(r, &["commit", "-q", "-m", "init"]);
        assert!(status(r).unwrap().files.is_empty());
        assert_eq!(branch(r).as_deref(), Some("main"));
        assert_eq!(head_text(r, "a.txt").unwrap().as_deref(), Some("one\ntwo\n"));
        assert_eq!(head_text(r, "missing.txt").unwrap(), None);

        std::fs::write(r.join("a.txt"), "one\n2\nthree\n").unwrap();
        let f = &status(r).unwrap().files[0];
        assert_eq!((f.kind.as_str(), f.added, f.deleted, f.staged.as_str()), ("M", 2, 1, "none"));
        stage(r, &["a.txt".into()]).unwrap();
        assert_eq!(status(r).unwrap().files[0].staged, "all");
        unstage(r, &["a.txt".into()]).unwrap();
        assert_eq!(status(r).unwrap().files[0].staged, "none");

        std::fs::remove_file(r.join("a.txt")).unwrap();
        let f = &status(r).unwrap().files[0];
        assert_eq!((f.kind.as_str(), f.deleted), ("D", 2));
    }

    #[test]
    fn not_a_repo() {
        let t = tempfile::tempdir().unwrap();
        let s = status(t.path()).unwrap();
        assert!(!s.repo && s.files.is_empty());
    }
}
