// Settings › Privacy › "Delete all NovaCode data". Keychain entries go at once. Files go
// at the next start, before anything opens them: a running app writes some of them back
// on exit. Project folders and their branches are never touched.

use crate::secrets::{self, Keychain, SecretStore};
use serde::Serialize;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

const MARKER: &str = "wipe-pending";

#[derive(Serialize, Debug, PartialEq)]
pub struct Entry {
    pub name: String,
    pub dir: bool,
    pub files: u64,
    pub bytes: u64,
}

#[derive(Serialize)]
pub struct Inventory {
    pub folder: String,
    pub entries: Vec<Entry>,
    pub accounts: Vec<String>,
    /// macOS: the browser kept data, which WebKit has outside the folder.
    pub browser: bool,
}

/// Files and bytes under `p`, without following links (a worktree's .git file is counted, its repo is not).
fn size(p: &Path) -> (u64, u64) {
    let Ok(m) = std::fs::symlink_metadata(p) else { return (0, 0) };
    if !m.is_dir() {
        return (1, m.len());
    }
    std::fs::read_dir(p).map(|rd| rd.flatten().map(|e| size(&e.path())).fold((0, 0), |a, b| (a.0 + b.0, a.1 + b.1))).unwrap_or((0, 0))
}

/// What the app data folder holds, top level first.
pub fn entries(dir: &Path) -> Vec<Entry> {
    let mut v: Vec<Entry> = std::fs::read_dir(dir)
        .map(|rd| {
            rd.flatten()
                .filter(|e| e.file_name() != MARKER)
                .map(|e| {
                    let (files, bytes) = size(&e.path());
                    Entry { name: e.file_name().to_string_lossy().into_owned(), dir: e.path().is_dir(), files, bytes }
                })
                .collect()
        })
        .unwrap_or_default();
    v.sort_by(|a, b| a.name.cmp(&b.name));
    v
}

/// Accounts filed under NovaCode's keychain service that the OS can list. Only Windows
/// can enumerate; elsewhere the UI's list of known accounts is the whole list.
#[cfg(windows)]
fn listed_accounts() -> Vec<String> {
    use windows::core::PCWSTR;
    use windows::Win32::Security::Credentials::{CredEnumerateW, CredFree, CRED_ENUMERATE_FLAGS, CREDENTIALW};
    let mut out = Vec::new();
    // The filter takes a prefix ("name*"). Asking only for NovaCode's account kinds keeps
    // other apps' credentials out of this process.
    for prefix in ["provider:*", "env:*", "github:*"] {
        let filter: Vec<u16> = prefix.encode_utf16().chain(Some(0)).collect();
        let mut count = 0u32;
        let mut creds: *mut *mut CREDENTIALW = std::ptr::null_mut();
        // SAFETY: CredEnumerateW fills `creds` with `count` valid pointers, freed once by CredFree.
        unsafe {
            if CredEnumerateW(PCWSTR(filter.as_ptr()), Some(CRED_ENUMERATE_FLAGS(0)), &mut count, &mut creds).is_err() || creds.is_null() {
                continue;
            }
            for c in std::slice::from_raw_parts(creds, count as usize) {
                let c = &**c;
                // The keychain crate files an entry as "<account>.<service>".
                let target = if c.TargetName.is_null() { String::new() } else { c.TargetName.to_string().unwrap_or_default() };
                if target.ends_with(&format!(".{}", secrets::SERVICE)) {
                    out.push(account_of_target(&target));
                }
            }
            CredFree(creds as *const _);
        }
    }
    out
}

#[cfg(not(windows))]
fn listed_accounts() -> Vec<String> {
    Vec::new()
}

/// "provider:x.dev.novacode.app" → "provider:x".
#[cfg_attr(not(any(windows, test)), allow(dead_code))]
fn account_of_target(target: &str) -> String {
    target.strip_suffix(&format!(".{}", secrets::SERVICE)).unwrap_or(target).to_string()
}

/// Every NovaCode account that holds something: the ones the OS lists, plus the UI's known
/// accounts and the GitHub tokens for the given API bases when the store has them. Anything
/// that is not a NovaCode account is dropped.
fn accounts(store: &dyn SecretStore, listed: Vec<String>, known: &[String], github_bases: &[String]) -> Vec<String> {
    let mut all: Vec<String> = listed.into_iter().filter(|a| secrets::is_novacode_account(a)).collect();
    let maybe = known.iter().cloned().chain(github_bases.iter().map(|b| secrets::github_account(b.trim_end_matches('/'))));
    all.extend(maybe.filter(|a| secrets::is_novacode_account(a) && matches!(store.get(a), Ok(Some(_)))));
    all.sort();
    all.dedup();
    all
}

/// Removes NovaCode's accounts among `candidates` and nothing else; returns what went.
pub fn sweep(store: &dyn SecretStore, candidates: &[String]) -> Vec<String> {
    candidates.iter().filter(|a| secrets::is_novacode_account(a)).filter(|a| store.delete(a).is_ok()).cloned().collect()
}

