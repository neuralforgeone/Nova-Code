//! Removes tokens from git output, GitHub API errors and check logs before they reach
//! the UI: the exact secrets used for the command (and their encoded forms), then
//! anything shaped like a token. The rules match sidecar/redact.ts; the shared cases
//! in test-fixtures/redact.json are run against both.

use regex::Regex;
use std::sync::OnceLock;

pub const MASK: &str = "[redacted]";

fn patterns() -> &'static [(Regex, &'static str)] {
    static P: OnceLock<Vec<(Regex, &'static str)>> = OnceLock::new();
    P.get_or_init(|| {
        [
            (r"-----BEGIN [A-Z ]+PRIVATE KEY-----[\s\S]*?-----END [A-Z ]+PRIVATE KEY-----", MASK),
            (r"sk-ant-[A-Za-z0-9_-]{8,}", MASK),
            (r"sk-[A-Za-z0-9_-]{16,}", MASK),
            (r"\bgh[pousr]_[A-Za-z0-9]{16,}", MASK),
            (r"\bgithub_pat_[A-Za-z0-9_]{16,}", MASK),
            (r"xox[abprs]-[A-Za-z0-9-]{10,}", MASK),
            (r"AKIA[0-9A-Z]{16}", MASK),
            // Credentials inside a URL: https://user:pass@host or https://token@host.
            (r"(?i)\b([a-z][a-z0-9+.-]*://)[^/\s:@]+(?::[^/\s@]*)?@", "${1}[redacted]@"),
            (r"(?i)x-access-token:[^@\s]+", "x-access-token:[redacted]"),
            // Authorization headers, whatever the scheme.
            (r"(?i)(authorization\s*[:=]\s*)(?:(?:basic|bearer|token)\s+)?[^\s,;]+", "${1}[redacted]"),
            (r"(?i)\b(basic|bearer|token)\s+[A-Za-z0-9+/=._~-]{16,}", "${1} [redacted]"),
            // Device and OAuth codes in API answers.
            (r#"(?i)("(?:access_token|refresh_token|device_code|client_secret)"\s*:\s*")[^"]*""#, "${1}[redacted]\""),
            (r"(?i)\b(access_token|refresh_token|device_code|client_secret)=[^&\s]+", "${1}=[redacted]"),
            // A keyword followed by a value of six or more characters.
            (r#"(?i)(bearer|token|authorization|api[_-]?key|password|secret)(\s*[:=]\s*|\s+)["']?[^\s"',;]{6,}"#, "${1}${2}[redacted]"),
        ]
        .into_iter()
        .map(|(p, r)| (Regex::new(p).expect("redaction pattern"), r))
        .collect()
    })
}

/// The forms a secret can take on the wire, longest first: base64 of the
/// `x-access-token:<secret>` pair git sends as Basic auth, base64 of itself, and as is.
pub fn forms(secret: &str) -> Vec<String> {
    let s = secret.trim();
    if s.len() < 6 {
        return vec![];
    }
    vec![b64(format!("x-access-token:{s}").as_bytes()), b64(s.as_bytes()), s.to_string()]
}

/// Removes every form of `secrets`, then everything that looks like a token.
pub fn redact(text: &str, secrets: &[&str]) -> String {
    let mut out = text.to_string();
    for s in secrets {
        for f in forms(s) {
            out = out.replace(&f, MASK);
        }
    }
    for (re, with) in patterns() {
        out = re.replace_all(&out, *with).into_owned();
    }
    out
}

/// Standard base64 with padding (what git and HTTP Basic auth use).
pub fn b64(data: &[u8]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(data.len().div_ceil(3) * 4);
    for chunk in data.chunks(3) {
        let b = [chunk[0], *chunk.get(1).unwrap_or(&0), *chunk.get(2).unwrap_or(&0)];
        let n = (u32::from(b[0]) << 16) | (u32::from(b[1]) << 8) | u32::from(b[2]);
        out.push(T[(n >> 18) as usize & 63] as char);
        out.push(T[(n >> 12) as usize & 63] as char);
        out.push(if chunk.len() > 1 { T[(n >> 6) as usize & 63] as char } else { '=' });
        out.push(if chunk.len() > 2 { T[n as usize & 63] as char } else { '=' });
    }
    out
}

/// Decodes standard base64 (padding optional); None on any other character.
pub fn b64_decode(s: &str) -> Option<Vec<u8>> {
    let mut out = Vec::with_capacity(s.len() / 4 * 3);
    let (mut acc, mut bits) = (0u32, 0u32);
    for c in s.bytes() {
        let v = match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            b'=' => break,
            b'\r' | b'\n' => continue,
            _ => return None,
        };
        acc = (acc << 6) | u32::from(v);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((acc >> bits) as u8);
            acc &= (1 << bits) - 1;
        }
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base64_round_trips() {
        for s in [&b""[..], b"f", b"fo", b"foo", b"foob", b"\x89PNG\r\n\x1a\n\x00\xff"] {
            assert_eq!(b64_decode(&b64(s)).unwrap(), s);
        }
        assert!(b64_decode("not base64!").is_none());
    }

    const TOKEN: &str = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";

    #[test]
    fn base64_matches_the_standard() {
        assert_eq!(b64(b""), "");
        assert_eq!(b64(b"f"), "Zg==");
        assert_eq!(b64(b"fo"), "Zm8=");
        assert_eq!(b64(b"foo"), "Zm9v");
        assert_eq!(b64(b"x-access-token:abc"), "eC1hY2Nlc3MtdG9rZW46YWJj");
    }

    #[test]
    fn known_secrets_go_in_every_form() {
        let plain = "nova-mock-secret-token-77";
        let basic = b64(format!("x-access-token:{plain}").as_bytes());
        let text = format!("fatal: header {basic} and raw {plain} and {}", b64(plain.as_bytes()));
        let r = redact(&text, &[plain]);
        assert!(!r.contains(plain) && !r.contains(&basic) && !r.contains(&b64(plain.as_bytes())), "{r}");
    }

    #[test]
    fn token_shapes_go_even_when_unknown() {
        let cases = [
            format!("remote: Invalid username or password for https://x-access-token:{TOKEN}@github.com/o/r.git"),
            format!("https://{TOKEN}@github.com/o/r.git"),
            format!("> Authorization: Basic {}", b64(format!("x-access-token:{TOKEN}").as_bytes())),
            format!("authorization: bearer {TOKEN}"),
            format!("token {TOKEN} expired"),
            "github_pat_11ABCDEFG0123456789_abcdefghijklmnopqrstuvwxyz".to_string(),
            r#"{"access_token":"gho_16C7e42F292c6912E7710c838347Ae178B4a","token_type":"bearer"}"#.to_string(),
            "access_token=gho_16C7e42F292c6912E7710c838347Ae178B4a&scope=repo".to_string(),
            r#"{"device_code":"3584d83530557fdd1f46af8289938c8ef79f9dc5"}"#.to_string(),
        ];
        for c in cases {
            let r = redact(&c, &[]);
            assert!(!r.contains(TOKEN), "{r}");
            assert!(!r.contains("gho_16C7"), "{r}");
            assert!(!r.contains("github_pat_11"), "{r}");
            assert!(!r.contains("3584d835"), "{r}");
            assert!(!r.contains("eC1hY2Nlc3MtdG9rZW46"), "{r}");
            assert!(r.contains(MASK), "{r}");
        }
    }

    #[test]
    fn ordinary_git_output_is_left_alone() {
        let text = "To http://127.0.0.1:5999/nova/nova-api.git\n * [new branch]      HEAD -> nova/add-rate-limiting\nbranch 'nova/add-rate-limiting' set up to track 'origin/nova/add-rate-limiting'.";
        assert_eq!(redact(text, &[]), text);
    }

    #[test]
    fn shared_fixtures_match_the_typescript_copy() {
        let cases: Vec<serde_json::Value> = serde_json::from_str(include_str!("../../test-fixtures/redact.json")).unwrap();
        assert!(!cases.is_empty());
        for c in &cases {
            let secrets: Vec<&str> = c["secrets"].as_array().unwrap().iter().map(|s| s.as_str().unwrap()).collect();
            let (input, output) = (c["input"].as_str().unwrap(), c["output"].as_str().unwrap());
            assert_eq!(redact(input, &secrets), output, "{}", c["name"]);
        }
    }
}
