//! File tree and file contents. The tree is listed one directory at a time
//! (the Explorer loads folders as they are expanded) and respects .gitignore,
//! .git/info/exclude and the global git excludes through the `ignore` crate.

use serde::Serialize;
use std::path::Path;

use crate::util::{resolve, to_rel};

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct Entry {
    pub name: String,
    /// Forward-slash path relative to the project root.
    pub path: String,
    pub dir: bool,
}

/// Lists one directory of the project: folders first, then files, each sorted
/// case-insensitively. Ignored files and the `.git` entry are left out;
/// other dotfiles (.github, .gitignore, .env.example) stay visible.
pub fn list_dir(root: &Path, rel: &str) -> Result<Vec<Entry>, String> {
    let dir = resolve(root, rel)?;
    if !dir.is_dir() {
        return Err(format!("not a folder: {rel}"));
    }
    let walker = ignore::WalkBuilder::new(&dir)
        .max_depth(Some(1))
        .hidden(false)
        .parents(true)
        .git_ignore(true)
        .git_exclude(true)
        .git_global(true)
        .require_git(false)
        .follow_links(false)
        .filter_entry(|e| e.file_name() != ".git")
        .build();
    let mut out = Vec::new();
    for item in walker {
        let Ok(e) = item else { continue };
        if e.depth() == 0 {
            continue;
        }
        let Some(path) = to_rel(root, e.path()) else { continue };
        let dir = e.file_type().is_some_and(|t| t.is_dir())
            || (e.path_is_symlink() && e.path().is_dir());
        out.push(Entry { name: e.file_name().to_string_lossy().into_owned(), path, dir });
    }
    out.sort_by(|a, b| b.dir.cmp(&a.dir).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase())));
    Ok(out)
}

/// Text files only, up to this size.
pub const MAX_TEXT_BYTES: usize = 8 * 1024 * 1024;

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FileText {
    /// Content with the BOM removed. Line endings are left as they are on disk;
    /// the editor normalizes them and `eol` says what to write back.
    pub text: String,
    /// "\r\n" or "\n": the file's line ending, so a save keeps it.
    pub eol: String,
    pub bom: bool,
}

/// True when the bytes look binary: a NUL byte in the first 8 KB.
pub fn looks_binary(bytes: &[u8]) -> bool {
    bytes.iter().take(8000).any(|&b| b == 0)
}

fn small_enough(len: u64) -> Result<(), String> {
    if len > MAX_TEXT_BYTES as u64 {
        return Err(format!("file is too large to edit ({} MB)", len / (1024 * 1024)));
    }
    Ok(())
}

pub fn decode_text(bytes: &[u8]) -> Result<FileText, String> {
    small_enough(bytes.len() as u64)?;
    if looks_binary(bytes) {
        return Err("binary file".into());
    }
    let (bom, body) = match bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]) {
        Some(rest) => (true, rest),
        None => (false, bytes),
    };
    let text = std::str::from_utf8(body).map_err(|_| "not a UTF-8 text file".to_string())?.to_string();
    let eol = if text.contains("\r\n") { "\r\n" } else { "\n" }.to_string();
    Ok(FileText { text, eol, bom })
}

/// Turns editor text (always "\n") back into the file's bytes.
pub fn encode_text(text: &str, eol: &str, bom: bool) -> Vec<u8> {
    let body = if eol == "\r\n" { text.replace("\r\n", "\n").replace('\n', "\r\n") } else { text.to_string() };
    let mut out = Vec::with_capacity(body.len() + 3);
    if bom {
        out.extend_from_slice(&[0xEF, 0xBB, 0xBF]);
    }
    out.extend_from_slice(body.as_bytes());
    out
}

pub fn read_text(root: &Path, rel: &str) -> Result<FileText, String> {
    let p = resolve(root, rel)?;
    let failed = |e| format!("could not read {rel}: {e}");
    // Before reading: a 5 GB log would fill the memory.
    small_enough(std::fs::metadata(&p).map_err(failed)?.len())?;
    decode_text(&std::fs::read(&p).map_err(failed)?)
}

pub fn write_text(root: &Path, rel: &str, text: &str, eol: &str, bom: bool) -> Result<(), String> {
    let p = resolve(root, rel)?;
    std::fs::write(&p, encode_text(text, eol, bom)).map_err(|e| format!("could not save {rel}: {e}"))
}

fn check_name(name: &str) -> Result<(), String> {
    let bad = name.is_empty() || name == "." || name == ".." || name.contains(['/', '\\', ':', '*', '?', '"', '<', '>', '|']);
    if bad {
        Err(format!("\"{name}\" is not a valid name"))
    } else {
        Ok(())
    }
}

/// Creates an empty file or a folder named `name` inside folder `parent`.
pub fn create(root: &Path, parent: &str, name: &str, dir: bool) -> Result<String, String> {
    check_name(name)?;
    let p = resolve(root, parent)?.join(name);
    if p.exists() {
        return Err(format!("{name} already exists"));
    }
    if dir {
        std::fs::create_dir(&p).map_err(|e| e.to_string())?;
    } else {
        std::fs::OpenOptions::new().write(true).create_new(true).open(&p).map_err(|e| e.to_string())?;
    }
    to_rel(root, &p).ok_or_else(|| "outside the project".into())
}

