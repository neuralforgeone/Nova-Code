//! Chat threads on disk, one file per project under app data `chats/`, named by a
//! stable hash of the project path. A file holds the thread and the agent's resume
//! state, never a key (the UI never has one).

use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

/// FNV-1a: stable across Rust versions, unlike the std hasher.
pub fn fnv(s: &str) -> u64 {
    let mut h: u64 = 0xcbf29ce484222325;
    for b in s.bytes() {
        h ^= b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    h
}

/// The chat file name for a project folder. Case and trailing slashes do not
/// matter on Windows and macOS, where paths are case-insensitive.
pub fn file_name(root: &str) -> String {
    let mut k = root.trim_end_matches(['/', '\\']).replace('\\', "/");
    if cfg!(any(windows, target_os = "macos")) {
        k = k.to_lowercase();
    }
    format!("{:016x}.json", fnv(&k))
}

/// Writes through a temp file and a rename, so a crash never leaves half a file.
pub fn write_atomic(path: &Path, data: &str) -> Result<(), String> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    // A temp file of its own: two saves of the same file at once never write into one temp file.
    static SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let n = SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let tmp = path.with_extension(format!("json.{}-{n}.tmp", std::process::id()));
    std::fs::write(&tmp, data).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, path).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        e.to_string()
    })
}

fn dir(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().app_data_dir().map_err(|e| e.to_string())?.join("chats"))
}

const MAX: usize = 32 * 1024 * 1024;

#[tauri::command]
pub async fn chat_load(app: AppHandle, root: String) -> Result<Option<String>, String> {
    let p = dir(&app)?.join(file_name(&root));
    crate::util::blocking(move || match std::fs::read_to_string(&p) {
        Ok(s) => Ok(Some(s)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.to_string()),
    })
    .await
}

#[tauri::command]
pub async fn chat_save(app: AppHandle, root: String, data: String) -> Result<(), String> {
    if data.len() > MAX {
        return Err("the chat is too large to save".into());
    }
    serde_json::from_str::<serde_json::Value>(&data).map_err(|e| format!("not JSON: {e}"))?;
    let p = dir(&app)?.join(file_name(&root));
    crate::util::blocking(move || write_atomic(&p, &data)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_are_stable_and_path_insensitive() {
        assert_eq!(fnv(""), 0xcbf29ce484222325);
        assert_eq!(fnv("a"), 0xaf63dc4c8601ec8c);
        assert_eq!(file_name("C:\\work\\nova-api"), file_name("C:/work/nova-api/"));
        assert_ne!(file_name("/work/a"), file_name("/work/b"));
        assert!(file_name("/x").ends_with(".json"));
    }

    #[test]
    fn atomic_write_replaces() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("chats").join("x.json");
        write_atomic(&p, "{\"a\":1}").unwrap();
        write_atomic(&p, "{\"a\":2}").unwrap();
        assert_eq!(std::fs::read_to_string(&p).unwrap(), "{\"a\":2}");
        let left: Vec<_> = std::fs::read_dir(p.parent().unwrap()).unwrap().filter_map(|e| e.ok()).filter(|e| e.file_name().to_string_lossy().ends_with(".tmp")).collect();
        assert!(left.is_empty());
    }

    #[test]
    fn saves_of_one_file_at_once_never_mix() {
        let d = tempfile::tempdir().unwrap();
        let p = std::sync::Arc::new(d.path().join("state.json"));
        let threads: Vec<_> = (0..8)
            .map(|t| {
                let p = p.clone();
                std::thread::spawn(move || {
                    let body = format!("{{\"t\":{t},\"pad\":\"{}\"}}", "x".repeat(200_000 + t * 1000));
                    for _ in 0..40 {
                        let _ = write_atomic(&p, &body);
                        let s = std::fs::read_to_string(&*p).unwrap_or_default();
                        assert!(s.is_empty() || serde_json::from_str::<serde_json::Value>(&s).is_ok(), "a save mixed two writes");
                    }
                })
            })
            .collect();
        for t in threads {
            t.join().unwrap();
        }
        serde_json::from_str::<serde_json::Value>(&std::fs::read_to_string(&*p).unwrap()).unwrap();
    }
}
