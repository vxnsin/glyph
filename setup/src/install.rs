use std::collections::HashSet;
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use windows_sys::Win32::UI::Shell::{FOLDERID_Desktop, FOLDERID_Programs};

use crate::pak;
use crate::win::{self, Key};

pub const VERSION: &str = match option_env!("GLYPH_VERSION") {
    Some(v) => v,
    None => "0.0.0",
};
// "Rust source:rs,toml;Text file:md,txt" from bundle.fileAssociations in tauri.conf.json
const ASSOC: &str = match option_env!("GLYPH_ASSOC") {
    Some(v) => v,
    None => "",
};
const EXE: &str = "glyph.exe";
const MANIFEST: &str = ".glyph-files";
const UNINSTALL_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Uninstall\glyph";
// same keys the tauri nsis installer used (manufacturer from the dev.vensin.glyph identifier)
const APP_KEY: &str = r"Software\vensin\glyph";
const SHELL_KEYS: [(&str, &str); 3] = [
    (r"Software\Classes\*\shell\glyph", "%1"),
    (r"Software\Classes\Directory\shell\glyph", "%1"),
    (r"Software\Classes\Directory\Background\shell\glyph", "%V"),
];

#[derive(Clone, Copy)]
pub struct Opts {
    pub desktop: bool,
    pub explorer: bool,
    pub assoc: bool,
}

impl Opts {
    fn bits(self) -> u32 {
        self.desktop as u32 | (self.explorer as u32) << 1 | (self.assoc as u32) << 2
    }
    pub fn saved() -> Opts {
        let b = win::hkcu(APP_KEY).and_then(|k| k.get_dword("Options")).unwrap_or(7);
        Opts { desktop: b & 1 != 0, explorer: b & 2 != 0, assoc: b & 4 != 0 }
    }
}

pub enum Ev<'a> {
    Step(&'a str),
    File(f32, &'a str),
}

pub fn default_dir() -> PathBuf {
    if let Some(d) = win::hkcu(APP_KEY).and_then(|k| k.get("")).filter(|d| !d.is_empty()) {
        return PathBuf::from(d);
    }
    let local = std::env::var_os("LOCALAPPDATA").map(PathBuf::from).unwrap_or_else(|| PathBuf::from(r"C:\glyph"));
    local.join("glyph")
}

pub fn installed_version() -> Option<String> {
    win::hkcu(UNINSTALL_KEY)?.get("DisplayVersion")
}

// a running exe can be read but not opened for writing
pub fn is_running(dir: &Path) -> bool {
    match fs::OpenOptions::new().write(true).open(dir.join(EXE)) {
        Err(e) => e.raw_os_error() == Some(32),
        Ok(_) => false,
    }
}

fn start_menu_lnk() -> Option<PathBuf> {
    win::known_folder(&FOLDERID_Programs).map(|p| p.join("glyph.lnk"))
}

fn desktop_lnk() -> Option<PathBuf> {
    win::known_folder(&FOLDERID_Desktop).map(|p| p.join("glyph.lnk"))
}

fn assoc_groups() -> impl Iterator<Item = (String, &'static str, Vec<&'static str>)> {
    ASSOC.split(';').filter_map(|g| {
        let (name, exts) = g.split_once(':')?;
        let slug: String = name
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() { c.to_ascii_lowercase() } else { '-' })
            .collect::<String>()
            .split('-')
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>()
            .join("-");
        Some((format!("glyph.{slug}"), name, exts.split(',').collect()))
    })
}

fn read_manifest(dir: &Path) -> Vec<String> {
    fs::read_to_string(dir.join(MANIFEST))
        .map(|s| s.lines().filter(|l| !l.is_empty()).map(str::to_string).collect())
        .unwrap_or_default()
}

fn clean_leftovers(dir: &Path) {
    let Ok(rd) = fs::read_dir(dir) else { return };
    for e in rd.flatten() {
        let p = e.path();
        if p.is_dir() {
            clean_leftovers(&p);
        } else if p.extension().is_some_and(|x| x == "glyph-old" || x == "glyph-new") {
            let _ = fs::remove_file(p);
        }
    }
}

// write next to the target, then swap; a file that is in use is moved aside first
fn put(path: &Path, data: &[u8]) -> Result<(), String> {
    if let Some(p) = path.parent() {
        fs::create_dir_all(p).map_err(|e| format!("{}: {e}", p.display()))?;
    }
    let tmp = path.with_extension(format!("{}glyph-new", ext_prefix(path)));
    fs::write(&tmp, data).map_err(|e| format!("{}: {e}", path.display()))?;
    if fs::rename(&tmp, path).is_ok() {
        return Ok(());
    }
    let old = path.with_extension(format!("{}glyph-old", ext_prefix(path)));
    let _ = fs::remove_file(&old);
    fs::rename(path, &old)
        .and_then(|_| fs::rename(&tmp, path))
        .map_err(|e| {
            let _ = fs::remove_file(&tmp);
            format!("{}: {e}", path.display())
        })
}

