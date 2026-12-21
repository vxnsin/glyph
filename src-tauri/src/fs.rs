//! file system commands for the tree and for loading extension assets.

use serde::Serialize;
use std::path::{Path, PathBuf};

#[derive(Serialize)]
pub struct Entry {
    pub name: String,
    pub path: String,
    pub dir: bool,
}

/// names the tree hides by default. kept short on purpose: anything more belongs in settings.
const HIDDEN: &[&str] = &[".git", "node_modules", "target", ".DS_Store"];

fn norm(p: &Path) -> String {
    p.to_string_lossy().replace('\\', "/")
}

#[tauri::command]
pub fn list_dir(path: String, show_hidden: Option<bool>) -> Result<Vec<Entry>, String> {
    let show_hidden = show_hidden.unwrap_or(false);
    let mut out: Vec<Entry> = std::fs::read_dir(&path)
        .map_err(|e| format!("{path}: {e}"))?
        .filter_map(|e| e.ok())
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().to_string();
            if !show_hidden && HIDDEN.contains(&name.as_str()) {
                return None;
            }
            let dir = e.file_type().map(|t| t.is_dir()).unwrap_or(false);
            Some(Entry { path: norm(&e.path()), name, dir })
        })
        .collect();
    out.sort_by(|a, b| b.dir.cmp(&a.dir).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase())));
    Ok(out)
}

#[tauri::command]
pub fn read_text(path: String) -> Result<String, String> {
    std::fs::read_to_string(&path).map_err(|e| format!("{path}: {e}"))
}

#[tauri::command]
pub fn read_bytes(path: String) -> Result<Vec<u8>, String> {
    std::fs::read(&path).map_err(|e| format!("{path}: {e}"))
}

#[tauri::command]
pub fn write_text(path: String, text: String) -> Result<(), String> {
    if let Some(parent) = Path::new(&path).parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    std::fs::write(&path, text).map_err(|e| format!("{path}: {e}"))
}

#[tauri::command]
pub fn create_file(path: String) -> Result<(), String> {
    if Path::new(&path).exists() {
        return Err(format!("{path} already exists"));
    }
    write_text(path, String::new())
}

#[tauri::command]
pub fn create_dir(path: String) -> Result<(), String> {
    std::fs::create_dir_all(&path).map_err(|e| format!("{path}: {e}"))
}

#[tauri::command]
pub fn rename_path(from: String, to: String) -> Result<(), String> {
    std::fs::rename(&from, &to).map_err(|e| format!("{from} -> {to}: {e}"))
}

#[tauri::command]
pub fn delete_path(path: String) -> Result<(), String> {
    let p = PathBuf::from(&path);
    let r = if p.is_dir() { std::fs::remove_dir_all(&p) } else { std::fs::remove_file(&p) };
    r.map_err(|e| format!("{path}: {e}"))
}

fn copy_into(from: &Path, to: &Path) -> std::io::Result<()> {
    if from.is_dir() {
        std::fs::create_dir_all(to)?;
        for e in std::fs::read_dir(from)? {
            let e = e?;
            copy_into(&e.path(), &to.join(e.file_name()))?;
        }
        Ok(())
    } else {
        std::fs::copy(from, to).map(|_| ())
    }
}

/// copies a file or a whole folder; never overwrites, and never into itself
#[tauri::command]
pub fn copy_path(from: String, to: String) -> Result<(), String> {
    let (src, dst) = (Path::new(&from), Path::new(&to));
    if dst.exists() {
        return Err(format!("{to} already exists"));
    }
    if dst.starts_with(src) {
        return Err("can't copy a folder into itself".into());
    }
    copy_into(src, dst).map_err(|e| format!("{from} -> {to}: {e}"))
}

#[tauri::command]
pub fn path_exists(path: String) -> bool {
    Path::new(&path).exists()
}

#[tauri::command]
pub fn is_dir(path: String) -> bool {
    Path::new(&path).is_dir()
}

/// walks a folder and returns relative file paths, for "go to file" in the palette.
/// stops at `limit` so a huge folder can't freeze the ui.
#[tauri::command]
pub fn list_files(root: String, limit: Option<usize>) -> Vec<String> {
    let limit = limit.unwrap_or(20_000);
    let root_p = PathBuf::from(&root);
    let mut out = Vec::new();
    let mut stack = vec![root_p.clone()];
    while let Some(dir) = stack.pop() {
        let Ok(rd) = std::fs::read_dir(&dir) else { continue };
        for e in rd.flatten() {
            let name = e.file_name().to_string_lossy().to_string();
            if HIDDEN.contains(&name.as_str()) {
                continue;
            }
            let path = e.path();
            if e.file_type().map(|t| t.is_dir()).unwrap_or(false) {
                stack.push(path);
            } else if let Ok(rel) = path.strip_prefix(&root_p) {
                out.push(norm(rel));
                if out.len() >= limit {
                    return out;
                }
            }
        }
    }
    out.sort();
    out
}

#[tauri::command]
pub fn home_dir() -> String {
    dirs::home_dir().map(|p| norm(&p)).unwrap_or_default()
}
