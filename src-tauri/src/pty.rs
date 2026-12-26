//! Terminals: real PTYs through `portable-pty` (ConPTY on Windows), raw bytes to the UI
//! over a Tauri channel. Each session has a reader thread (blocks on the PTY, no polling)
//! and a waiter thread that reports the exit code and frees the session.

use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use serde::Serialize;
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct Shell {
    /// Stable id for settings: "pwsh", "powershell", "cmd", "gitbash", "zsh", "bash", ...
    pub id: String,
    pub name: String,
    pub path: String,
    pub args: Vec<String>,
}

fn exists(p: &Path) -> bool {
    // symlink_metadata also sees Windows app execution aliases (WindowsApps\pwsh.exe).
    std::fs::symlink_metadata(p).is_ok()
}

#[cfg(windows)]
fn on_path(exe: &str) -> Option<PathBuf> {
    let path = std::env::var_os("PATH")?;
    std::env::split_paths(&path).map(|d| d.join(exe)).find(|p| exists(p))
}

fn shell(id: &str, name: &str, path: PathBuf, args: &[&str]) -> Shell {
    Shell { id: id.into(), name: name.into(), path: path.to_string_lossy().into_owned(), args: args.iter().map(|s| s.to_string()).collect() }
}

/// Shells found on this machine, best first. The first one is the default.
#[cfg(windows)]
pub fn detect_shells() -> Vec<Shell> {
    let mut v = Vec::new();
    let pf = std::env::var_os("ProgramFiles").map(PathBuf::from).unwrap_or_else(|| PathBuf::from(r"C:\Program Files"));
    let pwsh = [pf.join(r"PowerShell\7\pwsh.exe"), pf.join(r"PowerShell\7-preview\pwsh.exe")]
        .into_iter()
        .find(|p| exists(p))
        .or_else(|| on_path("pwsh.exe"));
    if let Some(p) = pwsh {
        v.push(shell("pwsh", "PowerShell 7", p, &["-NoLogo"]));
    }
    let root = std::env::var_os("SystemRoot").map(PathBuf::from).unwrap_or_else(|| PathBuf::from(r"C:\Windows"));
    let ps = root.join(r"System32\WindowsPowerShell\v1.0\powershell.exe");
    if exists(&ps) {
        v.push(shell("powershell", "Windows PowerShell", ps, &["-NoLogo"]));
    }
    let cmd = std::env::var_os("ComSpec").map(PathBuf::from).unwrap_or_else(|| root.join(r"System32\cmd.exe"));
    if exists(&cmd) {
        v.push(shell("cmd", "Command Prompt", cmd, &[]));
    }
    let bash = [pf.join(r"Git\bin\bash.exe")].into_iter().find(|p| exists(p));
    if let Some(p) = bash {
        v.push(shell("gitbash", "Git Bash", p, &["--login", "-i"]));
    }
    v
}

#[cfg(not(windows))]
pub fn detect_shells() -> Vec<Shell> {
    let login: &[&str] = if cfg!(target_os = "macos") { &["-l"] } else { &[] };
    let mut v: Vec<Shell> = Vec::new();
    let mut add = |p: PathBuf| {
        let Some(id) = p.file_name().map(|n| n.to_string_lossy().into_owned()) else { return };
        if exists(&p) && !v.iter().any(|s| s.id == id) {
            let name = id.clone();
            v.push(shell(&id, &name, p, login));
        }
    };
    if let Some(s) = std::env::var_os("SHELL") {
        add(PathBuf::from(s));
    }
    for p in ["/bin/zsh", "/usr/bin/zsh", "/bin/bash", "/usr/bin/bash", "/usr/bin/fish", "/bin/sh"] {
        add(PathBuf::from(p));
    }
    v
}

pub fn pick_shell(shells: &[Shell], id: Option<&str>) -> Option<Shell> {
    id.and_then(|id| shells.iter().find(|s| s.id == id)).or(shells.first()).cloned()
}

struct Session {
    master: Box<dyn MasterPty + Send>,
    writer: Arc<Mutex<Box<dyn Write + Send>>>,
    killer: Box<dyn ChildKiller + Send + Sync>,
    live: Arc<Mutex<Live>>,
}

/// The shell's pid until the waiter reaps it. After that the OS may give the pid to another process.
struct Live {
    pid: Option<u32>,
    reaped: bool,
}

fn reaped(live: &Mutex<Live>) {
    *live.lock().unwrap() = Live { pid: None, reaped: true };
}

