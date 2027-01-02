//! Small helpers shared by the workspace modules: path rules at the IPC
//! boundary and child processes that never flash a console window.

use std::path::{Component, Path, PathBuf};
use std::process::Command;

/// Paths cross the IPC boundary as forward-slash paths relative to the
/// project root ("src/main.rs"), on every OS. The root itself is "".
pub fn to_rel(root: &Path, abs: &Path) -> Option<String> {
    let rel = abs.strip_prefix(root).ok()?;
    let mut out = String::new();
    for c in rel.components() {
        if let Component::Normal(s) = c {
            if !out.is_empty() {
                out.push('/');
            }
            out.push_str(&s.to_string_lossy());
        }
    }
    Some(out)
}

/// Resolves a relative IPC path under `root`. Absolute paths and `..` are
/// refused, so the UI can never reach outside the open project.
pub fn resolve(root: &Path, rel: &str) -> Result<PathBuf, String> {
    let rel = rel.replace('\\', "/");
    let mut out = root.to_path_buf();
    for part in rel.split('/') {
        match part {
            "" | "." => {}
            ".." => return Err(format!("path leaves the project: {rel}")),
            p => {
                if Path::new(p).is_absolute() || p.contains(':') {
                    return Err(format!("not a project path: {rel}"));
                }
                out.push(p);
            }
        }
    }
    Ok(out)
}

/// A command that does not open a console window on Windows (the app is a GUI
/// process, so every child would otherwise flash one).
pub fn quiet_command(program: impl AsRef<std::ffi::OsStr>) -> Command {
    #[allow(unused_mut)]
    let mut c = Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        c.creation_flags(CREATE_NO_WINDOW);
    }
    c
}

/// A path as git reads it: without the `\\?\` that Windows puts before a resolved one.
pub fn plain_path(p: std::path::PathBuf) -> std::path::PathBuf {
    let s = p.to_string_lossy();
    match (s.strip_prefix(r"\\?\UNC\"), s.strip_prefix(r"\\?\")) {
        (Some(share), _) => format!(r"\\{share}").into(),
        (_, Some(rest)) => rest.into(),
        _ => p,
    }
}

/// A command line the user typed, run by cmd on Windows and by sh elsewhere.
pub fn shell_command(line: &str) -> Command {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let mut c = quiet_command("cmd");
        // cmd reads its command line as given: the quotes in it must not be escaped.
        c.raw_arg(format!("/d /s /c \"{line}\""));
        c
    }
    #[cfg(not(windows))]
    {
        let mut c = quiet_command("sh");
        c.args(["-c", line]);
        c
    }
}

/// `git` in `dir`. `--no-optional-locks` keeps background status calls from
/// rewriting the index, which would wake the file watcher and loop.
pub fn git(dir: &Path) -> Command {
    let mut c = quiet_command("git");
    c.arg("--no-optional-locks").arg("-c").arg("core.quotepath=off").arg("-c").arg("core.longpaths=true").current_dir(dir);
    c
}

/// Runs a command and returns stdout, or stderr as the error.
pub fn run(mut c: Command) -> Result<Vec<u8>, String> {
    let out = c.output().map_err(|e| format!("could not run git: {e}"))?;
    if out.status.success() {
        Ok(out.stdout)
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
    }
}

/// Text without terminal escape sequences (colors, cursor moves, titles), for panels that show plain text.
pub fn strip_ansi(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut it = s.chars().peekable();
    while let Some(c) = it.next() {
        if c != '\u{1b}' {
            out.push(c);
            continue;
        }
        match it.next() {
            // CSI: parameters, then one final byte in @..~.
            Some('[') => {
                for d in it.by_ref() {
                    if ('@'..='~').contains(&d) {
                        break;
                    }
                }
            }
            // OSC: ends with BEL or ESC \.
            Some(']') => {
                while let Some(d) = it.next() {
                    if d == '\u{7}' {
                        break;
                    }
                    if d == '\u{1b}' {
                        it.next_if_eq(&'\\');
                        break;
                    }
                }
            }
            _ => {}
        }
    }
    out
}

/// Runs a blocking closure off the async runtime's worker threads.
pub async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn paths_for_git_have_no_windows_prefix() {
        for (from, to) in [(r"\\?\C:\a b", r"C:\a b"), (r"\\?\UNC\nas\x", r"\\nas\x"), ("/home/a", "/home/a")] {
            assert_eq!(plain_path(from.into()), std::path::PathBuf::from(to));
        }
    }

    #[test]
    fn strips_terminal_escapes() {
        assert_eq!(strip_ansi("\u{1b}[32m  ➜\u{1b}[39m  Local:   http://localhost:\u{1b}[1m5173\u{1b}[22m/"), "  ➜  Local:   http://localhost:5173/");
        assert_eq!(strip_ansi("\u{1b}]0;title\u{7}ok \u{1b}]8;;x\u{1b}\\link"), "ok link");
        assert_eq!(strip_ansi("\u{1b}[1m\u{1b}[30m\u{1b}[46m RUN \u{1b}[49m"), " RUN ");
        assert_eq!(strip_ansi("plain [1m text"), "plain [1m text");
    }

    #[test]
    fn rel_paths_use_forward_slashes() {
        let root = Path::new("/tmp/proj");
        assert_eq!(to_rel(root, &root.join("src").join("main.rs")).unwrap(), "src/main.rs");
        assert_eq!(to_rel(root, root).unwrap(), "");
        assert!(to_rel(root, Path::new("/elsewhere")).is_none());
    }

    #[test]
    fn resolve_refuses_escapes() {
        let root = Path::new("/tmp/proj");
        assert_eq!(resolve(root, "src/main.rs").unwrap(), root.join("src").join("main.rs"));
        assert_eq!(resolve(root, "src\\lib.rs").unwrap(), root.join("src").join("lib.rs"));
        assert_eq!(resolve(root, "").unwrap(), root.to_path_buf());
        assert!(resolve(root, "../etc/passwd").is_err());
        assert!(resolve(root, "src/../../x").is_err());
        assert!(resolve(root, "C:/Windows").is_err());
    }
}
