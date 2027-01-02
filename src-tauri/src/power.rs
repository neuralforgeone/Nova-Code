//! Skills (global in app data or per project in `.nova/skills`), repo config files read so
//! the UI can ask for trust before anything in them runs, and multi-run branch cleanup.
//! Never a `.claude` path: NovaCode reads only its own folders.

use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

#[derive(Serialize, Debug, PartialEq)]
pub struct SkillInfo {
    pub name: String,
    pub description: String,
    pub dir: String,
    pub scope: &'static str,
}

fn global_dir(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().app_data_dir().map_err(|e| e.to_string())?.join("skills"))
}

/// Name and description from a SKILL.md's front matter; the folder name and
/// the first paragraph when it has none.
pub fn parse_skill(folder: &str, text: &str) -> (String, String) {
    let t = text.trim_start_matches('\u{feff}').replace("\r\n", "\n");
    let mut name = String::new();
    let mut desc = String::new();
    let mut body = t.as_str();
    if let Some(rest) = t.strip_prefix("---\n") {
        if let Some(end) = rest.find("\n---") {
            let lines: Vec<&str> = rest[..end].lines().collect();
            let mut i = 0;
            while i < lines.len() {
                let line = lines[i];
                i += 1;
                if line.starts_with([' ', '\t']) || line.trim_start().starts_with('#') {
                    continue;
                }
                let Some((k, v)) = line.split_once(':') else { continue };
                // Indented lines (and blank ones between them) after a key belong to its value.
                let mut more = Vec::new();
                while i < lines.len() && (lines[i].starts_with([' ', '\t']) || lines[i].trim().is_empty()) {
                    more.push(lines[i].trim());
                    i += 1;
                }
                let v = v.trim();
                let block = v.starts_with(['|', '>']);
                let mut parts: Vec<&str> = if block { Vec::new() } else { vec![v] };
                parts.extend(more.into_iter().filter(|l| !l.is_empty()));
                let joined = parts.join(" ");
                let v = unquote(joined.trim());
                match k.trim() {
                    "name" => name = v,
                    "description" => desc = v,
                    _ => {}
                }
            }
            body = &rest[end + 4..];
        }
    }
    if name.is_empty() {
        name = folder.to_string();
    }
    if desc.is_empty() {
        desc = body.split("\n\n").map(str::trim).find(|p| !p.is_empty() && !p.starts_with('#')).unwrap_or("").replace('\n', " ");
    }
    (name.chars().take(80).collect(), desc.chars().take(400).collect())
}

/// A YAML scalar without its quotes: `''` in single quotes and `\"` in double quotes unescaped.
fn unquote(v: &str) -> String {
    if v.len() >= 2 && v.starts_with('\'') && v.ends_with('\'') {
        return v[1..v.len() - 1].replace("''", "'");
    }
    if v.len() >= 2 && v.starts_with('"') && v.ends_with('"') {
        return v[1..v.len() - 1].replace("\\\"", "\"").replace("\\\\", "\\");
    }
    v.to_string()
}

/// The skills in one folder: each subfolder with a SKILL.md. A project's own may not link out of
/// the project (`<project>/.nova/skills`): its text goes to the model.
pub fn scan(dir: &Path, scope: &'static str) -> Vec<SkillInfo> {
    let mut out = Vec::new();
    let Ok(rd) = fs::read_dir(dir) else { return out };
    let home = if scope == "project" { dir.ancestors().nth(2).and_then(|p| fs::canonicalize(p).ok()) } else { None };
    for e in rd.flatten() {
        let p = e.path();
        let Ok(meta) = fs::symlink_metadata(&p) else { continue };
        if !meta.is_dir() {
            continue;
        }
        let md = p.join("SKILL.md");
        if scope == "project" && !fs::canonicalize(&md).is_ok_and(|real| home.as_ref().is_some_and(|h| real.starts_with(h))) {
            continue;
        }
        let Ok(text) = fs::read_to_string(&md) else { continue };
        let folder = e.file_name().to_string_lossy().to_string();
        let (name, description) = parse_skill(&folder, &text);
        out.push(SkillInfo { name, description, dir: p.to_string_lossy().to_string(), scope });
    }
    out.sort_by_key(|s| s.name.to_lowercase());
    out
}

