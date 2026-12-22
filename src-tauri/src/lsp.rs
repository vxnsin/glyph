//! a small language server client: json-rpc over stdio with content-length framing.
//! one server process per language id. diagnostics go to the web view as events,
//! completion / hover / definition are plain requests the web view makes.

use crate::docs::{Docs, LspChange};
use parking_lot::Mutex;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicI64, Ordering};
use std::sync::mpsc::{channel, Sender};
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Emitter};

type Reply = Result<Value, Value>;

pub struct Server {
    pub language: String,
    stdin: Mutex<ChildStdin>,
    child: Mutex<Child>,
    next: AtomicI64,
    pending: Mutex<HashMap<i64, Sender<Reply>>>,
    pub capabilities: Mutex<Value>,
    /// last stderr lines, used as the error when the server dies
    stderr_tail: Mutex<Vec<String>>,
    /// set by Lsp::stop so the exit isn't reported as a crash
    stopped: AtomicBool,
}

#[derive(Default)]
pub struct Lsp {
    pub servers: Mutex<HashMap<String, Arc<Server>>>,
}

pub fn path_to_uri(path: &str) -> String {
    let p = path.replace('\\', "/");
    let mut out = String::from("file://");
    if !p.starts_with('/') {
        out.push('/');
    }
    for b in p.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'/' | b'-' | b'_' | b'.' | b'~' | b':' => out.push(b as char),
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

pub fn uri_to_path(uri: &str) -> String {
    let s = uri.strip_prefix("file://").unwrap_or(uri);
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(v) = u8::from_str_radix(&s[i + 1..i + 3], 16) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    let mut p = String::from_utf8_lossy(&out).to_string();
    // "/c:/x" -> "c:/x" on windows, and normalise the drive letter to upper case
    let b = p.as_bytes();
    if b.len() > 2 && b[0] == b'/' && b[2] == b':' {
        p = p[1..].to_string();
    }
    if p.len() > 1 && p.as_bytes()[1] == b':' {
        p = p[..1].to_uppercase() + &p[1..];
    }
    p
}

fn write_msg(stdin: &mut ChildStdin, msg: &Value) -> std::io::Result<()> {
    let body = serde_json::to_vec(msg)?;
    write!(stdin, "Content-Length: {}\r\n\r\n", body.len())?;
    stdin.write_all(&body)?;
    stdin.flush()
}

impl Server {
    pub fn notify(&self, method: &str, params: Value) {
        let _ = write_msg(&mut self.stdin.lock(), &json!({"jsonrpc":"2.0","method":method,"params":params}));
    }

    pub fn request(&self, method: &str, params: Value, timeout: Duration) -> Reply {
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = channel();
        self.pending.lock().insert(id, tx);
        if let Err(e) = write_msg(&mut self.stdin.lock(), &json!({"jsonrpc":"2.0","id":id,"method":method,"params":params})) {
            self.pending.lock().remove(&id);
            return Err(json!(e.to_string()));
        }
        match rx.recv_timeout(timeout) {
            Ok(r) => r,
            Err(_) => {
                self.pending.lock().remove(&id);
                self.notify("$/cancelRequest", json!({"id": id}));
                Err(json!(format!("{method} timed out")))
            }
        }
    }

    fn respond(&self, id: Value, result: Value) {
        let _ = write_msg(&mut self.stdin.lock(), &json!({"jsonrpc":"2.0","id":id,"result":result}));
    }

    /// 1 = full text, 2 = incremental (lsp TextDocumentSyncKind)
    fn sync_kind(&self) -> i64 {
        let caps = self.capabilities.lock();
        let s = &caps["textDocumentSync"];
        s.as_i64().or_else(|| s["change"].as_i64()).unwrap_or(1)
    }

    pub fn did_open(&self, path: &str, language: &str, version: i32, text: &str) {
        self.notify(
            "textDocument/didOpen",
            json!({"textDocument":{"uri":path_to_uri(path),"languageId":language,"version":version,"text":text}}),
        );
    }

    pub fn did_change(&self, path: &str, version: i32, changes: &[LspChange], full: impl FnOnce() -> String) {
        let content: Vec<Value> = if self.sync_kind() == 2 {
            changes
                .iter()
                .map(|c| json!({"range":{"start":{"line":c.start.0,"character":c.start.1},"end":{"line":c.end.0,"character":c.end.1}},"text":c.text}))
                .collect()
        } else {
            vec![json!({"text": full()})]
        };
        self.notify("textDocument/didChange", json!({"textDocument":{"uri":path_to_uri(path),"version":version},"contentChanges":content}));
    }

    pub fn shutdown(&self) {
        let _ = self.request("shutdown", Value::Null, Duration::from_secs(2));
        self.notify("exit", Value::Null);
        let _ = self.child.lock().kill();
    }
}

/// the line that names the error if there is one, else the last three
fn last_words(lines: &[String]) -> String {
    let lines: Vec<&str> = lines.iter().map(String::as_str).filter(|l| !l.is_empty()).collect();
    let named = |l: &&&str| {
        let head = l.split(':').next().unwrap_or("");
        l.contains(": ") && (head.contains("Error") || head.contains("Exception") || head.eq_ignore_ascii_case("error"))
    };
    match lines.iter().find(named) {
        Some(l) => l.to_string(),
        None => lines[lines.len().saturating_sub(3)..].join(" / "),
    }
}

fn read_loop(app: AppHandle, server: Arc<Server>, stdout: impl Read) {
    let mut r = BufReader::new(stdout);
    loop {
        let mut len = 0usize;
        loop {
            let mut line = String::new();
            match r.read_line(&mut line) {
                Ok(0) | Err(_) => {
                    if !server.stopped.load(Ordering::Relaxed) && !server.language.starts_with("probe:") {
                        let _ = app.emit("lsp://exit", &server.language);
                    }
                    // fail whatever is still waiting instead of letting it time out
                    std::thread::sleep(Duration::from_millis(150));
                    let why = last_words(&server.stderr_tail.lock());
                    let msg = if why.is_empty() { "language server exited".to_string() } else { format!("language server exited: {why}") };
                    for (_, tx) in server.pending.lock().drain() {
                        let _ = tx.send(Err(json!(msg)));
                    }
                    return;
                }
                Ok(_) => {}
            }
            let line = line.trim();
            if line.is_empty() {
                break;
            }
            if let Some(v) = line.strip_prefix("Content-Length:") {
                len = v.trim().parse().unwrap_or(0);
            }
        }
        let mut body = vec![0u8; len];
        if r.read_exact(&mut body).is_err() {
            return;
        }
        let Ok(msg) = serde_json::from_slice::<Value>(&body) else { continue };
        let method = msg["method"].as_str();
        match (msg.get("id"), method) {
            // response to one of our requests
            (Some(id), None) => {
                if let Some(id) = id.as_i64() {
                    if let Some(tx) = server.pending.lock().remove(&id) {
                        let reply = match msg.get("error") {
                            Some(e) => Err(e.clone()),
                            None => Ok(msg.get("result").cloned().unwrap_or(Value::Null)),
                        };
                        let _ = tx.send(reply);
                    }
                }
            }
            // request from the server: answer the common ones with harmless defaults
            (Some(id), Some(m)) => {
                let result = match m {
                    "workspace/configuration" => {
                        let n = msg["params"]["items"].as_array().map(|a| a.len()).unwrap_or(0);
                        Value::Array(vec![Value::Null; n])
                    }
                    "workspace/workspaceFolders" => Value::Null,
                    _ => Value::Null,
                };
                server.respond(id.clone(), result);
                let _ = app.emit("lsp://request", json!({"language": server.language, "method": m}));
            }
            (None, Some("textDocument/publishDiagnostics")) => {
                let mut p = msg["params"].clone();
                if let Some(uri) = p["uri"].as_str() {
                    p["path"] = json!(uri_to_path(uri));
                }
                p["language"] = json!(server.language);
                let _ = app.emit("lsp://diagnostics", p);
            }
            (None, Some(m)) => {
                let _ = app.emit("lsp://notification", json!({"language": server.language, "method": m, "params": msg["params"]}));
            }
            _ => {}
        }
    }
}

impl Lsp {
    pub fn get(&self, language: &str) -> Option<Arc<Server>> {
        self.servers.lock().get(language).cloned()
    }

    /// spawns the server, runs initialize and sends didOpen for documents that are already open.
    pub fn start(
        &self,
        app: AppHandle,
        docs: &Docs,
        language: &str,
        command: &str,
        args: &[String],
        root: Option<&str>,
        init_options: Option<Value>,
    ) -> Result<Value, String> {
        if let Some(s) = self.get(language) {
            return Ok(s.capabilities.lock().clone());
        }
        let exe = find_server(command).ok_or_else(|| format!("language server not found: {command} (not on PATH or in {})", servers_dir().display()))?;
        let mut cmd = Command::new(exe);
        cmd.args(args.iter().map(|a| expand(a))).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
        if let Some(r) = root {
            cmd.current_dir(r);
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        }
        let mut child = cmd.spawn().map_err(|e| format!("{command}: {e}"))?;
        let stdin = child.stdin.take().ok_or("no stdin")?;
        let stdout = child.stdout.take().ok_or("no stdout")?;
        let stderr = child.stderr.take();
        let server = Arc::new(Server {
            language: language.to_string(),
            stdin: Mutex::new(stdin),
            child: Mutex::new(child),
            next: AtomicI64::new(1),
            pending: Mutex::new(HashMap::new()),
            capabilities: Mutex::new(Value::Null),
            stderr_tail: Mutex::new(Vec::new()),
            stopped: AtomicBool::new(false),
        });
        {
            let (app, server) = (app.clone(), server.clone());
            std::thread::spawn(move || read_loop(app, server, stdout));
        }
        if let Some(err) = stderr {
            let (app, lang, server) = (app.clone(), language.to_string(), server.clone());
            std::thread::spawn(move || {
                for line in BufReader::new(err).lines().map_while(Result::ok) {
                    {
                        let mut t = server.stderr_tail.lock();
                        t.push(line.trim().to_string());
                        if t.len() > 40 { t.remove(0); }
                    }
                    let _ = app.emit("lsp://log", json!({"language": lang, "line": line}));
                }
            });
        }
        let root_uri = root.map(path_to_uri);
        let mut params = json!({
            "processId": std::process::id(),
            "clientInfo": {"name": "glyph", "version": env!("CARGO_PKG_VERSION")},
            "rootUri": root_uri,
            "workspaceFolders": root.map(|r| json!([{"uri": path_to_uri(r), "name": r.rsplit('/').next().unwrap_or(r)}])),
            "capabilities": {
                "general": {"positionEncodings": ["utf-16"]},
                "textDocument": {
                    "synchronization": {"didSave": true, "dynamicRegistration": false},
                    "completion": {"completionItem": {"snippetSupport": true, "documentationFormat": ["markdown", "plaintext"]}},
                    "hover": {"contentFormat": ["markdown", "plaintext"]},
                    "definition": {},
                    "publishDiagnostics": {"relatedInformation": false}
                },
                "workspace": {"configuration": true, "workspaceFolders": true},
                "window": {"workDoneProgress": false}
            }
        });
        if let Some(o) = init_options {
            params["initializationOptions"] = o;
        }
        let init = server.request("initialize", params, Duration::from_secs(if language.starts_with("probe:") { 20 } else { 30 })).map_err(|e| {
            server.stopped.store(true, Ordering::Relaxed);
            let _ = server.child.lock().kill();
            format!("initialize failed: {}", e.as_str().map(str::to_string).unwrap_or_else(|| e["message"].as_str().map(str::to_string).unwrap_or_else(|| e.to_string())))
        })?;
        *server.capabilities.lock() = init["capabilities"].clone();
        server.notify("initialized", json!({}));
        for (path, d) in docs.map.lock().iter() {
            if d.language == language {
                server.did_open(path, language, d.version, &d.rope.to_string());
            }
        }
        self.servers.lock().insert(language.to_string(), server.clone());
        Ok(init["capabilities"].clone())
    }

    pub fn stop(&self, language: &str) {
        let s = self.servers.lock().remove(language);
        if let Some(s) = s {
            s.stopped.store(true, Ordering::Relaxed);
            s.shutdown();
        }
    }

    pub fn stop_all(&self) {
        let all: Vec<_> = self.servers.lock().drain().map(|(_, s)| s).collect();
        for s in all {
            s.shutdown();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn last_words_picks_the_error() {
        let l = |s: &[&str]| s.iter().map(|x| x.to_string()).collect::<Vec<_>>();
        assert_eq!(last_words(&l(&["node:internal/x:766", "throw e;", "", "Error: Cannot find module 'a'", "at b", "Node.js v24"])), "Error: Cannot find module 'a'");
        assert_eq!(last_words(&l(&["a", "b", "c", "d"])), "b / c / d");
        assert_eq!(last_words(&[]), "");
    }
    #[test]
    fn uri_roundtrip() {
        let p = "C:/Users/me/my project/a.rs";
        let u = path_to_uri(p);
        assert_eq!(u, "file:///C:/Users/me/my%20project/a.rs");
        assert_eq!(uri_to_path(&u), p);
        assert_eq!(uri_to_path("file:///c%3A/x/y.rs"), "C:/x/y.rs");
    }
}

/// language servers installed from the settings page live here (npm --prefix)
pub fn servers_dir() -> std::path::PathBuf {
    crate::glyph_home().join("servers")
}

/// "@/x" means ~/.glyph/servers/x (paths in the server catalog and its install steps)
pub fn expand(arg: &str) -> String {
    match arg.strip_prefix("@/") {
        Some(rest) => servers_dir().join(rest).to_string_lossy().replace('\\', "/"),
        None => arg.to_string(),
    }
}

/// rustup puts a rust-analyzer proxy into ~/.cargo/bin even when the component isn't installed
fn missing_rustup_component(p: &std::path::Path) -> bool {
    let Some(stem) = p.file_stem().and_then(|s| s.to_str()) else { return false };
    if !matches!(stem, "rust-analyzer" | "rustfmt" | "cargo-clippy") || !p.parent().is_some_and(|d| d.ends_with(".cargo/bin")) {
        return false;
    }
    let mut cmd = std::process::Command::new("rustup");
    cmd.args(["which", stem]).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    cmd.status().is_ok_and(|s| !s.success())
}

/// "@/" paths as they are or with a windows extension, else PATH, then ~/.glyph/servers/node_modules/.bin
pub fn find_server(command: &str) -> Option<std::path::PathBuf> {
    if command.starts_with("@/") {
        let p = expand(command);
        // npm puts a shell script without extension next to the .cmd, which windows can't start
        return [".exe", ".cmd", ".bat", ""].iter().map(|e| std::path::PathBuf::from(format!("{p}{e}"))).find(|p| p.is_file());
    }
    if let Ok(p) = which::which(command) {
        return (!missing_rustup_component(&p)).then_some(p);
    }
    let bin = servers_dir().join("node_modules").join(".bin");
    let cwd = std::env::current_dir().ok()?;
    which::which_in(command, Some(bin), cwd).ok()
}

/// find_server for many commands: lists every PATH folder once instead of probing each name in each folder
pub fn find_servers(commands: &[String]) -> Vec<bool> {
    let path = std::env::var_os("PATH").unwrap_or_default();
    let mut dirs: Vec<_> = std::env::split_paths(&path).collect();
    dirs.push(servers_dir().join("node_modules").join(".bin"));
    let names: std::collections::HashSet<String> = dirs
        .iter()
        .filter_map(|d| std::fs::read_dir(d).ok())
        .flat_map(|d| d.flatten())
        .map(|f| f.file_name().to_string_lossy().to_lowercase())
        .collect();
    let there = |c: &str| {
        let c = c.to_lowercase();
        ["", ".exe", ".cmd", ".bat", ".com"].iter().any(|e| names.contains(&format!("{c}{e}")))
    };
    commands.iter().map(|c| (c.contains(['/', '\\']) || there(c)) && find_server(c).is_some()).collect()
}
