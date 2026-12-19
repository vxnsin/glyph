//! a few git commands for the source control view. only the subcommands listed here run;
//! anything that talks to a remote (push, pull) goes through the terminal so the user sees it.

use std::process::Command;

const ALLOWED: &[&str] = &["status", "log", "branch", "remote", "rev-parse", "add", "restore", "commit", "diff", "init"];

#[tauri::command]
pub fn git(root: String, args: Vec<String>) -> Result<String, String> {
    let sub = args.first().map(String::as_str).unwrap_or("");
    if !ALLOWED.contains(&sub) {
        return Err(format!("git {sub} is not allowed here"));
    }
    let exe = which::which("git").map_err(|_| "git was not found on PATH".to_string())?;
    let mut cmd = Command::new(exe);
    cmd.arg("-C").arg(&root).args(&args).env("GIT_TERMINAL_PROMPT", "0");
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
