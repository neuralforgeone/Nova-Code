//! M6 file access: skills (folders with a SKILL.md, global in app data or per
//! project in `.nova/skills`), a project's repo config files (`.nova/mcp.json`,
//! `.nova/hooks.json`, read so the UI can ask for trust before anything in them
//! runs), and removing a discarded multi-run branch.
//!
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
            for line in rest[..end].lines() {
                if let Some((k, v)) = line.split_once(':') {
                    let v = v.trim().trim_matches('"').trim_matches('\'').to_string();
                    match k.trim() {
                        "name" => name = v,
                        "description" => desc = v,
                        _ => {}
                    }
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

/// The skills in one folder: each subfolder with a SKILL.md.
pub fn scan(dir: &Path, scope: &'static str) -> Vec<SkillInfo> {
    let mut out = Vec::new();
    let Ok(rd) = fs::read_dir(dir) else { return out };
    for e in rd.flatten() {
        let p = e.path();
        let Ok(meta) = fs::symlink_metadata(&p) else { continue };
        if !meta.is_dir() {
            continue;
        }
        let md = p.join("SKILL.md");
        let Ok(text) = fs::read_to_string(&md) else { continue };
        let folder = e.file_name().to_string_lossy().to_string();
        let (name, description) = parse_skill(&folder, &text);
        out.push(SkillInfo { name, description, dir: p.to_string_lossy().to_string(), scope });
    }
    out.sort_by_key(|s| s.name.to_lowercase());
    out
}

#[tauri::command]
pub fn skills_list(app: AppHandle, project: Option<String>) -> Result<Vec<SkillInfo>, String> {
    let mut out = Vec::new();
    if let Some(p) = project.filter(|p| !p.is_empty()) {
        out.extend(scan(&Path::new(&p).join(".nova").join("skills"), "project"));
    }
    out.extend(scan(&global_dir(&app)?, "global"));
    Ok(out)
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

/// A project's `.nova/mcp.json` or `.nova/hooks.json`, or None. Read only so
/// the UI can show the exact commands and ask for trust.
#[tauri::command]
pub fn repo_config(project: String, kind: String) -> Result<Option<String>, String> {
    let file = match kind.as_str() {
        "mcp" => "mcp.json",
        "hooks" => "hooks.json",
        _ => return Err("unknown config".into()),
    };
    let p = Path::new(&project).join(".nova").join(file);
    match fs::metadata(&p) {
        Ok(m) if m.len() > 256 * 1024 => Err(format!("{file} is too big")),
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn front_matter_or_folder_name() {
        assert_eq!(parse_skill("x", "---\nname: release-notes\ndescription: \"Write notes\"\n---\n\nBody"), ("release-notes".into(), "Write notes".into()));
        assert_eq!(parse_skill("lint-fix", "# Lint fix\n\nFix lint errors one by one.\n"), ("lint-fix".into(), "Fix lint errors one by one.".into()));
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