/// Ends the shell's tree and the shell itself, unless the waiter has already reaped it.
fn end_live(live: &Mutex<Live>, kill_tree_of: impl FnOnce(u32), kill_child: impl FnOnce()) {
    let l = live.lock().unwrap();
    if l.reaped {
        return;
    }
    if let Some(pid) = l.pid {
        kill_tree_of(pid);
    }
    kill_child();
}

/// Ends a process and everything it started. Windows programs that open their
/// own console are not stopped with the terminal, so the tree is killed by pid.
pub fn kill_tree(pid: u32) {
    #[cfg(windows)]
    {
        let _ = crate::util::quiet_command("taskkill").args(["/T", "/F", "/PID", &pid.to_string()]).output();
    }
    #[cfg(unix)]
    {
        let _ = std::process::Command::new("kill").args(["-KILL", "--", &format!("-{pid}")]).output();
    }
}

fn end(mut s: Session) {
    end_live(&s.live, kill_tree, || {
        let _ = s.killer.kill();
    });
}

#[derive(Default, Clone)]
pub struct Ptys {
    sessions: Arc<Mutex<HashMap<u32, Session>>>,
    next: Arc<AtomicU32>,
}

pub struct SpawnOpts<'a> {
    pub shell: &'a Shell,
    pub cwd: &'a Path,
    pub cols: u16,
    pub rows: u16,
    /// Extra environment: the session environment's variables and secrets.
    pub env: Vec<(String, String)>,
}

impl Ptys {
    /// Spawns a shell. `on_data` gets output bytes; `on_exit` the exit code
    /// once the shell ends (after its last output).
    pub fn spawn(
        &self,
        o: SpawnOpts,
        on_data: impl Fn(Vec<u8>) + Send + 'static,
        on_exit: impl FnOnce(u32, i64) + Send + 'static,
    ) -> Result<u32, String> {
        let pair = native_pty_system()
            .openpty(PtySize { rows: o.rows.max(2), cols: o.cols.max(10), pixel_width: 0, pixel_height: 0 })
            .map_err(|e| format!("could not open a terminal: {e}"))?;
        let mut cmd = CommandBuilder::new(&o.shell.path);
        cmd.args(&o.shell.args);
        cmd.cwd(o.cwd);
        cmd.env("TERM", "xterm-256color");
        cmd.env("COLORTERM", "truecolor");
        cmd.env("TERM_PROGRAM", "NovaCode");
        for (k, v) in &o.env {
            cmd.env(k, v);
        }
        let mut child = pair.slave.spawn_command(cmd).map_err(|e| format!("could not start {}: {e}", o.shell.name))?;
        drop(pair.slave);
        let killer = child.clone_killer();
        let live = Arc::new(Mutex::new(Live { pid: child.process_id(), reaped: false }));
        let mut reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
        let writer = pair.master.take_writer().map_err(|e| e.to_string())?;
        let id = self.next.fetch_add(1, Ordering::SeqCst) + 1;
        self.sessions.lock().unwrap().insert(id, Session { master: pair.master, writer: Arc::new(Mutex::new(writer)), killer, live: live.clone() });

        let reader_done = Arc::new((Mutex::new(false), std::sync::Condvar::new()));
        let rd = reader_done.clone();
        std::thread::Builder::new()
            .name(format!("pty-{id}-read"))
            .spawn(move || {
                let mut buf = vec![0u8; 32 * 1024];
                loop {
                    match reader.read(&mut buf) {
                        Ok(0) | Err(_) => break,
                        Ok(n) => on_data(buf[..n].to_vec()),
                    }
                }
                *rd.0.lock().unwrap() = true;
                rd.1.notify_all();
            })
            .map_err(|e| e.to_string())?;

        let sessions = self.sessions.clone();
        std::thread::Builder::new()
            .name(format!("pty-{id}-wait"))
            .spawn(move || {
                let code = match child.wait() {
                    Ok(s) => {
                        reaped(&live);
                        s.exit_code() as i64
                    }
                    Err(_) => -1,
                };
                // Let the reader drain what the shell printed last. On Windows
                // the read only ends once the master is dropped, so wait briefly.
                let (lock, cv) = &*reader_done;
                let g = lock.lock().unwrap();
                let _ = cv.wait_timeout_while(g, std::time::Duration::from_millis(300), |done| !*done);
                sessions.lock().unwrap().remove(&id);
                on_exit(id, code);
            })
            .map_err(|e| e.to_string())?;
        Ok(id)
    }

    pub fn write(&self, id: u32, data: &[u8]) -> Result<(), String> {
        // The session map is not held while writing: a paste into a busy shell can wait a long time.
        let writer = self.sessions.lock().unwrap().get(&id).map(|s| s.writer.clone()).ok_or("terminal has exited")?;
        let mut w = writer.lock().unwrap();
        w.write_all(data).and_then(|_| w.flush()).map_err(|e| e.to_string())
    }

