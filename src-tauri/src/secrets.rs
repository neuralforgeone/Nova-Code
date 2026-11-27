//! API keys live only in the OS keychain (Windows Credential Manager, macOS
//! Keychain, the Secret Service on Linux) through the `keyring` crate.
//!
//! The UI can store, check and delete a key, but never read one back: keys
//! leave the keychain only inside commands the core writes to the agent
//! sidecar's stdin (see `agent.rs`).

#[cfg(test)]
use std::collections::HashMap;
#[cfg(test)]
use std::sync::Mutex;

/// Service name the keychain entries are filed under.
pub const SERVICE: &str = "dev.novacode.app";

/// Where keys are kept. The app uses the OS keychain; tests use memory.
pub trait SecretStore: Send + Sync {
    fn set(&self, provider: &str, secret: &str) -> Result<(), String>;
    /// `Ok(None)` when no key is stored for this provider.
    fn get(&self, provider: &str) -> Result<Option<String>, String>;
    fn delete(&self, provider: &str) -> Result<(), String>;
}

/// One keychain entry per provider id, as `provider:<id>`.
pub fn account(provider: &str) -> Result<String, String> {
    let ok = !provider.is_empty() && provider.len() <= 64 && provider.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    if ok {
        Ok(format!("provider:{provider}"))
    } else {
        Err(format!("not a provider id: {provider:?}"))
    }
}

pub struct Keychain;

impl SecretStore for Keychain {
    fn set(&self, provider: &str, secret: &str) -> Result<(), String> {
        let secret = secret.trim();
        if secret.is_empty() {
            return Err("the key is empty".into());
        }
        let e = keyring::Entry::new(SERVICE, &account(provider)?).map_err(|e| format!("keychain: {e}"))?;
        e.set_password(secret).map_err(|e| format!("keychain: {e}"))
    }

    fn get(&self, provider: &str) -> Result<Option<String>, String> {
        let e = keyring::Entry::new(SERVICE, &account(provider)?).map_err(|e| format!("keychain: {e}"))?;
        match e.get_password() {
            Ok(s) => Ok(Some(s)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(format!("keychain: {e}")),
        }
    }

    fn delete(&self, provider: &str) -> Result<(), String> {
        let e = keyring::Entry::new(SERVICE, &account(provider)?).map_err(|e| format!("keychain: {e}"))?;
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
    fn set(&self, provider: &str, secret: &str) -> Result<(), String> {
        if secret.trim().is_empty() {
            return Err("the key is empty".into());
        }
        self.0.lock().unwrap().insert(account(provider)?, secret.trim().to_string());
        Ok(())
    }
    fn get(&self, provider: &str) -> Result<Option<String>, String> {
        Ok(self.0.lock().unwrap().get(&account(provider)?).cloned())
    }
    fn delete(&self, provider: &str) -> Result<(), String> {
        self.0.lock().unwrap().remove(&account(provider)?);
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
    }

    #[test]
    fn memory_store_round_trip() {
        let s = MemoryStore::default();
        assert_eq!(s.get("openai").unwrap(), None);
        s.set("openai", "  sk-test  ").unwrap();
        assert_eq!(s.get("openai").unwrap().as_deref(), Some("sk-test"));
        assert!(s.set("openai", "   ").is_err());
        s.delete("openai").unwrap();
        s.delete("openai").unwrap();
        assert_eq!(s.get("openai").unwrap(), None);
    }

    /// Touches the real OS keychain; run with `cargo test -- --ignored`.
    #[test]
    #[ignore]
    fn os_keychain_round_trip() {
        let k = Keychain;
        let id = "novacode-selftest";
        k.set(id, "nova-selftest-value").unwrap();
        assert_eq!(k.get(id).unwrap().as_deref(), Some("nova-selftest-value"));
        k.delete(id).unwrap();
        assert_eq!(k.get(id).unwrap(), None);
    }
}
