//! the extension host is a separate node process (exthost/dist/host.js) that loads extension
//! code and provides the `vscode` module. rust only starts it and relays json lines:
//! host stdout -> "exthost://msg" event, web view -> stdin via `exthost_send`.
//! document events are sent from here directly, so the host always matches the rope.

use parking_lot::Mutex;
use serde_json::Value;
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Command, Stdio};
use tauri::{AppHandle, Emitter, Manager};

#[derive(Default)]
pub struct ExtHost {
    inner: Mutex<Option<(Child, ChildStdin)>>,
}

/// where host.js lives: next to the sources during development, in the resources when bundled
pub fn host_script(app: &AppHandle) -> Option<PathBuf> {
    let dev = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../exthost/dist/host.js");
    if dev.exists() {
        return Some(dev);
    }
    let res = app.path().resource_dir().ok()?.join("exthost/host.js");
    res.exists().then_some(res)
}

impl ExtHost {
    pub fn start(&self, app: AppHandle) -> Result<(), String> {
        let mut guard = self.inner.lock();
        if let Some((child, _)) = guard.as_mut() {
            if child.try_wait().ok().flatten().is_none() {
                return Ok(());
            }
        }
        let script = host_script(&app).ok_or("exthost/dist/host.js missing, run `npm run build:host`")?;
        let node = which::which("node").map_err(|_| "node was not found on PATH. the extension host needs Node.js 18 or newer")?;
        let mut cmd = Command::new(node);
        cmd.arg(script).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x0800_0000);
        }
        let mut child = cmd.spawn().map_err(|e| e.to_string())?;
        let stdin = child.stdin.take().ok_or("no stdin")?;
        let stdout = child.stdout.take().ok_or("no stdout")?;
        let stderr = child.stderr.take().ok_or("no stderr")?;
        let a = app.clone();
        std::thread::spawn(move || {
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                match serde_json::from_str::<Value>(&line) {
                    Ok(v) => {
                        let _ = a.emit("exthost://msg", v);
                    }
                    Err(_) => {
                        let _ = a.emit("exthost://log", line);
                    }
                }
            }
            let _ = a.emit("exthost://exit", ());
        });
        std::thread::spawn(move || {
            for line in BufReader::new(stderr).lines().map_while(Result::ok) {
                let _ = app.emit("exthost://log", line);
            }
        });
        *guard = Some((child, stdin));
        Ok(())
    }

    pub fn send(&self, msg: &Value) -> Result<(), String> {
        let mut guard = self.inner.lock();
        let (_, stdin) = guard.as_mut().ok_or("extension host is not running")?;
        let mut line = serde_json::to_vec(msg).map_err(|e| e.to_string())?;
        line.push(b'\n');
        stdin.write_all(&line).and_then(|_| stdin.flush()).map_err(|e| e.to_string())
    }

    /// fire and forget: the host may not be running yet, that's fine
    pub fn notify(&self, method: &str, params: Value) {
        let _ = self.send(&serde_json::json!({"method": method, "params": params}));
    }

    pub fn stop(&self) {
        if let Some((mut child, _)) = self.inner.lock().take() {
            let _ = child.kill();
        }
    }
}
