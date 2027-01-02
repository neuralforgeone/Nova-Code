//! Commands for sessions and environments: worktrees, repo detection, change
//! counts per session folder, tool availability, environment secrets, small
//! state files (written atomically), memory files and the mini chat window.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};

use crate::chats::{fnv, write_atomic};
use crate::secrets::{env_account, Keychain, SecretStore};
use crate::util::blocking;
use crate::{copyfiles, envdetect, git, worktree};

fn data(app: &AppHandle) -> Result<PathBuf, String> {
    app.path().app_data_dir().map_err(|e| e.to_string())
}

/// An absolute folder the UI names (a project root or a session's worktree).
fn folder(p: &str) -> Result<PathBuf, String> {
    let pb = PathBuf::from(p);
    if !pb.is_absolute() || !pb.is_dir() {
        return Err(format!("{p} is not a folder"));
    }
    Ok(pb)
}


#[tauri::command]
pub async fn is_repo(path: String) -> Result<bool, String> {
    let p = folder(&path)?;
    blocking(move || git::is_repo(&p)).await
}

#[tauri::command]
pub async fn git_branches(repo: String) -> Result<worktree::Branches, String> {
    let r = folder(&repo)?;
    blocking(move || worktree::branches(&r)).await
}

/// The branch a session's first message names: `<prefix><slug>`, `nova/` by default.
#[tauri::command]
pub fn branch_name(text: String, prefix: Option<String>) -> Result<String, String> {
    let p = prefix.unwrap_or_else(|| "nova/".into());
    if !worktree::prefix_ok(&p) {
        return Err(format!("{p:?} is not a usable branch prefix"));
    }
    Ok(format!("{p}{}", worktree::slug(&text)))
}

#[tauri::command]
pub async fn worktree_create(app: AppHandle, repo: String, branch: String, base: String, copy_files: Option<Vec<String>>) -> Result<worktree::Created, String> {
    let r = folder(&repo)?;
    let d = data(&app)?;
    blocking(move || {
        let mut w = worktree::create(&d, &r, &branch, &base)?;
        w.copied = copyfiles::copy_into(&r, Path::new(&w.path), &copy_files.unwrap_or_default());
        Ok(w)
    })
    .await
}

/// Ignored files that go with the worktree (the UI names them before deleting).
#[tauri::command]
pub async fn worktree_ignored(path: String, project: String) -> Result<Vec<String>, String> {
    let p = folder(&path)?;
    blocking(move || worktree::ignored_work(&p, std::path::Path::new(&project))).await
}

/// True when the worktree has uncommitted changes (the UI asks before deleting).
#[tauri::command]
pub async fn worktree_dirty(path: String) -> Result<bool, String> {
    let p = folder(&path)?;
    blocking(move || worktree::dirty(&p)).await
}

