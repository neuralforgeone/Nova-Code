//! The macOS menu bar and the ways macOS quits an app. Tauri's default menu gives ⌘W to the
//! window, which hides the whole app, and its Quit ends the process without the UI's
//! unsaved-files question. Quit goes through `tray::quit_asked` here.

use objc2::rc::Retained;
use objc2::runtime::NSObject;
use objc2::{define_class, msg_send, sel, AnyThread, DefinedClass};
use objc2_foundation::{NSAppleEventDescriptor, NSAppleEventManager};
use std::collections::HashMap;
use tauri::menu::{AboutMetadata, Menu, MenuEvent, MenuItem, PredefinedMenuItem as Item, Submenu, HELP_SUBMENU_ID, WINDOW_SUBMENU_ID};
use tauri::{AppHandle, Manager, Wry};

/// Not "quit": that is the tray menu's, and every menu event reaches every handler.
const QUIT: &str = "app-quit";
const CLOSE: &str = "window-close";

/// The menu. `text` gives the labels in the user's language (MACOS_MENU in src/lib/tray.ts); it is
/// empty until the UI has loaded.
pub fn build(app: &AppHandle, text: &HashMap<String, String>) -> tauri::Result<Menu<Wry>> {
    let t = |en: &'static str| text.get(en).map_or(en, String::as_str);
    let sep = || Item::separator(app);
    let pkg = app.package_info();
    let about = AboutMetadata { name: Some(pkg.name.clone()), version: Some(pkg.version.to_string()), ..Default::default() };
    Menu::with_items(
        app,
        &[
            &Submenu::with_items(
                app,
                &pkg.name,
                true,
                &[
                    &Item::about(app, Some(t("About NovaCode")), Some(about))?,
                    &sep()?,
                    &Item::services(app, Some(t("Services")))?,
                    &sep()?,
                    &Item::hide(app, Some(t("Hide NovaCode")))?,
                    &Item::hide_others(app, Some(t("Hide Others")))?,
                    &Item::show_all(app, Some(t("Show All")))?,
                    &sep()?,
                    &MenuItem::with_id(app, QUIT, t("Quit NovaCode"), true, Some("Cmd+Q"))?,
                ],
            )?,
            &Submenu::with_items(
                app,
                t("Edit"),
                true,
                &[
                    &Item::undo(app, Some(t("Undo")))?,
                    &Item::redo(app, Some(t("Redo")))?,
                    &sep()?,
                    &Item::cut(app, Some(t("Cut")))?,
                    &Item::copy(app, Some(t("Copy")))?,
                    &Item::paste(app, Some(t("Paste")))?,
                    &Item::select_all(app, Some(t("Select All")))?,
                ],
            )?,
            &Submenu::with_items(app, t("View"), true, &[&Item::fullscreen(app, Some(t("Toggle Full Screen")))?])?,
            &Submenu::with_id_and_items(
                app,
                WINDOW_SUBMENU_ID,
                t("Window"),
                true,
                &[
                    &Item::minimize(app, Some(t("Minimize")))?,
                    &Item::maximize(app, Some(t("Zoom")))?,
                    &sep()?,
                    // ⌘W closes the editor tab (src/lib/keybindings.ts).
                    &MenuItem::with_id(app, CLOSE, t("Close Window"), true, Some("Cmd+Shift+W"))?,
                ],
            )?,
            &Submenu::with_id(app, HELP_SUBMENU_ID, t("Help"), true)?,
        ],
    )
}

pub fn on_event(app: &AppHandle, ev: MenuEvent) {
    match ev.id().as_ref() {
        QUIT => crate::tray::quit_asked(app),
        CLOSE => {
            if let Some(w) = app.get_focused_window() {
                let _ = w.close();
            }
        }
        _ => {}
    }
}

define_class!(
    #[unsafe(super(NSObject))]
    #[name = "NovaQuitHandler"]
    #[ivars = Box<dyn Fn()>]
    struct QuitHandler;

    impl QuitHandler {
        #[unsafe(method(quit:reply:))]
        fn quit(&self, _event: &NSAppleEventDescriptor, _reply: &NSAppleEventDescriptor) {
            (self.ivars())();
        }
    }
);

/// The Dock's Quit, a logout and a restart send the app a quit Apple event, which AppKit answers
/// by ending the process at once. `asked` runs instead; a logout waits for the app to exit.
/// Call after launch: AppKit installs its own handler before that.
pub fn catch_quit(asked: impl Fn() + 'static) {
    let h = QuitHandler::alloc().set_ivars(Box::new(asked));
    let h: Retained<QuitHandler> = unsafe { msg_send![super(h), init] };
    let events = NSAppleEventManager::sharedAppleEventManager();
    let _: () = unsafe { msg_send![&*events, setEventHandler: &*h, andSelector: sel!(quit:reply:), forEventClass: CORE_CLASS, andEventID: QUIT_ID] };
    // The manager does not keep its handlers alive.
    std::mem::forget(h);
}

const CORE_CLASS: u32 = u32::from_be_bytes(*b"aevt");
const QUIT_ID: u32 = u32::from_be_bytes(*b"quit");

#[cfg(test)]
mod tests {
    use super::*;
    use objc2::class;
    use objc2_foundation::NSAppleEventSendOptions;

    #[test]
    fn a_quit_event_asks_instead_of_ending_the_process() {
        let (tx, rx) = std::sync::mpsc::channel();
        catch_quit(move || tx.send(()).unwrap());
        let me = NSAppleEventDescriptor::currentProcessDescriptor();
        let ev: Retained<NSAppleEventDescriptor> =
            unsafe { msg_send![class!(NSAppleEventDescriptor), appleEventWithEventClass: CORE_CLASS, eventID: QUIT_ID, targetDescriptor: &*me, returnID: -1i16, transactionID: 0i32] };
        ev.sendEventWithOptions_timeout_error(NSAppleEventSendOptions::NoReply, 5.0).unwrap();
        assert!(rx.recv_timeout(std::time::Duration::from_secs(5)).is_ok());
    }
}
