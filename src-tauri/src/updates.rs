//! Auto-update and crash-report delivery. No update endpoint ships: whoever ships the
//! build sets one. The signing key comes from `NOVA_UPDATER_PUBKEY` at compile time or
//! `plugins.updater.pubkey` in tauri.conf.json; without one there are no updates.

use serde::Serialize;
use std::sync::Mutex;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_updater::{Update, UpdaterExt};

#[derive(Default)]
pub struct Updates {
    found: Mutex<Option<Update>>,
    ready: Mutex<Option<(Update, Vec<u8>)>>,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    pub version: String,
    pub current: String,
    pub notes: Option<String>,
    pub date: Option<String>,
}

/// The update key this build trusts, or None (then updates are off).
pub fn pubkey(app: &AppHandle) -> Option<String> {
    if let Some(k) = option_env!("NOVA_UPDATER_PUBKEY").filter(|k| !k.trim().is_empty()) {
        return Some(k.trim().to_string());
    }
    let cfg = app.config().plugins.0.get("updater")?.get("pubkey")?.as_str()?.trim().to_string();
    (!cfg.is_empty()).then_some(cfg)
}

/// https, or plain http to this computer only (a local mirror or test feed).
/// The plugin's own https rule is off in tauri.conf.json so this one applies;
/// signatures are verified either way.
pub fn transport_ok(u: &tauri::Url) -> bool {
    match u.scheme() {
        "https" => true,
        "http" => matches!(u.host_str(), Some("127.0.0.1") | Some("localhost") | Some("[::1]") | Some("::1")),
        _ => false,
    }
}

/// The endpoint with `{{channel}}` filled in; https (or http to this computer).
pub fn endpoint_url(endpoint: &str, channel: &str) -> Result<tauri::Url, String> {
    let e = endpoint.trim();
    if !(e.starts_with("https://") || e.starts_with("http://")) {
        return Err("Set an http(s) update endpoint first.".into());
    }
    let ch = if channel == "beta" { "beta" } else { "stable" };
    let u = tauri::Url::parse(&e.replace("{{channel}}", ch)).map_err(|e| e.to_string())?;
    if !transport_ok(&u) {
        return Err("Update endpoints must use https (plain http only to this computer).".into());
    }
    Ok(u)
}

#[tauri::command]
pub async fn update_check(app: AppHandle, state: State<'_, Updates>, endpoint: String, channel: String) -> Result<Option<UpdateInfo>, String> {
    let key = pubkey(&app).ok_or("This build has no update signing key, so it cannot update itself.")?;
    let url = endpoint_url(&endpoint, &channel)?;
    let updater = app.updater_builder().pubkey(key).endpoints(vec![url]).map_err(|e| e.to_string())?.build().map_err(|e| e.to_string())?;
    let found = updater.check().await.map_err(|e| e.to_string())?;
    if let Some(u) = &found {
        if !transport_ok(&u.download_url) {
            return Err("The update download must use https (plain http only to this computer).".into());
        }
    }
    let info = found.as_ref().map(|u| UpdateInfo { version: u.version.clone(), current: u.current_version.clone(), notes: u.body.clone(), date: u.date.map(|d| d.to_string()) });
    *state.found.lock().unwrap() = found;
    Ok(info)
}

/// Downloads the update found by `update_check` and verifies its signature.
#[tauri::command]
pub async fn update_download(state: State<'_, Updates>) -> Result<String, String> {
    let u = state.found.lock().unwrap().take().ok_or("Check for updates first.")?;
    let bytes = u.download(|_, _| {}, || {}).await.map_err(|e| format!("The update was refused: {e}"))?;
    let v = u.version.clone();
    *state.ready.lock().unwrap() = Some((u, bytes));
    Ok(v)
}

/// The verified update waiting to install, if any.
#[tauri::command]
pub fn update_ready(state: State<'_, Updates>) -> Option<String> {
    state.ready.lock().unwrap().as_ref().map(|(u, _)| u.version.clone())
}

/// Runs the verified installer now; NovaCode quits and the installer restarts it. On macOS the
/// update only replaces the app bundle, so NovaCode restarts itself.
#[tauri::command]
pub fn update_install(app: AppHandle) -> Result<(), String> {
    install_pending(&app)?;
    // Not `restart`: called on the main thread, that skips RunEvent::Exit, which ends the
    // agent and the shells.
    #[cfg(target_os = "macos")]
    app.request_restart();
    Ok(())
}

/// Installs a waiting update (also called when NovaCode quits).
pub fn install_pending(app: &AppHandle) -> Result<(), String> {
    let pending = app.state::<Updates>().ready.lock().unwrap().take();
    match pending {
        Some((u, bytes)) => u.install(bytes).map_err(|e| e.to_string()),
        None => Err("No update is waiting.".into()),
    }
}

/// Settings › Privacy: sends one crash report the user looked at. JSON POST;
/// only http(s); nothing else is attached.
#[tauri::command]
pub async fn crash_send(endpoint: String, body: String) -> Result<(), String> {
    let e = endpoint.trim();
    if !(e.starts_with("https://") || e.starts_with("http://")) {
        return Err("Set an http(s) crash report endpoint first.".into());
    }
    if body.len() > 64 * 1024 {
        return Err("The report is too large.".into());
    }
    let r = reqwest::Client::new()
        .post(e)
        .header("content-type", "application/json")
        .header("user-agent", "NovaCode crash report")
        .body(body)
        .timeout(std::time::Duration::from_secs(15))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if r.status().is_success() {
        Ok(())
    } else {
        Err(format!("The endpoint answered {}", r.status()))
    }
}

/// The app version, for Settings › About.
#[tauri::command]
pub fn app_version(app: AppHandle) -> String {
    app.package_info().version.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn endpoints_are_http_and_fill_the_channel() {
        assert_eq!(endpoint_url("http://127.0.0.1:4330/{{channel}}/latest.json", "beta").unwrap().as_str(), "http://127.0.0.1:4330/beta/latest.json");
        assert_eq!(endpoint_url("https://u.example.invalid/{{channel}}.json", "anything").unwrap().as_str(), "https://u.example.invalid/stable.json");
        assert!(endpoint_url("", "stable").is_err());
        assert!(endpoint_url("file:///etc/passwd", "stable").is_err());
        assert!(endpoint_url("http://updates.example.invalid/latest.json", "stable").is_err());
        assert!(endpoint_url("http://localhost:4330/latest.json", "stable").is_ok());
    }
}