/// At startup: when a wipe was asked for, empty the app data folder before anything reads it.
pub fn run_pending(dir: &Path) -> bool {
    if !dir.join(MARKER).exists() {
        return false;
    }
    // A program of the last run may still hold a file for a moment. The mark goes with the rest:
    // another try at the next start would delete what was made since.
    for wait in [0u64, 200, 500, 1000, 1500] {
        std::thread::sleep(std::time::Duration::from_millis(wait));
        let Ok(rd) = std::fs::read_dir(dir) else { break };
        let mut left = false;
        for e in rd.flatten() {
            let p = e.path();
            let gone = if p.is_dir() && !e.file_type().map(|t| t.is_symlink()).unwrap_or(false) { std::fs::remove_dir_all(&p) } else { std::fs::remove_file(&p) };
            left |= gone.is_err();
        }
        if !left {
            break;
        }
    }
    true
}

fn data_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path().app_data_dir().map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn data_inventory(app: AppHandle, known: Vec<String>, github_bases: Vec<String>) -> Result<Inventory, String> {
    let dir = data_dir(&app)?;
    let browser = crate::browser::has_kept(&app).await;
    Ok(Inventory { folder: dir.display().to_string(), entries: entries(&dir), accounts: accounts(&Keychain, listed_accounts(), &known, &github_bases), browser })
}

/// Removes the keychain entries now, marks the files for removal and restarts.
#[tauri::command]
pub async fn data_wipe(app: AppHandle, known: Vec<String>, github_bases: Vec<String>) -> Result<Vec<String>, String> {
    let dir = data_dir(&app)?;
    // Not in the folder the next start empties: WebKit deletes it, while it runs.
    #[cfg(target_os = "macos")]
    crate::browser::browser_clear_data(app.clone()).await?;
    let removed = sweep(&Keychain, &accounts(&Keychain, listed_accounts(), &known, &github_bases));
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    std::fs::write(dir.join(MARKER), b"").map_err(|e| format!("could not mark the data for removal: {e}"))?;
    let h = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(300));
        h.restart();
    });
    Ok(removed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::secrets::MemoryStore;

    #[test]
    fn the_sweep_removes_only_novacode_accounts() {
        let store = MemoryStore::default();
        for a in ["provider:anthropic-1", "env:rust-pg:API_TOKEN", "github:00000000deadbeef"] {
            store.set(a, "x").unwrap();
        }
        let candidates: Vec<String> = ["provider:anthropic-1", "env:rust-pg:API_TOKEN", "github:00000000deadbeef", "ssh:my-server", "git:https://github.com", "provider:../x", "other"].iter().map(|s| s.to_string()).collect();
        let removed = sweep(&store, &candidates);
        assert_eq!(removed, vec!["provider:anthropic-1", "env:rust-pg:API_TOKEN", "github:00000000deadbeef"]);
        assert_eq!(store.get("provider:anthropic-1").unwrap(), None);
        // Accounts of other apps never make it into the list in the first place.
        let os = vec!["git:https://github.com".to_string(), "MicrosoftAccount:user".to_string(), "provider:anthropic-1".to_string()];
        let listed = accounts(&store, os, &["provider:never-saved".into()], &["https://api.github.com".into()]);
        assert_eq!(listed, vec!["provider:anthropic-1"]);
        assert_eq!(account_of_target("provider:x.dev.novacode.app"), "provider:x");
    }

    /// A program that has not ended yet can still hold a file when the wipe starts.
    #[cfg(windows)]
    #[test]
    fn a_wipe_waits_for_a_file_that_is_still_in_use() {
        use std::os::windows::fs::OpenOptionsExt;
        let t = tempfile::tempdir().unwrap();
        let dir = t.path().join("data");
        std::fs::create_dir_all(dir.join("chats")).unwrap();
        std::fs::write(dir.join(MARKER), b"").unwrap();
        let held = std::fs::OpenOptions::new().write(true).create(true).truncate(true).share_mode(0).open(dir.join("chats").join("a.json")).unwrap();
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(600));
            drop(held);
        });
        assert!(run_pending(&dir));
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 0);
    }

    #[test]
    fn files_go_only_when_a_wipe_was_asked_for() {
        let dir = std::env::temp_dir().join(format!("nova-wipe-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("chats")).unwrap();
        std::fs::write(dir.join("chats").join("a.json"), "{}").unwrap();
        std::fs::write(dir.join("settings.json"), "{}").unwrap();
        assert_eq!(entries(&dir), vec![Entry { name: "chats".into(), dir: true, files: 1, bytes: 2 }, Entry { name: "settings.json".into(), dir: false, files: 1, bytes: 2 }]);
        assert!(!run_pending(&dir));
        assert!(dir.join("settings.json").exists());
        std::fs::write(dir.join(MARKER), b"").unwrap();
        assert!(run_pending(&dir));
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 0);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
