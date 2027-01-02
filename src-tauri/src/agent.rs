//! The agent sidecar (sidecar/main.ts), spoken to in JSON lines over stdio and restarted
//! on the next command if it dies. The UI never sees a key: the core adds it on the way
//! to stdin and scrubs every key it handed over from the sidecar's output.

use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Stdio};
use std::sync::{Arc, Mutex};
#[cfg(unix)]
use std::time::{Duration, Instant};
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, State};

use crate::secrets::{account, env_account, Keychain, SecretStore};
use crate::util::quiet_command;

/// Commands the sidecar understands; anything else is refused here.
const COMMANDS: &[&str] = &["start", "send", "steer", "unsteer", "interrupt", "approve", "answer", "set", "compact", "clear", "close", "listModels", "remember", "draft", "browser_result", "mcp_probe", "mcp_reconnect", "map", "map_pick", "limits"];

/// Provider kinds that take an API key.
fn needs_key(kind: &str) -> bool {
    matches!(kind, "anthropic" | "openai")
}

/// Checks a UI command, drops any key or secret value the UI put in it, and
/// fills in the provider's key and the environment's secret variables from
/// `secrets`. Returns the line to write and every secret it added.
pub fn prepare(mut cmd: Value, secrets: &dyn SecretStore) -> Result<(String, Vec<String>), String> {
    let obj = cmd.as_object_mut().ok_or("command is not an object")?;
    match obj.get("sid") {
        Some(Value::String(s)) if !s.is_empty() && s.len() <= 128 => {}
        _ => return Err("command has no session id".into()),
    }
    let c = obj.get("c").and_then(Value::as_str).unwrap_or_default().to_string();
    if !COMMANDS.contains(&c.as_str()) {
        return Err(format!("unknown agent command {c:?}"));
    }
    let mut used: Vec<String> = Vec::new();
    if let Some(p) = obj.get_mut("provider").and_then(Value::as_object_mut) {
        p.remove("key");
        if c == "start" || c == "listModels" || c == "draft" {
            let id = p.get("id").and_then(Value::as_str).unwrap_or_default().to_string();
            let kind = p.get("kind").and_then(Value::as_str).unwrap_or_default().to_string();
            if needs_key(&kind) {
                if let Some(k) = secrets.get(&account(&id)?)? {
                    p.insert("key".into(), Value::String(k.clone()));
                    used.push(k);
                } else if kind == "anthropic" {
                    // No key, no Anthropic turn: never fall back to any other login.
                    return Err("No API key is stored for this provider. Add one in Settings › Providers.".into());
                }
            }
        }
    }
    // Environment secrets: the UI names them, the core fills in the values.
    if let Some(env) = obj.get_mut("env").and_then(Value::as_object_mut) {
        env.remove("secretValues");
        if c == "start" {
            let id = env.get("id").and_then(Value::as_str).unwrap_or_default().to_string();
            let names: Vec<String> = env.get("secrets").and_then(Value::as_array).map(|a| a.iter().filter_map(|v| v.as_str().map(String::from)).collect()).unwrap_or_default();
            let mut vals = serde_json::Map::new();
            for n in names {
                if let Some(v) = secrets.get(&env_account(&id, &n)?)? {
                    vals.insert(n, Value::String(v.clone()));
                    used.push(v);
                }
            }
            env.insert("secretValues".into(), Value::Object(vals));
        }
    }
    // MCP servers' secret variables and headers, the same way (Settings › MCP).
    let fill = c == "start" || c == "mcp_probe";
    if let Some(list) = obj.get_mut("mcp").and_then(Value::as_array_mut) {
        for srv in list.iter_mut().filter_map(Value::as_object_mut) {
            fill_server(srv, fill, secrets, &mut used)?;
        }
    }
    if let Some(srv) = obj.get_mut("server").and_then(Value::as_object_mut) {
        fill_server(srv, fill, secrets, &mut used)?;
    }
    Ok((serde_json::to_string(&cmd).map_err(|e| e.to_string())?, used))
}

