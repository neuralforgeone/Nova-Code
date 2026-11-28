//! API keys live only in the OS keychain (`keyring` crate). The UI can store, check
//! and delete a key but never read one back: keys leave the keychain only in commands
//! the core writes to the sidecar's stdin (see `agent.rs`).

#[cfg(test)]
use std::collections::HashMap;
#[cfg(test)]
use std::sync::Mutex;

/// Service name the keychain entries are filed under.
pub const SERVICE: &str = "dev.novacode.app";

/// Where keys are kept. The app uses the OS keychain; tests use memory.
/// Methods take a full account name from `account` or `env_account`.
pub trait SecretStore: Send + Sync {
    fn set(&self, account: &str, secret: &str) -> Result<(), String>;
    /// `Ok(None)` when nothing is stored under this account.
    fn get(&self, account: &str) -> Result<Option<String>, String>;
    fn delete(&self, account: &str) -> Result<(), String>;
}

fn id_ok(s: &str, max: usize) -> bool {
    !s.is_empty() && s.len() <= max && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// A secret variable of an environment, as `env:<env id>:<NAME>`.
pub fn env_account(env: &str, name: &str) -> Result<String, String> {
    // MCP servers' secrets may be HTTP headers (X-Api-Key), so they may hold dashes.
    let dash = env.starts_with("mcp-");
    let name_ok = !name.is_empty() && name.len() <= 128 && !name.starts_with(|c: char| c.is_ascii_digit()) && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || (dash && c == '-'));
    if id_ok(env, 64) && name_ok {
        Ok(format!("env:{env}:{name}"))
    } else {
        Err(format!("not a secret variable: {env:?} / {name:?}"))
    }
}

/// A well-formed NovaCode account (provider:*, env:*:*, github:*); the data wipe removes only these.
pub fn is_novacode_account(account: &str) -> bool {
    check(account).is_ok()
}

/// Only account names this module makes reach the keychain.
fn check(account: &str) -> Result<&str, String> {
    // A part of a long secret: `<account>#<n>`.
    let base = match account.rsplit_once('#') {
        Some((b, n)) if !n.is_empty() && n.len() <= 3 && n.bytes().all(|c| c.is_ascii_digit()) => b,
        _ => account,
    };
    let ok = match base.split_once(':') {
        Some(("provider", id)) => id_ok(id, 64),
        Some(("env", rest)) => rest.split_once(':').map(|(e, n)| env_account(e, n).is_ok()).unwrap_or(false),
        Some(("github", host)) => id_ok(host, 64),
        _ => false,
    };
    if ok {
        Ok(account)
    } else {
        Err(format!("not a NovaCode keychain account: {account:?}"))
    }
}

/// The GitHub token for one API base URL, as `github:<fnv of the base URL>`.
/// A token is only ever sent to the API base it was saved for.
pub fn github_account(api_base: &str) -> String {
    format!("github:{:016x}", crate::chats::fnv(api_base.trim_end_matches('/')))
}

/// One keychain entry per provider id, as `provider:<id>`.
pub fn account(provider: &str) -> Result<String, String> {
    if id_ok(provider, 64) {
        Ok(format!("provider:{provider}"))
    } else {
        Err(format!("not a provider id: {provider:?}"))
    }
}

/// One keychain entry, as stored: no splitting.
trait RawStore {
    fn put(&self, account: &str, value: &str) -> Result<(), String>;
    fn read(&self, account: &str) -> Result<Option<String>, String>;
    fn remove(&self, account: &str) -> Result<(), String>;
}

/// Windows Credential Manager keeps at most 2560 bytes (1280 UTF-16 units) per entry, so a
/// longer secret (a service account JSON, a long JWT) is split over `<account>#1`, `#2`...
/// and the main entry holds only how many parts there are.
const PART_UNITS: usize = 1200;
const PARTS_HEAD: &str = "novacode-parts:";
/// The longest secret NovaCode stores, in characters.
pub const MAX_SECRET_CHARS: usize = 65_536;

fn part(account: &str, i: usize) -> String {
    format!("{account}#{i}")
}

fn parts_of(head: &str) -> Option<usize> {
    head.strip_prefix(PARTS_HEAD)?.parse().ok().filter(|n| (2..=200).contains(n))
}

