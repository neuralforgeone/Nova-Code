//! Native file and folder pickers. They are owned by the main window, so they open
//! in front of it instead of behind (the JS `open()` does not take a parent).

use serde::Deserialize;
use std::path::PathBuf;
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::DialogExt;

#[derive(Deserialize)]
pub struct Filter {
    name: String,
    extensions: Vec<String>,
}

/// The chosen paths; empty when the user cancelled.
#[tauri::command]
pub async fn pick_paths(
    app: AppHandle,
    directory: bool,
    multiple: bool,
    title: Option<String>,
    default_path: Option<String>,
    filters: Option<Vec<Filter>>,
) -> Result<Vec<String>, String> {
    let main = app.get_webview_window("main");
    if let Some(w) = &main {
        // A dialog opened while another app has focus can stay behind; take focus first.
        let _ = w.set_focus();
    }
    crate::util::blocking(move || {
        let mut d = app.dialog().file();
        if let Some(w) = &main {
            d = d.set_parent(w);
        }
        if let Some(t) = title {
            d = d.set_title(t);
        }
        if let Some(p) = default_path {
            d = d.set_directory(p);
        }
        for f in filters.unwrap_or_default() {
            let exts: Vec<&str> = f.extensions.iter().map(String::as_str).collect();
            d = d.add_filter(f.name, &exts);
        }
        let paths: Vec<PathBuf> = match (directory, multiple) {
            (true, true) => d.blocking_pick_folders().unwrap_or_default().into_iter().filter_map(|p| p.into_path().ok()).collect(),
            (true, false) => d.blocking_pick_folder().and_then(|p| p.into_path().ok()).into_iter().collect(),
            (false, true) => d.blocking_pick_files().unwrap_or_default().into_iter().filter_map(|p| p.into_path().ok()).collect(),
            (false, false) => d.blocking_pick_file().and_then(|p| p.into_path().ok()).into_iter().collect(),
        };
        Ok(paths.into_iter().map(|p| p.to_string_lossy().to_string()).collect())
    })
    .await
}
