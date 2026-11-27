//! Find in files: walks the project with the same ignore rules as the
//! Explorer and matches line by line. A newer search cancels an older one.

use regex::RegexBuilder;
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};

use crate::tree::looks_binary;
use crate::util::to_rel;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Query {
    pub text: String,
    #[serde(default)]
    pub regex: bool,
    #[serde(default)]
    pub case_sensitive: bool,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Hit {
    pub path: String,
    /// 1-based line number.
    pub line: u32,
    /// Match start and end, in UTF-16 units within `preview` (for JS slicing).
    pub start: u32,
    pub end: u32,
    pub preview: String,
}

#[derive(Debug, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Results {
    pub hits: Vec<Hit>,
    pub files: u32,
    pub truncated: bool,
    pub cancelled: bool,
}

pub const MAX_HITS: usize = 2000;
const MAX_FILE: u64 = 4 * 1024 * 1024;
const PREVIEW: usize = 200;

static GENERATION: AtomicU64 = AtomicU64::new(0);

fn u16len(s: &str) -> u32 {
    s.encode_utf16().count() as u32
}

/// Cuts a long line to about PREVIEW chars around the match.
fn preview(line: &str, s: usize, e: usize) -> (String, u32, u32) {
    let line = line.trim_end_matches(['\r', '\n']);
    let lead = line.len() - line.trim_start().len();
    let mut from = lead.min(s);
    if s - from > 60 {
        from = s - 40;
        while !line.is_char_boundary(from) {
            from -= 1;
        }
    }
    let mut to = line.len().min(from + PREVIEW.max(e - from + 20));
    while !line.is_char_boundary(to) {
        to -= 1;
    }
    let text = &line[from..to];
    let e2 = e.min(to);
    (text.to_string(), u16len(&line[from..s]), u16len(&line[from..e2]))
}

/// Searches the project; a newer call to `search` cancels this one.
pub fn search(root: &Path, q: &Query) -> Result<Results, String> {
    let my_gen = GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
    search_until(root, q, || GENERATION.load(Ordering::SeqCst) == my_gen)
}

