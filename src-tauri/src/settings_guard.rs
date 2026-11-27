//! Startup guard for the settings file.
//!
//! The UI keeps its settings (look, accent, panel sizes) in a JSON store. If that
//! file is truncated or hand-edited into invalid JSON, the store plugin cannot load
//! it and every later save would fail or overwrite it silently. Before the plugin
//! starts, this guard checks the file and, when it is not a JSON object, renames it
//! to `settings.corrupt-<unix-seconds>.json` so the user keeps a copy and the app
//! starts on defaults. The UI sanitizes individual values itself.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

/// Result of checking a settings file.
#[derive(Debug, PartialEq, Eq)]
pub enum Health {
    /// No file yet (first run).
    Missing,
    /// The file parses as a JSON object.
    Ok,
    /// The file exists but is not a JSON object.
    Corrupt,
}

/// Classifies the settings file at `path`.
pub fn check(path: &Path) -> Health {
    let Ok(bytes) = fs::read(path) else {
        return if path.exists() { Health::Corrupt } else { Health::Missing };
    };
    match serde_json::from_slice::<serde_json::Value>(&bytes) {
        Ok(serde_json::Value::Object(_)) => Health::Ok,
        _ => Health::Corrupt,
    }
}

/// Renames a corrupt settings file aside. Returns the new path when it moved one.
pub fn quarantine_if_corrupt(path: &Path) -> Option<PathBuf> {
    if check(path) != Health::Corrupt {
        return None;
    }
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let stem = path.file_stem()?.to_string_lossy().into_owned();
    let target = path.with_file_name(format!("{stem}.corrupt-{secs}.json"));
    fs::rename(path, &target).ok()?;
    Some(target)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write(dir: &Path, body: &str) -> PathBuf {
        let p = dir.join("settings.json");
        fs::write(&p, body).unwrap();
        p
    }

    #[test]
    fn missing_file_is_left_alone() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("settings.json");
        assert_eq!(check(&p), Health::Missing);
        assert_eq!(quarantine_if_corrupt(&p), None);
    }

    #[test]
    fn valid_object_is_kept() {
        let dir = tempfile::tempdir().unwrap();
        let p = write(dir.path(), r#"{"look":"paper","layout":{"chatW":620}}"#);
        assert_eq!(check(&p), Health::Ok);
        assert_eq!(quarantine_if_corrupt(&p), None);
        assert!(p.exists());
    }

    #[test]
    fn truncated_json_is_moved_aside() {
        let dir = tempfile::tempdir().unwrap();
        let p = write(dir.path(), r#"{"look":"pap"#);
        let moved = quarantine_if_corrupt(&p).expect("should move");
        assert!(!p.exists());
        assert!(moved.exists());
        let name = moved.file_name().unwrap().to_string_lossy().into_owned();
        assert!(name.starts_with("settings.corrupt-") && name.ends_with(".json"), "{name}");
        assert_eq!(fs::read_to_string(&moved).unwrap(), r#"{"look":"pap"#);
    }

    #[test]
    fn non_object_json_counts_as_corrupt() {
        let dir = tempfile::tempdir().unwrap();
        for body in ["[]", "42", "\"soft\"", "null", ""] {
            let p = write(dir.path(), body);
            assert_eq!(check(&p), Health::Corrupt, "body {body:?}");
        }
    }
}
