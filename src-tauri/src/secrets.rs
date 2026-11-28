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
    let ok = match account.split_once(':') {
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

pub struct Keychain;

impl SecretStore for Keychain {
    fn set(&self, account: &str, secret: &str) -> Result<(), String> {
        let secret = secret.trim();
        if secret.is_empty() {
            return Err("the key is empty".into());
        }
        let e = keyring::Entry::new(SERVICE, check(account)?).map_err(|e| format!("keychain: {e}"))?;
        e.set_password(secret).map_err(|e| format!("keychain: {e}"))
    }

    fn get(&self, account: &str) -> Result<Option<String>, String> {
        let e = keyring::Entry::new(SERVICE, check(account)?).map_err(|e| format!("keychain: {e}"))?;
        match e.get_password() {
            Ok(s) => Ok(Some(s)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(format!("keychain: {e}")),
        }
    }

    fn delete(&self, account: &str) -> Result<(), String> {
        let e = keyring::Entry::new(SERVICE, check(account)?).map_err(|e| format!("keychain: {e}"))?;
        match e.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(format!("keychain: {e}")),
        }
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