/// The search itself; stops early once `current` returns false.
fn search_until(root: &Path, q: &Query, current: impl Fn() -> bool) -> Result<Results, String> {
    let mut out = Results::default();
    if q.text.is_empty() {
        return Ok(out);
    }
    let pat = if q.regex { q.text.clone() } else { regex::escape(&q.text) };
    let re = RegexBuilder::new(&pat)
        .case_insensitive(!q.case_sensitive)
        .multi_line(true)
        .size_limit(1 << 22)
        .build()
        .map_err(|e| format!("invalid regular expression: {}", e.to_string().lines().last().unwrap_or("")))?;

    let walker = ignore::WalkBuilder::new(root)
        .hidden(false)
        .require_git(false)
        .follow_links(false)
        .filter_entry(|e| e.file_name() != ".git")
        .build();
    for item in walker {
        if !current() {
            out.cancelled = true;
            return Ok(out);
        }
        let Ok(e) = item else { continue };
        if !e.file_type().is_some_and(|t| t.is_file()) {
            continue;
        }
        if e.metadata().map(|m| m.len() > MAX_FILE).unwrap_or(true) {
            continue;
        }
        let Ok(bytes) = std::fs::read(e.path()) else { continue };
        if looks_binary(&bytes) {
            continue;
        }
        let text = String::from_utf8_lossy(&bytes);
        let Some(path) = to_rel(root, e.path()) else { continue };
        out.files += 1;
        for (i, line) in text.split('\n').enumerate() {
            // CRLF files: match without the \r, so `$` anchors at the visible line end.
            let line = line.strip_suffix('\r').unwrap_or(line);
            if let Some(m) = re.find(line) {
                let (preview, start, end) = preview(line, m.start(), m.end());
                out.hits.push(Hit { path: path.clone(), line: i as u32 + 1, start, end, preview });
                if out.hits.len() >= MAX_HITS {
                    out.truncated = true;
                    return Ok(out);
                }
            }
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn q(text: &str, regex: bool, case_sensitive: bool) -> Query {
        Query { text: text.into(), regex, case_sensitive }
    }

    #[test]
    fn finds_text_and_respects_gitignore() {
        let t = tempfile::tempdir().unwrap();
        let r = t.path();
        fs::create_dir_all(r.join("src")).unwrap();
        fs::create_dir_all(r.join("target")).unwrap();
        fs::write(r.join(".gitignore"), "target/\n").unwrap();
        fs::write(r.join("src/main.rs"), "fn main() {\r\n    Login::new();\r\n}\r\n").unwrap();
        fs::write(r.join("target/out.rs"), "Login").unwrap();
        fs::write(r.join("bin.dat"), b"Login\0\0").unwrap();

        let res = search_until(r, &q("login", false, false), || true).unwrap();
        assert_eq!(res.hits.len(), 1);
        let h = &res.hits[0];
        assert_eq!((h.path.as_str(), h.line), ("src/main.rs", 2));
        assert_eq!(&h.preview[h.start as usize..h.end as usize], "Login");

        assert!(search_until(r, &q("login", false, true), || true).unwrap().hits.is_empty());
        assert_eq!(search_until(r, &q(r"Log\w+::", true, true), || true).unwrap().hits.len(), 1);
        // Plain text mode escapes regex characters.
        assert_eq!(search_until(r, &q("main()", false, true), || true).unwrap().hits.len(), 1);
        assert!(search_until(r, &q("(", true, false), || true).is_err());
    }

    #[test]
    fn line_end_anchor_works_in_crlf_files() {
        let t = tempfile::tempdir().unwrap();
        fs::write(t.path().join("a.rs"), "let a = 1;\r\nlet b = 2\r\n").unwrap();
        let res = search_until(t.path(), &q(";$", true, true), || true).unwrap();
        assert_eq!(res.hits.len(), 1);
        assert_eq!(res.hits[0].line, 1);
        // A bare `$` matches every line at its end without panicking.
        let all = search_until(t.path(), &q("$", true, true), || true).unwrap();
        assert!(all.hits.iter().all(|h| h.start == h.end && h.end as usize <= h.preview.len()));
    }

    #[test]
    fn preview_offsets_are_utf16() {
        let (p, s, e) = preview("  // héllo wörld", 12, 18);
        assert_eq!(p, "// héllo wörld");
        let u: Vec<u16> = p.encode_utf16().collect();
        assert_eq!(String::from_utf16(&u[s as usize..e as usize]).unwrap(), "wörld");
    }
}

/// Every project file, for @ mentions: the same ignore rules as find in
/// files, relative forward-slash paths, sorted, at most `limit`.
pub fn list_files(root: &Path, limit: usize) -> Vec<String> {
    let walker = ignore::WalkBuilder::new(root)
        .hidden(false)
        .require_git(false)
        .follow_links(false)
        .filter_entry(|e| e.file_name() != ".git")
        .build();
    let mut out: Vec<String> = walker
        .filter_map(Result::ok)
        .filter(|e| e.file_type().is_some_and(|t| t.is_file()))
        .filter_map(|e| crate::util::to_rel(root, e.path()))
        .take(limit)
        .collect();
    out.sort();
    out
}

#[cfg(test)]
mod list_tests {
    use super::*;

    #[test]
    fn lists_files_with_ignore_rules() {
        let t = tempfile::tempdir().unwrap();
        let r = t.path();
        std::fs::create_dir_all(r.join("src")).unwrap();
        std::fs::create_dir_all(r.join("target")).unwrap();
        std::fs::write(r.join(".gitignore"), "target/\n").unwrap();
        std::fs::write(r.join("src/login.rs"), "").unwrap();
        std::fs::write(r.join("target/x"), "").unwrap();
        assert_eq!(list_files(r, 100), vec![".gitignore", "src/login.rs"]);
        assert_eq!(list_files(r, 1).len(), 1);
    }
}
