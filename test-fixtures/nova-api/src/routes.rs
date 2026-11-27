use std::net::IpAddr;

use crate::login::{login, LoginForm, Response};
use crate::App;

/// The route table. Returns None for an unknown route (404).
pub fn handle(app: &mut App, method: &str, path: &str, ip: IpAddr, form: &LoginForm) -> Option<Response> {
    match (method, path) {
        ("POST", "/login") => Some(login(app, ip, form)),
        _ => None,
    }
}
