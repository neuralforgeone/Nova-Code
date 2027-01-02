//! Chat threads on disk, one file per project under app data `chats/`, named by a
//! stable hash of the project path. A file holds the thread and the agent's resume
//! state, never a key (the UI never has one).

use std::io::Write;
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
    let write = || {
        let mut f = std::fs::File::create(&tmp)?;
        f.write_all(data.as_bytes())?;
        // On the disk before the rename: after a power cut the file could be empty.
        f.sync_all()
    };
    write().and_then(|_| std::fs::rename(&tmp, path)).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        e.to_string()
    })
}

/// A chat file kept aside: its name plus `.bad`, then `.bad.2`, `.bad.3`…
pub fn aside_name(name: &str, n: u32) -> String {
    if n <= 1 {
        format!("{name}.bad")
    } else {
        format!("{name}.bad.{n}")
    }
}

/// Renames a chat file to a name no earlier file has, keeping its bytes as they are.
pub fn set_aside(p: &Path) -> Result<PathBuf, String> {
    let name = p.file_name().and_then(|n| n.to_str()).ok_or("the chat file has no name")?;
    let dir = p.parent().ok_or("the chat file has no folder")?;
    let mut n = 1;
    loop {
        let to = dir.join(aside_name(name, n));
        // create_new reserves the name, so an earlier .bad file is never replaced.
        match std::fs::OpenOptions::new().write(true).create_new(true).open(&to) {
            Ok(_) => {
                return std::fs::rename(p, &to).map(|_| to.clone()).map_err(|e| {
                    let _ = std::fs::remove_file(&to);
                    e.to_string()
                });
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => n += 1,
            Err(e) => return Err(e.to_string()),
        }
    }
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
    let p = dir(&app)?.join(file_name(&root));
    crate::util::blocking(move || save(&p, &data)).await
}

fn save(p: &Path, data: &str) -> Result<(), String> {
    serde_json::from_str::<serde::de::IgnoredAny>(data).map_err(|e| format!("not JSON: {e}"))?;
    // The first save in parts: the one file it was before stays as a copy for a while.
    if data.starts_with("{\"v\":3") && starts_with(p, b"{\"v\":2") {
        std::fs::copy(p, p.with_extension(WHOLE)).map_err(|e| e.to_string())?;
    }
    write_atomic(p, data)
}

/// Ending of the copy of a chat from before it was saved in parts.
const WHOLE: &str = "json.whole";

fn starts_with(p: &Path, head: &[u8]) -> bool {
    use std::io::Read;
    let mut buf = vec![0; head.len()];
    std::fs::File::open(p).and_then(|mut f| f.read_exact(&mut buf)).is_ok() && buf == head
}

/// At startup: removes those copies once they are a month old.
pub fn drop_old_copies(chats: &Path, age: std::time::Duration) {
    let Ok(rd) = std::fs::read_dir(chats) else { return };
    for p in rd.flatten().map(|e| e.path()).filter(|p| p.to_string_lossy().ends_with(WHOLE)) {
        let old = std::fs::metadata(&p).and_then(|m| m.created().or_else(|_| m.modified())).is_ok_and(|t| t.elapsed().is_ok_and(|e| e > age));
        if old {
            let _ = std::fs::remove_file(&p);
        }
    }
}

/// Removes parts of chats. Only names with a `#`: a chat's own file is never removed here.
#[tauri::command]
pub async fn chat_drop(app: AppHandle, roots: Vec<String>) -> Result<(), String> {
    let d = dir(&app)?;
    crate::util::blocking(move || {
        for r in roots.iter().filter(|r| r.contains('#')) {
            let _ = std::fs::remove_file(d.join(file_name(r)));
        }
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn chat_set_aside(app: AppHandle, root: String) -> Result<(), String> {
    let p = dir(&app)?.join(file_name(&root));
    crate::util::blocking(move || set_aside(&p).map(|_| ())).await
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
    fn the_first_save_in_parts_keeps_the_whole_file_for_a_while() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("x.json");
        let copy = d.path().join("x.json.whole");
        save(&p, r#"{"v":2,"items":[1]}"#).unwrap();
        save(&p, r#"{"v":2,"items":[1,2]}"#).unwrap();
        assert!(!copy.exists());
        for n in 1..3 {
            save(&p, &format!(r#"{{"v":3,"parts":["a"],"items":[{n}]}}"#)).unwrap();
            assert_eq!(std::fs::read_to_string(&copy).unwrap(), r#"{"v":2,"items":[1,2]}"#);
        }
        assert!(save(&p, "{\"v\":3,").is_err(), "not JSON");
        drop_old_copies(d.path(), std::time::Duration::from_secs(3600));
        assert!(copy.exists());
        std::thread::sleep(std::time::Duration::from_millis(30));
        drop_old_copies(d.path(), std::time::Duration::from_millis(10));
        assert!(!copy.exists() && p.exists());
    }

    #[test]
    fn aside_names_count_up() {
        assert_eq!(aside_name("x.json", 1), "x.json.bad");
        assert_eq!(aside_name("x.json", 2), "x.json.bad.2");
    }

    #[test]
    fn set_aside_keeps_the_raw_bytes_and_never_replaces_an_earlier_file() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("x.json");
        std::fs::write(d.path().join("x.json.bad"), "first").unwrap();
        let broken: &[u8] = &[0xff, 0xfe, b'{', b' '];
        std::fs::write(&p, broken).unwrap();
        let to = set_aside(&p).unwrap();
        assert_eq!(to.file_name().unwrap(), "x.json.bad.2");
        assert_eq!(std::fs::read(&to).unwrap(), broken);
        assert_eq!(std::fs::read_to_string(d.path().join("x.json.bad")).unwrap(), "first");
        assert!(!p.exists());
    }

    #[test]
    fn set_aside_fails_without_a_file() {
        let d = tempfile::tempdir().unwrap();
        assert!(set_aside(&d.path().join("x.json")).is_err());
        assert!(!d.path().join("x.json.bad").exists());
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
