mod agent;
mod browser;
mod chats;
mod commands;
mod chrome;
mod copyfiles;
mod crash;
mod wipe;
mod devserver;
mod envdetect;
mod git;
mod images;
#[cfg(target_os = "macos")]
mod macmenu;
mod power;
mod github;
mod picker;
mod pty;
mod redact;
mod reveal;
mod search;
mod secrets;
mod sessions;
mod settings_guard;
#[cfg(target_os = "macos")]
mod shellpath;
mod review;
mod ship;
mod snapshot;
mod toasts;
mod tray;
mod tree;
mod updates;
mod util;
mod watch;
mod winstate;
mod worktree;

use tauri::Manager;

/// The settings file in the app data folder, read and saved by `settings_guard.rs`.
pub const SETTINGS_FILE: &str = "settings.json";

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(target_os = "macos")]
    shellpath::adopt();
    // Windows: the id toasts and the taskbar use (see toasts.rs).
    toasts::init_process();
    let builder = tauri::Builder::default();

    // One process per user: a second launch focuses the running window instead of
    // starting another process that would write the same settings file.
    // Registered first, as the plugin requires.
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
        // Not get_webview_window: that finds nothing while the Browser tab's webview is in the window.
        if let Some(w) = app.get_window("main") {
            // Hidden in the tray: to the user this is a launch, so the boot animation plays.
            let hidden = !w.is_visible().unwrap_or(true);
            let _ = w.unminimize();
            let _ = w.show();
            let _ = w.set_focus();
            if hidden {
                let _ = tauri::Emitter::emit(app, "nova-launch", ());
            }
        }
    }));

    #[cfg(target_os = "macos")]
    let builder = builder.menu(|app| macmenu::build(app, &Default::default())).on_menu_event(macmenu::on_event);

    builder
        .manage(commands::Workspace::default())
        .manage(pty::Ptys::default())
        .manage(agent::Agent::default())
        .manage(github::DeviceFlow::default())
        .manage(browser::Browser::default())
        .manage(devserver::DevServers::default())
        .manage(updates::Updates::default())
        .manage(settings_guard::SettingsFile::default())
        .manage(review::TestRuns::default())
        .setup(|app| {
            if let Ok(dir) = app.path().app_data_dir() {
                // Settings › Privacy › Delete all NovaCode data: the files go now, before anything reads them.
                if wipe::run_pending(&dir) {
                    eprintln!("novacode: all NovaCode data was deleted; starting as on first run");
                }
                let chats = dir.join("chats");
                std::thread::spawn(move || chats::drop_old_copies(&chats, std::time::Duration::from_secs(30 * 24 * 3600)));
                // Opt-in reports of Rust panics: a local file, only while the setting is on.
                crash::install(dir.clone());
            }
            browser::on_start(app.handle());
            if let Some(main) = app.get_webview_window("main") {
                chrome::harden(&main);
            }
            #[cfg(target_os = "macos")]
            {
                let app = app.handle().clone();
                macmenu::catch_quit(move || tray::quit_asked(&app));
            }
            // The window starts hidden (tauri.conf.json): last size and place first, then shown.
            winstate::restore(app.handle());
            Ok(())
        })
        // The mini chat window goes with the main window, so nothing keeps the
        // process (and its agent and shells) alive after the app is closed.
        .on_window_event(|window, event| {
            if window.label() == "main" {
                match event {
                    tauri::WindowEvent::Moved(_) | tauri::WindowEvent::Resized(_) => {
                        winstate::note(window);
                    }
                    tauri::WindowEvent::CloseRequested { .. } => winstate::flush(),
                    _ => {}
                }
            }
            if window.label() == "main" && matches!(event, tauri::WindowEvent::Destroyed) {
                if let Some(m) = window.app_handle().get_webview_window("mini") {
                    let _ = m.close();
                }
            }
        })
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(tauri::generate_handler![
            settings_guard::settings_load,
            settings_guard::settings_save,
            commands::open_project,
            picker::pick_paths,
            crash::crash_optin,
            crash::crash_take_pending,
            crash::crash_test_panic,
            toasts::notify_show,
            tray::tray_set,
            tray::window_hide,
            tray::window_show,
            tray::app_quit,
            tray::menu_text,
            tray::agent_health,
            power::skills_list,
            power::skills_read,
            power::skills_import,
            power::skills_dir,
            power::repo_config,
            power::run_branch_delete,
            power::project_clone,
            power::sample_project,
            updates::update_check,
            updates::update_download,
            updates::update_ready,
            updates::update_install,
            updates::crash_send,
            updates::app_version,
            commands::close_project,
            commands::dirs_exist,
            chrome::devtools_open,
            chrome::paste_native,
            wipe::data_inventory,
            wipe::data_wipe,
            commands::project_branch,
            commands::project_print,
            commands::repo_programs,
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
            chats::chat_drop,
            chats::chat_set_aside,
            images::image_import,
            images::image_paste,
            images::image_read,
            images::image_show,
            images::image_delete,
            sessions::git_branches,
            sessions::is_repo,
            sessions::branch_name,
            sessions::worktree_create,
            sessions::worktree_dirty,
            sessions::worktree_ignored,
            sessions::worktree_remove,
            sessions::worktree_reconnect,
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
            snapshot::snap_take,
            snapshot::snap_restore,
            snapshot::snap_drop,
            snapshot::worktree_fork,
            snapshot::export_markdown,
            snapshot::session_images_copy,
            snapshot::session_images_drop,
            ship::ship_file_diff,
            ship::ship_apply,
            ship::ship_discard,
            ship::ship_identity,
            ship::ship_set_identity,
            ship::ship_commit,
            ship::ship_branch_info,
            ship::ship_range_diff,
            ship::ship_log,
            ship::ship_remote,
            ship::ship_push,
            ship::ship_delete_branch,
            ship::ship_fetch_base,
            review::review_changed_files,
            review::review_merge,
            review::review_run_tests,
            review::review_stop_tests,
            browser::browser_open,
            browser::browser_place,
            browser::browser_blur,
            browser::browser_close,
            browser::browser_events,
            browser::browser_cdp,
            browser::browser_screenshot,
            browser::shot_read,
            browser::browser_open_external,
            reveal::path_reveal,
            reveal::path_open_in,
            browser::browser_clear_data,
            browser::browser_test_external,
            devserver::devserver_start,
            devserver::devserver_stop,
            devserver::devserver_running,

            github::gh_token_set,
            github::gh_token_delete,
            github::gh_status,
            github::gh_device_start,
            github::gh_device_poll,
            github::gh_device_cancel,
            github::gh_pr_create,
            github::gh_pr_get,
            github::gh_pr_find,
            github::gh_checks,
            github::gh_check_log,
            github::gh_comments,
            github::gh_merge,
            github::gh_delete_branch,
        ])
        .build(tauri::generate_context!())
        .expect("error while building NovaCode")
        .run(|app, event| {
            // A click on the Dock icon while the window is hidden or minimized. Off this thread: a
            // window drawn from inside this callback would wait for the callback to end.
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { .. } = event {
                let app = app.clone();
                std::thread::spawn(move || toasts::show_main(&app));
            }
            // Shells and the agent die with the app, on every exit path.
            if let tauri::RunEvent::Exit = event {
                winstate::flush();
                app.state::<pty::Ptys>().kill_all();
                app.state::<agent::Agent>().kill();
                app.state::<devserver::DevServers>().kill_all();
                browser::on_exit(app);
                // A verified update waiting: install it now ("install on restart").
                let _ = updates::install_pending(app);
            }
        });
}
