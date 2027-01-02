//! The built-in browser: a child webview with its own profile, driven with DevTools protocol
//! calls. WebView2 takes them as they are; on macOS `browser/mac.rs` answers them with WebKit's
//! API; Linux returns an error (see docs/dev/browser.md). Pages here cannot call any command
//! (see `build.rs`), and the app's own URLs are refused.

#[cfg(target_os = "macos")]
mod mac;

use serde::Serialize;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, Url};

use crate::redact::{b64, b64_decode};

pub const LABEL: &str = "browser";

#[derive(Default)]
pub struct Browser {
    events: Mutex<Option<Channel<Value>>>,
    /// Whether the page is on screen (false: parked off screen, still rendering).
    shown: AtomicBool,
    /// Whether the keyboard is in the page.
    focused: AtomicBool,
    /// Whether the "until quit" profile was cleared since the start.
    emptied: Mutex<bool>,
    #[cfg(target_os = "macos")]
    size: Mutex<Size>,
}

/// Where the page goes, and the CSS size it is held at (`Emulation.setDeviceMetricsOverride`).
#[cfg(target_os = "macos")]
#[derive(Default)]
struct Size {
    panel: Option<Bounds>,
    held: Option<(f64, f64)>,
}

fn data(app: &AppHandle) -> Result<PathBuf, String> {
    app.path().app_data_dir().map_err(|e| e.to_string())
}

/// Where cookies and storage live: kept, or cleared at every start and quit. "never" is incognito.
pub fn profile_dir(data: &Path, cookies: &str) -> PathBuf {
    data.join(if cookies == "always" { "browser-profile" } else { "browser-session" })
}

/// Hosts that serve the app itself; the browser never loads them.
fn app_host(host: &str) -> bool {
    let h = host.to_ascii_lowercase();
    ["tauri.localhost", "ipc.localhost", "asset.localhost"].contains(&h.as_str()) || h.ends_with(".tauri.localhost")
}

/// What the browser may load: http(s) pages and about:blank, never the app's
/// own URLs (its dev server origin or custom protocols). file: only in debug
/// builds, for the IPC isolation check.
pub fn navigation_allowed(url: &Url, app_origin: Option<&str>) -> bool {
    match url.scheme() {
        "http" | "https" => {
            if url.host_str().map(app_host).unwrap_or(true) {
                return false;
            }
            match app_origin {
                Some(o) => url.origin().ascii_serialization() != o.trim_end_matches('/'),
                None => true,
            }
        }
        "about" => url.as_str() == "about:blank",
        "file" => cfg!(debug_assertions),
        _ => false,
    }
}

/// What a page may fill its own frames with. WebKit asks about frames too, and Tauri passes on only
/// the address, so these are let through everywhere on macOS: none of them can hold the app.
#[cfg(any(target_os = "macos", test))]
fn frame_content(url: &Url) -> bool {
    url.as_str() == "about:srcdoc" || matches!(url.scheme(), "blob" | "data")
}

fn app_origin(app: &AppHandle) -> Option<String> {
    app.config().build.dev_url.as_ref().map(|u| u.origin().ascii_serialization())
}

fn parse_url(raw: &str, app: &AppHandle) -> Result<Url, String> {
    let u = Url::parse(raw.trim()).map_err(|_| format!("{raw:?} is not an address"))?;
    if !navigation_allowed(&u, app_origin(app).as_deref()) {
        return Err("NovaCode's browser does not open that address.".into());
    }
    Ok(u)
}

#[derive(serde::Deserialize, Clone, Copy)]
pub struct Bounds {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

type Builder = tauri::webview::WebviewBuilder<tauri::Wry>;

/// The page's own cookies and storage, apart from NovaCode's window.
#[cfg(not(target_os = "macos"))]
fn with_profile(app: &AppHandle, builder: Builder, cookies: &str) -> Result<Builder, String> {
    let dir = profile_dir(&data(app)?, cookies);
    if cookies != "always" {
        empty_once(&app.state::<Browser>().emptied, &dir);
    }
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(builder.data_directory(dir).incognito(cookies == "never"))
}

/// Clears the "until quit" profile once per start.
fn empty_once(done: &Mutex<bool>, dir: &Path) {
    let mut done = done.lock().unwrap();
    if !*done {
        let _ = std::fs::remove_dir_all(dir);
        *done = true;
    }
}

/// Deletes at start what the last quit could not.
pub fn on_start(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        if let Ok(d) = data(&app) {
            empty_once(&app.state::<Browser>().emptied, &profile_dir(&d, "session"));
        }
    });
}

