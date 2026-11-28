//! settings.json, read and written by NovaCode itself. A save goes to a temp file
//! that is flushed and renamed over the old one, and the last good file is kept as
//! `settings.json.bak`, so a crash or a kill mid-save never leaves an empty file.
//! A damaged file is moved aside and the backup comes back; a file that cannot be
//! read (locked, no permission) is an error, never "no settings": saves stay off
//! until a load succeeds, so defaults are never written over the user's file.

use serde::Serialize;
use serde_json::Value;
use std::fs::{self, File};
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// What the UI should tell the user after a load.
#[derive(Serialize, Debug, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Notice {
    /// The file was damaged or missing; the last good copy came back.
    Restored { kept: Option<String> },
    /// The file was damaged and there was no good backup: defaults.
    Reset { kept: Option<String> },
}

#[derive(Serialize, Debug, PartialEq)]
pub struct Loaded {
    pub settings: Value,
    pub notice: Option<Notice>,
}

fn bak(path: &Path) -> PathBuf {
    path.with_file_name(format!("{}.bak", name(path)))
}

fn name(path: &Path) -> String {
    path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "settings.json".into())
}

/// The file's bytes. Missing is Ok(None); anything else that stops the read is an error.
/// Antivirus and backup tools hold files for a moment, so a sharing error is retried.
fn read(path: &Path) -> Result<Option<Vec<u8>>, String> {
    let mut last = String::new();
    for i in 0..5 {
        match fs::read(path) {
            Ok(b) => return Ok(Some(b)),
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
            Err(e) => last = e.to_string(),
        }
        std::thread::sleep(Duration::from_millis(60 * (i + 1)));
    }
    Err(format!("could not read {}: {last}", path.display()))
}

fn object(bytes: &[u8]) -> Option<Value> {
    let s = std::str::from_utf8(bytes).ok()?.trim_start_matches('\u{feff}');
    match serde_json::from_str::<Value>(s) {
        Ok(v @ Value::Object(_)) => Some(v),
        _ => None,
    }
}

/// Moves a damaged file aside as `settings.corrupt-<unix-seconds>.json`.
fn quarantine(path: &Path) -> Option<String> {
    let secs = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    let stem = path.file_stem()?.to_string_lossy().into_owned();
    let target = path.with_file_name(format!("{stem}.corrupt-{secs}.json"));
    fs::rename(path, &target).ok()?;
    Some(target.to_string_lossy().into_owned())
}

/// Reads the settings, repairing what it can from the backup.
pub fn load(path: &Path) -> Result<Loaded, String> {
    let kept = match read(path)? {
        Some(b) => match object(&b) {
            Some(v) => return Ok(Loaded { settings: v, notice: None }),
            None => quarantine(path),
        },
        None => None,
    };
    let damaged = kept.is_some() || path.exists();
    let backup = read(&bak(path)).ok().flatten().and_then(|b| object(&b));
    match backup {
        Some(v) => {
            // Put the good copy back in place, so the next start reads it directly.
            write_atomic(path, &v)?;
            Ok(Loaded { settings: v, notice: Some(Notice::Restored { kept }) })
        }
        None if damaged => Ok(Loaded { settings: Value::Object(Default::default()), notice: Some(Notice::Reset { kept }) }),
        // First run.
        None => Ok(Loaded { settings: Value::Object(Default::default()), notice: None }),
    }
}

fn write_atomic(path: &Path, v: &Value) -> Result<(), String> {
    let text = serde_json::to_string_pretty(v).map_err(|e| e.to_string())?;
    let tmp = path.with_file_name(format!("{}.tmp", name(path)));
    let mut f = File::create(&tmp).map_err(|e| format!("could not write settings: {e}"))?;
    f.write_all(text.as_bytes()).and_then(|_| f.sync_all()).map_err(|e| format!("could not write settings: {e}"))?;
    drop(f);
    let mut last = String::new();
    for i in 0..5 {
        match fs::rename(&tmp, path) {
            Ok(()) => return Ok(()),
            Err(e) => last = e.to_string(),
        }
        std::thread::sleep(Duration::from_millis(60 * (i + 1)));
    }
    let _ = fs::remove_file(&tmp);
    Err(format!("could not save settings: {last}"))
}

/// Saves the settings: the current good file becomes the backup, then the new text replaces it.
pub fn save(path: &Path, v: &Value) -> Result<(), String> {
    if !v.is_object() {
        return Err("settings must be a JSON object".into());
    }
    if let Ok(Some(b)) = read(path) {
        if let Some(good) = object(&b) {
            write_atomic(&bak(path), &good)?;
        }
    }
    write_atomic(path, v)
}