/// Drops any secret value the UI sent for an MCP server and, when `fill`,
/// puts in the ones from the keychain (account `env:mcp-<id>:<NAME>`).
fn fill_server(s: &mut serde_json::Map<String, Value>, fill: bool, secrets: &dyn SecretStore, used: &mut Vec<String>) -> Result<(), String> {
    s.remove("secretValues");
    if !fill {
        return Ok(());
    }
    let id = s.get("id").and_then(Value::as_str).unwrap_or_default().to_string();
    let names: Vec<String> = s.get("secrets").and_then(Value::as_array).map(|a| a.iter().filter_map(|v| v.as_str().map(String::from)).collect()).unwrap_or_default();
    let mut vals = serde_json::Map::new();
    for n in names {
        if let Some(v) = secrets.get(&env_account(&format!("mcp-{id}"), &n)?)? {
            vals.insert(n, Value::String(v.clone()));
            used.push(v);
        }
    }
    s.insert("secretValues".into(), Value::Object(vals));
    Ok(())
}

/// Adds secrets to the list `scrub` looks for, as typed and as they look inside JSON.
fn remember(keys: &mut Vec<String>, used: Vec<String>) {
    for k in used {
        let json = serde_json::to_string(&k).map(|j| j[1..j.len() - 1].to_string()).unwrap_or_default();
        for form in [k, json] {
            if !keys.contains(&form) {
                keys.push(form);
            }
        }
    }
}

/// Replaces every known key in `s`.
pub fn scrub(s: &str, keys: &[String]) -> String {
    let mut out = s.to_string();
    for k in keys {
        if k.len() >= 8 && out.contains(k.as_str()) {
            out = out.replace(k.as_str(), "[redacted]");
        }
    }
    out
}

/// Environment the sidecar gets: what a build tool needs to run, nothing that
/// could carry someone else's credentials (no API keys, tokens or CLI config).
pub fn sidecar_env(vars: impl Iterator<Item = (String, String)>) -> Vec<(String, String)> {
    const KEEP: &[&str] = &[
        "PATH", "PATHEXT", "SYSTEMROOT", "WINDIR", "COMSPEC", "TEMP", "TMP", "TMPDIR", "HOME", "USERPROFILE", "HOMEDRIVE", "HOMEPATH",
        "APPDATA", "LOCALAPPDATA", "PROGRAMDATA", "PROGRAMFILES", "PROGRAMFILES(X86)", "PROGRAMW6432", "COMMONPROGRAMFILES",
        "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE", "OS", "LANG", "LC_ALL", "LC_CTYPE", "TZ", "USER", "USERNAME", "LOGNAME",
        "SHELL", "XDG_RUNTIME_DIR", "CARGO_HOME", "RUSTUP_HOME", "RUSTUP_TOOLCHAIN", "GOPATH", "JAVA_HOME", "NVM_DIR", "PNPM_HOME",
        "SYSTEMDRIVE",
    ];
    vars.filter(|(k, _)| KEEP.contains(&k.to_ascii_uppercase().as_str())).collect()
}

/// Node runtime and entry script. Dev builds run the TypeScript source with
/// the system Node; a release looks for a bundled runtime and script in the
/// app's resources first (see docs/dev/agent.md).
fn locate(app: &AppHandle) -> Result<(PathBuf, PathBuf), String> {
    // Dev builds run the TypeScript source first, even when a release bundle
    // was prepared in this checkout (tauri-build copies resources next to the exe).
    #[cfg(debug_assertions)]
    {
        let dev = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..").join("sidecar").join("main.ts");
        if dev.is_file() {
            return Ok((PathBuf::from("node"), dev));
        }
    }
    if let Ok(res) = app.path().resource_dir() {
        let script = res.join("sidecar").join("main.mjs");
        let node = res.join("node").join(if cfg!(windows) { "node.exe" } else { "node" });
        // A release build runs its own bundled Node and sidecar, never a system Node.
        if script.is_file() && node.is_file() {
            return Ok((node, script));
        }
    }
    Err("the agent sidecar is missing from this build".into())
}

struct Proc {
    child: Child,
    stdin: ChildStdin,
}

impl Drop for Proc {
    /// However the sidecar goes away (replaced after a failed write, dropped), its tree goes with it.
    fn drop(&mut self) {
        if matches!(self.child.try_wait(), Ok(None)) {
            kill_tree(&mut self.child);
        }
    }
}

#[derive(Default)]
pub struct Agent {
    proc: Mutex<Option<Proc>>,
    channel: Arc<Mutex<Option<Channel<Value>>>>,
    /// Keys handed to the sidecar in this run, for scrubbing its output.
    keys: Arc<Mutex<Vec<String>>>,
}

impl Agent {