fn split_units(s: &str) -> Vec<String> {
    let mut out = vec![String::new()];
    let mut units = 0;
    for c in s.chars() {
        if units + c.len_utf16() > PART_UNITS {
            out.push(String::new());
            units = 0;
        }
        units += c.len_utf16();
        out.last_mut().unwrap().push(c);
    }
    out
}

fn set_parts(r: &impl RawStore, account: &str, secret: &str) -> Result<(), String> {
    let secret = secret.trim();
    if secret.is_empty() {
        return Err("the key is empty".into());
    }
    if secret.chars().count() > MAX_SECRET_CHARS {
        return Err(format!("the secret is longer than {MAX_SECRET_CHARS} characters"));
    }
    let old = r.read(account)?.as_deref().and_then(parts_of).unwrap_or(0);
    let chunks = if secret.encode_utf16().count() > PART_UNITS { split_units(secret) } else { vec![] };
    // Parts first, the head last: a failure part way leaves the old secret readable.
    for (i, c) in chunks.iter().enumerate() {
        r.put(&part(account, i + 1), c)?;
    }
    if chunks.is_empty() {
        r.put(account, secret)?;
    } else {
        r.put(account, &format!("{PARTS_HEAD}{}", chunks.len()))?;
    }
    for i in chunks.len() + 1..=old {
        let _ = r.remove(&part(account, i));
    }
    Ok(())
}

fn get_parts(r: &impl RawStore, account: &str) -> Result<Option<String>, String> {
    let Some(v) = r.read(account)? else { return Ok(None) };
    let Some(n) = parts_of(&v) else { return Ok(Some(v)) };
    let mut out = String::new();
    for i in 1..=n {
        out.push_str(&r.read(&part(account, i))?.ok_or("a part of this secret is missing from the keychain; save it again")?);
    }
    Ok(Some(out))
}

fn delete_parts(r: &impl RawStore, account: &str) -> Result<(), String> {
    let n = r.read(account).ok().flatten().as_deref().and_then(parts_of).unwrap_or(0);
    for i in 1..=n {
        r.remove(&part(account, i))?;
    }
    r.remove(account)
}

struct OsEntries;

impl RawStore for OsEntries {
    fn put(&self, account: &str, value: &str) -> Result<(), String> {
        let e = keyring::Entry::new(SERVICE, check(account)?).map_err(|e| format!("keychain: {e}"))?;
        e.set_password(value).map_err(|e| format!("keychain: {e}"))
    }

    fn read(&self, account: &str) -> Result<Option<String>, String> {
        let e = keyring::Entry::new(SERVICE, check(account)?).map_err(|e| format!("keychain: {e}"))?;
        match e.get_password() {
            Ok(s) => Ok(Some(s)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(format!("keychain: {e}")),
        }
    }

    fn remove(&self, account: &str) -> Result<(), String> {
        let e = keyring::Entry::new(SERVICE, check(account)?).map_err(|e| format!("keychain: {e}"))?;
        match e.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(format!("keychain: {e}")),
        }
    }
}

pub struct Keychain;

impl SecretStore for Keychain {
    fn set(&self, account: &str, secret: &str) -> Result<(), String> {
        set_parts(&OsEntries, account, secret)
    }

    fn get(&self, account: &str) -> Result<Option<String>, String> {
        get_parts(&OsEntries, account)
    }

    fn delete(&self, account: &str) -> Result<(), String> {
        delete_parts(&OsEntries, account)
    }
}

/// An in-memory store for tests.
#[cfg(test)]
#[derive(Default)]
pub struct MemoryStore(Mutex<HashMap<String, String>>);

