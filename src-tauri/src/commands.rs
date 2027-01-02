//! Tauri commands for the workspace. The open project's root lives here; the
//! UI only ever sends paths relative to it (see `util::resolve`).

use serde::Serialize;
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::{AppHandle, State};

use crate::util::blocking;
use crate::{git, pty, search, tree, watch};

struct Project {
    root: PathBuf,
    _watcher: Option<watch::ProjectWatcher>,
}

#[derive(Default)]
pub struct Workspace {
    project: Mutex<Option<Project>>,
}

impl Workspace {
    fn root(&self) -> Result<PathBuf, String> {
        self.project.lock().unwrap().as_ref().map(|p| p.root.clone()).ok_or_else(|| "no project is open".into())
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectInfo {
    pub root: String,
    pub name: String,
    pub repo: bool,
    pub branch: Option<String>,
    /// False when live updates could not start; the UI then offers a refresh.
    pub watching: bool,
    /// Set when git could not say whether this is a repository (not installed, untrusted folder).
    pub git_error: Option<String>,
}

#[tauri::command]
pub async fn open_project(app: AppHandle, ws: State<'_, Workspace>, path: String) -> Result<ProjectInfo, String> {
    let root = std::path::absolute(PathBuf::from(&path)).map_err(|e| e.to_string())?;
    if !root.is_dir() {
        return Err(format!("{path} is not a folder"));
    }
    let r = root.clone();
    let (repo, branch, dirs, git_error) = blocking(move || {
        let (repo, err) = match git::is_repo(&r) {
            Ok(b) => (b, None),
            Err(e) => (false, Some(e)),
        };
        Ok((repo, if repo { git::branch(&r) } else { None }, if repo { git::git_dirs(&r) } else { None }, err))
    })
    .await?;
    // Drop the old watcher before starting a new one.
    *ws.project.lock().unwrap() = None;
    let (gd, cd) = dirs.map(|(a, b)| (Some(a), Some(b))).unwrap_or((None, None));
    let watcher = match watch::start(app, root.clone(), gd, cd) {
        Ok(w) => Some(w),
        Err(e) => {
            eprintln!("novacode: {e}");
            None
        }
    };
    let watching = watcher.is_some();
    let name = root.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| root.to_string_lossy().into_owned());
    let info = ProjectInfo { root: root.to_string_lossy().into_owned(), name, repo, branch, watching, git_error };
    *ws.project.lock().unwrap() = Some(Project { root, _watcher: watcher });
    Ok(info)
}

/// How long `dirs_exist` waits: a folder on a network drive that is off answers after 20 seconds.
const DRIVE_WAIT: std::time::Duration = std::time::Duration::from_secs(2);

/// One answer per path. A path that `check` has not answered in time counts as there.
fn all_exist(paths: Vec<String>, wait: std::time::Duration, check: fn(&str) -> bool) -> Vec<bool> {
    let mut ok = vec![true; paths.len()];
    let (tx, rx) = std::sync::mpsc::channel();
    for (i, p) in paths.into_iter().enumerate() {
        let tx = tx.clone();
        std::thread::spawn(move || tx.send((i, check(&p))));
    }
    drop(tx);
    let end = std::time::Instant::now() + wait;
    while let Ok((i, there)) = rx.recv_timeout(end.saturating_duration_since(std::time::Instant::now())) {
        ok[i] = there;
    }
    ok
}

/// Which of these folders still exist (the recent-projects lists hide or mark the rest).
#[tauri::command]
pub async fn dirs_exist(mut paths: Vec<String>) -> Result<Vec<bool>, String> {
    paths.truncate(100);
    blocking(move || Ok(all_exist(paths, DRIVE_WAIT, |p| std::path::Path::new(p).is_dir()))).await
}

#[tauri::command]
pub fn close_project(ws: State<'_, Workspace>) {
    *ws.project.lock().unwrap() = None;
}

#[tauri::command]
pub async fn project_branch(ws: State<'_, Workspace>) -> Result<Option<String>, String> {
    let root = ws.root()?;
    blocking(move || Ok(git::branch(&root))).await
}

/// What a repository would start by itself (see `git::programs`), to ask before it is opened.
#[tauri::command]
pub async fn repo_programs(path: String) -> Result<Vec<String>, String> {
    blocking(move || Ok(git::programs(std::path::Path::new(&path)))).await
}

/// The project's identity for moved folders (see `git::fingerprint`).
#[tauri::command]
pub async fn project_print(path: String) -> Result<Option<String>, String> {
    let p = std::path::PathBuf::from(path);
    blocking(move || Ok(if p.is_absolute() && p.is_dir() { git::fingerprint(&p) } else { None })).await
}

#[tauri::command]
pub async fn list_dir(ws: State<'_, Workspace>, rel: String) -> Result<Vec<tree::Entry>, String> {
    let root = ws.root()?;
    blocking(move || tree::list_dir(&root, &rel)).await
}

#[tauri::command]
pub async fn read_file(ws: State<'_, Workspace>, rel: String) -> Result<tree::FileText, String> {
    let root = ws.root()?;
    blocking(move || tree::read_text(&root, &rel)).await
}

#[tauri::command]
pub async fn write_file(ws: State<'_, Workspace>, rel: String, text: String, eol: String, bom: bool) -> Result<(), String> {
    let root = ws.root()?;
    blocking(move || tree::write_text(&root, &rel, &text, &eol, bom)).await
}

#[tauri::command]
pub async fn create_path(ws: State<'_, Workspace>, parent: String, name: String, dir: bool) -> Result<String, String> {
    let root = ws.root()?;
    blocking(move || tree::create(&root, &parent, &name, dir)).await
}

#[tauri::command]
pub async fn rename_path(ws: State<'_, Workspace>, rel: String, new_name: String) -> Result<String, String> {
    let root = ws.root()?;
    blocking(move || tree::rename(&root, &rel, &new_name)).await
}

#[tauri::command]
pub async fn delete_path(ws: State<'_, Workspace>, rel: String) -> Result<(), String> {
    let root = ws.root()?;
    blocking(move || tree::delete(&root, &rel)).await
}

#[tauri::command]
pub async fn git_status(ws: State<'_, Workspace>) -> Result<git::RepoStatus, String> {
    let root = ws.root()?;
    blocking(move || git::status(&root)).await
}

#[tauri::command]
pub async fn git_head_text(ws: State<'_, Workspace>, rel: String) -> Result<Option<String>, String> {
    let root = ws.root()?;
    blocking(move || git::head_text(&root, &rel)).await
}

#[tauri::command]
pub async fn git_stage(ws: State<'_, Workspace>, paths: Vec<String>) -> Result<(), String> {
    let root = ws.root()?;
    blocking(move || git::stage(&root, &paths)).await
}

#[tauri::command]
pub async fn git_unstage(ws: State<'_, Workspace>, paths: Vec<String>) -> Result<(), String> {
    let root = ws.root()?;
    blocking(move || git::unstage(&root, &paths)).await
}

#[tauri::command]
pub async fn find_in_files(ws: State<'_, Workspace>, query: search::Query) -> Result<search::Results, String> {
    let root = ws.root()?;
    blocking(move || search::search(&root, &query)).await
}

#[tauri::command]
pub async fn list_shells() -> Result<Vec<pty::Shell>, String> {
    blocking(|| Ok(pty::detect_shells())).await
}

#[derive(Serialize)]
pub struct Spawned {
    pub id: u32,
    pub shell: pty::Shell,
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn pty_spawn(
    ws: State<'_, Workspace>,
    ptys: State<'_, pty::Ptys>,
    shell: Option<String>,
    cols: u16,
    rows: u16,
    cwd: Option<String>,
    vars: Option<std::collections::HashMap<String, String>>,
    env_id: Option<String>,
    secrets: Option<Vec<String>>,
    on_data: Channel<InvokeResponseBody>,
    on_exit: Channel<i64>,
) -> Result<Spawned, String> {
    let shells = pty::detect_shells();
    let sh = pty::pick_shell(&shells, shell.as_deref()).ok_or("no shell found on this computer")?;
    // A session's terminal starts in that session's folder (its worktree).
    let asked = cwd.map(PathBuf::from).filter(|p| p.is_absolute() && p.is_dir());
    let cwd = asked.or_else(|| ws.root().ok()).or_else(|| std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")).map(PathBuf::from)).unwrap_or_else(|| PathBuf::from("."));
    let env = crate::sessions::env_with_secrets(&crate::secrets::Keychain, env_id.as_deref(), &vars.unwrap_or_default(), &secrets.unwrap_or_default())?;
    let id = ptys.spawn(
        pty::SpawnOpts { shell: &sh, cwd: &cwd, cols, rows, env },
        move |bytes| {
            let _ = on_data.send(InvokeResponseBody::Raw(bytes));
        },
        move |_, code| {
            let _ = on_exit.send(code);
        },
    )?;
    Ok(Spawned { id, shell: sh })
}

#[tauri::command]
pub async fn pty_write(ptys: State<'_, pty::Ptys>, id: u32, data: String) -> Result<(), String> {
    let ptys = ptys.inner().clone();
    blocking(move || ptys.write(id, data.as_bytes())).await
}

#[tauri::command]
pub fn pty_resize(ptys: State<'_, pty::Ptys>, id: u32, cols: u16, rows: u16) -> Result<(), String> {
    ptys.resize(id, cols, rows)
}

#[tauri::command]
pub async fn pty_kill(ptys: State<'_, pty::Ptys>, id: u32) -> Result<(), String> {
    let ptys = ptys.inner().clone();
    blocking(move || {
        ptys.kill(id);
        Ok(())
    })
    .await
}

/// Called when the UI starts: a reloaded page has lost its terminals, so any
/// shells still running belong to nobody.
#[tauri::command]
pub async fn pty_kill_all(ptys: State<'_, pty::Ptys>) -> Result<(), String> {
    let ptys = ptys.inner().clone();
    blocking(move || {
        ptys.kill_all();
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn list_files(ws: State<'_, Workspace>) -> Result<Vec<String>, String> {
    let root = ws.root()?;
    blocking(move || Ok(search::list_files(&root, 50_000))).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, Instant};

    #[test]
    fn one_dead_drive_does_not_hold_up_the_folder_check() {
        let t = Instant::now();
        let paths = ["here", "dead", "gone"].map(String::from).to_vec();
        let ok = all_exist(paths, Duration::from_millis(300), |p| {
            if p == "dead" {
                std::thread::sleep(Duration::from_secs(5));
            }
            p == "here"
        });
        assert_eq!(ok, [true, true, false], "no answer counts as there");
        assert!(t.elapsed() < Duration::from_secs(3));
        assert!(all_exist(vec![], Duration::from_secs(5), |_| false).is_empty());
    }
}
