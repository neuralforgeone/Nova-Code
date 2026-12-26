//! macOS starts an app from Finder or the Dock with a bare PATH (/usr/bin:/bin:…), so
//! Homebrew, Cargo or Node would be missing for the agent, dev servers and test runs.
//! The login shell knows the real one.

use std::io::Read;
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::time::Duration;

const MARK: &str = "__NOVA_PATH__";
/// A slow shell profile must not hold up the start for longer than this.
const WAIT: Duration = Duration::from_secs(3);

/// Puts the login shell's PATH in front of ours. Call before any thread starts.
pub fn adopt() {
    // Started from a terminal: the PATH is already the user's.
    if std::env::var_os("TERM").is_some() {
        return;
    }
    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".into());
    if let Some(login) = ask(&shell, WAIT) {
        std::env::set_var("PATH", merge(&login, &std::env::var("PATH").unwrap_or_default()));
    }
}

fn ask(shell: &str, wait: Duration) -> Option<String> {
    // Interactive too: many installers add their folder in .zshrc only.
    let mut child = Command::new(shell)
        .args(["-ilc", &format!("printf '{MARK}%s{MARK}' \"$PATH\"")])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let mut out = child.stdout.take()?;
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = out.read_to_end(&mut buf);
        let _ = tx.send(buf);
    });
    let got = rx.recv_timeout(wait).ok();
    if got.is_none() {
        let _ = child.kill();
    }
    let _ = child.wait();
    between_marks(&String::from_utf8_lossy(&got?))
}

/// The value between the marks; a profile may print text around it.
fn between_marks(out: &str) -> Option<String> {
    let path = out.split(MARK).nth(1)?.trim();
    (!path.is_empty()).then(|| path.to_string())
}

fn merge(login: &str, ours: &str) -> String {
    let mut dirs: Vec<&str> = Vec::new();
    for d in login.split(':').chain(ours.split(':')) {
        if !d.is_empty() && !dirs.contains(&d) {
            dirs.push(d);
        }
    }
    dirs.join(":")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn login_folders_come_first_and_once() {
        assert_eq!(merge("/opt/homebrew/bin:/usr/bin", "/usr/bin:/bin"), "/opt/homebrew/bin:/usr/bin:/bin");
        assert_eq!(merge("", "/usr/bin::/bin"), "/usr/bin:/bin");
    }

    #[test]
    fn profile_output_is_skipped() {
        assert_eq!(between_marks(&format!("welcome\n{MARK}/a:/b{MARK}bye")).as_deref(), Some("/a:/b"));
        assert_eq!(between_marks("welcome"), None);
        assert_eq!(between_marks(&format!("{MARK}{MARK}")), None);
    }

    #[test]
    fn asks_a_real_shell_and_gives_up_on_a_stuck_one() {
        assert!(ask("/bin/zsh", Duration::from_secs(20)).unwrap().contains("/usr/bin"));
        assert_eq!(ask("/no/such/shell", WAIT), None);
        let dir = tempfile::tempdir().unwrap();
        let slow = dir.path().join("slow");
        std::fs::write(&slow, "#!/bin/sh\nexec sleep 30\n").unwrap();
        std::fs::set_permissions(&slow, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
        let t = std::time::Instant::now();
        assert_eq!(ask(slow.to_str().unwrap(), Duration::from_millis(300)), None);
        assert!(t.elapsed() < Duration::from_secs(10));
    }
}
