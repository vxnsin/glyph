//! installs a language server from src/lsp-catalog.json by running its steps one after another.
//! each step is an argv: "@/" paths point into ~/.glyph/servers, leading "env:K=V" items set
//! variables, "sys:curl" / "sys:tar" are the copies in System32 on windows (plain curl / tar elsewhere),
//! "mkdir", "chmod" (make a downloaded binary executable) and "rm" (uninstall) are done here.
//! output lines go to the web view as "lsp://install" events.

use crate::lsp::expand;
use serde_json::json;
use std::io::{BufRead, BufReader};
use std::process::{Command, Stdio};
use tauri::{AppHandle, Emitter};

fn program(name: &str) -> Result<std::path::PathBuf, String> {
    #[cfg(not(windows))]
    let name = name.strip_prefix("sys:").unwrap_or(name);
    #[cfg(windows)]
    if let Some(tool) = name.strip_prefix("sys:") {
        let root = std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".into());
        return Ok(std::path::Path::new(&root).join("System32").join(format!("{tool}.exe")));
    }
    let p = expand(name);
    if p.contains('/') || p.contains('\\') {
        return Ok(p.into());
    }
    // which finds npm.cmd and gem.cmd, Command::new alone wouldn't
    which::which(&p).map_err(|_| format!("{p} is not installed or not on PATH"))
}

fn run_step(app: &AppHandle, id: &str, step: &[String]) -> Result<(), String> {
    let say = |line: &str| {
        let _ = app.emit("lsp://install", json!({"id": id, "line": line}));
    };
    let split = step.iter().position(|a| !a.starts_with("env:")).ok_or("empty step")?;
    let (env, argv) = step.split_at(split);
    if argv[0] == "mkdir" {
        return std::fs::create_dir_all(expand(&argv[1])).map_err(|e| e.to_string());
    }
    if argv[0] == "rm" {
        return remove(&expand(&argv[1]));
    }
    if argv[0] == "chmod" {
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(expand(&argv[1]), std::fs::Permissions::from_mode(0o755)).map_err(|e| e.to_string())?;
        }
        return Ok(());
    }
    let exe = program(&argv[0])?;
    let args: Vec<String> = argv[1..].iter().map(|a| expand(a)).collect();
    say(&format!("› {} {}", argv[0].trim_start_matches("sys:"), args.join(" ")));
    let mut cmd = Command::new(&exe);
    cmd.args(&args).current_dir(crate::lsp::servers_dir()).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    for e in env {
        if let Some((k, v)) = e["env:".len()..].split_once('=') {
            cmd.env(k, expand(v));
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let mut child = cmd.spawn().map_err(|e| format!("{}: {e}", argv[0]))?;
    let err = child.stderr.take().map(|s| {
        let (app, id) = (app.clone(), id.to_string());
        std::thread::spawn(move || {
            for line in BufReader::new(s).lines().map_while(Result::ok) {
                let _ = app.emit("lsp://install", json!({"id": id, "line": line}));
            }
        })
    });
    if let Some(out) = child.stdout.take() {
        for line in BufReader::new(out).lines().map_while(Result::ok) {
            say(&line);
        }
    }
    if let Some(t) = err {
        let _ = t.join();
    }
    let status = child.wait().map_err(|e| e.to_string())?;
    if status.success() { Ok(()) } else { Err(format!("{} failed ({status})", argv[0].trim_start_matches("sys:"))) }
}

/// deletes a file or folder, but only inside ~/.glyph/servers. a go or cargo binary may carry .exe
fn remove(path: &str) -> Result<(), String> {
    let root = std::fs::canonicalize(crate::lsp::servers_dir()).map_err(|e| e.to_string())?;
    let candidates = [path.to_string(), format!("{path}.exe"), format!("{path}.cmd")];
    let Some(p) = candidates.iter().filter_map(|c| std::fs::canonicalize(c).ok()).next() else {
        return Ok(());
    };
    if !p.starts_with(&root) || p == root {
        return Err(format!("{} is outside the servers folder", p.display()));
    }
    if p.is_dir() { std::fs::remove_dir_all(&p) } else { std::fs::remove_file(&p) }.map_err(|e| format!("{}: {e}", p.display()))
}

/// which platform entry of the catalog applies here: "win", "mac" (apple silicon) or "macx" (intel)
#[tauri::command]
pub fn lsp_platform() -> &'static str {
    match (std::env::consts::OS, std::env::consts::ARCH) {
        ("macos", "aarch64") => "mac",
        ("macos", _) => "macx",
        _ => "win",
    }
}

#[tauri::command]
pub async fn lsp_install(app: AppHandle, id: String, steps: Vec<Vec<String>>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        std::fs::create_dir_all(crate::lsp::servers_dir()).map_err(|e| e.to_string())?;
        for step in &steps {
            run_step(&app, &id, step)?;
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}