/// WebKit takes no folder, and without a store of its own the page would share the one NovaCode's
/// window has. What is not kept lives in memory, until the page closes.
#[cfg(target_os = "macos")]
fn with_profile(_app: &AppHandle, builder: Builder, cookies: &str) -> Result<Builder, String> {
    Ok(if cookies == "always" && mac::can_keep() { builder.data_store_identifier(mac::KEPT_STORE) } else { builder.incognito(true) })
}

/// Opens (or reuses) the browser webview at `url`, placed at `b` in logical
/// pixels of the main window.
#[tauri::command]
pub async fn browser_open(app: AppHandle, url: String, b: Bounds, cookies: String) -> Result<(), String> {
    let u = parse_url(&url, &app)?;
    if let Some(w) = app.get_webview(LABEL) {
        w.navigate(u).map_err(|e| e.to_string())?;
        place(&w, b)?;
        return w.show().map_err(|e| e.to_string());
    }
    let origin = app_origin(&app);
    let app2 = app.clone();
    let builder = with_profile(&app, tauri::webview::WebviewBuilder::new(LABEL, tauri::WebviewUrl::External(u)), &cookies)?
        // Without this, Tauri takes every drop and drag and drop fails inside pages.
        .disable_drag_drop_handler()
        .on_navigation(move |url| {
            #[cfg(target_os = "macos")]
            if frame_content(url) {
                return true;
            }
            navigation_allowed(url, origin.as_deref())
        })
        .on_new_window(move |url, _| {
            // Links that open a window go to the UI, which follows "open links in".
            emit(&app2, json!({ "kind": "newWindow", "url": url.as_str() }));
            tauri::webview::NewWindowResponse::Deny
        });
    #[cfg(target_os = "macos")]
    let builder = builder
        .background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled)
        .initialization_script_for_all_frames(mac::CONSOLE_JS)
        .on_page_load(|w, page| {
            let (method, params) = match page.event() {
                tauri::webview::PageLoadEvent::Started => ("Page.frameNavigated", json!({ "frame": { "url": page.url().as_str() } })),
                tauri::webview::PageLoadEvent::Finished => ("Page.loadEventFired", json!({})),
            };
            emit(w.app_handle(), mac::event(method, params));
        });
    let window = app.get_window("main").ok_or("no main window")?;
    let w = window
        .add_child(builder, tauri::LogicalPosition::new(b.x, b.y), tauri::LogicalSize::new(b.w.max(1.0), b.h.max(1.0)))
        .map_err(|e| e.to_string())?;
    listen(&app, &w);
    Ok(())
}

fn place(w: &tauri::Webview, b: Bounds) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    let b = {
        let state = w.state::<Browser>();
        let mut size = state.size.lock().unwrap();
        size.panel = Some(b);
        let (b, zoom) = mac::fit(b, size.held);
        w.set_zoom(zoom).map_err(|e| e.to_string())?;
        b
    };
    w.set_position(tauri::LogicalPosition::new(b.x, b.y)).map_err(|e| e.to_string())?;
    w.set_size(tauri::LogicalSize::new(b.w.max(1.0), b.h.max(1.0))).map_err(|e| e.to_string())
}

/// Moves the page, or parks it off screen. Never hides it: hidden pages do not answer DevTools. `quiet` mutes it.
#[tauri::command]
pub fn browser_place(app: AppHandle, b: Bounds, shown: bool, quiet: bool) -> Result<(), String> {
    let Some(w) = app.get_webview(LABEL) else { return Ok(()) };
    place(&w, b)?;
    mute(&w, quiet);
    let state = app.state::<Browser>();
    if state.shown.swap(shown, Ordering::Relaxed) && !shown && state.focused.load(Ordering::Relaxed) {
        // Typing now goes to the app, not the parked page.
        browser_blur(app.clone())?;
    }
    w.show().map_err(|e| e.to_string())
}

/// Gives the keyboard back to NovaCode's window.
#[tauri::command]
pub fn browser_blur(app: AppHandle) -> Result<(), String> {
    app.get_webview("main").map_or(Ok(()), |w| w.set_focus().map_err(|e| e.to_string()))
}

