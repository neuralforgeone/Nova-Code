//! GitHub REST API: sign-in, pull requests, checks, review comments, merge. The token is
//! kept in the keychain per API base, sent only to that base and never to the UI; error
//! and log text is redacted. Other tools' stored logins and token env vars are never read.

use reqwest::{Method, StatusCode, Url};
use serde::Serialize;
use serde_json::{json, Value};
use std::sync::Mutex;
use std::time::Duration;
use tauri::State;

use crate::redact::redact;
use crate::secrets::{github_account, Keychain, SecretStore};

/// Checks an API base URL: https, or http to this machine only (the mock in tests).
pub fn api_base(raw: &str) -> Result<Url, String> {
    let s = raw.trim().trim_end_matches('/');
    let u = Url::parse(s).map_err(|_| format!("{s:?} is not a URL"))?;
    let local = matches!(u.host_str(), Some("127.0.0.1" | "localhost" | "[::1]"));
    if u.scheme() != "https" && !(u.scheme() == "http" && local) {
        return Err("The API base URL must use https (http only for this computer).".into());
    }
    if u.query().is_some() || u.fragment().is_some() || !u.username().is_empty() || u.password().is_some() {
        return Err("The API base URL cannot carry a query, fragment or login.".into());
    }
    Ok(u)
}

/// The web host that goes with an API base: api.github.com → github.com,
/// https://ghe.example/api/v3 → https://ghe.example, anything else → its origin.
pub fn web_base(api: &Url) -> String {
    if api.host_str() == Some("api.github.com") {
        return "https://github.com".into();
    }
    let mut origin = format!("{}://{}", api.scheme(), api.host_str().unwrap_or_default());
    if let Some(p) = api.port() {
        origin.push_str(&format!(":{p}"));
    }
    origin
}

fn base_key(api: &Url) -> String {
    api.as_str().trim_end_matches('/').to_string()
}

fn token_for(store: &dyn SecretStore, api: &Url) -> Result<String, String> {
    store.get(&github_account(&base_key(api)))?.ok_or_else(|| "GitHub is not connected. Connect it in Settings › Git & GitHub.".into())
}

fn client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(25))
        .user_agent("NovaCode")
        .build()
        .map_err(|e| e.to_string())
}

/// One API call with the stored token. Errors carry GitHub's message, redacted.
async fn call(api: &Url, token: &str, method: Method, path: &str, body: Option<Value>) -> Result<Value, String> {
    let url = format!("{}{}", base_key(api), path);
    let mut rq = client()?
        .request(method, &url)
        .header("Accept", "application/vnd.github+json")
        .header("X-GitHub-Api-Version", "2022-11-28")
        .bearer_auth(token);
    if let Some(b) = body {
        rq = rq.json(&b);
    }
    let r = rq.send().await.map_err(|e| redact(&format!("Could not reach GitHub: {e}"), &[token]))?;
    let status = r.status();
    let text = r.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(redact(&api_error(status, &text), &[token]));
    }
    if text.trim().is_empty() {
        return Ok(Value::Null);
    }
    serde_json::from_str(&text).map_err(|_| "GitHub sent an answer NovaCode could not read.".into())
}

fn api_error(status: StatusCode, body: &str) -> String {
    let msg = serde_json::from_str::<Value>(body).ok().and_then(|v| v.get("message").and_then(Value::as_str).map(str::to_string));
    match status.as_u16() {
        401 => "GitHub refused the token (401). Connect again in Settings › Git & GitHub.".into(),
        403 => format!("GitHub refused the request (403): {}", msg.unwrap_or_else(|| "the token may lack access to this repository".into())),
        404 => "GitHub could not find that repository or pull request (404). Check the token's repository access.".into(),
        405 | 409 | 422 => format!("GitHub: {}", msg.unwrap_or_else(|| status.to_string())),
        _ => format!("GitHub answered {status}: {}", msg.unwrap_or_default()),
    }
}

fn seg(s: &str) -> Result<&str, String> {
    if s.is_empty() || s.len() > 100 || !s.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.')) || s.starts_with('.') {
        return Err(format!("{s:?} is not a GitHub owner or repository name"));
    }
    Ok(s)
}