fn ext_prefix(p: &Path) -> String {
    p.extension().map(|e| format!("{}.", e.to_string_lossy())).unwrap_or_default()
}

fn remove_empty_dirs(dir: &Path, path: &Path) {
    let mut p = path.parent();
    while let Some(d) = p {
        if d == dir || !d.starts_with(dir) || fs::remove_dir(d).is_err() {
            break;
        }
        p = d.parent();
    }
}

// the windows 11 menu package lives in glyph.exe --shell-menu (src-tauri/src/win11menu.rs). only glyph
// builds that ship glyph_shell.dll know the flag; older ones would just start the editor.
fn shell_menu(dir: &Path, mode: &str) {
    if dir.join("glyph_shell.dll").exists() {
        let _ = std::process::Command::new(dir.join(EXE)).args(["--shell-menu", mode]).status();
    }
}

pub fn install(dir: &Path, opts: Opts, update: bool, ev: &dyn Fn(Ev)) -> Result<(), String> {
    let entries = pak::entries()?;
    ev(Ev::Step(&format!("target {}", dir.display())));
    fs::create_dir_all(dir).map_err(|e| format!("can't create {}: {e}", dir.display()))?;

    if is_running(dir) {
        ev(Ev::Step("waiting for glyph to close"));
        let t = Instant::now();
        while is_running(dir) && t.elapsed() < Duration::from_secs(20) {
            std::thread::sleep(Duration::from_millis(250));
        }
    }
    clean_leftovers(dir);
    // explorer may hold glyph_shell.dll; dropping the package lets go of it
    shell_menu(dir, "pause");

    let old: HashSet<String> = read_manifest(dir).into_iter().collect();
    let total: u64 = entries.iter().map(|e| e.size).sum::<u64>().max(1);
    let mut done = 0u64;
    ev(Ev::Step(&format!("unpacking {} files", entries.len())));
    for e in &entries {
        ev(Ev::File(done as f32 / total as f32, e.path));
        put(&dir.join(e.path), &e.unpack()?)?;
        done += e.size;
    }
    ev(Ev::File(1.0, ""));

    let new: HashSet<&str> = entries.iter().map(|e| e.path).collect();
    for stale in old.iter().filter(|p| !new.contains(p.as_str())) {
        let p = dir.join(stale);
        if fs::remove_file(&p).is_ok() {
            remove_empty_dirs(dir, &p);
        }
    }
    let mut list: Vec<&str> = entries.iter().map(|e| e.path).collect();
    list.sort();
    fs::write(dir.join(MANIFEST), list.join("\n")).map_err(|e| e.to_string())?;

    let un = dir.join("uninstall.exe");
    if std::env::current_exe().ok().as_deref() != Some(un.as_path()) {
        put(&un, pak::stub())?;
    }

    ev(Ev::Step("writing registry entries"));
    let exe = dir.join(EXE);
    let exe_s = exe.display().to_string();
    let size_kb = (total / 1024) as u32;
    let k = Key::create(UNINSTALL_KEY)?;
    k.set("DisplayName", "glyph")?;
    k.set("DisplayIcon", &format!("\"{exe_s}\""))?;
    k.set("DisplayVersion", VERSION)?;
    k.set("Publisher", "vensin")?;
    k.set("URLInfoAbout", "https://github.com/vxnsin/glyph")?;
    k.set("InstallLocation", &dir.display().to_string())?;
    k.set("UninstallString", &format!("\"{}\"", un.display()))?;
    k.set("QuietUninstallString", &format!("\"{}\" /S", un.display()))?;
    k.set_dword("NoModify", 1)?;
    k.set_dword("NoRepair", 1)?;
    k.set_dword("EstimatedSize", size_kb)?;
    let k = Key::create(APP_KEY)?;
    k.set("", &dir.display().to_string())?;
    k.set_dword("Options", opts.bits())?;

    if opts.explorer {
        ev(Ev::Step("adding \"open with glyph\" to the explorer menu"));
        for (key, arg) in SHELL_KEYS {
            let k = Key::create(key)?;
            k.set("", "Open with glyph")?;
            k.set("Icon", &format!("\"{exe_s}\""))?;
            Key::create(&format!(r"{key}\command"))?.set("", &format!("\"{exe_s}\" \"{arg}\""))?;
        }
        if dir.join("glyph-shell.msix").exists() {
            ev(Ev::Step("adding it to the windows 11 menu (asks for admin once)"));
            shell_menu(dir, "on");
        }
    } else {
        shell_menu(dir, "off");
        SHELL_KEYS.iter().for_each(|(k, _)| win::delete_tree(k));
    }

    if opts.assoc {
        ev(Ev::Step("registering file types"));
        for (progid, name, exts) in assoc_groups() {
            Key::create(&format!(r"Software\Classes\{progid}"))?.set("", name)?;
            Key::create(&format!(r"Software\Classes\{progid}\DefaultIcon"))?.set("", &format!("\"{exe_s}\",0"))?;
            Key::create(&format!(r"Software\Classes\{progid}\shell"))?.set("", "open")?;
            Key::create(&format!(r"Software\Classes\{progid}\shell\open"))?.set("", "Open with glyph")?;
            Key::create(&format!(r"Software\Classes\{progid}\shell\open\command"))?
                .set("", &format!("\"{exe_s}\" \"%1\""))?;
            for ext in exts {
                let k = Key::create(&format!(r"Software\Classes\.{ext}"))?;
                match k.get("") {
                    Some(cur) if cur == progid => {}
                    Some(cur) if !cur.is_empty() => k.set("glyph_backup", &cur)?,
                    _ => {}
                }
                k.set("", &progid)?;
                Key::create(&format!(r"Software\Classes\.{ext}\OpenWithProgids"))?.set(&progid, "")?;
            }
        }
    } else {
        unassociate();
    }

    ev(Ev::Step("creating shortcuts"));
    if let Some(l) = start_menu_lnk() {
        win::shortcut(&l, &exe, "glyph code editor")?;
    }
    if let Some(l) = desktop_lnk() {
        // an update keeps the desktop as the user left it
        if opts.desktop && (!update || l.exists()) {
            win::shortcut(&l, &exe, "glyph code editor")?;
        } else if !opts.desktop {
            let _ = fs::remove_file(l);
        }
    }
    win::notify_assoc_changed();
    ev(Ev::Step(&format!("glyph {VERSION} installed")));
    Ok(())
}