    fn deliver(channel: &Mutex<Option<Channel<Value>>>, v: Value) {
        if let Some(ch) = channel.lock().unwrap().as_ref() {
            let _ = ch.send(v);
        }
    }

    fn spawn(&self, app: &AppHandle) -> Result<Proc, String> {
        let (node, script) = locate(app)?;
        let data = app.path().app_data_dir().map_err(|e| e.to_string())?.join("agent");
        std::fs::create_dir_all(&data).map_err(|e| e.to_string())?;
        let mut cmd = quiet_command(&node);
        cmd.arg("--disable-warning=ExperimentalWarning")
            .arg(&script)
            .env_clear()
            .envs(sidecar_env(std::env::vars()))
            .env("NOVA_DATA_DIR", &data)
            .env("NOVA_DEV", if cfg!(debug_assertions) { "1" } else { "0" })
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let mut child = cmd.spawn().map_err(|e| format!("could not start the agent (is Node installed?): {e}"))?;
        let stdin = child.stdin.take().ok_or("no stdin")?;
        let stdout = child.stdout.take().ok_or("no stdout")?;
        let stderr = child.stderr.take().ok_or("no stderr")?;

        let channel = self.channel.clone();
        let keys = self.keys.clone();
        std::thread::spawn(move || {
            for line in BufReader::new(stdout).lines() {
                let Ok(line) = line else { break };
                let clean = scrub(&line, &keys.lock().unwrap());
                match serde_json::from_str::<Value>(&clean) {
                    Ok(v) if v.get("sid").is_some() => Agent::deliver(&channel, v),
                    _ => eprintln!("novacode agent: {clean}"),
                }
            }
            // stdout closed: the process ended.
            let msg = "The agent process stopped. It starts again with your next message.";
            Agent::deliver(&channel, json!({"sid": "*", "t": "error", "kind": "internal", "message": msg}));
            Agent::deliver(&channel, json!({"sid": "*", "t": "done", "reason": "error"}));
        });
        let keys = self.keys.clone();
        std::thread::spawn(move || {
            for line in BufReader::new(stderr).lines().map_while(Result::ok) {
                eprintln!("novacode agent: {}", scrub(&line, &keys.lock().unwrap()));
            }
        });
        Ok(Proc { child, stdin })
    }

    /// Writes one command, starting (or restarting) the sidecar when needed.
    pub fn send(&self, app: &AppHandle, cmd: Value) -> Result<(), String> {
        let (line, used) = prepare(cmd, &Keychain)?;
        remember(&mut self.keys.lock().unwrap(), used);
        let mut guard = self.proc.lock().unwrap();
        for attempt in 0..2 {
            let alive = guard.as_mut().map(|p| matches!(p.child.try_wait(), Ok(None))).unwrap_or(false);
            if !alive {
                *guard = Some(self.spawn(app)?);
            }
            let p = guard.as_mut().unwrap();
            if writeln!(p.stdin, "{line}").and_then(|_| p.stdin.flush()).is_ok() {
                return Ok(());
            }
            *guard = None;
            if attempt == 1 {
                break;
            }
        }
        Err("could not reach the agent process".into())
    }

    /// For the Status tab: "running", "stopped" (not started yet, or ended cleanly) or "error", with a detail.
    pub fn health(&self, app: &AppHandle) -> (&'static str, String) {
        let mut guard = self.proc.lock().unwrap();
        match guard.as_mut().map(|p| p.child.try_wait()) {
            Some(Ok(None)) => ("running", String::new()),
            Some(Ok(Some(s))) if s.success() => ("stopped", String::new()),
            Some(Ok(Some(s))) => ("error", format!("exited with {s}")),
            Some(Err(e)) => ("error", e.to_string()),
            None => match locate(app) {
                Ok(_) => ("stopped", String::new()),
                Err(e) => ("error", e),
            },
        }
    }

    /// Ends the sidecar and everything it started (shell commands too).
    pub fn kill(&self) {
        if let Some(mut p) = self.proc.lock().unwrap().take() {
            kill_tree(&mut p.child);
        }
        self.keys.lock().unwrap().clear();
    }
}