fn repo_path(owner: &str, repo: &str) -> Result<String, String> {
    Ok(format!("/repos/{}/{}", seg(owner)?, seg(repo)?))
}


/// The API path of a branch. `#` and `%` are allowed in names but mean something else in an address.
fn branch_path(owner: &str, repo: &str, branch: &str) -> Result<String, String> {
    if branch.is_empty() || branch.contains("..") || branch.starts_with('/') {
        return Err("not a branch".into());
    }
    Ok(format!("{}/git/refs/heads/{}", repo_path(owner, repo)?, branch.replace('%', "%25").replace('#', "%23").replace('?', "%3F")))
}

#[derive(Serialize)]
pub struct Connected {
    pub login: String,
}

async fn whoami(api: &Url, token: &str) -> Result<Connected, String> {
    let v = call(api, token, Method::GET, "/user", None).await?;
    let login = v.get("login").and_then(Value::as_str).ok_or("GitHub did not say who this token belongs to.")?;
    Ok(Connected { login: login.to_string() })
}

/// Saves a fine-grained token for `api` after GitHub accepts it.
#[tauri::command]
pub async fn gh_token_set(api: String, token: String) -> Result<Connected, String> {
    let u = api_base(&api)?;
    let token = token.trim().to_string();
    if token.len() < 10 || token.contains(char::is_whitespace) {
        return Err("That does not look like a token.".into());
    }
    let me = whoami(&u, &token).await?;
    Keychain.set(&github_account(&base_key(&u)), &token)?;
    Ok(me)
}

#[tauri::command]
pub async fn gh_token_delete(api: String) -> Result<(), String> {
    let u = api_base(&api)?;
    Keychain.delete(&github_account(&base_key(&u)))
}

/// Who is connected for `api`, or None when no token is stored. Calls GitHub
/// only when a token exists.
#[tauri::command]
pub async fn gh_status(api: String) -> Result<Option<Connected>, String> {
    let u = api_base(&api)?;
    match Keychain.get(&github_account(&base_key(&u)))? {
        None => Ok(None),
        Some(t) => whoami(&u, &t).await.map(Some),
    }
}

#[derive(Default)]
pub struct DeviceFlow(Mutex<Option<Pending>>);

struct Pending {
    api: Url,
    client_id: String,
    device_code: String,
    interval: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceStart {
    pub user_code: String,
    pub verification_uri: String,
    pub interval: u64,
    pub expires_in: u64,
}

fn client_id_ok(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '_' || c == '-')
}

async fn form(url: &str, fields: &[(&str, &str)]) -> Result<Value, String> {
    let r = client()?.post(url).header("Accept", "application/json").form(fields).send().await.map_err(|e| redact(&format!("Could not reach GitHub: {e}"), &[]))?;
    let status = r.status();
    let text = r.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(redact(&api_error(status, &text), &[]));
    }
    serde_json::from_str(&text).map_err(|_| "GitHub sent an answer NovaCode could not read.".into())
}

/// Starts the OAuth device flow. The device code stays in the core.
#[tauri::command]
pub async fn gh_device_start(flow: State<'_, DeviceFlow>, api: String, client_id: String) -> Result<DeviceStart, String> {
    let u = api_base(&api)?;
    let client_id = client_id.trim().to_string();
    if !client_id_ok(&client_id) {
        return Err("Enter the OAuth app's client ID first.".into());
    }
    let v = form(&format!("{}/login/device/code", web_base(&u)), &[("client_id", &client_id), ("scope", "repo")]).await?;
    let get = |k: &str| v.get(k).and_then(Value::as_str).map(str::to_string);
    let device_code = get("device_code").ok_or("GitHub did not start the sign-in.")?;
    let start = DeviceStart {
        user_code: get("user_code").ok_or("GitHub did not send a code.")?,
        verification_uri: get("verification_uri").ok_or("GitHub did not send a sign-in page.")?,
        interval: v.get("interval").and_then(Value::as_u64).unwrap_or(5).max(1),
        expires_in: v.get("expires_in").and_then(Value::as_u64).unwrap_or(900),
    };
    *flow.0.lock().unwrap() = Some(Pending { api: u, client_id, device_code, interval: start.interval });
    Ok(start)
}

