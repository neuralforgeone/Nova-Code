//! "Copy into new worktrees": files git ignores (`.env`, `node_modules`) copied from
//! the project folder into a new session worktree. Patterns are relative to the
//! project root. `*` matches within one name, `**` any depth, and a pattern that
//! names a folder copies all of it. Tracked files are never copied, an existing file
//! is never overwritten, and symlinks and paths outside the project are skipped.

use serde::Serialize;
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

use crate::util::{git, run};

/// Patterns past this count are ignored.
const MAX_PATTERNS: usize = 50;

#[derive(Serialize, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Copied {
    /// What was copied, relative to the project: a file (one file) or a folder.
    pub copied: Vec<Item>,
    /// Refused patterns and files that could not be copied, one line each. Only a warning.
    pub failed: Vec<String>,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Item {
    pub path: String,
    pub files: usize,
    pub dir: bool,
}

/// A pattern in the form it matches, or why it is refused (absolute, or with `..`).
pub fn clean(pattern: &str) -> Result<String, String> {
    let p = pattern.trim().replace('\\', "/");
    if p.starts_with('/') || p.contains(':') {
        return Err("must be relative to the project".into());
    }
    let segs: Vec<&str> = p.split('/').filter(|s| !s.is_empty() && *s != ".").collect();
    if segs.contains(&"..") {
        return Err("must not leave the project".into());
    }
    if segs.is_empty() {
        return Err("is empty".into());
    }
    Ok(segs.join("/"))
}

/// `*` within one name: any run of characters, never a `/`.
fn name_match(p: &str, s: &str) -> bool {
    let (p, s) = (p.as_bytes(), s.as_bytes());
    let (mut pi, mut si, mut star, mut mark) = (0, 0, None, 0);
    while si < s.len() {
        if pi < p.len() && p[pi] == b'*' {
            star = Some(pi);
            mark = si;
            pi += 1;
        } else if pi < p.len() && p[pi] == s[si] {
            pi += 1;
            si += 1;
        } else if let Some(st) = star {
            pi = st + 1;
            mark += 1;
            si = mark;
        } else {
            return false;
        }
    }
    p[pi..].iter().all(|&c| c == b'*')
}

/// Whole-path match of pattern names; `**` takes any number of names, none included.
fn names_match(p: &[&str], s: &[&str]) -> bool {
    match p.split_first() {
        None => s.is_empty(),
        Some((&"**", rest)) => (0..=s.len()).any(|i| names_match(rest, &s[i..])),
        Some((seg, rest)) => s.first().is_some_and(|n| name_match(seg, n)) && names_match(rest, &s[1..]),
    }
}

/// True when a cleaned pattern matches a project path (forward slashes).
pub fn matches(pattern: &str, path: &str) -> bool {
    let p: Vec<&str> = pattern.split('/').collect();
    let s: Vec<&str> = path.split('/').collect();
    names_match(&p, &s)
}

/// Files git tracks under `root`, forward-slash paths relative to it.
fn tracked_files(root: &Path) -> HashSet<String> {
    let mut c = git(root);
    c.args(["ls-files", "-z"]);
    run(c)
        .map(|out| out.split(|b| *b == 0).filter(|s| !s.is_empty()).map(|s| String::from_utf8_lossy(s).replace('\\', "/")).collect())
        .unwrap_or_default()
}

struct Walk {
    root: PathBuf,
    root_canon: PathBuf,
    dest: PathBuf,
    pats: Vec<String>,
    /// The longest pattern in names, when none has `**`: folders deeper than that are not read.
    depth: Option<usize>,
    tracked: HashSet<String>,
    out: Copied,
}

