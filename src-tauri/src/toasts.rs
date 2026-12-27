// System notifications: WinRT toasts on Windows, the notification center on macOS. Where
// there is none, `notify_show` returns false and the UI flashes the taskbar or dock. A
// clicked one emits `nova-open-session`; one clicked after the app quit opens no session
// (Windows: no COM activator is registered; macOS only starts the app).

use tauri::AppHandle;

/// The app's identifier (tauri.conf.json), also its AppUserModelID.
#[cfg(windows)]
pub const AUMID: &str = "dev.novacode.app";
/// Emitted to the main window when a toast is clicked; the payload is the session id.
#[cfg(any(windows, target_os = "macos"))]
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

/// Off the main thread: the first one waits for the user to answer macOS's permission question.
#[cfg(target_os = "macos")]
#[tauri::command]
pub async fn notify_show(app: AppHandle, session: String, title: String, body: String) -> Result<bool, String> {
    crate::util::blocking(move || Ok(mac::show(&app, &session, &title, &body))).await
}

#[cfg(not(target_os = "macos"))]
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

#[cfg(target_os = "macos")]
mod mac {
    use super::{show_main, OPEN_EVENT};
    use block2::{DynBlock, RcBlock};
    use objc2::rc::Retained;
    use objc2::runtime::{Bool, NSObject, NSObjectProtocol, ProtocolObject};
    use objc2::{define_class, msg_send, AnyThread, DefinedClass};
    use objc2_foundation::{NSBundle, NSError, NSString, NSUUID};
    use objc2_user_notifications::{
        UNAuthorizationOptions, UNMutableNotificationContent, UNNotification, UNNotificationPresentationOptions, UNNotificationRequest, UNNotificationResponse, UNUserNotificationCenter,
        UNUserNotificationCenterDelegate,
    };
    use std::sync::{mpsc, Once};
    use std::time::Duration;
    use tauri::{AppHandle, Emitter};

    define_class!(
        #[unsafe(super(NSObject))]
        #[name = "NovaNotificationDelegate"]
        #[ivars = AppHandle]
        pub struct Delegate;

        unsafe impl NSObjectProtocol for Delegate {}

        unsafe impl UNUserNotificationCenterDelegate for Delegate {
            // Right after its window hides, NovaCode is still the active app, and macOS shows an
            // active app's notifications only when told to. The UI asks for none while it has focus.
            #[unsafe(method(userNotificationCenter:willPresentNotification:withCompletionHandler:))]
            fn will_present(&self, _center: &UNUserNotificationCenter, _n: &UNNotification, done: &DynBlock<dyn Fn(UNNotificationPresentationOptions)>) {
                done.call((UNNotificationPresentationOptions::Banner | UNNotificationPresentationOptions::List,));
            }

            #[unsafe(method(userNotificationCenter:didReceiveNotificationResponse:withCompletionHandler:))]
            fn did_receive(&self, _center: &UNUserNotificationCenter, response: &UNNotificationResponse, done: &DynBlock<dyn Fn()>) {
                let session = response.notification().request().content().threadIdentifier().to_string();
                show_main(self.ivars());
                let _ = self.ivars().emit_to("main", OPEN_EVENT, session);
                done.call(());
            }
        }
    );

    /// The notification center ends a process that does not run from an app bundle (`tauri dev`, tests).
    pub fn bundled() -> bool {
        let b = NSBundle::mainBundle();
        b.bundleIdentifier().is_some() && b.bundlePath().to_string().ends_with(".app")
    }

    /// True once macOS took the notification; false outside a bundle or when the user said no.
    pub fn show(app: &AppHandle, session: &str, title: &str, body: &str) -> bool {
        static DELEGATE: Once = Once::new();
        if !bundled() {
            return false;
        }
        let center = UNUserNotificationCenter::currentNotificationCenter();
        DELEGATE.call_once(|| {
            let d = Delegate::alloc().set_ivars(app.clone());
            let d: Retained<Delegate> = unsafe { msg_send![super(d), init] };
            center.setDelegate(Some(ProtocolObject::from_ref(&*d)));
            // The center does not keep its delegate alive.
            std::mem::forget(d);
        });

        let (tx, rx) = mpsc::channel();
        let answer = RcBlock::new(move |ok: Bool, _: *mut NSError| {
            let _ = tx.send(ok.as_bool());
        });
        // Asks the user the first time only; later calls get the stored answer.
        center.requestAuthorizationWithOptions_completionHandler(UNAuthorizationOptions::Alert, &answer);
        if !rx.recv_timeout(Duration::from_secs(60)).unwrap_or(false) {
            return false;
        }

        let content = UNMutableNotificationContent::new();
        content.setTitle(&NSString::from_str(title));
        content.setBody(&NSString::from_str(body));
        // Groups a session's notifications, and tells a click which session to open.
        content.setThreadIdentifier(&NSString::from_str(session));
        let request = UNNotificationRequest::requestWithIdentifier_content_trigger(&NSUUID::new().UUIDString(), &content, None);
        let (tx, rx) = mpsc::channel();
        let added = RcBlock::new(move |e: *mut NSError| {
            let _ = tx.send(e.is_null());
        });
        center.addNotificationRequest_withCompletionHandler(&request, Some(&added));
        rx.recv_timeout(Duration::from_secs(10)).unwrap_or(false)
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

    /// This test runs outside an app bundle, where the notification center would end the process.
    #[cfg(target_os = "macos")]
    #[test]
    fn macos_notifications_need_a_bundle() {
        use objc2::ClassType;
        assert!(!mac::bundled());
        // Registering the class checks its methods against the protocol.
        assert_eq!(mac::Delegate::class().name().to_str(), Ok("NovaNotificationDelegate"));
    }

    #[test]
    fn escapes_toast_text() {
        assert_eq!(xml_escape(r#"a<b>&"c"'d"#), "a&lt;b&gt;&amp;&quot;c&quot;&apos;d");
        assert_eq!(xml_escape("bell\u{7}here"), "bellhere");
        let x = toast_xml("Fix <login>", "needs approval");
        assert!(x.contains("<text>Fix &lt;login&gt;</text><text>needs approval</text>"));
        assert!(toast_xml(&"q".repeat(500), "").contains(&format!("<text>{}</text>", "q".repeat(120))));
    }
}
