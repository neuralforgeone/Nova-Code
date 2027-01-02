//! Opening a file named in the chat: show it in the file manager, or open it in
//! a text editor. Nothing here runs the file itself: a path the agent wrote can
//! point at a program, and a click must never start it.

use std::path::PathBuf;
use std::process::Command;

/// A path on another computer: Windows signs in there as soon as the path is touched, so a link
/// an agent wrote must not lead there. WSL's shares are on this computer.
fn elsewhere(path: &str) -> bool {
    let p = path.replace('/', "\\").to_ascii_lowercase();
    // `\\?\C:\a` is C:\a.
    let p = p.strip_prefix(r"\\?\").filter(|r| r.as_bytes().get(1) == Some(&b':')).unwrap_or(&p);
    p.starts_with(r"\\") && !p.starts_with(r"\\wsl$\") && !p.starts_with(r"\\wsl.localhost\")
}

/// Is `path` inside `root`, by its text alone?
fn within(path: &str, root: &str) -> bool {
    let norm = |s: &str| format!("{}\\", s.replace('/', "\\").trim_end_matches('\\').to_lowercase());
    !path.split(['/', '\\']).any(|part| part == "..") && norm(path).starts_with(&norm(root))
}

/// An existing absolute path in this OS's own form, or why it cannot be used.
/// `root`: the open project, which may lie on a network share.
pub(crate) fn checked(path: &str, root: Option<&str>) -> Result<PathBuf, String> {
    let s = path.trim();
    // A quote or a line break is never part of a real path, and would break the
    // command line explorer.exe parses by itself.
    if s.is_empty() || s.contains(['"', '\n', '\r', '\0']) {
        return Err("not a valid path".into());
    }
    if cfg!(windows) && elsewhere(s) && !root.is_some_and(|r| within(s, r)) {
        return Err("on another computer".into());
    }
    let s = if cfg!(windows) { s.replace('/', "\\") } else { s.to_string() };
    // `~` is the shell's word for the home folder; no program resolves it for us.
    let (tilde, home) = if cfg!(windows) { ("~\\", "USERPROFILE") } else { ("~/", "HOME") };
    let p = match (s.strip_prefix(tilde), std::env::var_os(home)) {
        (Some(rest), Some(home)) => PathBuf::from(home).join(rest),
        _ => PathBuf::from(&s),
    };
    if !p.is_absolute() {
        return Err("not an absolute path".into());
    }
    if !p.exists() {
        return Err(format!("{} does not exist", p.display()));
    }
    Ok(p)
}

/// Shows a file selected in its folder (a folder opens as itself).
#[tauri::command]
pub async fn path_reveal(path: String, root: Option<String>) -> Result<(), String> {
    crate::util::blocking(move || reveal(&path, root.as_deref())).await
}

fn reveal(path: &str, root: Option<&str>) -> Result<(), String> {
    let p = checked(path, root)?;
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let mut c = Command::new("explorer");
        // explorer.exe reads `/select,"path"` itself; the standard quoting would break it.
        if p.is_dir() {
            c.arg(&p);
        } else {
            c.raw_arg(format!("/select,\"{}\"", p.display()));
        }
        c.spawn().map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "macos")]
    Command::new("open").arg("-R").arg(&p).spawn().map_err(|e| e.to_string())?;
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let dir = if p.is_dir() { p.clone() } else { p.parent().map(|d| d.to_path_buf()).unwrap_or(p.clone()) };
        Command::new("xdg-open").arg(dir).spawn().map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Opens a file or folder in VS Code, or a file in the system's plain text editor.
#[tauri::command]
pub async fn path_open_in(path: String, app: String, root: Option<String>) -> Result<(), String> {
    crate::util::blocking(move || open_in(&path, &app, root.as_deref())).await
}

fn open_in(path: &str, app: &str, root: Option<&str>) -> Result<(), String> {
    let p = checked(path, root)?;
    match app {
        "vscode" => {
            let code = vscode().ok_or("VS Code was not found on this computer")?;
            Command::new(code).arg(&p).spawn().map_err(|e| e.to_string())?;
        }
        "notepad" => {
            if p.is_dir() {
                return Err("that is a folder, not a file".into());
            }
            #[cfg(windows)]
            Command::new("notepad.exe").arg(&p).spawn().map_err(|e| e.to_string())?;
            #[cfg(target_os = "macos")]
            Command::new("open").arg("-t").arg(&p).spawn().map_err(|e| e.to_string())?;
            #[cfg(all(unix, not(target_os = "macos")))]
            return Err("no plain text editor is set up for this".into());
        }
        _ => return Err(format!("unknown app: {app}")),
    }
    Ok(())
}

/// VS Code's own program. On Windows that is Code.exe, never the `code.cmd`
/// script (a .cmd goes through cmd.exe, which would read the path as a command).
fn vscode() -> Option<PathBuf> {
    #[cfg(windows)]
    {
        let mut tries: Vec<PathBuf> = Vec::new();
        for (var, rel) in [("LOCALAPPDATA", r"Programs\Microsoft VS Code\Code.exe"), ("ProgramFiles", r"Microsoft VS Code\Code.exe"), ("ProgramFiles(x86)", r"Microsoft VS Code\Code.exe")] {
            if let Some(base) = std::env::var_os(var) {
                tries.push(PathBuf::from(base).join(rel));
            }
        }
        // Installed elsewhere: `bin\code.cmd` on PATH sits one folder below Code.exe.
        if let Some(paths) = std::env::var_os("PATH") {
            for dir in std::env::split_paths(&paths) {
                if dir.join("code.cmd").is_file() {
                    if let Some(root) = dir.parent() {
                        tries.push(root.join("Code.exe"));
                    }
                }
            }
        }
        tries.into_iter().find(|p| p.is_file())
    }
    #[cfg(target_os = "macos")]
    {
        let app = PathBuf::from("/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code");
        Some(if app.is_file() { app } else { PathBuf::from("code") })
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        Some(PathBuf::from("code"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn refuses_relative_missing_and_odd_paths() {
        assert!(checked("src/main.rs", None).is_err());
        assert!(checked("", None).is_err());
        assert!(checked("C:\\a\"b", None).is_err());
        assert!(checked("/no/such/file/anywhere.txt", None).is_err());
        let here = std::env::current_dir().unwrap();
        assert!(checked(&here.display().to_string(), None).is_ok());
    }

    #[cfg(windows)]
    #[test]
    fn a_link_to_another_computer_is_refused() {
        let no = |p: &str, root| checked(p, root).unwrap_err() == "on another computer";
        for p in [r"\\server\share\a.txt", "//server/share/a.txt", r"\\?\UNC\server\share\a.txt", "  //server/a.txt", r"\/server/share/a.txt", r"\\.\pipe\x"] {
            assert!(no(p, None) && no(p, Some(r"C:\proj")) && no(p, Some(r"\\server\sha")), "{p}");
        }
        // A project that lies on a share is the user's own choice. So is WSL, which is this computer.
        assert!(!no(r"\\127.0.0.1\none\proj\src\a.txt", Some(r"\\127.0.0.1\none\proj\")));
        assert!(no(r"\\127.0.0.1\none\proj2\a.txt", Some(r"\\127.0.0.1\none\proj")));
        assert!(no(r"\\127.0.0.1\none\proj\..\..\x", Some(r"\\127.0.0.1\none\proj")));
        assert!(!no(r"\\wsl.localhost\No-Such-Distro\home", None));
        let here = std::env::current_dir().unwrap();
        assert!(checked(&format!(r"\\?\{}", here.display()), None).is_ok());
    }

    #[test]
    fn takes_spaces_and_the_home_folder() {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join("Application Support").join("İğne ş.png");
        std::fs::create_dir_all(f.parent().unwrap()).unwrap();
        std::fs::write(&f, b"x").unwrap();
        assert_eq!(checked(&f.display().to_string(), None).unwrap(), f);
        assert!(checked("~/", None).unwrap().is_absolute());
        assert!(checked("~/no/such/file/anywhere.txt", None).unwrap_err().ends_with("does not exist"));
    }

    #[test]
    fn unknown_app_is_refused() {
        let here = std::env::current_dir().unwrap().display().to_string();
        assert!(open_in(&here, "calc", None).is_err());
    }
}