#[cfg(windows)]
fn mute(w: &tauri::Webview, on: bool) {
    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2_8;
    use windows::core::Interface;
    let _ = w.with_webview(move |pw| unsafe {
        let _ = pw.controller().CoreWebView2().and_then(|c| c.cast::<ICoreWebView2_8>()).and_then(|c| c.SetIsMuted(on));
    });
}

#[cfg(not(windows))]
fn mute(_w: &tauri::Webview, _on: bool) {}

/// Whether the page is on screen, as the last placement said.
fn shown(app: &AppHandle) -> bool {
    app.state::<Browser>().shown.load(Ordering::Relaxed)
}

/// What a DevTools call says when the page does not answer: a page off screen may not paint.
#[cfg(any(windows, target_os = "macos", test))]
fn no_answer(shown: bool) -> String {
    if shown {
        "The browser did not answer.".into()
    } else {
        "The browser page was not drawing: it is off screen (another session has it, or a tab or panel is over it). Try again.".into()
    }
}

#[tauri::command]
pub fn browser_close(app: AppHandle) -> Result<(), String> {
    if let Some(w) = app.get_webview(LABEL) {
        w.close().map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// The channel console messages, page errors and link requests come back on.
#[tauri::command]
pub fn browser_events(state: tauri::State<'_, Browser>, channel: Channel<Value>) {
    *state.events.lock().unwrap() = Some(channel);
}

fn emit(app: &AppHandle, v: Value) {
    if let Some(ch) = app.state::<Browser>().events.lock().unwrap().as_ref() {
        let _ = ch.send(v);
    }
}

/// One DevTools protocol call on the browser page; returns its JSON result.
#[tauri::command]
pub async fn browser_cdp(app: AppHandle, method: String, params: Value) -> Result<Value, String> {
    let w = app.get_webview(LABEL).ok_or("The browser is not open.")?;
    cdp(&w, &method, &params, shown(&app)).await
}

/// Captures the page (or a clip) as PNG into app data, next to the chats.
/// Returns the file name and a data URL for the thumbnail.
#[tauri::command]
pub async fn browser_screenshot(app: AppHandle, sid: String, clip: Option<Value>) -> Result<Shot, String> {
    let w = app.get_webview(LABEL).ok_or("The browser is not open.")?;
    let mut params = json!({ "format": "png", "captureBeyondViewport": false });
    if let Some(c) = clip {
        params["clip"] = c;
    }
    let r = cdp(&w, "Page.captureScreenshot", &params, shown(&app)).await?;
    let data64 = r.get("data").and_then(Value::as_str).ok_or("no image")?;
    let bytes = b64_decode(data64).ok_or("bad image data")?;
    save_shot(&data(&app)?, &sid, &bytes)
}

#[derive(Serialize)]
pub struct Shot {
    /// `<sid>/<name>.png` under app data `shots/`.
    pub file: String,
    pub url: String,
    pub path: String,
}

fn sid_ok(s: &str) -> bool {
    !s.is_empty() && s.len() <= 64 && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

pub fn save_shot(data: &Path, sid: &str, png: &[u8]) -> Result<Shot, String> {
    if !sid_ok(sid) {
        return Err("bad session id".into());
    }
    let dir = data.join("shots").join(sid);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let name = format!("{}.png", std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0));
    let path = dir.join(&name);
    std::fs::write(&path, png).map_err(|e| e.to_string())?;
    Ok(Shot { file: format!("{sid}/{name}"), url: format!("data:image/png;base64,{}", b64(png)), path: path.display().to_string() })
}

/// A saved screenshot as a data URL. Only files under app data `shots/`.
#[tauri::command]
pub async fn shot_read(app: AppHandle, file: String) -> Result<String, String> {
    let p = shot_path(&data(&app)?, &file)?;
    crate::util::blocking(move || {
        let bytes = std::fs::read(p).map_err(|e| e.to_string())?;
        Ok(format!("data:image/png;base64,{}", b64(&bytes)))
    })
    .await
}

pub fn shot_path(data: &Path, file: &str) -> Result<PathBuf, String> {
    let (sid, name) = file.split_once('/').ok_or("bad screenshot name")?;
    let name_ok = name.ends_with(".png") && name.len() <= 40 && name[..name.len() - 4].chars().all(|c| c.is_ascii_digit());
    if !sid_ok(sid) || !name_ok {
        return Err("bad screenshot name".into());
    }
    Ok(data.join("shots").join(sid).join(name))
}

/// Opens an http(s) address in the system's default browser.
#[tauri::command]
pub fn browser_open_external(url: String) -> Result<(), String> {
    let u = Url::parse(url.trim()).map_err(|_| "not an address".to_string())?;
    if !matches!(u.scheme(), "http" | "https") {
        return Err("only http and https addresses open outside".into());
    }
    #[cfg(windows)]
    {
        // rundll32 opens the URL with the default handler and never runs it as a command line.
        crate::util::quiet_command("rundll32").args(["url.dll,FileProtocolHandler", u.as_str()]).spawn().map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "macos")]
    std::process::Command::new("open").arg(u.as_str()).spawn().map_err(|e| e.to_string())?;
    #[cfg(all(unix, not(target_os = "macos")))]
    std::process::Command::new("xdg-open").arg(u.as_str()).spawn().map_err(|e| e.to_string())?;
    Ok(())
}

/// Deletes the browser's cookies, storage and cache (both profiles).
#[tauri::command]
pub async fn browser_clear_data(app: AppHandle) -> Result<(), String> {
    if let Some(w) = app.get_webview(LABEL) {
        let _ = w.clear_all_browsing_data();
        w.close().map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "macos")]
    delete_kept(&app).await?;
    let d = data(&app)?;
    // The browser process lets go of its files a moment after it closes.
    for dir in [profile_dir(&d, "always"), profile_dir(&d, "session")] {
        for _ in 0..25 {
            if !dir.exists() || std::fs::remove_dir_all(&dir).is_ok() {
                break;
            }
            tokio_sleep(200).await;
        }
        if dir.exists() {
            return Err(format!("Some browsing data is still in use and was not deleted: {}. Try again in a moment.", dir.display()));
        }
    }
    Ok(())
}