#[tauri::command]
pub async fn worktree_remove(app: AppHandle, repo: String, path: String, force: bool) -> Result<(), String> {
    // The project folder may be gone (moved or deleted): the session must still be removable.
    let r = PathBuf::from(&repo);
    if !r.is_absolute() {
        return Err(format!("{repo} is not a folder"));
    }
    let d = data(&app)?;
    // Only worktrees NovaCode made, under its own data folder, can be removed here.
    blocking(move || worktree::remove_session(&d, &r, &PathBuf::from(&path), force)).await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MovedSession {
    pub project: String,
    pub folder: String,
}

/// A project just opened: worktree sessions of other project paths that are
/// gone get relinked when git lists their worktrees here (the project moved).
/// Returns the folders that work again.
#[tauri::command]
pub async fn worktree_reconnect(app: AppHandle, repo: String, sessions: Vec<MovedSession>) -> Result<Vec<String>, String> {
    let r = folder(&repo)?;
    let d = data(&app)?;
    let items: Vec<(PathBuf, PathBuf)> = sessions.into_iter().map(|s| (PathBuf::from(s.project), PathBuf::from(s.folder))).filter(|(_, f)| worktree::owned(&d, f)).collect();
    blocking(move || Ok(worktree::reconnect(&r, &items).into_iter().map(|p| p.to_string_lossy().into_owned()).collect())).await
}


#[tauri::command]
pub async fn env_detect(root: String) -> Result<envdetect::Detected, String> {
    let r = folder(&root)?;
    blocking(move || Ok(envdetect::detect_dir(&r))).await
}

#[derive(Serialize)]
pub struct Tools {
    pub git: bool,
    pub docker: bool,
    pub devcontainer: bool,
    pub ssh: bool,
}

fn on_path(names: &[&str]) -> bool {
    let Some(path) = std::env::var_os("PATH") else { return false };
    std::env::split_paths(&path).any(|d| names.iter().any(|n| d.join(n).is_file()))
}

#[tauri::command]
pub async fn env_tools() -> Result<Tools, String> {
    let w = cfg!(windows);
    blocking(move || {
        Ok(Tools {
            git: on_path(if w { &["git.exe"] } else { &["git"] }),
            docker: on_path(if w { &["docker.exe"] } else { &["docker"] }),
            devcontainer: on_path(if w { &["devcontainer.cmd", "devcontainer.exe"] } else { &["devcontainer"] }),
            ssh: on_path(if w { &["ssh.exe"] } else { &["ssh"] }),
        })
    })
    .await
}

#[derive(Serialize, Default, Debug, PartialEq, Eq, Clone, Copy)]
#[serde(rename_all = "camelCase")]
pub struct Changes {
    pub added: u32,
    pub removed: u32,
    pub files: u32,
}

pub fn changes_of(root: &Path) -> Changes {
    match git::status(root) {
        Ok(s) => s.files.iter().fold(Changes::default(), |mut c, f| {
            c.added += f.added;
            c.removed += f.deleted;
            c.files += 1;
            c
        }),
        Err(_) => Changes::default(),
    }
}

/// +/− counts for a session's folder, for the session list.
#[tauri::command]
pub async fn folder_changes(path: String, base: Option<String>) -> Result<BranchChanges, String> {
    let p = folder(&path)?;
    blocking(move || Ok(branch_changes(&p, base.as_deref().unwrap_or("")))).await
}

/// A session's whole change against its base (committed and not), and the
/// part not committed yet. Without a base, both are the uncommitted change.
#[derive(Serialize, Default, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BranchChanges {
    pub added: u32,
    pub removed: u32,
    pub files: u32,
    pub uncommitted: Changes,
}

pub fn branch_changes(root: &Path, base: &str) -> BranchChanges {
    let unc = changes_of(root);
    let mb = if base.is_empty() { None } else { crate::ship::merge_base(root, base) };
    let Some(mb) = mb else {
        return BranchChanges { added: unc.added, removed: unc.removed, files: unc.files, uncommitted: unc };
    };
    // The merge base against the work tree: commits plus tracked edits.
    let mut c = crate::util::git(root);
    c.args(["diff", &mb, "--numstat", "-z", "--no-renames", "--"]);
    let stats = git::parse_numstat(&crate::util::run(c).unwrap_or_default());
    let mut out = BranchChanges { uncommitted: unc, ..Default::default() };
    for (added, removed, _) in stats.values() {
        out.added += added;
        out.removed += removed;
        out.files += 1;
    }
    // New files git does not track yet are not in that diff.
    if let Ok(st) = git::status(root) {
        for f in st.files.iter().filter(|f| f.x == '?') {
            out.added += f.added;
            out.files += 1;
        }
    }
    out
}


#[tauri::command]
pub async fn env_secret_set(env: String, name: String, value: String) -> Result<(), String> {
    blocking(move || Keychain.set(&env_account(&env, &name)?, &value)).await
}

#[tauri::command]
pub async fn env_secret_delete(env: String, name: String) -> Result<(), String> {
    blocking(move || Keychain.delete(&env_account(&env, &name)?)).await
}

#[tauri::command]
pub async fn env_secret_has(env: String, names: Vec<String>) -> Result<HashMap<String, bool>, String> {
    blocking(move || names.into_iter().map(|n| Ok((n.clone(), Keychain.get(&env_account(&env, &n)?)?.is_some()))).collect()).await
}

