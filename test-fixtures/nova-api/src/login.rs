use std::net::IpAddr;

use crate::App;

/// What the client sends to POST /login.
pub struct LoginForm {
    pub email: String,
    pub password: String,
}

/// The HTTP response, reduced to what the tests check.
#[derive(Debug, PartialEq, Eq)]
pub enum Response {
    /// 200 with a session token.
    Ok { token: String },
    /// 401: wrong email or password.
    Unauthorized,
}

impl Response {
    pub fn status(&self) -> u16 {
        match self {
            Response::Ok { .. } => 200,
            Response::Unauthorized => 401,
        }
    }
}

/// POST /login: signs a user in with email and password.
///
/// `_ip` is the client address; nothing uses it yet.
pub fn login(app: &mut App, _ip: IpAddr, form: &LoginForm) -> Response {
    match app.users.verify(&form.email, &form.password) {
        Some(id) => Response::Ok { token: format!("session-{id}") },
        None => Response::Unauthorized,
    }
}