/// Whether the browser kept data outside the app data folder, where WebKit has it on macOS.
#[cfg(target_os = "macos")]
pub async fn has_kept(app: &AppHandle) -> bool {
    mac::can_keep() && app.fetch_data_store_identifiers().await.is_ok_and(|all| all.contains(&mac::KEPT_STORE))
}
#[cfg(not(target_os = "macos"))]
pub async fn has_kept(_app: &AppHandle) -> bool {
    false
}

/// Deletes the browser's own data store, open or not. No other one: WebKit's default store is the window's.
#[cfg(target_os = "macos")]
async fn delete_kept(app: &AppHandle) -> Result<(), String> {
    if !has_kept(app).await {
        return Ok(());
    }
    // Emptied first: a store cannot be removed until WebKit has let go of it, a while after its page closed.
    let (tx, rx) = std::sync::mpsc::channel();
    app.run_on_main_thread(move || {
        mac::empty_kept(move || {
            let _ = tx.send(());
        })
    })
    .map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || rx.recv_timeout(std::time::Duration::from_secs(30)))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|_| "The browser's data was not deleted: WebKit did not answer. Try again.")?;
    let _ = app.remove_data_store(mac::KEPT_STORE).await;
    Ok(())
}

async fn tokio_sleep(ms: u64) {
    let _ = tauri::async_runtime::spawn_blocking(move || std::thread::sleep(std::time::Duration::from_millis(ms))).await;
}

/// Debug builds only: an origin the site-permission check treats as external,
/// so the "asks first" card can be tested against a local server.
#[tauri::command]
pub fn browser_test_external() -> Option<String> {
    if cfg!(debug_assertions) {
        std::env::var("NOVA_TEST_EXTERNAL_ORIGIN").ok().filter(|s| s.starts_with("http://127.0.0.1:") || s.starts_with("http://localhost:"))
    } else {
        None
    }
}

/// Deletes the session profile at quit.
pub fn on_exit(app: &AppHandle) {
    if let Ok(d) = data(app) {
        let _ = std::fs::remove_dir_all(profile_dir(&d, "session"));
    }
}