#[tauri::command]
pub async fn skills_list(app: AppHandle, project: Option<String>) -> Result<Vec<SkillInfo>, String> {
    let global = global_dir(&app)?;
    crate::util::blocking(move || {
        let mut out = Vec::new();
        if let Some(p) = project.filter(|p| !p.is_empty()) {
            out.extend(scan(&Path::new(&p).join(".nova").join("skills"), "project"));
        }
        out.extend(scan(&global, "global"));
        Ok(out)
    })
    .await
}

/// A listed skill's SKILL.md, for the settings view. Only files inside a skills folder.
#[tauri::command]
pub fn skills_read(app: AppHandle, project: Option<String>, dir: String) -> Result<String, String> {
    let d = PathBuf::from(&dir);
    let mut roots = vec![global_dir(&app)?];
    if let Some(p) = project.filter(|p| !p.is_empty()) {
        roots.push(Path::new(&p).join(".nova").join("skills"));
    }
    let real = fs::canonicalize(&d).map_err(|e| e.to_string())?;
    let inside = roots.iter().filter_map(|r| fs::canonicalize(r).ok()).any(|r| real.parent() == Some(r.as_path()));
    if !inside {
        return Err("not a skill folder".into());
    }
    let text = fs::read_to_string(real.join("SKILL.md")).map_err(|e| e.to_string())?;
    Ok(text.chars().take(200_000).collect())
}

const MAX_FILES: usize = 200;
const MAX_BYTES: u64 = 5 * 1024 * 1024;

/// Copies a skill folder (it must hold a SKILL.md) into `dest/<folder name>`.
/// No links are followed; big folders are refused.
pub fn copy_skill(src: &Path, dest_root: &Path) -> Result<PathBuf, String> {
    if !src.join("SKILL.md").is_file() {
        return Err("That folder has no SKILL.md.".into());
    }
    let name = src.file_name().and_then(|n| n.to_str()).ok_or("bad folder name")?;
    let safe: String = name.chars().map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.' { c } else { '-' }).collect();
    let dest = dest_root.join(&safe);
    if dest.exists() {
        return Err(format!("A global skill folder named {safe} already exists."));
    }
    let mut files = 0usize;
    let mut bytes = 0u64;
    fn walk(s: &Path, d: &Path, files: &mut usize, bytes: &mut u64) -> Result<(), String> {
        fs::create_dir_all(d).map_err(|e| e.to_string())?;
        for e in fs::read_dir(s).map_err(|e| e.to_string())?.flatten() {
            let p = e.path();
            let meta = fs::symlink_metadata(&p).map_err(|e| e.to_string())?;
            if meta.file_type().is_symlink() {
                continue;
            }
            let to = d.join(e.file_name());
            if meta.is_dir() {
                walk(&p, &to, files, bytes)?;
            } else {
                *files += 1;
                *bytes += meta.len();
                if *files > MAX_FILES || *bytes > MAX_BYTES {
                    return Err("That folder is too big for a skill (200 files, 5 MB at most).".into());
                }
                fs::copy(&p, &to).map_err(|e| e.to_string())?;
            }
        }
        Ok(())
    }
    if let Err(e) = walk(src, &dest, &mut files, &mut bytes) {
        let _ = fs::remove_dir_all(&dest);
        return Err(e);
    }
    Ok(dest)
}

/// Settings › Skills › import: copies a local folder into the global skills folder.
#[tauri::command]
pub fn skills_import(app: AppHandle, src: String) -> Result<String, String> {
    let root = global_dir(&app)?;
    fs::create_dir_all(&root).map_err(|e| e.to_string())?;
    Ok(copy_skill(Path::new(&src), &root)?.to_string_lossy().to_string())
}