pub(crate) fn kill_tree(child: &mut Child) {
    #[cfg(windows)]
    {
        let _ = quiet_command("taskkill").args(["/PID", &child.id().to_string(), "/T", "/F"]).output();
    }
    #[cfg(unix)]
    let below = ask_to_end(child);
    let _ = child.kill();
    let _ = child.wait();
    #[cfg(unix)]
    if !below.is_empty() {
        let _ = quiet_command("kill").args(["-KILL", "--"]).args(below).output();
    }
}

/// Asks Node to end by itself, so it also stops what finished commands left in the background
/// (sidecar/main.ts). Returns what `kill` needs for the processes below it: commands run in
/// process groups of their own, which nothing ends when Node does.
#[cfg(unix)]
fn ask_to_end(child: &mut Child) -> Vec<String> {
    let table = quiet_command("ps").args(["-axo", "pid=,ppid=,pgid="]).output().map(|o| String::from_utf8_lossy(&o.stdout).into_owned()).unwrap_or_default();
    let below = kill_targets(&table, child.id());
    let _ = quiet_command("kill").args(["-TERM", &child.id().to_string()]).output();
    let end = Instant::now() + Duration::from_millis(1500);
    while matches!(child.try_wait(), Ok(None)) && Instant::now() < end {
        std::thread::sleep(Duration::from_millis(20));
    }
    below
}

/// Everything below `root` in a `ps` table of pid, parent and process group: "-<group>" for a
/// command's own group, the pid for a process in the group `root` shares with NovaCode.
#[cfg(unix)]
fn kill_targets(table: &str, root: u32) -> Vec<String> {
    let rows: Vec<Vec<u32>> = table.lines().map(|l| l.split_whitespace().filter_map(|n| n.parse().ok()).collect()).filter(|r: &Vec<u32>| r.len() == 3).collect();
    let Some(ours) = rows.iter().find(|r| r[0] == root).map(|r| r[2]) else { return Vec::new() };
    let mut below = vec![root];
    let mut out: Vec<String> = Vec::new();
    let mut next = 0;
    while let Some(&parent) = below.get(next) {
        next += 1;
        for r in rows.iter().filter(|r| r[1] == parent) {
            let (pid, group) = (r[0], r[2]);
            if below.contains(&pid) {
                continue;
            }
            below.push(pid);
            // "-1" would mean every process of the user.
            let target = if group == ours || group <= 1 { pid.to_string() } else { format!("-{group}") };
            if !out.contains(&target) {
                out.push(target);
            }
        }
    }
    out
}

#[tauri::command]
pub fn agent_attach(agent: State<'_, Agent>, channel: Channel<Value>) {
    *agent.channel.lock().unwrap() = Some(channel);
}

#[tauri::command]
pub async fn agent_send(app: AppHandle, cmd: Value) -> Result<(), String> {
    let app2 = app.clone();
    crate::util::blocking(move || app2.state::<Agent>().send(&app2, cmd)).await
}

#[tauri::command]
pub async fn secret_set(provider: String, key: String) -> Result<(), String> {
    crate::util::blocking(move || Keychain.set(&account(&provider)?, &key)).await
}

#[tauri::command]
pub async fn secret_delete(provider: String) -> Result<(), String> {
    crate::util::blocking(move || Keychain.delete(&account(&provider)?)).await
}