fn unassociate() {
    for (progid, _, exts) in assoc_groups() {
        for ext in exts {
            let path = format!(r"Software\Classes\.{ext}");
            if let Some(k) = win::hkcu(&path) {
                if k.get("").as_deref() == Some(progid.as_str()) {
                    match k.get("glyph_backup") {
                        Some(b) => { let _ = k.set("", &b); }
                        None => k.delete_value(""),
                    }
                }
                k.delete_value("glyph_backup");
            }
            if let Some(k) = win::hkcu(&format!(r"{path}\OpenWithProgids")) {
                k.delete_value(&progid);
            }
        }
        win::delete_tree(&format!(r"Software\Classes\{progid}"));
    }
}

pub fn uninstall(dir: &Path, wipe: bool, ev: &dyn Fn(Ev)) -> Result<(), String> {
    let mut files = read_manifest(dir);
    if files.is_empty() {
        files = [EXE, "WebView2Loader.dll"].map(String::from).to_vec();
        for sub in ["exthost", "extensions"] {
            if dir.join(sub).is_dir() {
                let _ = fs::remove_dir_all(dir.join(sub));
            }
        }
    }
    shell_menu(dir, "off");
    ev(Ev::Step(&format!("removing {} files", files.len())));
    let n = files.len().max(1) as f32;
    for (i, f) in files.iter().enumerate() {
        ev(Ev::File(i as f32 / n, f));
        let p = dir.join(f);
        match fs::remove_file(&p) {
            Ok(()) => remove_empty_dirs(dir, &p),
            Err(e) if e.kind() == ErrorKind::NotFound => {}
            Err(e) => return Err(format!("{}: {e}", p.display())),
        }
    }
    ev(Ev::File(1.0, ""));
    for f in [MANIFEST, "uninstall.exe"] {
        let _ = fs::remove_file(dir.join(f));
    }
    clean_leftovers(dir);
    let _ = fs::remove_dir(dir);

    ev(Ev::Step("removing registry entries and shortcuts"));
    SHELL_KEYS.iter().for_each(|(k, _)| win::delete_tree(k));
    unassociate();
    win::delete_tree(UNINSTALL_KEY);
    win::delete_tree(APP_KEY);
    if win::hkcu(r"Software\vensin").is_some() {
        unsafe {
            windows_sys::Win32::System::Registry::RegDeleteKeyW(
                windows_sys::Win32::System::Registry::HKEY_CURRENT_USER,
                win::wide(r"Software\vensin").as_ptr(),
            )
        };
    }
    for l in [start_menu_lnk(), desktop_lnk()].into_iter().flatten() {
        let _ = fs::remove_file(l);
    }
    win::notify_assoc_changed();

    if wipe {
        ev(Ev::Step("deleting settings, extensions and caches"));
        let home = std::env::var_os("USERPROFILE").map(PathBuf::from);
        let local = std::env::var_os("LOCALAPPDATA").map(PathBuf::from);
        let roaming = std::env::var_os("APPDATA").map(PathBuf::from);
        for p in [home.map(|h| h.join(".glyph")), local.map(|l| l.join("dev.vensin.glyph")), roaming.map(|r| r.join("dev.vensin.glyph"))]
            .into_iter()
            .flatten()
        {
            let _ = fs::remove_dir_all(p);
        }
    }
    ev(Ev::Step("glyph removed"));
    Ok(())
}
