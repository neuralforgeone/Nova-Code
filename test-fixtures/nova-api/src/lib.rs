//! nova-api: a tiny sign-in service.

pub mod login;
pub mod routes;
pub mod users;

use users::Users;

/// Shared state for every request.
pub struct App {
    pub users: Users,
}

impl App {
    pub fn new(users: Users) -> Self {
        App { users }
    }
}