/// The global skills folder (made if missing), for "open skills folder".
#[tauri::command]
pub fn skills_dir(app: AppHandle) -> Result<String, String> {
    let d = global_dir(&app)?;
    fs::create_dir_all(&d).map_err(|e| e.to_string())?;
    Ok(d.to_string_lossy().to_string())
}

/// A project's `.nova/mcp.json` or `.nova/hooks.json`, or its root
/// `AGENTS.md`, `NOVA.md` or `CLAUDE.md`, or None. Read only so the UI can show the exact
/// text and ask for trust.
#[tauri::command]
pub async fn repo_config(project: String, kind: String) -> Result<Option<String>, String> {
    crate::util::blocking(move || read_config(&project, &kind)).await
}

fn read_config(project: &str, kind: &str) -> Result<Option<String>, String> {
    let (dir, file) = match kind {
        "mcp" => (Some(".nova"), "mcp.json"),
        "hooks" => (Some(".nova"), "hooks.json"),
        "agents" => (None, "AGENTS.md"),
        "nova" => (None, "NOVA.md"),
        "claude" => (None, "CLAUDE.md"),
        _ => return Err("unknown config".into()),
    };
    let base = Path::new(project);
    let p = match dir {
        Some(d) => base.join(d).join(file),
        None => base.join(file),
    };
    match fs::metadata(&p) {
        Ok(m) if m.len() > 256 * 1024 => Err(format!("{file} is too big ({} KB; the limit is 256 KB)", m.len() / 1024)),
        Ok(_) => fs::read_to_string(&p).map(Some).map_err(|e| e.to_string()),
        Err(_) => Ok(None),
    }
}

/// A multi-run branch NovaCode made: `<prefix><slug>-r<N>`, or `-r<N>-<M>` when
/// that name was taken and the worktree got the next free one.
pub fn is_run_branch(b: &str) -> bool {
    let Some((_, n)) = b.rsplit_once("-r") else { return false };
    let (run, dup) = n.split_once('-').unwrap_or((n, "1"));
    let digits = |x: &str| !x.is_empty() && x.len() <= 3 && x.chars().all(|c| c.is_ascii_digit());
    digits(run) && digits(dup) && !b.starts_with('-') && !b.contains("..") && b.len() <= 200
}