impl Walk {
    /// Visits `dir`, whose path in the project is `rel`. `selected` means a pattern already
    /// took this folder whole. Returns how many files were copied below it.
    fn scan(&mut self, dir: &Path, rel: &str, selected: bool) -> usize {
        let Ok(entries) = fs::read_dir(dir) else {
            return 0;
        };
        let mut n = 0;
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            if name == ".git" {
                continue;
            }
            let path = entry.path();
            let Ok(meta) = fs::symlink_metadata(&path) else {
                continue;
            };
            if meta.file_type().is_symlink() {
                continue;
            }
            let here = if rel.is_empty() { name } else { format!("{rel}/{name}") };
            let take = selected || self.pats.iter().any(|p| matches(p, &here));
            if meta.is_dir() {
                if !take && self.depth.is_some_and(|d| here.matches('/').count() + 1 > d) {
                    continue;
                }
                // `**/.env` means the project's own folders, not every package and build folder.
                let made = here.rsplit('/').next() == Some("node_modules") || path.join("CACHEDIR.TAG").is_file();
                if !take && made && !self.pats.iter().any(|p| p.contains("node_modules") || p.contains("target")) {
                    continue;
                }
                // A junction or mount point can lead outside the project.
                if !fs::canonicalize(&path).is_ok_and(|p| p.starts_with(&self.root_canon)) {
                    continue;
                }
                let k = self.scan(&path, &here, take);
                if k > 0 && take && !selected {
                    self.out.copied.push(Item { path: here, files: k, dir: true });
                }
                n += k;
            } else if take && self.copy_file(&path, &here) {
                if !selected {
                    self.out.copied.push(Item { path: here, files: 1, dir: false });
                }
                n += 1;
            }
        }
        n
    }

    fn copy_file(&mut self, src: &Path, rel: &str) -> bool {
        if self.tracked.contains(rel) {
            return false;
        }
        let dst = self.dest.join(rel);
        // Never overwrite: a file the worktree already has stays as it is.
        if fs::symlink_metadata(&dst).is_ok() {
            return false;
        }
        let res = dst.parent().map_or(Ok(()), fs::create_dir_all).and_then(|_| fs::copy(src, &dst).map(|_| ()));
        match res {
            Ok(()) => true,
            Err(e) => {
                let _ = fs::remove_file(&dst);
                self.out.failed.push(format!("{rel}: {e}"));
                false
            }
        }
    }
}

