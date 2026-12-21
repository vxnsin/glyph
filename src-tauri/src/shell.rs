// windows explorer integration: "open with glyph" on files, folders and folder backgrounds,
// in the classic menu and, on windows 11, in the compact one (src/win11menu.rs).
// per user (HKCU\Software\Classes), no admin needed. the installer writes the same keys; this
// lets a portable or dev build switch it on and off from the settings page.

#[cfg(windows)]
const KEYS: [(&str, &str); 3] = [
    (r"Software\Classes\*\shell\glyph", "\"%1\""),
    (r"Software\Classes\Directory\shell\glyph", "\"%1\""),
    (r"Software\Classes\Directory\Background\shell\glyph", "\"%V\""),
];

#[cfg(windows)]
fn reg(args: &[&str]) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    let out = std::process::Command::new("reg")
        .args(args)
        .creation_flags(0x0800_0000) // CREATE_NO_WINDOW
        .output()
        .map_err(|e| e.to_string())?;
    if out.status.success() {
        Ok(())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
    }
}

#[tauri::command]
pub fn shell_integration(enable: bool) -> Result<(), String> {
    #[cfg(windows)]
    {
        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        let exe = exe.to_string_lossy().to_string();
        for (key, arg) in KEYS {
            let k = format!(r"HKCU\{key}");
            if enable {
                reg(&["add", &k, "/ve", "/d", "Open with glyph", "/f"])?;
                reg(&["add", &k, "/v", "Icon", "/d", &format!("\"{exe}\""), "/f"])?;
                reg(&["add", &format!(r"{k}\command"), "/ve", "/d", &format!("\"{exe}\" {arg}"), "/f"])?;
            } else {
                let _ = reg(&["delete", &k, "/f"]);
            }
        }
        if crate::win11menu::supported() {
            crate::win11menu::set(enable)?;
        }
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = enable;
        Err("only on windows for now".into())
    }
}

#[tauri::command]
pub fn shell_integration_state() -> bool {
    #[cfg(windows)]
    {
        reg(&["query", r"HKCU\Software\Classes\Directory\shell\glyph\command"]).is_ok()
    }
    #[cfg(not(windows))]
    {
        false
    }
}