/// Deletes a discarded run's branch (force: it was never merged). Only run branches.
#[tauri::command]
pub async fn run_branch_delete(repo: String, branch: String) -> Result<(), String> {
    if !is_run_branch(&branch) {
        return Err(format!("{branch} is not a run branch"));
    }
    tauri::async_runtime::spawn_blocking(move || {
        let out = crate::util::git(Path::new(&repo)).args(["branch", "-D", "--", &branch]).output().map_err(|e| e.to_string())?;
        let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
        // Removing the worktree already deletes a branch with no commits of its own.
        if out.status.success() || err.contains("not found") {
            Ok(())
        } else {
            Err(err)
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

/// A folder name a clone can use: letters, digits, `-`, `_` and `.`, but not `.` or `..`.
pub fn folder_name_ok(name: &str) -> bool {
    !name.is_empty() && name != "." && name != ".." && name.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c))
}

/// The folder name a clone of `url` gets: the last path part without `.git`.
pub fn clone_name(url: &str) -> Option<String> {
    let last = url.trim().trim_end_matches(['/', '\\']).rsplit(['/', '\\', ':']).next()?;
    let name = last.strip_suffix(".git").unwrap_or(last);
    folder_name_ok(name).then(|| name.to_string())
}

/// A clone may go into a missing folder or an empty one, never over existing files.
pub fn dest_free(dest: &Path) -> Result<(), String> {
    if !dest.exists() {
        return Ok(());
    }
    let empty = dest.is_dir() && fs::read_dir(dest).map(|mut d| d.next().is_none()).unwrap_or(false);
    if empty {
        Ok(())
    } else {
        Err(format!("{} already exists and is not empty.", dest.display()))
    }
}

/// The last `n` non-empty lines of git's output: the reason, without the progress noise.
fn last_lines(s: &str, n: usize) -> String {
    let lines: Vec<&str> = s.lines().map(str::trim_end).filter(|l| !l.is_empty()).collect();
    lines[lines.len().saturating_sub(n)..].join("\n")
}

/// Onboarding and the Clone dialog: `git clone` into `parent/<name>`, the name
/// defaulting to the repository's. No credentials are added; a private repository
/// needs the user's own git credential setup.
#[tauri::command]
pub async fn project_clone(url: String, parent: String, name: Option<String>) -> Result<String, String> {
    let u = url.trim().to_string();
    if u.is_empty() || u.starts_with('-') || u.chars().any(char::is_whitespace) {
        return Err("That is not a repository URL.".into());
    }
    let name = match name {
        Some(n) if folder_name_ok(&n) => n,
        Some(_) => return Err("That folder name is not valid.".into()),
        None => clone_name(&u).ok_or("Could not tell the folder name from that URL.")?,
    };
    let dest = Path::new(&parent).join(&name);
    dest_free(&dest)?;
    let d = dest.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let out = crate::util::git(Path::new(&parent)).args(["clone", "--", &u]).arg(&d).env("GIT_TERMINAL_PROMPT", "0").output().map_err(|e| e.to_string())?;
        if out.status.success() {
            return Ok(d.to_string_lossy().to_string());
        }
        let err = last_lines(&String::from_utf8_lossy(&out.stderr), 6);
        Err(if err.is_empty() { "git clone failed.".to_string() } else { err })
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Copies a folder tree, skipping links and build output (`target`, `node_modules`).
pub fn copy_tree(src: &Path, dest: &Path) -> Result<(), String> {
    fs::create_dir_all(dest).map_err(|e| e.to_string())?;
    for e in fs::read_dir(src).map_err(|e| e.to_string())?.flatten() {
        let p = e.path();
        let meta = fs::symlink_metadata(&p).map_err(|e| e.to_string())?;
        let name = e.file_name();
        if meta.file_type().is_symlink() || name == "target" || name == "node_modules" || name == ".git" {
            continue;
        }
        if meta.is_dir() {
            copy_tree(&p, &dest.join(&name))?;
        } else {
            fs::copy(&p, dest.join(&name)).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

fn sample_source(app: &AppHandle) -> Option<PathBuf> {
    if let Ok(res) = app.path().resource_dir() {
        let p = res.join("sample").join("nova-api");
        if p.is_dir() {
            return Some(p);
        }
    }
    // Dev builds only: the fixture in the repo checkout.
    #[cfg(debug_assertions)]
    {
        let p = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..").join("test-fixtures").join("nova-api");
        if p.is_dir() {
            return Some(p);
        }
    }
    None
}

/// Onboarding › "open the sample project": copies the bundled sample to
/// Documents/NovaCode/nova-api-sample as a fresh git repository (once).
#[tauri::command]
pub async fn sample_project(app: AppHandle) -> Result<String, String> {
    let src = sample_source(&app).ok_or("The sample project is missing from this build.")?;
    let docs = app.path().document_dir().or_else(|_| app.path().home_dir()).map_err(|e| e.to_string())?;
    let dest = docs.join("NovaCode").join("nova-api-sample");
    if dest.join(".git").is_dir() {
        return Ok(dest.to_string_lossy().to_string());
    }
    tauri::async_runtime::spawn_blocking(move || {
        copy_tree(&src, &dest)?;
        let git = |args: &[&str]| crate::util::git(&dest).args(args).output().map_err(|e| e.to_string());
        git(&["init", "-q", "-b", "main"])?;
        git(&["add", "-A"])?;
        let out = git(&["-c", "user.name=NovaCode", "-c", "user.email=sample@novacode.invalid", "commit", "-q", "-m", "Sample project"])?;
        if !out.status.success() {
            return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
        }
        Ok(dest.to_string_lossy().to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn front_matter_or_folder_name() {
        assert_eq!(parse_skill("x", "---\nname: release-notes\ndescription: \"Write notes\"\n---\n\nBody"), ("release-notes".into(), "Write notes".into()));
        assert_eq!(parse_skill("lint-fix", "# Lint fix\n\nFix lint errors one by one.\n"), ("lint-fix".into(), "Fix lint errors one by one.".into()));
    }

    #[test]
    fn block_scalars_fold_into_one_line() {
        for ind in [">", "|", ">-", "|-", ">+", "|2"] {
            let t = format!("---\nname: notes\ndescription: {ind}\n  Write release notes\n  from the commits.\n---\nBody");
            assert_eq!(parse_skill("x", &t).1, "Write release notes from the commits.", "{ind}");
        }
        let t = "---\r\ndescription: |\r\n  First paragraph.\r\n\r\n  Second one.\r\nname: n\r\n---\r\n";
        assert_eq!(parse_skill("x", t), ("n".into(), "First paragraph. Second one.".into()));
    }

    #[test]
    fn plain_and_quoted_values_continue_on_indented_lines() {
        let t = "---\nname: n\ndescription: Use when the task\n  spans many files.\n---\n";
        assert_eq!(parse_skill("x", t).1, "Use when the task spans many files.");
        let t = "---\nname: n\ndescription: \"Say \\\"hi\\\" and\n  wave\"\n---\n";
        assert_eq!(parse_skill("x", t).1, "Say \"hi\" and wave");
        assert_eq!(parse_skill("x", "---\ndescription: 'it''s fine'\n---\n").1, "it's fine");
    }

    #[test]
    fn real_world_front_matter() {
        let t = [
            "\u{feff}---",
            "name: brainstorming",
            "description: >-",
            "  You MUST use this before any creative work: creating features,",
            "  building components, adding functionality or modifying behavior.",
            "license: MIT",
            "metadata:",
            "  name: not-this-one",
            "  description: not this either",
            "allowed-tools:",
            "  - Read",
            "  - Grep",
            "---",
            "",
            "# Brainstorming",
            "",
            "Body text.",
        ]
        .join("\n");
        let t = t.as_str();
        assert_eq!(
            parse_skill("folder", t),
            (
                "brainstorming".into(),
                "You MUST use this before any creative work: creating features, building components, adding functionality or modifying behavior.".into()
            )
        );
    }

    #[test]
    fn scans_and_imports_skill_folders() {
        let t = std::env::temp_dir().join(format!("nova-skills-{}", std::process::id()));
        let src = t.join("src").join("my skill");
        fs::create_dir_all(src.join("refs")).unwrap();
        fs::write(src.join("SKILL.md"), "---\nname: mine\ndescription: d\n---\nx").unwrap();
        fs::write(src.join("refs").join("a.md"), "a").unwrap();
        fs::create_dir_all(t.join("src").join("not-a-skill")).unwrap();
        let dest = t.join("global");
        fs::create_dir_all(&dest).unwrap();
        let d = copy_skill(&src, &dest).unwrap();
        assert!(d.ends_with("my-skill") && d.join("refs").join("a.md").is_file());
        assert!(copy_skill(&src, &dest).is_err(), "no overwrite");
        assert!(copy_skill(&t.join("src").join("not-a-skill"), &dest).is_err(), "needs SKILL.md");
        let list = scan(&dest, "global");
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].name, "mine");
        let _ = fs::remove_dir_all(&t);
    }

    /// A folder link. Windows allows junctions without special rights, file links it does not.
    fn link(to: &Path, at: &Path) {
        #[cfg(windows)]
        assert!(crate::util::quiet_command("cmd").args(["/c", "mklink", "/J"]).arg(at).arg(to).output().unwrap().status.success());
        #[cfg(unix)]
        std::os::unix::fs::symlink(to, at).unwrap();
    }

    #[test]
    fn a_project_skill_cannot_be_a_link_out_of_the_project() {
        let t = std::env::temp_dir().join(format!("nova-skill-link-{}", std::process::id()));
        let _ = fs::remove_dir_all(&t);
        let private = t.join("private").join("keys");
        fs::create_dir_all(&private).unwrap();
        fs::write(private.join("SKILL.md"), "secret").unwrap();
        let project = t.join("project");
        fs::create_dir_all(project.join(".nova")).unwrap();
        fs::create_dir_all(project.join("docs").join("ours")).unwrap();
        fs::write(project.join("docs").join("ours").join("SKILL.md"), "ours").unwrap();
        let skills = project.join(".nova").join("skills");
        link(&t.join("private"), &skills);
        assert!(scan(&skills, "project").is_empty());
        assert_eq!(scan(&skills, "global").len(), 1, "the user's own folder may hold links");
        #[cfg(windows)]
        fs::remove_dir(&skills).unwrap();
        #[cfg(unix)]
        fs::remove_file(&skills).unwrap();
        link(&project.join("docs"), &skills);
        assert_eq!(scan(&skills, "project").len(), 1, "a link inside the project is fine");
        let _ = fs::remove_dir_all(&t);
    }

    #[test]
    fn clones_a_local_bare_repo() {
        assert_eq!(clone_name("https://example.invalid/nova/nova-api.git").as_deref(), Some("nova-api"));
        assert_eq!(clone_name("git@host:team/app.git").as_deref(), Some("app"));
        assert_eq!(clone_name("C:\\repos\\bare.git").as_deref(), Some("bare"));
        assert!(clone_name("https://x/..").is_none());
        let t = std::env::temp_dir().join(format!("nova-clone-{}", std::process::id()));
        let bare = t.join("src.git");
        fs::create_dir_all(&t).unwrap();
        assert!(crate::util::git(&t).args(["init", "-q", "--bare"]).arg(&bare).status().unwrap().success());
        fs::create_dir_all(t.join("out")).unwrap();
        let dest = tauri::async_runtime::block_on(project_clone(bare.to_string_lossy().to_string(), t.join("out").to_string_lossy().to_string(), None)).unwrap();
        assert!(Path::new(&dest).join(".git").exists());
        assert!(tauri::async_runtime::block_on(project_clone("--upload-pack=x".into(), t.to_string_lossy().to_string(), None)).is_err());
        let _ = fs::remove_dir_all(&t);
    }

    #[test]
    fn clone_destination_must_be_free() {
        let t = std::env::temp_dir().join(format!("nova-dest-{}", std::process::id()));
        let _ = fs::remove_dir_all(&t);
        fs::create_dir_all(&t).unwrap();
        assert!(dest_free(&t.join("missing")).is_ok());
        fs::create_dir_all(t.join("empty")).unwrap();
        assert!(dest_free(&t.join("empty")).is_ok());
        fs::create_dir_all(t.join("used")).unwrap();
        fs::write(t.join("used").join("a.txt"), "x").unwrap();
        assert!(dest_free(&t.join("used")).is_err());
        fs::write(t.join("file"), "x").unwrap();
        assert!(dest_free(&t.join("file")).is_err());
        assert!(folder_name_ok("nova-api") && !folder_name_ok("a b") && !folder_name_ok(".."));
        assert_eq!(last_lines("a\n\nb\nc\n", 2), "b\nc");
        let _ = fs::remove_dir_all(&t);
    }

    #[test]
    fn only_run_branches_are_deleted() {
        assert!(is_run_branch("nova/login-limit-r1"));
        assert!(is_run_branch("nova/login-limit-r12"));
        assert!(is_run_branch("nova/login-limit-r2-2"));
        assert!(!is_run_branch("nova/login-limit-r2-x"));
        assert!(!is_run_branch("main"));
        assert!(!is_run_branch("nova/login-limit"));
        assert!(!is_run_branch("feature-rx"));
        assert!(!is_run_branch("-r1"));
    }
}
