// dragging files out of glyph into other apps (browser, discord, explorer) as a native os drag.
// the drag has to start on the main thread while the mouse button is still down.

use std::path::PathBuf;
use tauri::WebviewWindow;

const ICON: &[u8] = include_bytes!("../icons/32x32.png");

#[tauri::command]
pub fn drag_out(window: WebviewWindow, paths: Vec<String>) -> Result<(), String> {
    let files: Vec<PathBuf> = paths.into_iter().map(PathBuf::from).filter(|p| p.exists()).collect();
    if files.is_empty() {
        return Err("nothing to drag".into());
    }
    let w = window.clone();
    window
        .run_on_main_thread(move || {
            let _ = drag::start_drag(&w, drag::DragItem::Files(files), drag::Image::Raw(ICON.to_vec()), |_, _| {}, drag::Options::default());
        })
        .map_err(|e| e.to_string())
}