/// One save at a time, and none before a load succeeded.
#[derive(Default)]
pub struct SettingsFile {
    lock: Mutex<()>,
    loaded: AtomicBool,
}

fn file(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    use tauri::Manager;
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join(crate::SETTINGS_FILE))
}

#[tauri::command]
pub async fn settings_load(app: tauri::AppHandle, state: tauri::State<'_, SettingsFile>) -> Result<Loaded, String> {
    let path = file(&app)?;
    let r = {
        let _g = state.lock.lock().map_err(|e| e.to_string())?;
        load(&path)
    };
    if r.is_ok() {
        state.loaded.store(true, Ordering::SeqCst);
    }
    r
}

#[tauri::command]
pub async fn settings_save(app: tauri::AppHandle, state: tauri::State<'_, SettingsFile>, settings: Value) -> Result<(), String> {
    if !state.loaded.load(Ordering::SeqCst) {
        return Err("settings were not loaded, so saving is off to keep the file as it is".into());
    }
    let path = file(&app)?;
    let _g = state.lock.lock().map_err(|e| e.to_string())?;
    save(&path, &settings)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn setup(body: Option<&str>) -> (tempfile::TempDir, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("settings.json");
        if let Some(b) = body {
            fs::write(&p, b).unwrap();
        }
        (dir, p)
    }

    #[test]
    fn first_run_is_empty_with_no_notice() {
        let (_d, p) = setup(None);
        assert_eq!(load(&p).unwrap(), Loaded { settings: json!({}), notice: None });
    }

    #[test]
    fn save_replaces_the_file_and_keeps_the_last_good_one() {
        let (_d, p) = setup(Some(r#"{"look":"paper"}"#));
        save(&p, &json!({"look":"ink","providers":[1,2]})).unwrap();
        assert_eq!(object(&fs::read(&p).unwrap()), Some(json!({"look":"ink","providers":[1,2]})));
        assert_eq!(object(&fs::read(bak(&p)).unwrap()), Some(json!({"look":"paper"})));
        assert!(!p.with_file_name("settings.json.tmp").exists());
        assert!(save(&p, &json!([1])).is_err());
    }

    #[test]
    fn an_empty_or_cut_file_comes_back_from_the_backup() {
        for body in ["", r#"{"look":"pap"#, "[]", "null"] {
            let (_d, p) = setup(Some(r#"{"look":"paper","providers":[{"id":"a"}]}"#));
            save(&p, &json!({"look":"ink","providers":[{"id":"a"}]})).unwrap();
            // A kill during a write by another tool leaves this behind.
            fs::write(&p, body).unwrap();
            let l = load(&p).unwrap();
            assert_eq!(l.settings, json!({"look":"paper","providers":[{"id":"a"}]}), "{body:?}");
            let Some(Notice::Restored { kept: Some(kept) }) = l.notice else { panic!("{:?}", l.notice) };
            assert!(kept.contains("settings.corrupt-"), "{kept}");
            assert_eq!(fs::read_to_string(&kept).unwrap(), body);
            // The good copy is back in place.
            assert_eq!(object(&fs::read(&p).unwrap()), Some(json!({"look":"paper","providers":[{"id":"a"}]})));
        }
    }

    #[test]
    fn a_missing_file_with_a_backup_comes_back_too() {
        let (_d, p) = setup(Some(r#"{"look":"paper"}"#));
        save(&p, &json!({"look":"ink"})).unwrap();
        fs::remove_file(&p).unwrap();
        let l = load(&p).unwrap();
        assert_eq!(l.settings, json!({"look":"paper"}));
        assert_eq!(l.notice, Some(Notice::Restored { kept: None }));
    }

    #[test]
    fn damaged_with_no_backup_starts_fresh_and_says_so() {
        let (_d, p) = setup(Some("{\"look\":"));
        let l = load(&p).unwrap();
        assert_eq!(l.settings, json!({}));
        assert!(matches!(l.notice, Some(Notice::Reset { kept: Some(_) })));
    }

    #[test]
    fn a_bom_is_fine() {
        let (_d, p) = setup(Some("\u{feff}{\"look\":\"paper\"}"));
        assert_eq!(load(&p).unwrap().settings, json!({"look":"paper"}));
    }

    #[test]
    fn a_file_that_cannot_be_read_is_an_error_not_defaults() {
        let (d, _p) = setup(None);
        // A folder where the file should be: reading fails with something other than NotFound.
        let p = d.path().join("settings.json");
        fs::create_dir(&p).unwrap();
        assert!(load(&p).is_err());
        assert!(p.is_dir());
    }
}