#[cfg(test)]
impl SecretStore for MemoryStore {
    fn set(&self, account: &str, secret: &str) -> Result<(), String> {
        if secret.trim().is_empty() {
            return Err("the key is empty".into());
        }
        self.0.lock().unwrap().insert(check(account)?.to_string(), secret.trim().to_string());
        Ok(())
    }
    fn get(&self, account: &str) -> Result<Option<String>, String> {
        Ok(self.0.lock().unwrap().get(check(account)?).cloned())
    }
    fn delete(&self, account: &str) -> Result<(), String> {
        self.0.lock().unwrap().remove(check(account)?);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn account_names_are_checked() {
        assert_eq!(account("anthropic").unwrap(), "provider:anthropic");
        assert_eq!(account("custom-17_a").unwrap(), "provider:custom-17_a");
        assert!(account("").is_err());
        assert!(account("../x").is_err());
        assert!(account("a b").is_err());
        assert_eq!(env_account("rust-pg", "API_TOKEN").unwrap(), "env:rust-pg:API_TOKEN");
        assert!(env_account("rust pg", "X").is_err());
        assert!(env_account("e", "1BAD").is_err());
        assert!(env_account("e", "A-B").is_err());
        // Only well-formed NovaCode accounts reach the keychain.
        assert!(check("provider:x").is_ok());
        assert!(check("env:e:API_TOKEN").is_ok());
        assert!(check("other-app:token").is_err());
        assert!(check(&github_account("https://api.github.com")).is_ok());
        assert_eq!(github_account("https://api.github.com/"), github_account("https://api.github.com"));
        assert_ne!(github_account("https://api.github.com"), github_account("http://127.0.0.1:5999"));
        assert!(check("env:e").is_err());
    }

    #[test]
    fn memory_store_round_trip() {
        let s = MemoryStore::default();
        let a = account("openai").unwrap();
        assert_eq!(s.get(&a).unwrap(), None);
        s.set(&a, "  sk-test  ").unwrap();
        assert_eq!(s.get(&a).unwrap().as_deref(), Some("sk-test"));
        assert!(s.set(&a, "   ").is_err());
        s.delete(&a).unwrap();
        s.delete(&a).unwrap();
        assert_eq!(s.get(&a).unwrap(), None);
        assert!(s.set("openai", "x").is_err());
    }

    /// A store with Windows Credential Manager's limit per entry.
    #[derive(Default)]
    struct Limited(Mutex<HashMap<String, String>>);

    impl RawStore for Limited {
        fn put(&self, account: &str, value: &str) -> Result<(), String> {
            if value.encode_utf16().count() > 1280 {
                return Err("keychain: Attribute 'password' is longer than the platform limit of 2560 chars".into());
            }
            self.0.lock().unwrap().insert(check(account)?.to_string(), value.to_string());
            Ok(())
        }
        fn read(&self, account: &str) -> Result<Option<String>, String> {
            Ok(self.0.lock().unwrap().get(check(account)?).cloned())
        }
        fn remove(&self, account: &str) -> Result<(), String> {
            self.0.lock().unwrap().remove(check(account)?);
            Ok(())
        }
    }

    #[test]
    fn long_secrets_are_split_over_several_entries() {
        let r = Limited::default();
        let a = env_account("gcp", "SERVICE_ACCOUNT").unwrap();
        let long: String = (0..5000).map(|i| char::from(b'a' + (i % 26) as u8)).collect::<String>() + "ğüşıöç😀";
        set_parts(&r, &a, &long).unwrap();
        assert_eq!(r.0.lock().unwrap().len(), 6);
        assert_eq!(get_parts(&r, &a).unwrap().as_deref(), Some(long.as_str()));
        // Shorter again: the extra parts go.
        set_parts(&r, &a, "short").unwrap();
        assert_eq!(r.0.lock().unwrap().len(), 1);
        assert_eq!(get_parts(&r, &a).unwrap().as_deref(), Some("short"));
        set_parts(&r, &a, &long).unwrap();
        delete_parts(&r, &a).unwrap();
        assert!(r.0.lock().unwrap().is_empty());
        assert!(set_parts(&r, &a, &"x".repeat(MAX_SECRET_CHARS + 1)).unwrap_err().contains("characters"));
        // Part names pass the account check; nothing else does.
        assert!(check(&format!("{a}#12")).is_ok());
        assert!(check("other:x#1").is_err());
        assert!(check(&format!("{a}#x")).is_err());
    }

    /// Touches the real OS keychain; run with `cargo test -- --ignored`.
    #[test]
    #[ignore]
    fn os_keychain_round_trip() {
        let k = Keychain;
        let id = &account("novacode-selftest").unwrap();
        k.set(id, "nova-selftest-value").unwrap();
        assert_eq!(k.get(id).unwrap().as_deref(), Some("nova-selftest-value"));
        k.delete(id).unwrap();
        assert_eq!(k.get(id).unwrap(), None);
    }
}
