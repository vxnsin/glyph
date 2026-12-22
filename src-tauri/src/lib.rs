mod discord;
mod docs;
mod extensions;
mod drag_out;
mod exthost;
mod fs;
mod git;
mod github;
mod keychain;
mod lsp;
mod lsp_install;
mod pty;
mod search;
mod shell;
mod viewer;
mod win11menu;

use docs::{Change, Docs};
use exthost::ExtHost;
use lsp::{path_to_uri, Lsp};
use serde_json::{json, Value};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, RunEvent, State};

// ---------- documents ----------

#[tauri::command]
fn doc_open(docs: State<'_, Docs>, lsp: State<'_, Lsp>, host: State<'_, ExtHost>, path: String, language: String) -> Result<String, String> {
    if let Some(text) = docs.text(&path) {
        return Ok(text);
    }
    let text = std::fs::read_to_string(&path).map_err(|e| format!("{path}: {e}"))?;
    // codemirror normalises line endings to \n, so the rope does the same
    let text = text.replace("\r\n", "\n");
    docs.open(&path, &text, &language);
    if let Some(s) = lsp.get(&language) {
        s.did_open(&path, &language, 1, &text);
    }
    host.notify("doc/open", json!({"path": path, "uri": path_to_uri(&path), "languageId": language, "version": 1, "text": text}));
    Ok(text)
}

#[tauri::command]
fn doc_change(docs: State<'_, Docs>, lsp: State<'_, Lsp>, host: State<'_, ExtHost>, path: String, changes: Vec<Change>) -> Result<i32, String> {
    let (version, lsp_changes) = docs.apply(&path, &changes)?;
    let language = docs.map.lock().get(&path).map(|d| d.language.clone()).unwrap_or_default();
    if let Some(s) = lsp.get(&language) {
        s.did_change(&path, version, &lsp_changes, || docs.text(&path).unwrap_or_default());
    }
    host.notify("doc/change", json!({"path": path, "version": version, "changes": changes}));
    Ok(version)
}

#[tauri::command]
fn doc_save(docs: State<'_, Docs>, lsp: State<'_, Lsp>, host: State<'_, ExtHost>, path: String) -> Result<(), String> {
    let (text, language) = {
        let mut map = docs.map.lock();
        let d = map.get_mut(&path).ok_or("not open")?;
        d.saved_version = d.version;
        (d.rope.to_string(), d.language.clone())
    };
    std::fs::write(&path, &text).map_err(|e| format!("{path}: {e}"))?;
    if let Some(s) = lsp.get(&language) {
        s.notify("textDocument/didSave", json!({"textDocument": {"uri": path_to_uri(&path)}, "text": text}));
    }
    host.notify("doc/save", json!({"path": path}));
    Ok(())
}

#[tauri::command]
fn doc_text(docs: State<'_, Docs>, path: String) -> Option<String> {
    docs.text(&path)
}

#[tauri::command]
fn doc_close(docs: State<'_, Docs>, lsp: State<'_, Lsp>, host: State<'_, ExtHost>, path: String) {
    if let Some(d) = docs.close(&path) {
        if let Some(s) = lsp.get(&d.language) {
            s.notify("textDocument/didClose", json!({"textDocument": {"uri": path_to_uri(&path)}}));
        }
    }
    host.notify("doc/close", json!({"path": path}));
}

/// renames an open document (save as / rename in the tree)
#[tauri::command]
fn doc_rename(docs: State<'_, Docs>, from: String, to: String) {
    let mut map = docs.map.lock();
    if let Some(d) = map.remove(&from) {
        map.insert(to, d);
    }
}

// ---------- language servers ----------

#[tauri::command]
async fn lsp_start(app: AppHandle, language: String, command: String, args: Vec<String>, root: Option<String>, init_options: Option<Value>) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let docs = app.state::<Docs>();
        let lsp = app.state::<Lsp>();
        lsp.start(app.clone(), &docs, &language, &command, &args, root.as_deref(), init_options)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn lsp_request(app: AppHandle, language: String, method: String, params: Value) -> Result<Value, Value> {
    tauri::async_runtime::spawn_blocking(move || {
        let server = app.state::<Lsp>().get(&language).ok_or_else(|| json!("no server"))?;
        server.request(&method, params, Duration::from_secs(10))
    })
    .await
    .map_err(|e| json!(e.to_string()))?
}

/// files or folders glyph was started with (`glyph some/file.rs`, "open with", explorer menu)
#[tauri::command]
fn launch_args() -> Vec<String> {
    let opened = {
        let mut q = OPENED.lock().unwrap();
        UI_READY.store(true, std::sync::atomic::Ordering::SeqCst);
        std::mem::take(&mut *q)
    };
    std::env::args()
        .skip(1)
        .filter(|a| !a.starts_with('-'))
        .filter_map(|a| std::fs::canonicalize(&a).ok())
        .map(|p| {
            let s = p.to_string_lossy().replace('\\', "/");
            s.strip_prefix("//?/").map(str::to_string).unwrap_or(s)
        })
        .chain(opened)
        .collect()
}

// finder hands files over as an event instead of argv; ones that arrive before the ui asks are kept here
static OPENED: std::sync::Mutex<Vec<String>> = std::sync::Mutex::new(Vec::new());
static UI_READY: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// which of these server commands can be started, and where npm should install missing ones
#[tauri::command]
async fn lsp_which(commands: Vec<String>) -> (Vec<bool>, String) {
    let n = commands.len();
    let found = tauri::async_runtime::spawn_blocking(move || lsp::find_servers(&commands)).await.unwrap_or_else(|_| vec![false; n]);
    (found, lsp::servers_dir().to_string_lossy().replace('\\', "/"))
}