#[cfg(windows)]
async fn cdp(w: &tauri::Webview, method: &str, params: &Value, shown: bool) -> Result<Value, String> {
    use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
    use windows::core::HSTRING;
    if method.is_empty() || !method.contains('.') {
        return Err("not a DevTools method".into());
    }
    let (tx, rx) = std::sync::mpsc::channel::<Result<String, String>>();
    let method = method.to_string();
    let params = params.to_string();
    let tx2 = tx.clone();
    w.with_webview(move |pw| unsafe {
        let run = || -> windows::core::Result<()> {
            let core = pw.controller().CoreWebView2()?;
            let tx = tx.clone();
            let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |hr: windows::core::Result<()>, json: String| {
                let _ = tx.send(hr.map(|_| json).map_err(|e| e.message().to_string()));
                Ok(())
            }));
            core.CallDevToolsProtocolMethod(&HSTRING::from(method.as_str()), &HSTRING::from(params.as_str()), &handler)
        };
        if let Err(e) = run() {
            let _ = tx2.send(Err(e.message().to_string()));
        }
    })
    .map_err(|e| e.to_string())?;
    let text = tauri::async_runtime::spawn_blocking(move || rx.recv_timeout(std::time::Duration::from_secs(30)).map_err(|_| no_answer(shown)))
        .await
        .map_err(|e| e.to_string())???;
    serde_json::from_str(&text).map_err(|e| e.to_string())
}

#[cfg(target_os = "macos")]
async fn cdp(w: &tauri::Webview, method: &str, params: &Value, shown: bool) -> Result<Value, String> {
    if let "Emulation.setDeviceMetricsOverride" | "Emulation.clearDeviceMetricsOverride" = method {
        hold_size(w, mac::held_size(method, params)?)?;
        return Ok(json!({}));
    }
    let (tx, rx) = std::sync::mpsc::channel();
    let (method, params) = (method.to_string(), params.clone());
    w.with_webview(move |pw| {
        // SAFETY: `inner` is the WKWebView, valid for this call on the main thread.
        let wv = unsafe { &*pw.inner().cast() };
        mac::call(wv, &method, &params, Box::new(move |r| drop(tx.send(r))));
    })
    .map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || rx.recv_timeout(std::time::Duration::from_secs(30)).map_err(|_| no_answer(shown)))
        .await
        .map_err(|e| e.to_string())??
}

/// Holds the page at a size in CSS pixels, or lets it follow the panel again (None).
#[cfg(target_os = "macos")]
fn hold_size(w: &tauri::Webview, held: Option<(f64, f64)>) -> Result<(), String> {
    let panel = {
        let state = w.state::<Browser>();
        let mut size = state.size.lock().unwrap();
        size.held = held;
        size.panel
    };
    panel.map_or(Ok(()), |b| place(w, b))
}

#[cfg(not(any(windows, target_os = "macos")))]
async fn cdp(_w: &tauri::Webview, _method: &str, _params: &Value, _shown: bool) -> Result<Value, String> {
    Err("NovaCode cannot drive the browser on Linux yet; see docs/dev/browser.md.".into())
}

/// DevTools events the UI gets.
#[cfg(windows)]
const EVENTS: [&str; 9] = [
    "Runtime.consoleAPICalled",
    "Runtime.exceptionThrown",
    "Runtime.bindingCalled",
    // Failed requests and blocked scripts come only from here.
    "Log.entryAdded",
    "Page.loadEventFired",
    "Page.frameNavigated",
    "Page.navigatedWithinDocument",
    "Page.javascriptDialogOpening",
    "Page.javascriptDialogClosed",
];

/// Sends console messages, errors, dialogs and loads to the UI.
#[cfg(windows)]
fn listen(app: &AppHandle, w: &tauri::Webview) {
    use webview2_com::DevToolsProtocolEventReceivedEventHandler;
    use windows::core::{HSTRING, PWSTR};
    let app = app.clone();
    let _ = w.with_webview(move |pw| unsafe {
        let controller = pw.controller();
        let Ok(core) = controller.CoreWebView2() else { return };
        let _ = listen_native(&app, &controller, &core);
        for ev in EVENTS {
            let Ok(rcv) = core.GetDevToolsProtocolEventReceiver(&HSTRING::from(ev)) else { continue };
            let app = app.clone();
            let name = ev.to_string();
            let handler = DevToolsProtocolEventReceivedEventHandler::create(Box::new(move |_, args| {
                if let Some(args) = args {
                    let mut p = PWSTR::null();
                    if args.ParameterObjectAsJson(&mut p).is_ok() {
                        let text = webview2_com::take_pwstr(p);
                        let v: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
                        emit(&app, json!({ "kind": "cdp", "method": name, "params": v }));
                    }
                }
                Ok(())
            }));
            let mut token = 0i64;
            let _ = rcv.add_DevToolsProtocolEventReceived(&handler, &mut token);
        }
        // Events only flow once the domains are on.
        for m in ["Runtime.enable", "Page.enable", "Log.enable"] {
            let h = webview2_com::CallDevToolsProtocolMethodCompletedHandler::create(Box::new(|_, _| Ok(())));
            let _ = core.CallDevToolsProtocolMethod(&HSTRING::from(m), &HSTRING::from("{}"), &h);
        }
    });
}

