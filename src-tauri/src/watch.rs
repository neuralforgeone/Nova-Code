//! Live updates: one debounced recursive watch on the project root, plus the
//! git directory when it lives elsewhere (a worktree keeps HEAD and index in
//! the main repository's `.git/worktrees/<name>`). Ignored paths (target/,
//! node_modules/ ...) are dropped here, so a build does not flood the UI.
//! Idle cost is zero: the OS notifies, the debouncer thread blocks on a channel.

use ignore::gitignore::{Gitignore, GitignoreBuilder};
use notify::{RecommendedWatcher, RecursiveMode};
use notify_debouncer_mini::{new_debouncer, DebounceEventResult, DebouncedEventBatch, Debouncer};
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::time::Duration;
use tauri::{AppHandle, Emitter};

use crate::util::to_rel;

pub const EVENT: &str = "ws-changed";
/// More changed paths than this in one batch and the UI reloads everything.
const MAX_PATHS: usize = 400;

#[derive(Debug, Clone, Serialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Changes {
    pub root: String,
    /// Changed project paths, relative, forward slashes.
    pub paths: Vec<String>,
    /// HEAD, the index or a ref changed: refresh status, branch and HEAD texts.
    pub git: bool,
    /// Too many paths, or the OS dropped events: reload everything.
    pub rescan: bool,
}

pub struct Filter {
    pub root: PathBuf,
    pub git_dir: Option<PathBuf>,
    pub common_dir: Option<PathBuf>,
    ignore: Gitignore,
}

fn build_ignore(root: &Path, common_dir: Option<&Path>) -> Gitignore {
    let mut b = GitignoreBuilder::new(root);
    b.add(root.join(".gitignore"));
    if let Some(c) = common_dir {
        b.add(c.join("info").join("exclude"));
    }
    b.build().unwrap_or_else(|_| Gitignore::empty())
}

/// What one changed path means for the UI.
#[derive(Debug, PartialEq, Eq)]
pub enum Kind {
    Project(String),
    Git,
    Skip,
}

impl Filter {
    pub fn new(root: PathBuf, git_dir: Option<PathBuf>, common_dir: Option<PathBuf>) -> Self {
        let ignore = build_ignore(&root, common_dir.as_deref());
        Filter { root, git_dir, common_dir, ignore }
    }

    pub fn reload_ignore(&mut self) {
        self.ignore = build_ignore(&self.root, self.common_dir.as_deref());
    }

    fn git_kind(base: &Path, p: &Path) -> Option<Kind> {
        let rel = p.strip_prefix(base).ok()?;
        let name = p.file_name()?.to_string_lossy();
        if name.ends_with(".lock") {
            return Some(Kind::Skip);
        }
        let top = rel.components().next().map(|c| c.as_os_str().to_string_lossy().into_owned());
        let interesting = matches!(name.as_ref(), "HEAD" | "index" | "packed-refs") && rel.components().count() == 1
            || top.as_deref() == Some("refs");
        Some(if interesting { Kind::Git } else { Kind::Skip })
    }

    pub fn classify(&self, p: &Path) -> Kind {
        for base in [&self.git_dir, &self.common_dir].into_iter().flatten() {
            if let Some(k) = Self::git_kind(base, p) {
                return k;
            }
        }
        let Some(rel) = to_rel(&self.root, p) else { return Kind::Skip };
        if rel.is_empty() || rel == ".git" || rel.starts_with(".git/") {
            return Kind::Skip;
        }
        if self.ignore.matched_path_or_any_parents(p, p.is_dir()).is_ignore() {
            return Kind::Skip;
        }
        Kind::Project(rel)
    }

    pub fn collect<'a>(&mut self, paths: impl Iterator<Item = &'a Path>) -> Changes {
        let mut c = Changes { root: self.root.to_string_lossy().into_owned(), ..Default::default() };
        let mut reload = false;
        for p in paths {
            match self.classify(p) {
                Kind::Git => c.git = true,
                Kind::Project(rel) => {
                    reload |= rel == ".gitignore";
                    if c.paths.len() < MAX_PATHS {
                        if !c.paths.contains(&rel) {
                            c.paths.push(rel);
                        }
                    } else {
                        c.rescan = true;
                    }
                }
                Kind::Skip => {}
            }
        }
        if reload {
            self.reload_ignore();
        }
        c
    }
}