/// Copies the files `patterns` select from the project at `root` into `dest` (the new
/// worktree of the same repository). Never fails: problems are listed in `failed`.
pub fn copy_into(root: &Path, dest: &Path, patterns: &[String]) -> Copied {
    let mut out = Copied::default();
    let mut pats = Vec::new();
    for raw in patterns.iter().take(MAX_PATTERNS) {
        match clean(raw) {
            Ok(p) => pats.push(p),
            Err(why) => out.failed.push(format!("{}: {why}", raw.trim())),
        }
    }
    if pats.is_empty() {
        return out;
    }
    let Ok(root_canon) = fs::canonicalize(root) else {
        out.failed.push("the project folder could not be read".into());
        return out;
    };
    let depth = if pats.iter().any(|p| p.contains("**")) { None } else { pats.iter().map(|p| p.split('/').count()).max() };
    let tracked = tracked_files(root);
    let mut w = Walk { root: root.to_path_buf(), root_canon, dest: dest.to_path_buf(), pats, depth, tracked, out };
    let top = w.root.clone();
    w.scan(&top, "", false);
    w.out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn repo() -> tempfile::TempDir {
        let t = tempfile::tempdir().unwrap();
        let run_git = |args: &[&str]| {
            let mut c = git(t.path());
            c.args(args);
            run(c).unwrap();
        };
        run_git(&["init", "-q"]);
        run_git(&["config", "core.autocrlf", "false"]);
        fs_write(t.path(), ".gitignore", "node_modules/\n.env*\n");
        run_git(&["add", "-f", ".gitignore"]);
        run_git(&["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init"]);
        t
    }

    fn fs_write(root: &Path, rel: &str, body: &str) {
        let p = root.join(rel);
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        fs::write(p, body).unwrap();
    }

    fn track(root: &Path, rel: &str) {
        let mut c = git(root);
        c.args(["add", "-f", rel]);
        run(c).unwrap();
        let mut c = git(root);
        c.args(["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "track"]);
        run(c).unwrap();
    }

    #[test]
    fn patterns_match_names_and_folders() {
        assert!(matches(".env*", ".env"));
        assert!(matches(".env*", ".env.local"));
        assert!(!matches(".env*", "config/.env"));
        assert!(matches("**/.env", ".env"));
        assert!(matches("**/.env", "a/b/.env"));
        assert!(!matches("**/.env", ".env.local"));
        assert!(matches("config/*.local.json", "config/app.local.json"));
        assert!(!matches("config/*.local.json", "app.local.json"));
        assert!(!matches("config/*.local.json", "config/x/app.local.json"));
        assert!(!matches("*", "a/b"));
        assert!(matches("node_modules", "node_modules"));
    }

    #[test]
    fn a_pattern_for_every_folder_leaves_packages_and_build_folders_out() {
        let t = repo();
        let dest = tempfile::tempdir().unwrap();
        for f in ["packages/a/.env", "node_modules/x/.env", "packages/a/node_modules/y/.env", "out/debug/.env"] {
            fs_write(t.path(), f, "A=1");
        }
        fs_write(t.path(), "out/CACHEDIR.TAG", "Signature: 8a477f597d28d172789f06886806bc55");
        let paths = |c: Copied| c.copied.into_iter().map(|i| i.path).collect::<Vec<_>>();
        assert_eq!(paths(copy_into(t.path(), dest.path(), &["**/.env".into()])), ["packages/a/.env"]);
        assert_eq!(paths(copy_into(t.path(), dest.path(), &["node_modules/**/.env".into()])), ["node_modules/x/.env"]);
    }

    #[test]
    fn unsafe_patterns_are_refused() {
        assert_eq!(clean("./.env").unwrap(), ".env");
        assert_eq!(clean("config\\x.json").unwrap(), "config/x.json");
        assert!(clean("..").is_err());
        assert!(clean("a/../b").is_err());
        assert!(clean("a\\..\\b").is_err());
        assert!(clean("/etc/passwd").is_err());
        assert!(clean("C:/Windows").is_err());
        assert!(clean("  ").is_err());
    }

    #[test]
    fn tracked_files_are_skipped_and_existing_ones_kept() {
        let t = repo();
        fs_write(t.path(), ".env.example", "X=\n");
        track(t.path(), ".env.example");
        fs_write(t.path(), ".env", "SECRET=1\n");
        fs_write(t.path(), ".env.local", "LOCAL=1\n");
        let d = tempfile::tempdir().unwrap();
        fs_write(d.path(), ".env", "old\n");
        let r = copy_into(t.path(), d.path(), &[".env*".into()]);
        assert_eq!(fs::read_to_string(d.path().join(".env")).unwrap(), "old\n");
        assert_eq!(fs::read_to_string(d.path().join(".env.local")).unwrap(), "LOCAL=1\n");
        assert!(!d.path().join(".env.example").exists());
        assert_eq!(r.copied, vec![Item { path: ".env.local".into(), files: 1, dir: false }]);
        assert!(r.failed.is_empty());
    }

    #[test]
    fn refused_patterns_copy_nothing() {
        let t = repo();
        fs_write(t.path(), "secret.txt", "s");
        let d = tempfile::tempdir().unwrap();
        let pats = ["../secret.txt".to_string(), "/abs/x".into(), "C:/x".into()];
        let r = copy_into(t.path(), d.path(), &pats);
        assert!(r.copied.is_empty());
        assert_eq!(r.failed.len(), 3);
        assert_eq!(fs::read_dir(d.path()).unwrap().count(), 0);
    }

    #[test]
    fn a_folder_is_copied_whole_but_its_tracked_files_are_not() {
        let t = repo();
        fs_write(t.path(), "node_modules/a/b.js", "b");
        fs_write(t.path(), "node_modules/c.js", "c");
        fs_write(t.path(), "node_modules/keep.js", "k");
        track(t.path(), "node_modules/keep.js");
        let d = tempfile::tempdir().unwrap();
        let r = copy_into(t.path(), d.path(), &["node_modules".into()]);
        assert_eq!(r.copied, vec![Item { path: "node_modules".into(), files: 2, dir: true }]);
        assert!(d.path().join("node_modules/a/b.js").is_file());
        assert!(d.path().join("node_modules/c.js").is_file());
        assert!(!d.path().join("node_modules/keep.js").exists());
    }

    #[test]
    fn git_metadata_is_never_copied() {
        let t = repo();
        fs_write(t.path(), "notes.txt", "n");
        let d = tempfile::tempdir().unwrap();
        let r = copy_into(t.path(), d.path(), &["**".into()]);
        assert_eq!(r.copied, vec![Item { path: "notes.txt".into(), files: 1, dir: false }]);
        assert!(!d.path().join(".git").exists());
    }

    #[cfg(unix)]
    #[test]
    fn symlinks_are_not_followed() {
        let t = repo();
        let outside = tempfile::tempdir().unwrap();
        fs::write(outside.path().join("secret.txt"), "s").unwrap();
        std::os::unix::fs::symlink(outside.path(), t.path().join("link")).unwrap();
        let d = tempfile::tempdir().unwrap();
        let r = copy_into(t.path(), d.path(), &["**".into()]);
        assert!(r.copied.is_empty());
        assert!(!d.path().join("link").exists());
    }
}