/// Events DevTools does not have: load start and failure, crash, keyboard focus.
#[cfg(windows)]
unsafe fn listen_native(app: &AppHandle, controller: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Controller, core: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2) -> windows::core::Result<()> {
    use std::{cell::RefCell, rc::Rc};
    use webview2_com::Microsoft::Web::WebView2::Win32::*;
    use webview2_com::{FocusChangedEventHandler, NavigationCompletedEventHandler, NavigationStartingEventHandler, ProcessFailedEventHandler};
    let mut token = 0i64;
    // The newest load. Older ones are not reported.
    let newest = Rc::new(RefCell::new((0u64, String::new())));
    let (a, seen) = (app.clone(), newest.clone());
    core.add_NavigationStarting(
        &NavigationStartingEventHandler::create(Box::new(move |_, args| {
            if let Some(args) = args {
                let (mut id, mut uri) = (0u64, windows::core::PWSTR::null());
                args.NavigationId(&mut id)?;
                args.Uri(&mut uri)?;
                let url = webview2_com::take_pwstr(uri);
                emit(&a, json!({ "kind": "load", "state": "started", "url": url }));
                *seen.borrow_mut() = (id, url);
            }
            Ok(())
        })),
        &mut token,
    )?;
    let a = app.clone();
    core.add_NavigationCompleted(
        &NavigationCompletedEventHandler::create(Box::new(move |core, args| {
            let (Some(core), Some(args)) = (core, args) else { return Ok(()) };
            let (mut id, mut ok, mut status) = (0u64, Default::default(), COREWEBVIEW2_WEB_ERROR_STATUS::default());
            args.NavigationId(&mut id)?;
            args.IsSuccess(&mut ok)?;
            args.WebErrorStatus(&mut status)?;
            let (number, url) = newest.borrow().clone();
            if number == id && !ok.as_bool() {
                emit(&a, load_ended(&url, status.0));
            } else if number == 0 && !ok.as_bool() {
                // The first load started before we listened.
                let mut uri = windows::core::PWSTR::null();
                core.Source(&mut uri)?;
                emit(&a, load_ended(&webview2_com::take_pwstr(uri), status.0));
            }
            Ok(())
        })),
        &mut token,
    )?;
    let a = app.clone();
    core.add_ProcessFailed(
        &ProcessFailedEventHandler::create(Box::new(move |_, args| {
            let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
            if let Some(args) = args {
                args.ProcessFailedKind(&mut kind)?;
            }
            // After a browser crash the webview is dead. After a page crash it can reload.
            match kind {
                COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED => emit(&a, json!({ "kind": "gone" })),
                COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED => emit(&a, json!({ "kind": "load", "state": "crashed" })),
                _ => {}
            }
            Ok(())
        })),
        &mut token,
    )?;
    let set = |on: bool| {
        let a = app.clone();
        FocusChangedEventHandler::create(Box::new(move |_, _| {
            a.state::<Browser>().focused.store(on, Ordering::Relaxed);
            Ok(())
        }))
    };
    controller.add_GotFocus(&set(true), &mut token)?;
    controller.add_LostFocus(&set(false), &mut token)
}

/// Error text of a failed load for the UI. `why` is macOS only, null when stopped.
#[cfg(any(windows, test))]
fn load_ended(url: &str, status: i32) -> Value {
    // Numbers from WebView2's API.
    let why = match status {
        // Stopped or replaced. Real failures show the browser's error page.
        9 | 14 => return json!({ "kind": "load", "state": "failed", "url": url, "why": null }),
        1..=5 => "its certificate is not valid",
        6 | 12 => "nothing answers at this address",
        7 => "it took too long to answer",
        8 => "it did not answer like a web server",
        10 => "the connection was closed",
        11 => "there is no internet connection",
        13 => "there is no server with this name",
        17 | 18 => "it needs a sign-in",
        _ => "the browser could not open it",
    };
    json!({ "kind": "load", "state": "failed", "url": url, "why": why, "page": true })
}

