mod agent;
mod chats;
mod commands;
mod envdetect;
mod git;
mod pty;
mod search;
mod secrets;
mod sessions;
mod settings_guard;
mod tree;
mod util;
mod watch;
mod worktree;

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
        .manage(commands::Workspace::default())
        .manage(pty::Ptys::default())
        .manage(agent::Agent::default())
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
        // The mini chat window goes with the main window, so nothing keeps the
        // process (and its agent and shells) alive after the app is closed.
        .on_window_event(|window, event| {
            if window.label() == "main" && matches!(event, tauri::WindowEvent::Destroyed) {
                if let Some(m) = window.app_handle().get_webview_window("mini") {
                    let _ = m.close();
                }
            }
        })
        .plugin(tauri_plugin_store::Builder::new().build())
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            commands::open_project,
            commands::close_project,
            commands::project_branch,
            commands::list_dir,
            commands::read_file,
            commands::write_file,
            commands::create_path,
            commands::rename_path,
            commands::delete_path,
            commands::git_status,
            commands::git_head_text,
            commands::git_stage,
            commands::git_unstage,
            commands::find_in_files,
            commands::list_shells,
            commands::pty_spawn,
            commands::pty_write,
            commands::pty_resize,
            commands::pty_kill,
            commands::pty_kill_all,
            commands::list_files,
            agent::agent_attach,
            agent::agent_send,
            agent::secret_set,
            agent::secret_delete,
            agent::secret_has,
            chats::chat_load,
            chats::chat_save,
            sessions::git_branches,
            sessions::is_repo,
            sessions::branch_name,
            sessions::worktree_create,
            sessions::worktree_dirty,
            sessions::worktree_remove,
            sessions::env_detect,
            sessions::env_tools,
            sessions::folder_changes,
            sessions::env_secret_set,
            sessions::env_secret_delete,
            sessions::env_secret_has,
            sessions::state_load,
            sessions::state_save,
            sessions::memory_list,
            sessions::memory_write,
            sessions::memory_delete,
            sessions::mini_open,
            sessions::mini_close,
        ])
        .build(tauri::generate_context!())
        .expect("error while building NovaCode")
        .run(|app, event| {
            // Shells and the agent die with the app, on every exit path.
            if let tauri::RunEvent::Exit = event {
                app.state::<pty::Ptys>().kill_all();
                app.state::<agent::Agent>().kill();
            }
        });
}