/// ~/.glyph, or GLYPH_HOME to try things out without touching the real settings and servers
pub fn glyph_home() -> std::path::PathBuf {
    match std::env::var_os("GLYPH_HOME") {
        Some(d) if !d.is_empty() => d.into(),
        _ => dirs::home_dir().unwrap_or_else(|| ".".into()).join(".glyph"),
    }
}

/// stops the server of one language, e.g. before another server takes it over
#[tauri::command]
async fn lsp_stop(app: AppHandle, language: String) {
    let _ = tauri::async_runtime::spawn_blocking(move || app.state::<Lsp>().stop(&language)).await;
}

#[tauri::command]
fn lsp_running(lsp: State<'_, Lsp>) -> Vec<String> {
    lsp.servers.lock().keys().cloned().collect()
}

#[tauri::command]
fn uri_of(path: String) -> String {
    path_to_uri(&path)
}

// ---------- extension host ----------

#[tauri::command]
fn exthost_start(app: AppHandle, host: State<'_, ExtHost>) -> Result<(), String> {
    host.start(app)
}

#[tauri::command]
fn exthost_send(host: State<'_, ExtHost>, msg: Value) -> Result<(), String> {
    host.send(&msg)
}

#[tauri::command]
fn exthost_restart(app: AppHandle, host: State<'_, ExtHost>) -> Result<(), String> {
    host.stop();
    host.start(app)
}

// ---------- settings ----------

fn settings_path() -> std::path::PathBuf {
    glyph_home().join("settings.json")
}

#[tauri::command]
fn settings_read() -> (String, String) {
    let p = settings_path();
    (p.to_string_lossy().replace('\\', "/"), std::fs::read_to_string(&p).unwrap_or_default())
}

#[tauri::command]
fn settings_write(text: String) -> Result<(), String> {
    let p = settings_path();
    if let Some(d) = p.parent() {
        std::fs::create_dir_all(d).map_err(|e| e.to_string())?;
    }
    std::fs::write(p, text).map_err(|e| e.to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // the installer calls "glyph.exe --shell-menu on|off|pause" for the explorer menu, then we quit
    let args: Vec<String> = std::env::args().collect();
    if let Some(i) = args.iter().position(|a| a == "--shell-menu") {
        let r = match args.get(i + 1).map(String::as_str) {
            #[cfg(windows)]
            Some("pause") => win11menu::pause(),
            Some("off") => shell::shell_integration(false),
            _ => shell::shell_integration(true),
        };
        if let Err(e) = &r {
            eprintln!("{e}");
        }
        std::process::exit(if r.is_ok() { 0 } else { 1 });
    }
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
            let paths: Vec<String> = argv
                .iter()
                .skip(1)
                .filter(|a| !a.starts_with('-'))
                .filter_map(|a| std::fs::canonicalize(std::path::Path::new(&cwd).join(a)).ok())
                .map(|p| {
                    let s = p.to_string_lossy().replace('\\', "/");
                    s.strip_prefix("//?/").map(str::to_string).unwrap_or(s)
                })
                .collect();
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
            let _ = app.emit("glyph://launch", paths);
        }))
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(Docs::default())
        .manage(Lsp::default())
        .manage(ExtHost::default())
        .manage(pty::Ptys::default())
        .invoke_handler(tauri::generate_handler![
            fs::list_dir,
            fs::read_text,
            fs::read_bytes,
            fs::write_text,
            fs::create_file,
            fs::create_dir,
            fs::rename_path,
            fs::copy_path,
            fs::delete_path,
            fs::path_exists,
            fs::is_dir,
            search::search,
            search::replace_in_files,
            search::replace_edits,
            fs::list_files,
            fs::home_dir,
            viewer::file_probe,
            viewer::asset_allow,
            viewer::archive_list,
            viewer::archive_read,
            viewer::exe_info,
            viewer::archive_extract,
            viewer::archive_cancel,
            git::git,
            github::gh_status,
            github::gh_device_start,
            github::gh_device_poll,
            github::gh_use_cli,
            github::gh_sign_out,
            github::gh_api,
            github::gh_graphql,
            doc_open,
            doc_change,
            doc_save,
            doc_text,
            doc_close,
            doc_rename,
            lsp_start,
            lsp_request,
            lsp_running,
            lsp_which,
            lsp_install::lsp_install,
            lsp_install::lsp_platform,
            lsp_stop,
            launch_args,
            shell::shell_integration,
            shell::shell_integration_state,
            discord::discord_set,
            discord::discord_clear,
            drag_out::drag_out,
            uri_of,
            exthost_start,
            exthost_send,
            exthost_restart,
            settings_read,
            settings_write,
            extensions::ext_list,
            extensions::ext_dir,
            extensions::ext_install_vsix,
            extensions::ext_uninstall,
            pty::pty_spawn,
            pty::pty_write,
            pty::pty_resize,
            pty::pty_kill,
        ])
        .build(tauri::generate_context!())
        .expect("error while building glyph");
    app.run(|handle, event| {
        #[cfg(target_os = "macos")]
        if let RunEvent::Opened { urls } = &event {
            let paths: Vec<String> = urls.iter().filter_map(|u| u.to_file_path().ok()).map(|p| p.to_string_lossy().into_owned()).collect();
            let mut q = OPENED.lock().unwrap();
            if UI_READY.load(std::sync::atomic::Ordering::SeqCst) {
                let _ = handle.emit("glyph://launch", paths);
            } else {
                q.extend(paths);
            }
        }
        if let RunEvent::Exit = event {
            handle.state::<Lsp>().stop_all();
            handle.state::<ExtHost>().stop();
            discord::clear();
        }
    });
}