/// Loads come from `on_page_load` (see `browser_open`), so only WebKit reports them, never the page.
#[cfg(target_os = "macos")]
fn listen(app: &AppHandle, w: &tauri::Webview) {
    let app = app.clone();
    let _ = w.with_webview(move |pw| {
        // SAFETY: the WKWebView and its WKUserContentController, valid for this call on the main thread.
        let (wv, controller) = unsafe { (&*pw.inner().cast(), &*pw.controller().cast()) };
        mac::attach(wv, controller, move |v| emit(&app, v));
    });
}

#[cfg(not(any(windows, target_os = "macos")))]
fn listen(_app: &AppHandle, _w: &tauri::Webview) {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_browser_never_loads_the_app_itself() {
        let ok = |s: &str| navigation_allowed(&Url::parse(s).unwrap(), Some("http://localhost:1420"));
        assert!(ok("http://localhost:4317/login"));
        assert!(ok("https://example.com/"));
        assert!(ok("http://127.0.0.1:8080/"));
        assert!(ok("about:blank"));
        assert!(!ok("http://localhost:1420/"));
        assert!(!ok("http://localhost:1420/src/main.tsx"));
        assert!(!ok("http://tauri.localhost/"));
        assert!(!ok("https://tauri.localhost/index.html"));
        assert!(!ok("http://ipc.localhost/read_file"));
        assert!(!ok("http://asset.localhost/x"));
        assert!(!ok("tauri://localhost/"));
        assert!(!ok("javascript:alert(1)"));
        assert!(!ok("data:text/html,<script>1</script>"));
        assert!(!ok("about:srcdoc"));
    }

    #[test]
    fn a_page_may_fill_its_own_frames_but_not_with_the_app() {
        let ok = |s: &str| frame_content(&Url::parse(s).unwrap());
        assert!(ok("about:srcdoc"));
        assert!(ok("blob:http://localhost:4317/0b7c"));
        assert!(ok("data:text/html,hello"));
        assert!(!ok("tauri://localhost/"));
        assert!(!ok("http://tauri.localhost/"));
        assert!(!ok("javascript:alert(1)"));
    }

    #[test]
    fn a_page_that_does_not_answer_says_whether_it_is_off_screen() {
        assert_eq!(no_answer(true), "The browser did not answer.");
        assert!(no_answer(false).contains("off screen"));
    }

    #[test]
    fn a_load_that_was_stopped_has_no_reason_and_a_failed_one_does() {
        assert_eq!(load_ended("http://localhost:1/", 14)["why"], Value::Null);
        assert_eq!(load_ended("http://localhost:1/", 9)["why"], Value::Null);
        assert_eq!(load_ended("http://localhost:1/", 12)["why"], "nothing answers at this address");
        for status in 0..19 {
            let e = load_ended("http://localhost:1/", status);
            assert_eq!((&e["kind"], &e["state"], &e["url"]), (&json!("load"), &json!("failed"), &json!("http://localhost:1/")));
        }
    }

    #[test]
    fn the_profile_until_quit_is_emptied_once_per_start() {
        let d = tempfile::tempdir().unwrap();
        let dir = profile_dir(d.path(), "session");
        let done = Mutex::new(false);
        let fill = || {
            std::fs::create_dir_all(&dir).unwrap();
            std::fs::write(dir.join("cookies"), b"x").unwrap();
        };
        fill();
        empty_once(&done, &dir);
        assert!(!dir.exists());
        fill();
        empty_once(&done, &dir);
        assert!(dir.join("cookies").exists());
    }

    #[test]
    fn profiles_and_screenshots_stay_in_app_data() {
        let d = tempfile::tempdir().unwrap();
        assert!(profile_dir(d.path(), "always").ends_with("browser-profile"));
        assert!(profile_dir(d.path(), "session").ends_with("browser-session"));
        let s = save_shot(d.path(), "s1", b"\x89PNG fake").unwrap();
        assert!(s.file.starts_with("s1/") && s.url.starts_with("data:image/png;base64,"));
        assert_eq!(Path::new(&s.path), shot_path(d.path(), &s.file).unwrap());
        assert_eq!(std::fs::read(shot_path(d.path(), &s.file).unwrap()).unwrap(), b"\x89PNG fake");
        assert!(save_shot(d.path(), "../x", b"x").is_err());
        assert!(shot_path(d.path(), "s1/../../secret.png").is_err());
        assert!(shot_path(d.path(), "s1/abc.png").is_err());
        assert!(shot_path(d.path(), "s1").is_err());
    }
}
