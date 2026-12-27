// Optional tray mode: closing only hides the window so sessions keep running. Quit goes
// through the UI first (`nova-quit`) so it can flush settings and ask about unsaved
// files, then `app_quit` exits. The macOS menu and the Dock quit the same way (macmenu.rs).
// Also the Status tab's engine check (`agent_health`).

use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::time::Duration;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, State};

use crate::toasts::show_main;

const ID: &str = "nova";
/// Emitted to the main window by the tray's Quit.
pub const QUIT_EVENT: &str = "nova-quit";
static QUITTING: AtomicBool = AtomicBool::new(false);
/// Quits asked for so far, and the last one the UI showed the window for (it has a question).
static ASKED: AtomicU32 = AtomicU32::new(0);
static SHOWN: AtomicU32 = AtomicU32::new(0);

pub fn quit_asked(app: &AppHandle) {
    // Not get_webview_window: that finds nothing while the Browser tab's webview is in the window.
    let Some(w) = app.get_window("main") else {
        app.exit(0);
        return;
    };
    let ask = ASKED.fetch_add(1, Ordering::Relaxed) + 1;
    let _ = w.emit(QUIT_EVENT, ());
    // The UI shows the window when it has a question (unsaved files). A window
    // that stays hidden and does not answer means the page is stuck: exit anyway.
    let h = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(8));
        let hidden = h.get_window("main").map(|w| !w.is_visible().unwrap_or(false)).unwrap_or(true);
        if stuck(cfg!(target_os = "macos"), hidden, ask, SHOWN.load(Ordering::Relaxed)) && !QUITTING.load(Ordering::Relaxed) {
            crate::winstate::flush();
            h.exit(0);
        }
    });
}

/// Whether the page never took up quit number `ask`. On macOS ⌘Q also comes while the window
/// shows, and ⌘H hides an open question, so there only the question itself keeps the app.
fn stuck(mac: bool, hidden: bool, ask: u32, shown: u32) -> bool {
    if mac {
        shown < ask
    } else {
        hidden
    }
}

/// Shows or removes the tray icon. The UI passes the menu text in the user's language.
#[tauri::command]
pub fn tray_set(app: AppHandle, on: bool, open: String, quit: String, tip: String) -> Result<(), String> {
    if let Some(old) = app.remove_tray_by_id(ID) {
        let _ = old.set_visible(false);
    }
    if !on {
        return Ok(());
    }
    let e = |e: tauri::Error| e.to_string();
    let open = MenuItem::with_id(&app, "open", open, true, None::<&str>).map_err(e)?;
    let quit = MenuItem::with_id(&app, "quit", quit, true, None::<&str>).map_err(e)?;
    let menu = Menu::with_items(&app, &[&open, &quit]).map_err(e)?;
    let mut b = TrayIconBuilder::with_id(ID)
        .menu(&menu)
        .tooltip(tip)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, ev| match ev.id().as_ref() {
            "open" => show_main(app),
            "quit" => quit_asked(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, ev| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = ev {
                show_main(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        b = b.icon(icon.clone());
    }
    b.build(&app).map_err(e)?;
    Ok(())
}

/// Closing with the tray on: the window hides and everything keeps running.
#[tauri::command]
pub fn window_hide(app: AppHandle) {
    crate::winstate::flush();
    if let Some(w) = app.get_window("main") {
        let _ = w.hide();
    }
}

/// The tray's Quit, after the UI saved what it had to.
#[tauri::command]
pub fn app_quit(app: AppHandle) {
    QUITTING.store(true, Ordering::Relaxed);
    crate::winstate::flush();
    app.exit(0);
}

/// Shows the main window (the tray's Quit uses it before asking about unsaved files).
#[tauri::command]
pub fn window_show(app: AppHandle) {
    SHOWN.store(ASKED.load(Ordering::Relaxed), Ordering::Relaxed);
    show_main(&app);
}

/// The macOS menu bar in the user's language: English label to translated label.
#[tauri::command]
pub fn menu_text(app: AppHandle, text: HashMap<String, String>) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    crate::macmenu::build(&app, &text).and_then(|m| app.set_menu(m)).map_err(|e| e.to_string())?;
    #[cfg(not(target_os = "macos"))]
    let _ = (app, text);
    Ok(())
}

/// The agent engine for the Status tab: running, stopped or error.
#[tauri::command]
pub fn agent_health(app: AppHandle, agent: State<'_, crate::agent::Agent>) -> Value {
    let (state, detail) = agent.health(&app);
    json!({ "state": state, "detail": detail })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_quit_goes_ahead_without_the_page_only_when_it_is_stuck() {
        // Windows and Linux: a window on screen may hold the question.
        assert!(stuck(false, true, 1, 0));
        assert!(!stuck(false, false, 1, 0));
        // macOS: a window on screen says nothing, an open question keeps the app.
        assert!(stuck(true, false, 1, 0));
        assert!(!stuck(true, true, 1, 1));
        assert!(stuck(true, false, 2, 1), "the page answered before, but not this time");
    }
}