    pub fn resize(&self, id: u32, cols: u16, rows: u16) -> Result<(), String> {
        let m = self.sessions.lock().unwrap();
        let s = m.get(&id).ok_or("terminal has exited")?;
        s.master
            .resize(PtySize { rows: rows.max(2), cols: cols.max(10), pixel_width: 0, pixel_height: 0 })
            .map_err(|e| e.to_string())
    }

    pub fn kill(&self, id: u32) {
        let s = self.sessions.lock().unwrap().remove(&id);
        if let Some(s) = s {
            end(s);
        }
    }

    pub fn kill_all(&self) {
        let all: Vec<Session> = self.sessions.lock().unwrap().drain().map(|(_, s)| s).collect();
        for s in all {
            end(s);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;
    use std::time::{Duration, Instant};

    /// The tests that count `ping` processes must not run at the same time.
    #[cfg(windows)]
    static PING_TESTS: Mutex<()> = Mutex::new(());

    #[cfg(windows)]
    fn ping_pids() -> Vec<u32> {
        let out = crate::util::quiet_command("tasklist").args(["/FI", "IMAGENAME eq PING.EXE", "/FO", "CSV", "/NH"]).output().unwrap();
        String::from_utf8_lossy(&out.stdout).lines().filter_map(|l| l.split(',').nth(1)?.trim_matches('"').parse().ok()).collect()
    }

    /// Closing a terminal must end the processes it started, not just the shell.
    #[cfg(windows)]
    #[test]
    fn kill_ends_the_shells_children() {
        let _serial = PING_TESTS.lock().unwrap_or_else(|e| e.into_inner());
        let sh = shell("cmd", "cmd", PathBuf::from(std::env::var("ComSpec").unwrap_or_else(|_| r"C:\Windows\System32\cmd.exe".into())), &["/Q"]);
        let ptys = Ptys::default();
        let dir = tempfile::tempdir().unwrap();
        let (tx, rx) = mpsc::channel::<Vec<u8>>();
        let before = ping_pids();
        let id = ptys
            .spawn(
                SpawnOpts { shell: &sh, cwd: dir.path(), cols: 80, rows: 24, env: vec![] },
                move |b| {
                    let _ = tx.send(b);
                },
                |_, _| {},
            )
            .unwrap();
        ptys.write(id, b"start \"\" /MIN ping -n 100 127.0.0.1 > nul\r").unwrap();
        let deadline = Instant::now() + Duration::from_secs(20);
        let mine = |now: Vec<u32>| now.into_iter().filter(|p| !before.contains(p)).collect::<Vec<u32>>();
        while mine(ping_pids()).is_empty() {
            assert!(Instant::now() < deadline, "ping never started");
            if let Ok(b) = rx.recv_timeout(Duration::from_millis(200)) {
                // ConPTY waits for the cursor position answer before it runs input.
                if String::from_utf8_lossy(&b).contains("\x1b[6n") {
                    ptys.write(id, b"\x1b[1;1R").unwrap();
                }
            }
        }
        ptys.kill(id);
        std::thread::sleep(Duration::from_millis(1500));
        let left = mine(ping_pids());
        for p in &left {
            let _ = crate::util::quiet_command("taskkill").args(["/PID", &p.to_string(), "/F"]).output();
        }
        assert!(left.is_empty(), "ping outlived its terminal: {left:?}");
    }

    /// A paste into a busy shell waits for the shell to read it. That wait must not
    /// hold up other calls on the same terminal (resize, kill).
    #[cfg(windows)]
    #[test]
    fn blocked_write_does_not_hold_up_the_terminal() {
        let _serial = PING_TESTS.lock().unwrap_or_else(|e| e.into_inner());
        let sh = shell("cmd", "cmd", PathBuf::from(std::env::var("ComSpec").unwrap_or_else(|_| r"C:\Windows\System32\cmd.exe".into())), &["/Q"]);
        let ptys = Ptys::default();
        let dir = tempfile::tempdir().unwrap();
        let (tx, rx) = mpsc::channel::<Vec<u8>>();
        let before = ping_pids();
        let id = ptys
            .spawn(
                SpawnOpts { shell: &sh, cwd: dir.path(), cols: 80, rows: 24, env: vec![] },
                move |b| {
                    let _ = tx.send(b);
                },
                |_, _| {},
            )
            .unwrap();
        ptys.write(id, b"ping -n 100 127.0.0.1 > nul\r").unwrap();
        let deadline = Instant::now() + Duration::from_secs(20);
        while ping_pids().iter().all(|p| before.contains(p)) {
            assert!(Instant::now() < deadline, "ping never started");
            if let Ok(b) = rx.recv_timeout(Duration::from_millis(200)) {
                if String::from_utf8_lossy(&b).contains("\x1b[6n") {
                    ptys.write(id, b"\x1b[1;1R").unwrap();
                }
            }
        }
        // The busy shell does not read its input, so this write fills the pipe and waits.
        let paste = ptys.clone();
        std::thread::spawn(move || {
            let _ = paste.write(id, &vec![b'x'; 64 << 20]);
        });
        std::thread::sleep(Duration::from_millis(500));
        let (rtx, rrx) = mpsc::channel();
        let resize = ptys.clone();
        std::thread::spawn(move || {
            let _ = rtx.send(resize.resize(id, 100, 30));
        });
        let answered = rrx.recv_timeout(Duration::from_secs(3));
        // Off this thread: a stuck write may hold the lock that kill needs.
        let k = ptys.clone();
        std::thread::spawn(move || k.kill(id));
        for p in ping_pids().into_iter().filter(|p| !before.contains(p)) {
            let _ = crate::util::quiet_command("taskkill").args(["/PID", &p.to_string(), "/F"]).output();
        }
        assert!(answered.is_ok(), "resize waited behind a blocked write");
    }

    #[test]
    fn end_signals_only_a_shell_the_waiter_has_not_reaped() {
        let live = Mutex::new(Live { pid: Some(42), reaped: false });
        let log = std::cell::RefCell::new(Vec::new());
        end_live(&live, |p| log.borrow_mut().push(p), || log.borrow_mut().push(0));
        assert_eq!(*log.borrow(), vec![42, 0]);
        reaped(&live);
        log.borrow_mut().clear();
        end_live(&live, |p| log.borrow_mut().push(p), || log.borrow_mut().push(0));
        assert!(log.borrow().is_empty(), "a reaped shell was signalled");
    }

    #[test]
    fn detects_at_least_one_shell() {
        let shells = detect_shells();
        assert!(!shells.is_empty());
        assert_eq!(pick_shell(&shells, Some("no-such-shell")).unwrap(), shells[0]);
    }

    /// Spawns a real shell, types a command and waits for its output.
    #[test]
    fn pty_spawn_smoke() {
        #[cfg(windows)]
        let sh = {
            let cmd = std::env::var("ComSpec").unwrap_or_else(|_| r"C:\Windows\System32\cmd.exe".into());
            shell("cmd", "cmd", PathBuf::from(cmd), &["/Q"])
        };
        #[cfg(not(windows))]
        let sh = shell("sh", "sh", PathBuf::from("/bin/sh"), &[]);

        let ptys = Ptys::default();
        let (tx, rx) = mpsc::channel::<Vec<u8>>();
        let (etx, erx) = mpsc::channel::<i64>();
        let dir = tempfile::tempdir().unwrap();
        let id = ptys
            .spawn(
                SpawnOpts { shell: &sh, cwd: dir.path(), cols: 80, rows: 24, env: vec![] },
                move |b| {
                    let _ = tx.send(b);
                },
                move |_, code| {
                    let _ = etx.send(code);
                },
            )
            .unwrap();
        ptys.resize(id, 100, 30).unwrap();
        // The expected text only appears once the shell has run the command;
        // the echo of the typed line itself does not contain it.
        #[cfg(windows)]
        let (cmd, want) = (&b"echo nova-marker-%OS%\r"[..], "nova-marker-Windows_NT");
        #[cfg(not(windows))]
        let (cmd, want) = (&b"echo nova-marker-$((6*7))\r"[..], "nova-marker-42");
        ptys.write(id, cmd).unwrap();

        let mut seen = String::new();
        let deadline = Instant::now() + Duration::from_secs(15);
        while !seen.contains(want) {
            let left = deadline.saturating_duration_since(Instant::now());
            assert!(!left.is_zero(), "no marker in terminal output: {seen:?}");
            if let Ok(b) = rx.recv_timeout(left) {
                let s = String::from_utf8_lossy(&b);
                // ConPTY asks for the cursor position and waits for the answer
                // (xterm.js answers in the app); answer it like a terminal would.
                if s.contains("\x1b[6n") {
                    ptys.write(id, b"\x1b[1;1R").unwrap();
                }
                seen.push_str(&s);
            }
        }
        ptys.write(id, b"exit\r").unwrap();
        let code = erx.recv_timeout(Duration::from_secs(10));
        assert!(code.is_ok(), "shell did not exit");
        assert!(ptys.write(id, b"x").is_err());
    }
}