/// Plain variables plus the environment's secrets, for a terminal.
pub fn env_with_secrets(store: &dyn SecretStore, env: Option<&str>, vars: &HashMap<String, String>, secrets: &[String]) -> Result<Vec<(String, String)>, String> {
    let mut out: Vec<(String, String)> = vars.iter().filter(|(k, _)| valid_var(k)).map(|(k, v)| (k.clone(), v.clone())).collect();
    if let Some(e) = env {
        for n in secrets {
            if let Some(v) = store.get(&env_account(e, n)?)? {
                out.push((n.clone(), v));
            }
        }
    }
    Ok(out)
}

pub fn valid_var(k: &str) -> bool {
    !k.is_empty() && k.len() <= 128 && !k.starts_with(|c: char| c.is_ascii_digit()) && k.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
}


fn state_file(app: &AppHandle, name: &str) -> Result<PathBuf, String> {
    if name.is_empty() || name.len() > 64 || !name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return Err(format!("bad state name {name:?}"));
    }
    Ok(data(app)?.join("state").join(format!("{name}.json")))
}

#[tauri::command]
pub async fn state_load(app: AppHandle, name: String) -> Result<Option<String>, String> {
    let p = state_file(&app, &name)?;
    blocking(move || match std::fs::read_to_string(&p) {
        Ok(s) => Ok(Some(s)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.to_string()),
    })
    .await
}

#[tauri::command]
pub async fn state_save(app: AppHandle, name: String, data: String) -> Result<(), String> {
    serde_json::from_str::<serde_json::Value>(&data).map_err(|e| format!("not JSON: {e}"))?;
    let p = state_file(&app, &name)?;
    blocking(move || write_atomic(&p, &data)).await
}


/// `<data>/memory/global` or `<data>/memory/projects/<hash of the repo root>`.
/// The sidecar uses the same layout (sidecar/memory.ts).
pub fn memory_dir(data: &Path, project: Option<&str>) -> PathBuf {
    match project {
        None => data.join("memory").join("global"),
        Some(root) => data.join("memory").join("projects").join(format!("{:016x}", fnv(&project_key(root)))),
    }
}

/// Same key as `chats::file_name`: forward slashes, no trailing slash, lower case on Windows and macOS.
pub fn project_key(root: &str) -> String {
    let mut k = root.trim_end_matches(['/', '\\']).replace('\\', "/");
    if cfg!(any(windows, target_os = "macos")) {
        k = k.to_lowercase();
    }
    k
}

pub fn memory_file_ok(f: &str) -> bool {
    f.ends_with(".md") && f.len() <= 80 && f[..f.len() - 3].chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') && f.len() > 3
}

#[derive(Serialize)]
pub struct MemFile {
    pub file: String,
    pub text: String,
}

#[tauri::command]
pub async fn memory_list(app: AppHandle, project: Option<String>) -> Result<Vec<MemFile>, String> {
    let dir = memory_dir(&data(&app)?, project.as_deref());
    blocking(move || {
        let mut out = Vec::new();
        if let Ok(rd) = std::fs::read_dir(&dir) {
            for e in rd.flatten() {
                let f = e.file_name().to_string_lossy().into_owned();
                if memory_file_ok(&f) && f != "INDEX.md" {
                    if let Ok(text) = std::fs::read_to_string(e.path()) {
                        out.push(MemFile { file: f, text });
                    }
                }
            }
        }
        out.sort_by(|a, b| a.file.cmp(&b.file));
        Ok(out)
    })
    .await
}

#[tauri::command]
pub async fn memory_write(app: AppHandle, project: Option<String>, file: String, text: String) -> Result<(), String> {
    if !memory_file_ok(&file) {
        return Err("bad memory file name".into());
    }
    let p = memory_dir(&data(&app)?, project.as_deref()).join(file);
    blocking(move || write_atomic(&p, &text)).await
}