/// Renames `rel` within its folder. Returns the new relative path.
pub fn rename(root: &Path, rel: &str, new_name: &str) -> Result<String, String> {
    check_name(new_name)?;
    let from = resolve(root, rel)?;
    if from == root {
        return Err("cannot rename the project folder".into());
    }
    let to = from.parent().ok_or("no parent folder")?.join(new_name);
    // A case-only rename on Windows/macOS points at the same file; allow it.
    let same = to.to_string_lossy().to_lowercase() == from.to_string_lossy().to_lowercase();
    if to.exists() && !same {
        return Err(format!("{new_name} already exists"));
    }
    std::fs::rename(&from, &to).map_err(|e| e.to_string())?;
    to_rel(root, &to).ok_or_else(|| "outside the project".into())
}

/// Moves `rel` to the OS recycle bin / trash, so a delete can be undone there.
pub fn delete(root: &Path, rel: &str) -> Result<(), String> {
    let p = resolve(root, rel)?;
    if p == root {
        return Err("cannot delete the project folder".into());
    }
    #[allow(unused_mut)]
    let mut bin = trash::TrashContext::default();
    // The default way asks Finder, and macOS then asks the user to let NovaCode control Finder.
    #[cfg(target_os = "macos")]
    {
        use trash::macos::{DeleteMethod, TrashContextExtMacos};
        bin.set_delete_method(DeleteMethod::NsFileManager);
    }
    bin.delete(&p).map_err(|e| format!("could not move {rel} to the trash: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn names(v: &[Entry]) -> Vec<&str> {
        v.iter().map(|e| e.name.as_str()).collect()
    }

    #[test]
    fn lists_folders_first_and_respects_gitignore() {
        let t = tempfile::tempdir().unwrap();
        let r = t.path();
        fs::create_dir_all(r.join(".git")).unwrap();
        fs::create_dir_all(r.join("src/nested")).unwrap();
        fs::create_dir_all(r.join("target/debug")).unwrap();
        fs::create_dir_all(r.join("node_modules/x")).unwrap();
        fs::write(r.join(".gitignore"), "target/\nnode_modules\n*.log\nsrc/secret.rs\n").unwrap();
        fs::write(r.join("Cargo.toml"), "").unwrap();
        fs::write(r.join("b.txt"), "").unwrap();
        fs::write(r.join("A.md"), "").unwrap();
        fs::write(r.join("debug.log"), "").unwrap();
        fs::write(r.join("src/main.rs"), "").unwrap();
        fs::write(r.join("src/secret.rs"), "").unwrap();

        let top = list_dir(r, "").unwrap();
        assert_eq!(names(&top), vec!["src", ".gitignore", "A.md", "b.txt", "Cargo.toml"]);
        assert!(top[0].dir);
        assert_eq!(top[0].path, "src");

        // A sub-folder still honors the root .gitignore (anchored patterns too).
        let src = list_dir(r, "src").unwrap();
        assert_eq!(names(&src), vec!["nested", "main.rs"]);
        assert_eq!(src[1].path, "src/main.rs");
    }

    #[test]
    fn nested_gitignore_applies_to_its_folder() {
        let t = tempfile::tempdir().unwrap();
        let r = t.path();
        fs::create_dir_all(r.join("web/dist")).unwrap();
        fs::write(r.join("web/.gitignore"), "dist\n").unwrap();
        fs::write(r.join("web/index.html"), "").unwrap();
        assert_eq!(names(&list_dir(r, "web").unwrap()), vec![".gitignore", "index.html"]);
    }

    #[test]
    fn refuses_paths_outside_the_project() {
        let t = tempfile::tempdir().unwrap();
        assert!(list_dir(t.path(), "..").is_err());
        assert!(read_text(t.path(), "../x").is_err());
    }

    #[test]
    fn keeps_line_endings_and_bom() {
        let f = decode_text(b"\xEF\xBB\xBFa\r\nb\r\n").unwrap();
        assert_eq!(f, FileText { text: "a\r\nb\r\n".into(), eol: "\r\n".into(), bom: true });
        assert_eq!(encode_text("a\nb\n", &f.eol, f.bom), b"\xEF\xBB\xBFa\r\nb\r\n");
        assert_eq!(encode_text("a\nb", "\n", false), b"a\nb");
        assert_eq!(decode_text(b"x\ny").unwrap().eol, "\n");
        assert!(decode_text(b"a\0b").is_err());
    }

    #[test]
    fn create_rename_and_validate_names() {
        let t = tempfile::tempdir().unwrap();
        let r = t.path();
        assert_eq!(create(r, "", "src", true).unwrap(), "src");
        assert_eq!(create(r, "src", "a.rs", false).unwrap(), "src/a.rs");
        assert!(create(r, "src", "a.rs", false).is_err());
        assert!(create(r, "src", "../x", false).is_err());
        assert_eq!(rename(r, "src/a.rs", "b.rs").unwrap(), "src/b.rs");
        assert!(r.join("src/b.rs").exists());
        assert!(rename(r, "", "x").is_err());
    }
}