#[tauri::command]
pub async fn secret_has(provider: String) -> Result<bool, String> {
    crate::util::blocking(move || Ok(Keychain.get(&account(&provider)?)?.is_some())).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::secrets::MemoryStore;

    fn store() -> MemoryStore {
        let s = MemoryStore::default();
        s.set(&account("anthropic").unwrap(), "sk-ant-sentinel-0123456789").unwrap();
        s.set(&env_account("pg", "API_TOKEN").unwrap(), "tok-sentinel-987654321").unwrap();
        s
    }

    #[test]
    fn start_gets_the_key_from_the_store_not_the_ui() {
        let cmd = json!({"sid": "a", "c": "start", "provider": {"id": "anthropic", "kind": "anthropic", "key": "from-the-ui"}, "model": "claude-opus-5-5"});
        let (line, used) = prepare(cmd, &store()).unwrap();
        let v: Value = serde_json::from_str(&line).unwrap();
        assert_eq!(v["provider"]["key"], "sk-ant-sentinel-0123456789");
        assert_eq!(used, vec!["sk-ant-sentinel-0123456789".to_string()]);
        assert!(!line.contains("from-the-ui"));
    }

    #[test]
    fn other_commands_never_carry_a_key() {
        let cmd = json!({"sid": "a", "c": "send", "text": "hi", "provider": {"id": "anthropic", "kind": "anthropic", "key": "x"}});
        let (line, used) = prepare(cmd, &store()).unwrap();
        assert!(used.is_empty());
        assert!(!line.contains("\"key\""));
    }

    #[test]
    fn anthropic_without_a_key_is_refused() {
        let cmd = json!({"sid": "a", "c": "start", "provider": {"id": "anthropic", "kind": "anthropic"}});
        assert!(prepare(cmd, &MemoryStore::default()).unwrap_err().contains("No API key"));
        // Local providers need none.
        let cmd = json!({"sid": "a", "c": "start", "provider": {"id": "ollama", "kind": "ollama"}});
        let (line, used) = prepare(cmd, &MemoryStore::default()).unwrap();
        assert!(used.is_empty() && !line.contains("\"key\""));
    }

    #[test]
    fn environment_secrets_come_from_the_keychain() {
        let cmd = json!({"sid": "a", "c": "start", "provider": {"id": "ollama", "kind": "ollama"},
            "env": {"id": "pg", "secrets": ["API_TOKEN", "MISSING"], "secretValues": {"API_TOKEN": "from-the-ui"}}});
        let (line, used) = prepare(cmd, &store()).unwrap();
        let v: Value = serde_json::from_str(&line).unwrap();
        assert_eq!(v["env"]["secretValues"], json!({"API_TOKEN": "tok-sentinel-987654321"}));
        assert_eq!(used, vec!["tok-sentinel-987654321".to_string()]);
        assert!(!line.contains("from-the-ui"));
        // Only start carries values.
        let cmd = json!({"sid": "a", "c": "send", "env": {"id": "pg", "secrets": ["API_TOKEN"], "secretValues": {"X": "y"}}});
        let (line, used) = prepare(cmd, &store()).unwrap();
        assert!(used.is_empty() && !line.contains("secretValues"));
        // Names are checked.
        let bad = json!({"sid": "a", "c": "start", "env": {"id": "pg", "secrets": ["A-B"]}});
        assert!(prepare(bad, &store()).is_err());
    }

    #[test]
    fn mcp_secrets_come_from_the_keychain() {
        let st = MemoryStore::default();
        st.set(&env_account("mcp-echo", "ECHO_TOKEN").unwrap(), "mcp-sentinel-1234567").unwrap();
        st.set(&env_account("mcp-web", "X-Api-Key").unwrap(), "hdr-sentinel-7654321").unwrap();
        let cmd = json!({"sid": "a", "c": "start", "provider": {"id": "ollama", "kind": "ollama"},
            "mcp": [{"id": "echo", "secrets": ["ECHO_TOKEN"], "secretValues": {"ECHO_TOKEN": "from-the-ui"}}]});
        let (line, used) = prepare(cmd, &st).unwrap();
        let v: Value = serde_json::from_str(&line).unwrap();
        assert_eq!(v["mcp"][0]["secretValues"], json!({"ECHO_TOKEN": "mcp-sentinel-1234567"}));
        assert_eq!(used, vec!["mcp-sentinel-1234567".to_string()]);
        assert!(!line.contains("from-the-ui"));
        let probe = json!({"sid": "settings", "c": "mcp_probe", "id": "p1", "root": ".", "server": {"id": "web", "secrets": ["X-Api-Key"]}});
        let (line, _) = prepare(probe, &st).unwrap();
        assert!(line.contains("hdr-sentinel-7654321"));
        // Other commands never carry values.
        let send = json!({"sid": "a", "c": "send", "mcp": [{"id": "echo", "secrets": ["ECHO_TOKEN"], "secretValues": {"X": "y"}}]});
        let (line, used) = prepare(send, &st).unwrap();
        assert!(used.is_empty() && !line.contains("secretValues"));
    }

    #[test]
    fn every_sidecar_command_is_allowed() {
        // The names come from the protocol itself, so a new command cannot be forgotten here.
        let names: Vec<&str> = include_str!("../../sidecar/protocol.ts").split("{ c: \"").skip(1).filter_map(|s| s.split('"').next()).collect();
        assert!(names.len() >= 20, "{names:?}");
        for c in names {
            let cmd = json!({"sid": "a", "c": c, "provider": {"id": "ollama", "kind": "ollama"}});
            assert!(prepare(cmd, &store()).is_ok(), "{c}");
        }
    }

    #[test]
    fn bad_commands_are_refused() {
        assert!(prepare(json!({"c": "send"}), &store()).is_err());
        assert!(prepare(json!({"sid": "a", "c": "rm -rf"}), &store()).is_err());
        assert!(prepare(json!("text"), &store()).is_err());
    }

    #[test]
    fn output_is_scrubbed_of_keys() {
        let keys = vec!["sk-ant-sentinel-0123456789".to_string()];
        let line = r#"{"sid":"a","t":"error","message":"bad key sk-ant-sentinel-0123456789"}"#;
        let s = scrub(line, &keys);
        assert!(!s.contains("sentinel"));
        assert!(s.contains("[redacted]"));
    }

    #[test]
    fn a_secret_with_quotes_and_line_breaks_is_scrubbed_too() {
        let secret = "{\"private_key\":\"sentinel\\nkey\"}\nsecond line";
        let mut keys = Vec::new();
        remember(&mut keys, vec![secret.to_string(), "plain-sentinel".to_string()]);
        remember(&mut keys, vec![secret.to_string()]);
        assert_eq!(keys.len(), 3, "each form once");
        // The sidecar writes JSON, so the output holds the secret with its escapes.
        let line = json!({"sid": "a", "t": "step_end", "output": format!("SA={secret} plain-sentinel")}).to_string();
        let s = scrub(&line, &keys);
        assert!(!s.contains("sentinel") && !s.contains("second line"), "{s}");
        assert_eq!(serde_json::from_str::<Value>(&s).unwrap()["output"], "SA=[redacted] [redacted]");
    }

    /// A sidecar replaced or dropped takes its own children (shell commands) with it.
    #[test]
    fn a_dropped_sidecar_takes_its_children_along() {
        use std::io::Read;
        #[cfg(windows)]
        let (shell, args) = ("cmd", ["/C", "ping -n 100 127.0.0.1"]);
        // set -m gives the child a process group of its own, as the sidecar does with commands.
        #[cfg(unix)]
        let (shell, args) = ("bash", ["-c", "set -m; sleep 100 & echo; wait"]);
        let mut child = quiet_command(shell).args(args).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn().unwrap();
        let stdin = child.stdin.take().unwrap();
        let mut stdout = child.stdout.take().unwrap();
        // The first byte: the child is running.
        stdout.read_exact(&mut [0]).unwrap();
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let mut sink = Vec::new();
            let _ = stdout.read_to_end(&mut sink);
            let _ = tx.send(());
        });
        drop(Proc { child, stdin });
        // The pipe only closes once ping (or sleep), which inherited it, is gone too.
        assert!(rx.recv_timeout(std::time::Duration::from_secs(10)).is_ok(), "the sidecar's child kept running");
    }

    #[cfg(unix)]
    #[test]
    fn a_kill_reaches_every_group_below_the_sidecar_and_no_other() {
        // NovaCode 100, its sidecar 200, an MCP server 210 in the same group with a child, a
        // command 300 in its own group with two children, and programs that are not ours.
        let table = "  1 0 1\n100 1 100\n200 100 100\n210 200 100\n211 210 100\n300 200 300\n301 300 300\n302 301 302\n400 1 400\n401 100 401\nnoise\n";
        assert_eq!(kill_targets(table, 200), ["210", "-300", "211", "-302"]);
        assert!(kill_targets(table, 999).is_empty());
        assert_eq!(kill_targets("5 1 5\n6 5 1\n", 5), ["6"], "group 1 is never killed as a group");
    }

    #[test]
    fn env_drops_credentials() {
        let vars = vec![
            ("PATH".to_string(), "/bin".to_string()),
            ("Path".to_string(), "C:\\bin".to_string()),
            ("ANTHROPIC_API_KEY".to_string(), "x".to_string()),
            ("OPENAI_API_KEY".to_string(), "x".to_string()),
            ("CLAUDE_CODE_OAUTH_TOKEN".to_string(), "x".to_string()),
            ("GITHUB_TOKEN".to_string(), "x".to_string()),
            ("CARGO_HOME".to_string(), "c".to_string()),
        ];
        let kept: Vec<String> = sidecar_env(vars.into_iter()).into_iter().map(|(k, _)| k).collect();
        assert_eq!(kept, vec!["PATH", "Path", "CARGO_HOME"]);
    }
}