#[derive(Serialize)]
pub struct DevicePoll {
    /// pending, slow_down, done, expired, denied or error
    pub status: String,
    pub login: Option<String>,
    pub interval: Option<u64>,
    pub message: Option<String>,
}

/// One poll of the device flow. On success the token goes to the keychain.
#[tauri::command]
pub async fn gh_device_poll(flow: State<'_, DeviceFlow>) -> Result<DevicePoll, String> {
    let (api, client_id, device_code) = {
        let g = flow.0.lock().unwrap();
        let p = g.as_ref().ok_or("No sign-in is in progress.")?;
        (p.api.clone(), p.client_id.clone(), p.device_code.clone())
    };
    let v = form(
        &format!("{}/login/oauth/access_token", web_base(&api)),
        &[("client_id", &client_id), ("device_code", &device_code), ("grant_type", "urn:ietf:params:oauth:grant-type:device_code")],
    )
    .await?;
    let poll = |status: &str, message: Option<String>| DevicePoll { status: status.into(), login: None, interval: None, message };
    if let Some(token) = v.get("access_token").and_then(Value::as_str) {
        let me = whoami(&api, token).await?;
        Keychain.set(&github_account(&base_key(&api)), token)?;
        *flow.0.lock().unwrap() = None;
        return Ok(DevicePoll { status: "done".into(), login: Some(me.login), interval: None, message: None });
    }
    Ok(match v.get("error").and_then(Value::as_str).unwrap_or("error") {
        "authorization_pending" => poll("pending", None),
        "slow_down" => {
            let mut g = flow.0.lock().unwrap();
            let i = v.get("interval").and_then(Value::as_u64).unwrap_or_else(|| g.as_ref().map(|p| p.interval + 5).unwrap_or(10));
            if let Some(p) = g.as_mut() {
                p.interval = i;
            }
            DevicePoll { status: "slow_down".into(), login: None, interval: Some(i), message: None }
        }
        "expired_token" => {
            *flow.0.lock().unwrap() = None;
            poll("expired", Some("The code expired. Start again.".into()))
        }
        "access_denied" => {
            *flow.0.lock().unwrap() = None;
            poll("denied", Some("The sign-in was cancelled on GitHub.".into()))
        }
        other => poll("error", Some(redact(&format!("GitHub: {other}"), &[]))),
    })
}

#[tauri::command]
pub fn gh_device_cancel(flow: State<'_, DeviceFlow>) {
    *flow.0.lock().unwrap() = None;
}


#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Pr {
    pub number: u64,
    pub url: String,
    pub title: String,
    pub state: String,
    pub merged: bool,
    pub draft: bool,
    pub head_ref: String,
    pub head_sha: String,
    pub base_ref: String,
    pub mergeable_state: Option<String>,
}