#[tauri::command]
pub async fn memory_delete(app: AppHandle, project: Option<String>, file: String) -> Result<(), String> {
    if !memory_file_ok(&file) {
        return Err("bad memory file name".into());
    }
    let p = memory_dir(&data(&app)?, project.as_deref()).join(file);
    blocking(move || match std::fs::remove_file(&p) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.to_string()),
    })
    .await
}


#[tauri::command]
pub async fn mini_open(app: AppHandle) -> Result<(), String> {
    if let Some(w) = app.get_webview_window("mini") {
        let _ = w.show();
        let _ = w.unminimize();
        return w.set_focus().map_err(|e| e.to_string());
    }
    WebviewWindowBuilder::new(&app, "mini", WebviewUrl::App("index.html#mini".into()))
        .title("NovaCode mini chat")
        .inner_size(360.0, 460.0)
        .min_inner_size(300.0, 260.0)
        .always_on_top(true)
        .decorations(false)
        .skip_taskbar(false)
        .build()
        .map(|w| crate::chrome::harden(&w))
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn mini_close(app: AppHandle) {
    if let Some(w) = app.get_webview_window("mini") {
        let _ = w.close();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::secrets::MemoryStore;

    #[test]
    fn memory_paths_stay_in_the_memory_folder() {
        let d = Path::new("/data");
        assert_eq!(memory_dir(d, None), Path::new("/data/memory/global"));
        let a = memory_dir(d, Some("C:\\work\\nova-api"));
        let b = memory_dir(d, Some("C:/work/nova-api/"));
        assert_eq!(a, b);
        assert!(a.starts_with("/data/memory/projects"));
        assert!(memory_file_ok("prefers-pnpm.md"));
        assert!(!memory_file_ok("../x.md"));
        assert!(!memory_file_ok("a/b.md"));
        assert!(!memory_file_ok("x.txt"));
        assert!(!memory_file_ok(".md"));
    }

    #[test]
    fn terminal_env_gets_plain_vars_and_keychain_secrets() {
        let s = MemoryStore::default();
        s.set(&env_account("pg", "API_TOKEN").unwrap(), "tok").unwrap();
        let vars: HashMap<String, String> = [("RUST_LOG".to_string(), "info".to_string()), ("bad-name".to_string(), "x".to_string())].into();
        let mut e = env_with_secrets(&s, Some("pg"), &vars, &["API_TOKEN".into(), "NOPE".into()]).unwrap();
        e.sort();
        assert_eq!(e, vec![("API_TOKEN".to_string(), "tok".to_string()), ("RUST_LOG".to_string(), "info".to_string())]);
        assert!(env_with_secrets(&s, Some("pg"), &HashMap::new(), &["A-B".into()]).is_err());
    }

    #[test]
    fn change_counts_for_a_folder() {
        let t = tempfile::tempdir().unwrap();
        let r = t.path();
        let g = |args: &[&str]| {
            let mut c = crate::util::git(r);
            c.args(args);
            crate::util::run(c).unwrap();
        };
        g(&["init", "-q"]);
        std::fs::write(r.join("a.txt"), "1\n2\n").unwrap();
        g(&["add", "."]);
        g(&["-c", "user.name=t", "-c", "user.email=t@t.invalid", "commit", "-qm", "i"]);
        std::fs::write(r.join("a.txt"), "1\nx\ny\n").unwrap();
        let c = changes_of(r);
        assert_eq!(c, Changes { added: 2, removed: 1, files: 1 });
        assert_eq!(changes_of(Path::new("/definitely/not/here")), Changes::default());
        // Against a base: commits count too, and the uncommitted part is apart.
        g(&["branch", "-M", "main"]);
        g(&["switch", "-q", "-c", "nova/x"]);
        g(&["add", "."]);
        g(&["-c", "user.name=t", "-c", "user.email=t@t.invalid", "commit", "-qm", "c"]);
        std::fs::write(r.join("b.txt"), "new
").unwrap();
        let b = branch_changes(r, "main");
        assert_eq!((b.added, b.removed, b.files), (3, 1, 2));
        assert_eq!(b.uncommitted, Changes { added: 1, removed: 0, files: 1 });
        let none = branch_changes(r, "");
        assert_eq!((none.added, none.removed), (1, 0));
    }
}