pub type ProjectWatcher = Debouncer<RecommendedWatcher>;

pub fn start(app: AppHandle, root: PathBuf, git_dir: Option<PathBuf>, common_dir: Option<PathBuf>) -> Result<ProjectWatcher, String> {
    let mut filter = Filter::new(root.clone(), git_dir.clone(), common_dir.clone());
    let root_s = root.to_string_lossy().into_owned();
    let handler = move |res: DebounceEventResult| {
        let changes = match res {
            Ok(DebouncedEventBatch::Events(events)) => filter.collect(events.iter().map(|e| e.path.as_path())),
            Ok(DebouncedEventBatch::Rescan) => Changes { root: root_s.clone(), rescan: true, git: true, ..Default::default() },
            Ok(_) => return,
            Err(e) => {
                eprintln!("novacode: file watcher error: {e}");
                return;
            }
        };
        if changes.git || changes.rescan || !changes.paths.is_empty() {
            let _ = app.emit(EVENT, changes);
        }
    };
    let mut deb = new_debouncer(Duration::from_millis(250), handler).map_err(|e| e.to_string())?;
    let w = deb.watcher();
    w.watch(&root, RecursiveMode::Recursive).map_err(|e| format!("could not watch the project: {e}"))?;
    if let Some(gd) = git_dir.as_ref().filter(|g| !g.starts_with(&root)) {
        let _ = w.watch(gd, RecursiveMode::NonRecursive);
    }
    if let Some(cd) = common_dir.as_ref().filter(|c| !c.starts_with(&root)) {
        let refs = cd.join("refs").join("heads");
        if refs.is_dir() {
            let _ = w.watch(&refs, RecursiveMode::Recursive);
        }
        let _ = w.watch(cd, RecursiveMode::NonRecursive);
    }
    Ok(deb)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn classifies_project_git_and_ignored_paths() {
        let t = tempfile::tempdir().unwrap();
        let r = t.path().to_path_buf();
        fs::create_dir_all(r.join("target/debug")).unwrap();
        fs::create_dir_all(r.join("src")).unwrap();
        fs::create_dir_all(r.join(".git/refs/heads")).unwrap();
        fs::write(r.join(".gitignore"), "target/\n*.log\n").unwrap();
        let gd = r.join(".git");
        let mut f = Filter::new(r.clone(), Some(gd.clone()), Some(gd.clone()));

        assert_eq!(f.classify(&r.join("src/main.rs")), Kind::Project("src/main.rs".into()));
        assert_eq!(f.classify(&r.join("target/debug/app.exe")), Kind::Skip);
        assert_eq!(f.classify(&r.join("x.log")), Kind::Skip);
        assert_eq!(f.classify(&gd.join("index")), Kind::Git);
        assert_eq!(f.classify(&gd.join("HEAD")), Kind::Git);
        assert_eq!(f.classify(&gd.join("index.lock")), Kind::Skip);
        assert_eq!(f.classify(&gd.join("refs/heads/main")), Kind::Git);
        assert_eq!(f.classify(&gd.join("objects/ab/cdef")), Kind::Skip);

        let c = f.collect([r.join("src/main.rs"), r.join("src/main.rs"), gd.join("index"), r.join("target/x")].iter().map(|p| p.as_path()));
        assert_eq!(c.paths, vec!["src/main.rs".to_string()]);
        assert!(c.git && !c.rescan);
    }

    #[test]
    fn worktree_git_dir_outside_the_root() {
        let t = tempfile::tempdir().unwrap();
        let main = t.path().join("main/.git");
        let wt = t.path().join("wt");
        fs::create_dir_all(main.join("worktrees/wt")).unwrap();
        fs::create_dir_all(&wt).unwrap();
        let f = Filter::new(wt.clone(), Some(main.join("worktrees/wt")), Some(main.clone()));
        assert_eq!(f.classify(&main.join("worktrees/wt/index")), Kind::Git);
        assert_eq!(f.classify(&main.join("worktrees/wt/HEAD")), Kind::Git);
        assert_eq!(f.classify(&main.join("refs/heads/feature")), Kind::Git);
        // The worktree's .git is a file; changes to it are not project edits.
        assert_eq!(f.classify(&wt.join(".git")), Kind::Skip);
    }
}
