//! github: sign-in (oauth device flow or an existing `gh` login) and a proxy for the rest and graphql apis.
//! the token stays on this side: it lives in the os keychain and in memory, and the ui only ever sees results.

use crate::keychain;
use parking_lot::Mutex;
use serde_json::{json, Value};
use std::sync::OnceLock;

const API: &str = "https://api.github.com";
const SCOPES: &str = "repo read:org workflow";
const KEY: &str = "github";

#[derive(Clone)]
struct Token {
    value: String,
    source: &'static str,
}

static TOKEN: Mutex<Option<Token>> = Mutex::new(None);
static DEVICE: Mutex<Option<(String, String)>> = Mutex::new(None);

fn client() -> &'static reqwest::Client {
    static C: OnceLock<reqwest::Client> = OnceLock::new();
    C.get_or_init(|| {
        // reqwest's tls comes from the updater's rustls-no-provider, which needs a provider installed
        if rustls::crypto::CryptoProvider::get_default().is_none() {
            #[allow(deprecated)]
            let _ = rustls::crypto::ring::default_provider().install_default();
        }
        reqwest::Client::builder()
            .user_agent(concat!("glyph/", env!("CARGO_PKG_VERSION")))
            .build()
            .expect("http client")
    })
}

fn gh_cli_token() -> Option<String> {
    let exe = which::which("gh").ok()?;
    let mut cmd = std::process::Command::new(exe);
    cmd.args(["auth", "token", "--hostname", "github.com"]);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let out = cmd.output().ok()?;
    let t = String::from_utf8(out.stdout).ok()?.trim().to_string();
    (out.status.success() && !t.is_empty()).then_some(t)
}

async fn token(allow_cli: bool) -> Option<Token> {
    if let Some(t) = TOKEN.lock().clone() {
        return Some(t);
    }
    let found = tauri::async_runtime::spawn_blocking(move || {
        keychain::get(KEY).map(|value| Token { value, source: "keychain" }).or_else(|| {
            if allow_cli {
                gh_cli_token().map(|value| Token { value, source: "gh" })
            } else {
                None
            }
        })
    })
    .await
    .ok()
    .flatten()?;
    *TOKEN.lock() = Some(found.clone());
    Some(found)
}

fn message(status: u16, body: &str) -> String {
    let msg = serde_json::from_str::<Value>(body).ok().and_then(|v| v["message"].as_str().map(str::to_string));
    match (status, msg) {
        (401, _) => "github: not signed in (401)".into(),
        (_, Some(m)) => format!("github: {m} ({status})"),
        _ => format!("github: http {status}"),
    }
}

async fn send(method: &str, url: &str, body: Option<Value>, accept: Option<&str>, auth: Option<&str>) -> Result<(u16, String, String, Option<String>), String> {
    let m = reqwest::Method::from_bytes(method.as_bytes()).map_err(|e| e.to_string())?;
    let mut req = client()
        .request(m, url)
        .header("Accept", accept.unwrap_or("application/vnd.github+json"))
        .header("X-GitHub-Api-Version", "2022-11-28");
    if let Some(t) = auth {
        req = req.bearer_auth(t);
    }
    if let Some(b) = body {
        req = req.json(&b);
    }
    let res = req.send().await.map_err(|e| format!("github: {e}"))?;
    let status = res.status().as_u16();
    let ctype = res.headers().get("content-type").and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
    let link = res.headers().get("link").and_then(|v| v.to_str().ok()).map(str::to_string);
    let text = res.text().await.map_err(|e| e.to_string())?;
    Ok((status, ctype, text, link))
}

/// who is signed in, or null
#[tauri::command]
pub async fn gh_status(allow_cli: Option<bool>) -> Result<Value, String> {
    let Some(t) = token(allow_cli.unwrap_or(true)).await else {
        return Ok(Value::Null);
    };
    let (status, _, text, _) = send("GET", &format!("{API}/user"), None, None, Some(&t.value)).await?;
    if status == 401 {
        *TOKEN.lock() = None;
        return Ok(Value::Null);
    }
    if status >= 300 {
        return Err(message(status, &text));
    }
    let u: Value = serde_json::from_str(&text).map_err(|e| e.to_string())?;
    Ok(json!({"login": u["login"], "name": u["name"], "avatar": u["avatar_url"], "url": u["html_url"], "source": t.source}))
}

