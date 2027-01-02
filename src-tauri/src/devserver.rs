//! Dev servers: one per session, started from the environment's dev-server
//! command in the session's folder. Output lines stream to the UI's
//! "Dev server" tab; the process tree is killed on stop and at quit.

use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader};
use std::path::PathBuf;
use std::process::{Child, Stdio};
use std::sync::{Arc, Mutex};
use tauri::ipc::Channel;
use tauri::State;

use crate::redact::redact;
use crate::util::shell_command;

#[derive(Default, Clone)]
pub struct DevServers(Arc<Mutex<HashMap<String, Running>>>);

struct Running {
    child: Child,
    cwd: String,
    /// The first local address the server printed, filled in by its output readers.
    url: Arc<Mutex<Option<String>>>,
}

fn sid_ok(s: &str) -> bool {
    !s.is_empty() && s.len() <= 64 && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// First local address in a line, like "Listening on http://localhost:4317".
pub fn local_url(line: &str) -> Option<String> {
    line.match_indices("http").find_map(|(i, _)| local_at(&line[i..]))
}

/// The local address `s` starts with.
fn local_at(s: &str) -> Option<String> {
    let end = s.find(|c: char| c.is_whitespace() || c == '"' || c == '\'' || c == ')' || c == ',').unwrap_or(s.len());
    let (scheme, rest) = s[..end].trim_end_matches(['.', '/']).split_once("://")?;
    // IPv6 addresses have colons inside brackets.
    let host = match rest.find(']') {
        Some(i) if rest.starts_with('[') => &rest[..=i],
        _ => rest.split(['/', ':']).next().unwrap_or(""),
    };
    let everywhere = host == "0.0.0.0" || host == "[::]";
    if !matches!(scheme, "http" | "https") || !(everywhere || matches!(host, "localhost" | "127.0.0.1" | "[::1]") || host.ends_with(".localhost")) {
        return None;
    }
    Some(format!("{scheme}://{}{}", if everywhere { "localhost" } else { host }, &rest[host.len()..]))
}

/// Starts `command` for session `sid` in `cwd`, with `vars` added to the
/// environment. Lines come back as `{sid, stream, line}`, then `{sid, exit}`.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn devserver_start(
    state: State<'_, DevServers>,
    sid: String,
    cwd: String,
    command: String,
    vars: HashMap<String, String>,
    env_id: Option<String>,
    secrets: Option<Vec<String>>,
    channel: Channel<Value>,
) -> Result<(), String> {
    let servers = state.inner().clone();
    crate::util::blocking(move || start(&servers, sid, cwd, command, vars, env_id, secrets, channel)).await
}

#[allow(clippy::too_many_arguments)]
fn start(
    servers: &DevServers,
    sid: String,
    cwd: String,
    command: String,
    vars: HashMap<String, String>,
    env_id: Option<String>,
    secrets: Option<Vec<String>>,
    channel: Channel<Value>,
) -> Result<(), String> {
    if !sid_ok(&sid) {
        return Err("bad session id".into());
    }
    let dir = PathBuf::from(&cwd);
    if !dir.is_absolute() || !dir.is_dir() {
        return Err(format!("{cwd} is not a folder"));
    }
    let command = command.trim().to_string();
    if command.is_empty() || command.contains('\n') {
        return Err("Set a dev-server command in Settings › Environments.".into());
    }
    let mut map = servers.0.lock().unwrap();
    if let Some(mut old) = map.remove(&sid) {
        kill_tree(&mut old.child);
    }
    let mut c = shell_command(&command);
    c.current_dir(&dir).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).env("FORCE_COLOR", "0").env("BROWSER", "none");
    // Plain variables plus the environment's keychain secrets, as terminals get them.
    let names = secrets.unwrap_or_default();
    let all = crate::sessions::env_with_secrets(&crate::secrets::Keychain, env_id.as_deref(), &vars, &names)?;
    let secret_values: Vec<String> = all.iter().filter(|(k, _)| names.contains(k)).map(|(_, v)| v.clone()).collect();
    for (k, v) in &all {
        c.env(k, v);
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        c.process_group(0);
    }
    let mut child = c.spawn().map_err(|e| format!("could not start the dev server: {e}"))?;
    let url_slot = Arc::new(Mutex::new(None::<String>));
    for (stream, pipe) in [("out", child.stdout.take().map(|p| Box::new(p) as Box<dyn std::io::Read + Send>)), ("err", child.stderr.take().map(|p| Box::new(p) as Box<dyn std::io::Read + Send>))] {
        let Some(pipe) = pipe else { continue };
        let ch = channel.clone();
        let sid = sid.clone();
        let secret_values = secret_values.clone();
        let found = url_slot.clone();
        std::thread::spawn(move || {
            for line in BufReader::new(pipe).lines().map_while(Result::ok) {
                let line = clean_line(&line, &secret_values);
                note_url(&mut found.lock().unwrap(), &line);
                let url = local_url(&line);
                let _ = ch.send(json!({ "sid": sid, "stream": stream, "line": line, "url": url }));
            }
            if stream == "out" {
                let _ = ch.send(json!({ "sid": sid, "exit": true }));
            }
        });
    }
    map.insert(sid, Running { child, cwd, url: url_slot });
    Ok(())
}