pub fn pr_of(v: &Value) -> Option<Pr> {
    let s = |p: &str| v.pointer(p).and_then(Value::as_str).map(str::to_string);
    Some(Pr {
        number: v.get("number")?.as_u64()?,
        url: s("/html_url").unwrap_or_default(),
        title: s("/title").unwrap_or_default(),
        state: s("/state").unwrap_or_else(|| "open".into()),
        merged: v.get("merged").and_then(Value::as_bool).unwrap_or(false) || v.get("merged_at").is_some_and(|m| !m.is_null()),
        draft: v.get("draft").and_then(Value::as_bool).unwrap_or(false),
        head_ref: s("/head/ref").unwrap_or_default(),
        head_sha: s("/head/sha").unwrap_or_default(),
        base_ref: s("/base/ref").unwrap_or_default(),
        mergeable_state: s("/mergeable_state"),
    })
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn gh_pr_create(api: String, owner: String, repo: String, title: String, body: String, head: String, base: String, draft: bool) -> Result<Pr, String> {
    let u = api_base(&api)?;
    let t = token_for(&Keychain, &u)?;
    if title.trim().is_empty() {
        return Err("Write a title for the pull request.".into());
    }
    let v = call(&u, &t, Method::POST, &format!("{}/pulls", repo_path(&owner, &repo)?), Some(json!({"title": title.trim(), "body": body, "head": head, "base": base, "draft": draft}))).await?;
    pr_of(&v).ok_or_else(|| "GitHub did not return the pull request.".into())
}

#[tauri::command]
pub async fn gh_pr_get(api: String, owner: String, repo: String, number: u64) -> Result<Pr, String> {
    let u = api_base(&api)?;
    let t = token_for(&Keychain, &u)?;
    let v = call(&u, &t, Method::GET, &format!("{}/pulls/{number}", repo_path(&owner, &repo)?), None).await?;
    pr_of(&v).ok_or_else(|| "GitHub did not return the pull request.".into())
}

/// The newest pull request whose head is `branch` (any state), if one exists.
#[tauri::command]
pub async fn gh_pr_find(api: String, owner: String, repo: String, branch: String) -> Result<Option<Pr>, String> {
    let u = api_base(&api)?;
    let t = token_for(&Keychain, &u)?;
    let mut url = Url::parse("http://x/").unwrap();
    url.query_pairs_mut().append_pair("head", &format!("{owner}:{branch}")).append_pair("state", "all").append_pair("per_page", "5");
    let v = call(&u, &t, Method::GET, &format!("{}/pulls?{}", repo_path(&owner, &repo)?, url.query().unwrap_or_default()), None).await?;
    Ok(v.as_array().and_then(|a| a.first()).and_then(pr_of))
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Check {
    pub id: u64,
    pub name: String,
    /// queued, in_progress or completed
    pub status: String,
    pub conclusion: Option<String>,
    pub started_at: Option<String>,
    pub completed_at: Option<String>,
    pub summary: String,
    pub url: String,
}

pub fn checks_of(v: &Value) -> Vec<Check> {
    let runs = v.get("check_runs").and_then(Value::as_array).cloned().unwrap_or_default();
    runs.iter()
        .filter_map(|r| {
            let s = |p: &str| r.pointer(p).and_then(Value::as_str).map(str::to_string);
            Some(Check {
                id: r.get("id")?.as_u64()?,
                name: s("/name").unwrap_or_default(),
                status: s("/status").unwrap_or_else(|| "queued".into()),
                conclusion: s("/conclusion"),
                started_at: s("/started_at"),
                completed_at: s("/completed_at"),
                summary: s("/output/title").or_else(|| s("/output/summary")).unwrap_or_default(),
                url: s("/html_url").unwrap_or_default(),
            })
        })
        .collect()
}

#[tauri::command]
pub async fn gh_checks(api: String, owner: String, repo: String, sha: String) -> Result<Vec<Check>, String> {
    let u = api_base(&api)?;
    let t = token_for(&Keychain, &u)?;
    if sha.len() < 7 || !sha.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err("not a commit".into());
    }
    let v = call(&u, &t, Method::GET, &format!("{}/commits/{sha}/check-runs?per_page=100", repo_path(&owner, &repo)?), None).await?;
    let t2 = t.clone();
    Ok(checks_of(&v).into_iter().map(|mut c| {
        c.summary = redact(&c.summary, &[&t2]);
        c
    }).collect())
}

/// The last lines of a check's log: the Actions job log when there is one,
/// else the check run's own output text. Redacted.
pub fn tail(text: &str, lines: usize) -> String {
    let all: Vec<&str> = text.lines().collect();
    all[all.len().saturating_sub(lines)..].join("\n")
}

#[tauri::command]
pub async fn gh_check_log(api: String, owner: String, repo: String, id: u64) -> Result<String, String> {
    let u = api_base(&api)?;
    let t = token_for(&Keychain, &u)?;
    let rp = repo_path(&owner, &repo)?;
    // Actions job logs are plain text, behind a redirect (the token is not forwarded to another host).
    let r = client()?
        .get(format!("{}{rp}/actions/jobs/{id}/logs", base_key(&u)))
        .header("Accept", "application/vnd.github+json")
        .bearer_auth(&t)
        .send()
        .await;
    if let Ok(r) = r {
        if r.status().is_success() {
            let text = r.text().await.unwrap_or_default();
            if !text.trim().is_empty() {
                return Ok(redact(&tail(&text, 60), &[&t]));
            }
        }
    }
    let v = call(&u, &t, Method::GET, &format!("{rp}/check-runs/{id}"), None).await?;
    let out = ["/output/text", "/output/summary", "/output/title"].iter().find_map(|p| v.pointer(p).and_then(Value::as_str).filter(|s| !s.trim().is_empty())).unwrap_or("This check has no log text.");
    Ok(redact(&tail(out, 60), &[&t]))
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Comment {
    pub id: u64,
    pub path: String,
    pub line: Option<u64>,
    pub body: String,
    pub author: String,
    pub url: String,
}

pub fn comments_of(v: &Value) -> Vec<Comment> {
    v.as_array()
        .map(|a| {
            a.iter()
                .filter_map(|c| {
                    Some(Comment {
                        id: c.get("id")?.as_u64()?,
                        path: c.get("path").and_then(Value::as_str).unwrap_or_default().to_string(),
                        line: c.get("line").and_then(Value::as_u64).or_else(|| c.get("original_line").and_then(Value::as_u64)),
                        body: c.get("body").and_then(Value::as_str).unwrap_or_default().to_string(),
                        author: c.pointer("/user/login").and_then(Value::as_str).unwrap_or("someone").to_string(),
                        url: c.get("html_url").and_then(Value::as_str).unwrap_or_default().to_string(),
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

#[tauri::command]
pub async fn gh_comments(api: String, owner: String, repo: String, number: u64) -> Result<Vec<Comment>, String> {
    let u = api_base(&api)?;
    let t = token_for(&Keychain, &u)?;
    let v = call(&u, &t, Method::GET, &format!("{}/pulls/{number}/comments?per_page=100", repo_path(&owner, &repo)?), None).await?;
    Ok(comments_of(&v).into_iter().map(|mut c| {
        c.body = redact(&c.body, &[&t]);
        c
    }).collect())
}

#[derive(Serialize)]
pub struct Merged {
    pub merged: bool,
    pub sha: Option<String>,
    pub message: String,
}

/// Merges with `method` (merge, squash or rebase), only if the head is still `sha`.
#[tauri::command]
pub async fn gh_merge(api: String, owner: String, repo: String, number: u64, method: String, sha: String) -> Result<Merged, String> {
    let u = api_base(&api)?;
    let t = token_for(&Keychain, &u)?;
    if !matches!(method.as_str(), "merge" | "squash" | "rebase") {
        return Err("unknown merge method".into());
    }
    let v = call(&u, &t, Method::PUT, &format!("{}/pulls/{number}/merge", repo_path(&owner, &repo)?), Some(json!({"merge_method": method, "sha": sha}))).await?;
    Ok(Merged {
        merged: v.get("merged").and_then(Value::as_bool).unwrap_or(false),
        sha: v.get("sha").and_then(Value::as_str).map(str::to_string),
        message: v.get("message").and_then(Value::as_str).unwrap_or_default().to_string(),
    })
}

#[tauri::command]
pub async fn gh_delete_branch(api: String, owner: String, repo: String, branch: String) -> Result<(), String> {
    let u = api_base(&api)?;
    let t = token_for(&Keychain, &u)?;
    match call(&u, &t, Method::DELETE, &branch_path(&owner, &repo, &branch)?, None).await {
        Ok(_) => Ok(()),
        // Already gone (deleted on GitHub): fine.
        Err(e) if e.contains("422") || e.contains("Reference does not exist") => Ok(()),
        Err(e) => Err(e),
    }
}

/// The token and web host for a push to `api`'s GitHub, if a token is stored.
pub fn push_auth(api: &str) -> Result<Option<(String, String)>, String> {
    let u = api_base(api)?;
    Ok(Keychain.get(&github_account(&base_key(&u)))?.map(|t| (web_base(&u), t)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_branch_with_a_hash_is_not_cut_short() {
        // Cut at the #, the request would delete the branch nova/fix instead.
        assert_eq!(branch_path("o", "r", "nova/fix#2").unwrap(), "/repos/o/r/git/refs/heads/nova/fix%232");
        assert_eq!(branch_path("o", "r", "100%-done").unwrap(), "/repos/o/r/git/refs/heads/100%25-done");
        for bad in ["", "../x", "/x"] {
            assert!(branch_path("o", "r", bad).is_err());
        }
    }

    #[test]
    fn api_bases_are_checked() {
        assert!(api_base("https://api.github.com").is_ok());
        assert!(api_base("https://ghe.example.com/api/v3/").is_ok());
        assert!(api_base("http://127.0.0.1:5999").is_ok());
        assert!(api_base("http://api.github.com").is_err());
        assert!(api_base("https://user:pw@api.github.com").is_err());
        assert!(api_base("https://api.github.com?x=1").is_err());
        assert!(api_base("ftp://x").is_err());
    }

    #[test]
    fn web_hosts_follow_the_api_base() {
        assert_eq!(web_base(&api_base("https://api.github.com").unwrap()), "https://github.com");
        assert_eq!(web_base(&api_base("https://ghe.example.com/api/v3").unwrap()), "https://ghe.example.com");
        assert_eq!(web_base(&api_base("http://127.0.0.1:5999").unwrap()), "http://127.0.0.1:5999");
    }

    #[test]
    fn tokens_are_filed_per_api_base() {
        let s = crate::secrets::MemoryStore::default();
        let a = api_base("http://127.0.0.1:5999").unwrap();
        let b = api_base("https://api.github.com").unwrap();
        assert!(token_for(&s, &a).is_err());
        s.set(&github_account(&base_key(&a)), "tok-mock-123456").unwrap();
        assert_eq!(token_for(&s, &a).unwrap(), "tok-mock-123456");
        // A token saved for the mock is never sent to github.com.
        assert!(token_for(&s, &b).is_err());
    }

    #[test]
    fn parses_pull_requests_checks_and_comments() {
        let pr = pr_of(&json!({"number": 12, "html_url": "http://x/pull/12", "title": "Add rate limiting", "state": "open", "draft": true, "merged": false,
            "head": {"ref": "nova/rl", "sha": "abc1234"}, "base": {"ref": "main"}, "mergeable_state": "unstable"})).unwrap();
        assert_eq!((pr.number, pr.draft, pr.head_ref.as_str(), pr.base_ref.as_str()), (12, true, "nova/rl", "main"));
        let cs = checks_of(&json!({"check_runs": [
            {"id": 1, "name": "tests", "status": "completed", "conclusion": "failure", "output": {"title": "1 failed"}},
            {"id": 2, "name": "build", "status": "in_progress", "conclusion": null}]}));
        assert_eq!(cs.len(), 2);
        assert_eq!(cs[0].conclusion.as_deref(), Some("failure"));
        assert_eq!(cs[1].conclusion, None);
        let cm = comments_of(&json!([{"id": 9, "path": "src/login.rs", "line": 34, "body": "Use a const", "user": {"login": "reviewer"}}]));
        assert_eq!((cm[0].path.as_str(), cm[0].line, cm[0].author.as_str()), ("src/login.rs", Some(34), "reviewer"));
    }

    #[test]
    fn errors_never_carry_the_token() {
        let e = api_error(StatusCode::UNAUTHORIZED, r#"{"message":"Bad credentials"}"#);
        assert!(e.contains("401"));
        let leaked = redact("Could not reach GitHub: error sending request for url (http://127.0.0.1/?access_token=gho_abcdefghijklmnopqrstuvwx)", &["gho_abcdefghijklmnopqrstuvwx"]);
        assert!(!leaked.contains("gho_"));
    }

    #[test]
    fn names_and_tails() {
        assert!(repo_path("nova", "nova-api").is_ok());
        assert!(repo_path("../x", "y").is_err());
        assert!(repo_path("a b", "y").is_err());
        assert_eq!(tail("1\n2\n3\n4", 2), "3\n4");
        assert!(client_id_ok("Iv1.0123abcd") && !client_id_ok("") && !client_id_ok("a b"));
    }
}