/// starts the device flow; the ui shows the code and opens the verification page
#[tauri::command]
pub async fn gh_device_start(client_id: Option<String>) -> Result<Value, String> {
    let id = client_id
        .filter(|s| !s.trim().is_empty())
        .or(option_env!("GLYPH_GITHUB_CLIENT_ID").map(str::to_string));
    let Some(id) = id else {
        return Err("no oauth app configured: set \"github.clientId\" in settings, or sign in with the gh cli".into());
    };
    let (status, _, text, _) = send(
        "POST",
        "https://github.com/login/device/code",
        Some(json!({"client_id": id, "scope": SCOPES})),
        Some("application/json"),
        None,
    )
    .await?;
    let v: Value = serde_json::from_str(&text).map_err(|_| message(status, &text))?;
    let Some(device) = v["device_code"].as_str() else {
        return Err(format!(
            "github: {}",
            v["error_description"].as_str().or(v["error"].as_str()).unwrap_or("device flow failed")
        ));
    };
    *DEVICE.lock() = Some((id, device.to_string()));
    Ok(json!({"code": v["user_code"], "url": v["verification_uri"], "interval": v["interval"], "expires": v["expires_in"]}))
}

/// one poll of the device flow: "pending", "slow_down" or "ok"
#[tauri::command]
pub async fn gh_device_poll() -> Result<String, String> {
    let Some((id, device)) = DEVICE.lock().clone() else {
        return Err("no sign-in in progress".into());
    };
    let body = json!({"client_id": id, "device_code": device, "grant_type": "urn:ietf:params:oauth:grant-type:device_code"});
    let (_, _, text, _) = send(
        "POST",
        "https://github.com/login/oauth/access_token",
        Some(body),
        Some("application/json"),
        None,
    )
    .await?;
    let v: Value = serde_json::from_str(&text).map_err(|e| e.to_string())?;
    if let Some(tok) = v["access_token"].as_str() {
        *DEVICE.lock() = None;
        let tok = tok.to_string();
        let stored = tok.clone();
        tauri::async_runtime::spawn_blocking(move || keychain::set(KEY, "github", &stored))
            .await
            .map_err(|e| e.to_string())??;
        *TOKEN.lock() = Some(Token {
            value: tok,
            source: "keychain",
        });
        return Ok("ok".into());
    }
    match v["error"].as_str() {
        Some("authorization_pending") => Ok("pending".into()),
        Some("slow_down") => Ok("slow_down".into()),
        Some(e) => {
            *DEVICE.lock() = None;
            Err(format!("github: {}", v["error_description"].as_str().unwrap_or(e)))
        }
        None => Err("github: unexpected answer".into()),
    }
}

/// takes the token of an existing `gh auth login` (not copied into the keychain)
#[tauri::command]
pub async fn gh_use_cli() -> Result<(), String> {
    let t = tauri::async_runtime::spawn_blocking(gh_cli_token).await.map_err(|e| e.to_string())?;
    let t = t.ok_or("the gh cli is not installed or not signed in (run gh auth login)")?;
    *TOKEN.lock() = Some(Token { value: t, source: "gh" });
    Ok(())
}

#[tauri::command]
pub async fn gh_sign_out() {
    *TOKEN.lock() = None;
    *DEVICE.lock() = None;
    let _ = tauri::async_runtime::spawn_blocking(|| keychain::delete(KEY)).await;
}

/// a rest call relative to api.github.com. json bodies come back parsed, anything else (diffs, logs) as text
#[tauri::command]
pub async fn gh_api(method: String, path: String, body: Option<Value>, accept: Option<String>) -> Result<Value, String> {
    if !path.starts_with('/') || path.starts_with("//") || path.contains("..") || path.contains('@') {
        return Err("bad api path".into());
    }
    let t = token(false).await.ok_or("github: not signed in")?;
    let (status, ctype, mut text, link) = send(&method, &format!("{API}{path}"), body, accept.as_deref(), Some(&t.value)).await?;
    if status >= 300 {
        return Err(message(status, &text));
    }
    let data = if ctype.contains("json") && !text.is_empty() {
        serde_json::from_str(&text).unwrap_or(Value::Null)
    } else {
        // job logs can be many megabytes; the end is where the failure is
        const MAX: usize = 600_000;
        if text.len() > MAX {
            let mut cut = text.len() - MAX;
            while !text.is_char_boundary(cut) {
                cut += 1;
            }
            text = format!("… (cut, last {} kb)\n{}", MAX / 1000, &text[cut..]);
        }
        Value::String(text)
    };
    Ok(json!({"status": status, "data": data, "link": link}))
}

#[tauri::command]
pub async fn gh_graphql(query: String, variables: Option<Value>) -> Result<Value, String> {
    let t = token(false).await.ok_or("github: not signed in")?;
    let body = json!({"query": query, "variables": variables.unwrap_or(json!({}))});
    let (status, _, text, _) = send("POST", &format!("{API}/graphql"), Some(body), None, Some(&t.value)).await?;
    if status >= 300 {
        return Err(message(status, &text));
    }
    let v: Value = serde_json::from_str(&text).map_err(|e| e.to_string())?;
    if let Some(errs) = v["errors"].as_array().filter(|e| !e.is_empty()) {
        return Err(format!("github: {}", errs[0]["message"].as_str().unwrap_or("graphql error")));
    }
    Ok(v["data"].clone())
}