/// Keeps the first local address a server prints.
fn note_url(slot: &mut Option<String>, line: &str) {
    if slot.is_none() {
        *slot = local_url(line);
    }
}

/// A log line as the UI sees it: secret values and token shapes removed.
/// Plain variables are not secrets and stay readable.
pub fn clean_line(line: &str, secret_values: &[String]) -> String {
    let refs: Vec<&str> = secret_values.iter().map(String::as_str).collect();
    redact(&crate::util::strip_ansi(line), &refs)
}

#[tauri::command]
pub async fn devserver_stop(state: State<'_, DevServers>, sid: String) -> Result<(), String> {
    let servers = state.inner().clone();
    crate::util::blocking(move || {
        let child = servers.0.lock().unwrap().remove(&sid);
        if let Some(mut r) = child {
            kill_tree(&mut r.child);
        }
        Ok(())
    })
    .await
}

/// The dev servers still running: `{sid, cwd, url}`, the url null until the server prints one.
#[tauri::command]
pub fn devserver_running(state: State<'_, DevServers>) -> Vec<Value> {
    let mut map = state.0.lock().unwrap();
    map.retain(|_, r| matches!(r.child.try_wait(), Ok(None)));
    map.iter()
        .map(|(sid, r)| json!({ "sid": sid, "cwd": r.cwd, "url": r.url.lock().unwrap().clone() }))
        .collect()
}

impl DevServers {
    pub fn kill_all(&self) {
        for (_, mut r) in self.0.lock().unwrap().drain() {
            kill_tree(&mut r.child);
        }
    }
}

fn kill_tree(c: &mut Child) {
    #[cfg(windows)]
    {
        let _ = crate::util::quiet_command("taskkill").args(["/T", "/F", "/PID", &c.id().to_string()]).output();
    }
    #[cfg(unix)]
    {
        let _ = std::process::Command::new("kill").args(["-TERM", &format!("-{}", c.id())]).output();
    }
    let _ = c.kill();
    let _ = c.wait();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn secret_values_never_reach_the_log() {
        let secrets = vec!["s3cret-db-password".to_string()];
        let out = clean_line("connecting with s3cret-db-password to HOST=localhost:5432", &secrets);
        assert!(!out.contains("s3cret-db-password"), "{out}");
        assert!(out.contains("HOST=localhost:5432"), "{out}");
        assert!(!clean_line("token ghp_abcdefghijklmnopqrstuvwxyz0123", &[]).contains("ghp_"));
    }

    #[test]
    fn finds_the_local_address_a_server_prints() {
        assert_eq!(local_url("Listening on http://localhost:4317").as_deref(), Some("http://localhost:4317"));
        assert_eq!(local_url("  ➜  Local:   http://127.0.0.1:5173/").as_deref(), Some("http://127.0.0.1:5173"));
        assert_eq!(local_url("ready on http://0.0.0.0:3000.").as_deref(), Some("http://localhost:3000"));
        assert_eq!(local_url("docs at http://example.com/x"), None);
        assert_eq!(local_url("no address here"), None);
        assert_eq!(local_url("  ➜  Local:   https://localhost:5173/").as_deref(), Some("https://localhost:5173"));
        assert_eq!(local_url("Listening on http://[::1]:5173/app").as_deref(), Some("http://[::1]:5173/app"));
        assert_eq!(local_url("Serving HTTP on :: port 8000 (http://[::]:8000/) ...").as_deref(), Some("http://localhost:8000"));
        assert_eq!(local_url("docs https://vite.dev, app at http://app.localhost:3000").as_deref(), Some("http://app.localhost:3000"));
        assert_eq!(local_url("see http://localhost.example.com/ and http://[2001:db8::1]:80/"), None);
        // Vite colors the port; the line is cleaned before the address is read.
        let line = clean_line("  \u{1b}[32m➜\u{1b}[39m  Local:   http://localhost:\u{1b}[1m5173\u{1b}[22m/", &[]);
        assert_eq!(local_url(&line).as_deref(), Some("http://localhost:5173"));
    }

    #[test]
    fn a_command_with_quotes_runs_as_typed() {
        let d = tempfile::tempdir().unwrap();
        std::fs::write(d.path().join("my file.txt"), "it ran").unwrap();
        for cmd in [if cfg!(windows) { "type \"my file.txt\"" } else { "cat \"my file.txt\"" }, if cfg!(windows) { "\"C:\\Windows\\System32\\cmd.exe\" /c type \"my file.txt\"" } else { "cat 'my file.txt'" }] {
            let out = shell_command(cmd).current_dir(d.path()).output().unwrap();
            assert_eq!(String::from_utf8_lossy(&out.stdout).trim(), "it ran", "{cmd}: {}", String::from_utf8_lossy(&out.stderr));
        }
    }

    #[test]
    fn remembers_the_first_local_address_only() {
        let mut slot = None;
        note_url(&mut slot, "compiling");
        note_url(&mut slot, "docs at http://example.com/x");
        assert_eq!(slot, None);
        note_url(&mut slot, "  Local:   http://localhost:5173/");
        note_url(&mut slot, "Network: http://localhost:9999");
        assert_eq!(slot.as_deref(), Some("http://localhost:5173"));
    }
}
