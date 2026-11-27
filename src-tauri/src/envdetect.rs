//! "Detect from repo": a new environment filled in from the project's own
//! files (Cargo.toml, package.json, .devcontainer/devcontainer.json,
//! .env.example). Pure functions over file contents, so they are unit-tested.

use serde::Serialize;
use std::path::Path;

#[derive(Serialize, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct Detected {
    pub name: String,
    /// "worktree" or "container".
    pub kind: String,
    pub setup: String,
    pub dev: String,
    /// Variable names from .env.example; values are left for the user.
    pub vars: Vec<String>,
    /// Names that look secret (key, token, password, secret).
    pub secrets: Vec<String>,
    /// The files it read.
    pub sources: Vec<String>,
    /// For a container: the devcontainer.json path, relative.
    pub target: String,
}

/// Contents of the files detection looks at (None when absent).
#[derive(Default)]
pub struct Files {
    pub cargo: Option<String>,
    pub has_main_rs: bool,
    pub package: Option<String>,
    pub lock: Option<&'static str>,
    pub devcontainer: Option<String>,
    pub env_example: Option<String>,
}

pub fn looks_secret(name: &str) -> bool {
    let n = name.to_ascii_uppercase();
    ["KEY", "TOKEN", "SECRET", "PASSWORD", "PASSWD", "PRIVATE", "CREDENTIAL"].iter().any(|w| n.contains(w))
}

/// Strips `//` and `/* */` comments outside strings (devcontainer.json is JSONC).
pub fn strip_jsonc(s: &str) -> String {
    let b: Vec<char> = s.chars().collect();
    let mut out = String::with_capacity(s.len());
    let (mut i, mut in_str, mut esc) = (0, false, false);
    while i < b.len() {
        let c = b[i];
        if in_str {
            out.push(c);
            if esc {
                esc = false;
            } else if c == '\\' {
                esc = true;
            } else if c == '"' {
                in_str = false;
            }
            i += 1;
        } else if c == '"' {
            in_str = true;
            out.push(c);
            i += 1;
        } else if c == '/' && b.get(i + 1) == Some(&'/') {
            while i < b.len() && b[i] != '\n' {
                i += 1;
            }
        } else if c == '/' && b.get(i + 1) == Some(&'*') {
            i += 2;
            while i + 1 < b.len() && !(b[i] == '*' && b[i + 1] == '/') {
                i += 1;
            }
            i += 2;
        } else {
            out.push(c);
            i += 1;
        }
    }
    // Trailing commas are allowed in JSONC too.
    let re = regex::Regex::new(r",(\s*[}\]])").unwrap();
    re.replace_all(&out, "$1").into_owned()
}

fn cmd_of(v: &serde_json::Value) -> Option<String> {
    match v {
        serde_json::Value::String(s) => Some(s.clone()),
        serde_json::Value::Array(a) => Some(a.iter().filter_map(|x| x.as_str()).collect::<Vec<_>>().join(" ")),
        serde_json::Value::Object(o) => Some(o.values().filter_map(cmd_of).collect::<Vec<_>>().join(" && ")),
        _ => None,
    }
}

pub fn detect(f: &Files) -> Detected {
    let mut d = Detected { kind: "worktree".into(), ..Default::default() };
    let mut setup: Vec<String> = Vec::new();
    let mut names: Vec<&str> = Vec::new();

    if let Some(c) = &f.cargo {
        d.sources.push("Cargo.toml".into());
        names.push("Rust");
        setup.push("cargo fetch".into());
        if f.has_main_rs || c.contains("[[bin]]") {
            d.dev = "cargo run".into();
        }
    }
    if let Some(p) = &f.package {
        d.sources.push("package.json".into());
        names.push("Node");
        let pm = match f.lock {
            Some("pnpm") => "pnpm",
            Some("yarn") => "yarn",
            Some("bun") => "bun",
            _ => "npm",
        };
        setup.push(match pm {
            "npm" if f.lock == Some("npm") => "npm ci".into(),
            "npm" => "npm install".into(),
            other => format!("{other} install"),
        });
        if let Ok(j) = serde_json::from_str::<serde_json::Value>(p) {
            let scripts = j.get("scripts");
            if d.dev.is_empty() {
                if let Some(s) = ["dev", "start"].iter().find(|k| scripts.and_then(|x| x.get(**k)).is_some()) {
                    d.dev = format!("{pm} run {s}");
                }
            }
        }
    }
    if let Some(dc) = &f.devcontainer {
        d.sources.push(".devcontainer/devcontainer.json".into());
        d.kind = "container".into();
        d.target = ".devcontainer/devcontainer.json".into();
        if let Ok(j) = serde_json::from_str::<serde_json::Value>(&strip_jsonc(dc)) {
            if let Some(n) = j.get("name").and_then(|x| x.as_str()) {
                d.name = format!("Detected: {n}");
            }
            if let Some(cmd) = j.get("postCreateCommand").and_then(cmd_of) {
                // The container's own setup replaces the guessed one.
                setup = vec![cmd];
            }
            if let Some(env) = j.get("containerEnv").and_then(|x| x.as_object()) {
                for k in env.keys() {
                    if !d.vars.contains(k) {
                        d.vars.push(k.clone());
                    }
                }
            }
        }
    }
    if let Some(e) = &f.env_example {
        d.sources.push(".env.example".into());
        for line in e.lines() {
            let l = line.trim();
            if l.is_empty() || l.starts_with('#') {
                continue;
            }
            let l = l.strip_prefix("export ").unwrap_or(l);
            if let Some((k, _)) = l.split_once('=') {
                let k = k.trim();
                if !k.is_empty() && k.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') && !d.vars.iter().any(|v| v == k) {
                    d.vars.push(k.to_string());
                }
            }
        }
    }
    d.secrets = d.vars.iter().filter(|v| looks_secret(v)).cloned().collect();
    d.setup = setup.join(" && ");
    if d.name.is_empty() {
        d.name = if names.is_empty() { "Detected".into() } else { format!("Detected: {}", names.join(" + ")) };
    }
    d
}

