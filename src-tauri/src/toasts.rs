// System notifications: WinRT toasts on Windows. Elsewhere `notify_show` returns false
// and the UI flashes the taskbar or dock. A clicked toast emits `nova-open-session`; one
// clicked after the app quit does nothing (no COM activator is registered).

use tauri::AppHandle;

/// The app's identifier (tauri.conf.json), also its AppUserModelID.
#[cfg(windows)]
pub const AUMID: &str = "dev.novacode.app";
/// Emitted to the main window when a toast is clicked; the payload is the session id.
#[cfg(windows)]
pub const OPEN_EVENT: &str = "nova-open-session";

/// Escapes text for the toast XML.
#[cfg(any(windows, test))]
pub fn xml_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            c if (c as u32) < 0x20 && c != '\n' && c != '\t' => {}
            c => out.push(c),
        }
    }
    out
}

/// The toast XML: a title line and a body line, short.
#[cfg(any(windows, test))]
pub fn toast_xml(title: &str, body: &str) -> String {
    let cut = |s: &str, n: usize| s.chars().take(n).collect::<String>();
    format!(
        r#"<toast><visual><binding template="ToastGeneric"><text>{}</text><text>{}</text></binding></visual></toast>"#,
        xml_escape(&cut(title, 120)),
        xml_escape(&cut(body, 240))
    )
}

/// Brings the main window back from the tray, the taskbar or behind other windows.
pub fn show_main(app: &AppHandle) {
    use tauri::Manager;
    // Not get_webview_window: that finds nothing while the Browser tab's webview is in the window.
    if let Some(w) = app.get_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

/// Sets the process's AppUserModelID; call once at startup, before windows show.
pub fn init_process() {
    #[cfg(windows)]
    win::set_process_id();
}

#[tauri::command]
pub fn notify_show(app: AppHandle, session: String, title: String, body: String) -> Result<bool, String> {
    #[cfg(windows)]
    {
        win::show(&app, &session, &title, &body).map(|_| true).map_err(|e| e.to_string())
    }
    #[cfg(not(windows))]
    {
        let _ = (app, session, title, body);
        Ok(false)
    }
}

#[cfg(windows)]
mod win {
    use super::{show_main, toast_xml, AUMID, OPEN_EVENT};
    use std::sync::{Mutex, Once};
    use tauri::{AppHandle, Emitter, Manager};
    use windows::core::{w, HSTRING, PCWSTR};
    use windows::Data::Xml::Dom::XmlDocument;
    use windows::Foundation::TypedEventHandler;
    use windows::UI::Notifications::{ToastNotification, ToastNotificationManager};
    use windows::Win32::System::Registry::{RegCloseKey, RegCreateKeyW, RegSetValueExW, HKEY, HKEY_CURRENT_USER, REG_SZ};
    use windows::Win32::UI::Shell::SetCurrentProcessExplicitAppUserModelID;

    /// Toasts on screen keep their click handler only while the object lives: the last few are kept.
    static LIVE: Mutex<Vec<ToastNotification>> = Mutex::new(Vec::new());
    static REGISTER: Once = Once::new();
    const ICON: &[u8] = include_bytes!("../icons/128x128.png");

    pub fn set_process_id() {
        unsafe {
            let _ = SetCurrentProcessExplicitAppUserModelID(&HSTRING::from(AUMID));
        }
    }

    fn set_string(key: HKEY, name: PCWSTR, value: &str) {
        let wide: Vec<u16> = value.encode_utf16().chain(std::iter::once(0)).collect();
        let bytes: Vec<u8> = wide.iter().flat_map(|u| u.to_le_bytes()).collect();
        unsafe {
            let _ = RegSetValueExW(key, name, None, REG_SZ, Some(&bytes));
        }
    }

    /// An unpackaged exe needs an AppUserModelID that Windows knows, or toasts are dropped.
    /// Registered per user under HKCU\Software\Classes\AppUserModelId (the installer's
    /// shortcut carries the same id).
    fn register(app: &AppHandle) {
        let icon = app.path().app_data_dir().ok().and_then(|d| {
            let _ = std::fs::create_dir_all(&d);
            let p = d.join("toast-icon.png");
            std::fs::write(&p, ICON).ok().map(|_| p)
        });
        let path = HSTRING::from(format!(r"Software\Classes\AppUserModelId\{AUMID}"));
        let mut key = HKEY::default();
        unsafe {
            if RegCreateKeyW(HKEY_CURRENT_USER, &path, &mut key).is_err() {
                return;
            }
        }
        set_string(key, w!("DisplayName"), "NovaCode");
        if let Some(p) = icon {
            set_string(key, w!("IconUri"), &p.to_string_lossy());
        }
        unsafe {
            let _ = RegCloseKey(key);
        }
    }

    pub fn show(app: &AppHandle, session: &str, title: &str, body: &str) -> windows::core::Result<()> {
        REGISTER.call_once(|| register(app));
        let xml = XmlDocument::new()?;
        xml.LoadXml(&HSTRING::from(toast_xml(title, body)))?;
        let toast = ToastNotification::CreateToastNotification(&xml)?;
        let (h, id) = (app.clone(), session.to_string());
        toast.Activated(&TypedEventHandler::new(move |_, _| {
            show_main(&h);
            let _ = h.emit_to("main", OPEN_EVENT, id.clone());
            Ok(())
        }))?;
        ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(AUMID))?.Show(&toast)?;
        let mut live = LIVE.lock().unwrap();
        live.push(toast);
        let extra = live.len().saturating_sub(10);
        live.drain(..extra);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn escapes_toast_text() {
        assert_eq!(xml_escape(r#"a<b>&"c"'d"#), "a&lt;b&gt;&amp;&quot;c&quot;&apos;d");
        assert_eq!(xml_escape("bell\u{7}here"), "bellhere");
        let x = toast_xml("Fix <login>", "needs approval");
        assert!(x.contains("<text>Fix &lt;login&gt;</text><text>needs approval</text>"));
        assert!(toast_xml(&"q".repeat(500), "").contains(&format!("<text>{}</text>", "q".repeat(120))));
    }
}
