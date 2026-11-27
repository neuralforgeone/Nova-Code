use std::net::{IpAddr, Ipv4Addr};

use nova_api::login::{login, LoginForm, Response};
use nova_api::routes::handle;
use nova_api::users::Users;
use nova_api::App;

fn app() -> App {
    App::new(Users::with(&[("ada@example.com", "correct horse")]))
}

fn ip(n: u8) -> IpAddr {
    IpAddr::V4(Ipv4Addr::new(10, 0, 0, n))
}

fn form(email: &str, password: &str) -> LoginForm {
    LoginForm { email: email.into(), password: password.into() }
}

#[test]
fn right_password_signs_in() {
    let mut app = app();
    let r = login(&mut app, ip(1), &form("ada@example.com", "correct horse"));
    assert_eq!(r, Response::Ok { token: "session-1".into() });
}

#[test]
fn wrong_password_is_unauthorized() {
    let mut app = app();
    let r = login(&mut app, ip(1), &form("ada@example.com", "wrong"));
    assert_eq!(r.status(), 401);
}

#[test]
fn unknown_email_is_unauthorized() {
    let mut app = app();
    let r = login(&mut app, ip(1), &form("bob@example.com", "correct horse"));
    assert_eq!(r, Response::Unauthorized);
}

#[test]
fn login_route_is_post_only() {
    let mut app = app();
    assert!(handle(&mut app, "POST", "/login", ip(1), &form("ada@example.com", "correct horse")).is_some());
    assert!(handle(&mut app, "GET", "/login", ip(1), &form("ada@example.com", "correct horse")).is_none());
}