/// Reads the files from a project folder and detects.
pub fn detect_dir(root: &Path) -> Detected {
    let read = |p: &str| std::fs::read_to_string(root.join(p)).ok();
    let lock = if root.join("pnpm-lock.yaml").is_file() {
        Some("pnpm")
    } else if root.join("yarn.lock").is_file() {
        Some("yarn")
    } else if root.join("bun.lockb").is_file() || root.join("bun.lock").is_file() {
        Some("bun")
    } else if root.join("package-lock.json").is_file() {
        Some("npm")
    } else {
        None
    };
    detect(&Files {
        cargo: read("Cargo.toml"),
        has_main_rs: root.join("src/main.rs").is_file(),
        package: read("package.json"),
        lock,
        devcontainer: read(".devcontainer/devcontainer.json").or_else(|| read(".devcontainer.json")),
        env_example: read(".env.example"),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rust_project() {
        let d = detect(&Files { cargo: Some("[package]\nname=\"nova-api\"".into()), ..Default::default() });
        assert_eq!(d.name, "Detected: Rust");
        assert_eq!(d.setup, "cargo fetch");
        assert_eq!(d.dev, "");
        assert_eq!(d.kind, "worktree");
        let d = detect(&Files { cargo: Some(String::new()), has_main_rs: true, ..Default::default() });
        assert_eq!(d.dev, "cargo run");
    }

    #[test]
    fn node_project_uses_its_package_manager() {
        let p = r#"{"scripts":{"dev":"vite","test":"vitest"}}"#.to_string();
        let d = detect(&Files { package: Some(p.clone()), lock: Some("pnpm"), ..Default::default() });
        assert_eq!((d.setup.as_str(), d.dev.as_str()), ("pnpm install", "pnpm run dev"));
        let d = detect(&Files { package: Some(p), lock: Some("npm"), ..Default::default() });
        assert_eq!(d.setup, "npm ci");
    }

    #[test]
    fn devcontainer_and_env_example() {
        let dc = r#"{
            // a comment
            "name": "Rust + Postgres", /* block */
            "postCreateCommand": "cargo fetch && sqlx migrate run",
            "containerEnv": { "RUST_LOG": "info", },
        }"#;
        let env = "# db\nDATABASE_URL=postgres://localhost/nova\nexport API_TOKEN=\n\nSTRIPE_SECRET_KEY=sk_test\nbad line\n";
        let d = detect(&Files { cargo: Some(String::new()), devcontainer: Some(dc.into()), env_example: Some(env.into()), ..Default::default() });
        assert_eq!(d.kind, "container");
        assert_eq!(d.name, "Detected: Rust + Postgres");
        assert_eq!(d.setup, "cargo fetch && sqlx migrate run");
        assert_eq!(d.vars, vec!["RUST_LOG", "DATABASE_URL", "API_TOKEN", "STRIPE_SECRET_KEY"]);
        assert_eq!(d.secrets, vec!["API_TOKEN", "STRIPE_SECRET_KEY"]);
        assert_eq!(d.sources, vec!["Cargo.toml", ".devcontainer/devcontainer.json", ".env.example"]);
    }

    #[test]
    fn jsonc_keeps_slashes_in_strings() {
        assert_eq!(strip_jsonc(r#"{"u":"http://x"} // c"#).trim(), r#"{"u":"http://x"}"#);
    }

    #[test]
    fn reads_a_folder() {
        let t = tempfile::tempdir().unwrap();
        std::fs::write(t.path().join("Cargo.toml"), "[package]").unwrap();
        std::fs::create_dir_all(t.path().join("src")).unwrap();
        std::fs::write(t.path().join("src/main.rs"), "fn main(){}").unwrap();
        let d = detect_dir(t.path());
        assert_eq!((d.setup.as_str(), d.dev.as_str()), ("cargo fetch", "cargo run"));
    }
}
