// The app windows (main, mini) should not act like a web browser: no WebView2 context
// menu (the UI draws its own for text fields), no reload, print, find or zoom keys, and
// clipboard reads allowed so the app's own Paste works. The Browser tab's webview is not touched.

#[cfg(windows)]
pub fn harden(w: &tauri::WebviewWindow) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{ICoreWebView2Settings3, COREWEBVIEW2_PERMISSION_KIND, COREWEBVIEW2_PERMISSION_KIND_CLIPBOARD_READ, COREWEBVIEW2_PERMISSION_STATE_ALLOW};
    use webview2_com::PermissionRequestedEventHandler;
    use windows::core::Interface;
    let _ = w.with_webview(|pw| unsafe {
        let run = || -> windows::core::Result<()> {
            let core = pw.controller().CoreWebView2()?;
            let settings = core.Settings()?;
            settings.SetAreDefaultContextMenusEnabled(false)?;
            settings.SetIsZoomControlEnabled(false)?;
            // Reload, print, find, caret browsing and DevTools keys. NovaCode's own shortcuts are
            // handled in the page and keep working.
            settings.cast::<ICoreWebView2Settings3>()?.SetAreBrowserAcceleratorKeysEnabled(false)?;
            let handler = PermissionRequestedEventHandler::create(Box::new(|_, args| {
                if let Some(args) = args {
                    let mut kind = COREWEBVIEW2_PERMISSION_KIND::default();
                    args.PermissionKind(&mut kind)?;
                    if kind == COREWEBVIEW2_PERMISSION_KIND_CLIPBOARD_READ {
                        args.SetState(COREWEBVIEW2_PERMISSION_STATE_ALLOW)?;
                    }
                }
                Ok(())
            }));
            let mut token = 0i64;
            core.add_PermissionRequested(&handler, &mut token)?;
            Ok(())
        };
        if let Err(e) = run() {
            eprintln!("novacode: could not set up the window's webview: {e}");
        }
    });
}

#[cfg(not(windows))]
pub fn harden(_w: &tauri::WebviewWindow) {}

/// macOS: pastes into the focused element as Edit › Paste does. When the page reads the clipboard
/// itself, WebKit first shows a "Paste" bubble of its own, a second click. False: not pasted.
#[tauri::command]
pub fn paste_native() -> bool {
    #[cfg(target_os = "macos")]
    {
        use objc2::rc::Retained;
        use objc2::runtime::{AnyObject, NSObject};
        use objc2::{class, msg_send, sel, MainThreadMarker};
        if MainThreadMarker::new().is_none() {
            return false;
        }
        let none: Option<&AnyObject> = None;
        unsafe {
            let app: Retained<NSObject> = msg_send![class!(NSApplication), sharedApplication];
            msg_send![&*app, sendAction: sel!(paste:), to: none, from: none]
        }
    }
    #[cfg(not(target_os = "macos"))]
    false
}

/// Debug builds only: DevTools for the app window (the browser keys that open it are off).
#[tauri::command]
pub fn devtools_open(window: tauri::WebviewWindow) -> Result<(), String> {
    #[cfg(debug_assertions)]
    {
        window.open_devtools();
        Ok(())
    }
    #[cfg(not(debug_assertions))]
    {
        let _ = window;
        Err("Not in release builds.".into())
    }
}
