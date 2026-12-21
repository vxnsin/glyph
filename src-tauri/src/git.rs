//! a few git commands for the source control and github views. only the subcommands listed here run,
//! off the main thread. push and pull go through the terminal so the user sees them; fetch runs here
//! (checking out a pull request) and fails instead of prompting.

use std::process::Command;

const ALLOWED: &[&str] = &[
    "status",
    "log",
    "branch",
    "remote",
    "rev-parse",
    "add",
    "restore",
    "commit",
    "diff",
    "init",
    "blame",
    "show",
    "fetch",
    "switch",
    "rev-list",
    "for-each-ref",
    "merge-base",
];

#[tauri::command]
pub async fn git(root: String, args: Vec<String>) -> Result<String, String> {
    let sub = args.first().map(String::as_str).unwrap_or("");
    if !ALLOWED.contains(&sub) {
        return Err(format!("git {sub} is not allowed here"));
    }
    tauri::async_runtime::spawn_blocking(move || run(&root, &args))
        .await
        .map_err(|e| e.to_string())?
}

fn run(root: &str, args: &[String]) -> Result<String, String> {
    let exe = which::which("git").map_err(|_| "git was not found on PATH".to_string())?;
    let mut cmd = Command::new(exe);
    cmd.arg("-C").arg(root).args(args).env("GIT_TERMINAL_PROMPT", "0");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let out = cmd.output().map_err(|e| e.to_string())?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).to_string())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
    }
}
