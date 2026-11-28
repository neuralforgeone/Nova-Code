// Opt-in panic reports. The hook only writes a local file while reports are on
// (`crash_optin`). Nothing is sent from here: the UI reads it with `crash_take_pending`,
// redacts it and sends it only when the user chooses to.

use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;

static OPT_IN: AtomicBool = AtomicBool::new(false);
static FILE: OnceLock<PathBuf> = OnceLock::new();
const NAME: &str = "crash-pending.json";

#[derive(Serialize, serde::Deserialize, Debug, PartialEq)]
pub struct Panic {
    pub message: String,
    pub location: String,
    pub thread: String,
    pub time: u64,
}

fn now() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

/// The text a panic carries (`panic!("…")` gives a &str or a String).
fn message(info: &std::panic::PanicHookInfo<'_>) -> String {
    let p = info.payload();
    let m = p.downcast_ref::<&str>().map(|s| s.to_string()).or_else(|| p.downcast_ref::<String>().cloned()).unwrap_or_else(|| "panic without a message".into());
    m.chars().take(2000).collect()
}

/// Writes one pending report; a newer panic replaces an older one.
fn write(path: &Path, p: &Panic) {
    if let Ok(s) = serde_json::to_string(p) {
        let _ = std::fs::write(path, s);
    }
}

/// Installs the hook once, at startup, after the default one (which still prints).
pub fn install(data_dir: PathBuf) {
    let _ = std::fs::create_dir_all(&data_dir);
    let _ = FILE.set(data_dir.join(NAME));
    let default = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        if OPT_IN.load(Ordering::Relaxed) {
            if let Some(path) = FILE.get() {
                let p = Panic {
                    message: message(info),
                    location: info.location().map(|l| format!("{}:{}:{}", l.file(), l.line(), l.column())).unwrap_or_default(),
                    thread: std::thread::current().name().unwrap_or("unnamed").to_string(),
                    time: now(),
                };
                write(path, &p);
            }
        }
        default(info);
    }));
}

/// The UI's crash-report setting, mirrored here so the hook needs no settings file.
/// Turning it off also drops a report still waiting.
#[tauri::command]
pub fn crash_optin(enabled: bool) {
    OPT_IN.store(enabled, Ordering::Relaxed);
    if !enabled {
        if let Some(path) = FILE.get() {
            let _ = std::fs::remove_file(path);
        }
    }
}

/// Hands a waiting panic report to the UI once (the file is removed).
#[tauri::command]
pub fn crash_take_pending() -> Option<Panic> {
    let path = FILE.get()?;
    take(path)
}

fn take(path: &Path) -> Option<Panic> {
    let s = std::fs::read_to_string(path).ok()?;
    let _ = std::fs::remove_file(path);
    serde_json::from_str(&s).ok()
}

/// Debug builds only: panics on a background thread so the hook can be tested
/// in the running app. A release build has no panic here and refuses.
#[tauri::command]
pub fn crash_test_panic() -> Result<(), String> {
    #[cfg(debug_assertions)]
    {
        let _ = std::thread::Builder::new().name("crash-test".into()).spawn(|| panic!("crash report test panic (debug builds only)"));
        Ok(())
    }
    #[cfg(not(debug_assertions))]
    {
        Err("Not in release builds.".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn take_reads_once_and_removes_the_file() {
        let dir = std::env::temp_dir().join(format!("nova-crash-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join(NAME);
        let p = Panic { message: "boom".into(), location: "src/x.rs:1:2".into(), thread: "main".into(), time: 7 };
        write(&path, &p);
        assert_eq!(take(&path), Some(p));
        assert!(!path.exists());
        assert_eq!(take(&path), None);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
