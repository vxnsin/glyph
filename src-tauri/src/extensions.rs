//! installed extensions live in ~/.glyph/extensions/<publisher>.<name>-<version>/.
//! a .vsix is a zip with the extension under `extension/`; we unpack that folder and nothing else.
//! built-in extensions ship in the repo's `extensions/` folder (or the bundle's resources).

use serde::Serialize;
use serde_json::Value;
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use tauri::{AppHandle, Manager};

#[derive(Serialize)]
pub struct Installed {
    pub id: String,
    pub path: String,
    pub builtin: bool,
    pub manifest: Value,
}

pub fn user_dir() -> PathBuf {
    dirs::home_dir().unwrap_or_else(|| PathBuf::from(".")).join(".glyph").join("extensions")
}

fn builtin_dir(app: &AppHandle) -> Option<PathBuf> {
    let dev = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../extensions");
    if dev.is_dir() {
        return Some(dev);
    }
    let res = app.path().resource_dir().ok()?.join("extensions");
    res.is_dir().then_some(res)
}

fn norm(p: &Path) -> String {
    p.to_string_lossy().replace('\\', "/")
}

fn scan(dir: &Path, builtin: bool, out: &mut Vec<Installed>) {
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    for e in rd.flatten() {
        let path = e.path();
        let Ok(text) = std::fs::read_to_string(path.join("package.json")) else { continue };
        let Ok(manifest) = serde_json::from_str::<Value>(&text) else { continue };
        let publisher = manifest["publisher"].as_str().unwrap_or("unknown");
        let name = manifest["name"].as_str().unwrap_or("unknown");
        let id = format!("{publisher}.{name}").to_lowercase();
        // keep only the newest copy of an id (folder names sort by version well enough here)
        if let Some(prev) = out.iter_mut().find(|x| x.id == id) {
            if prev.builtin && !builtin {
                *prev = Installed { id, path: norm(&path), builtin, manifest };
            }
            continue;
        }
        out.push(Installed { id, path: norm(&path), builtin, manifest });
    }
}

#[tauri::command]
pub fn ext_list(app: AppHandle) -> Vec<Installed> {
    let mut out = Vec::new();
    // user extensions first so they win over built-ins with the same id
    scan(&user_dir(), false, &mut out);
    if let Some(b) = builtin_dir(&app) {
        scan(&b, true, &mut out);
    }
    out.sort_by(|a, b| a.id.cmp(&b.id));
    out
}

#[tauri::command]
pub fn ext_dir() -> String {
    norm(&user_dir())
}

/// rejects zip entries that would escape the target folder
fn safe_rel(name: &str) -> Option<PathBuf> {
    let rel = name.strip_prefix("extension/")?;
    let p = PathBuf::from(rel);
    if p.components().all(|c| matches!(c, Component::Normal(_))) && !rel.is_empty() {
        Some(p)
    } else {
        None
    }
}

pub fn install_vsix(path: &Path) -> Result<String, String> {
    let file = std::fs::File::open(path).map_err(|e| format!("{}: {e}", path.display()))?;
    let mut zip = zip::ZipArchive::new(file).map_err(|e| format!("not a vsix: {e}"))?;
    let manifest: Value = {
        let mut f = zip.by_name("extension/package.json").map_err(|_| "vsix has no extension/package.json")?;
        let mut s = String::new();
        f.read_to_string(&mut s).map_err(|e| e.to_string())?;
        serde_json::from_str(&s).map_err(|e| format!("package.json: {e}"))?
    };
    let publisher = manifest["publisher"].as_str().unwrap_or("unknown");
    let name = manifest["name"].as_str().ok_or("package.json has no name")?;
    let version = manifest["version"].as_str().unwrap_or("0.0.0");
    let id = format!("{publisher}.{name}").to_lowercase();
    let base = user_dir();
    // remove older versions of the same extension
    if let Ok(rd) = std::fs::read_dir(&base) {
        for e in rd.flatten() {
            let n = e.file_name().to_string_lossy().to_lowercase();
            if n.starts_with(&format!("{id}-")) {
                let _ = std::fs::remove_dir_all(e.path());
            }
        }
    }
    let target = base.join(format!("{id}-{version}"));
    std::fs::create_dir_all(&target).map_err(|e| e.to_string())?;
    for i in 0..zip.len() {
        let mut f = zip.by_index(i).map_err(|e| e.to_string())?;
        let Some(rel) = safe_rel(f.name()) else { continue };
        let out = target.join(rel);
        if f.is_dir() {
            std::fs::create_dir_all(&out).map_err(|e| e.to_string())?;
            continue;
        }
        if let Some(p) = out.parent() {
            std::fs::create_dir_all(p).map_err(|e| e.to_string())?;
        }
        let mut w = std::fs::File::create(&out).map_err(|e| e.to_string())?;
        std::io::copy(&mut f, &mut w).map_err(|e| e.to_string())?;
    }
    Ok(id)
}

#[tauri::command]
pub fn ext_install_vsix(path: String) -> Result<String, String> {
    install_vsix(Path::new(&path))
}

#[tauri::command]
pub fn ext_uninstall(id: String) -> Result<(), String> {
    let id = id.to_lowercase();
    let rd = std::fs::read_dir(user_dir()).map_err(|e| e.to_string())?;
    let mut found = false;
    for e in rd.flatten() {
        if e.file_name().to_string_lossy().to_lowercase().starts_with(&format!("{id}-")) {
            std::fs::remove_dir_all(e.path()).map_err(|e| e.to_string())?;
            found = true;
        }
    }
    if found { Ok(()) } else { Err(format!("{id} is not installed (built-in extensions can't be removed)")) }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rejects_escaping_paths() {
        assert!(safe_rel("extension/package.json").is_some());
        assert!(safe_rel("extension/../evil").is_none());
        assert!(safe_rel("[Content_Types].xml").is_none());
        assert!(safe_rel("extension/").is_none());
    }
}
