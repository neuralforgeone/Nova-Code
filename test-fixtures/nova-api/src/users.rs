use std::collections::HashMap;

/// Registered users by email. Passwords are kept as plain text only because
/// this is a fixture; a real service stores a slow hash.
pub struct Users {
    by_email: HashMap<String, (u64, String)>,
}

impl Users {
    pub fn with(list: &[(&str, &str)]) -> Self {
        let by_email = list
            .iter()
            .enumerate()
            .map(|(i, (email, pw))| (email.to_string(), (i as u64 + 1, pw.to_string())))
            .collect();
        Users { by_email }
    }

    /// The user id when the email and password match.
    pub fn verify(&self, email: &str, password: &str) -> Option<u64> {
        match self.by_email.get(email) {
            Some((id, pw)) if pw == password => Some(*id),
            _ => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn verify_checks_the_password() {
        let users = Users::with(&[("ada@example.com", "correct horse")]);
        assert_eq!(users.verify("ada@example.com", "correct horse"), Some(1));
        assert_eq!(users.verify("ada@example.com", "wrong"), None);
        assert_eq!(users.verify("bob@example.com", "correct horse"), None);
    }
}
