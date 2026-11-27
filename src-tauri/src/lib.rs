mod settings_guard;

use tauri::Manager;

/// File name the UI's settings store uses (see `src/lib/settings.ts`).
pub const SETTINGS_FILE: &str = "settings.json";

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();

    // One process per user: a second launch focuses the running window instead of
    // starting another process that would write the same settings file.
    // Registered first, as the plugin requires.
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
        if let Some(w) = app.get_webview_window("main") {
            let _ = w.unminimize();
            let _ = w.show();
            let _ = w.set_focus();
        }
    }));

    builder
        .setup(|app| {
            // Move a corrupt settings file aside before the store plugin reads it,
            // so the UI starts on defaults instead of failing to load.
            if let Ok(dir) = app.path().app_data_dir() {
                if let Some(moved) = settings_guard::quarantine_if_corrupt(&dir.join(SETTINGS_FILE)) {
                    eprintln!("novacode: settings file was unreadable, moved to {}", moved.display());
                }
            }
            Ok(())
        })
        .plugin(tauri_plugin_store::Builder::new().build())
        .run(tauri::generate_context!())
        .expect("error while running NovaCode");
}
