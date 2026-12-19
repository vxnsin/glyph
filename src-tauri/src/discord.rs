// discord rich presence over discord's local ipc pipe. off unless the user turns it on and
// pastes the id of a discord application they created; glyph ships no application id.
use discord_rich_presence::{activity, DiscordIpc, DiscordIpcClient};
use parking_lot::Mutex;
use serde::Deserialize;
use std::sync::OnceLock;

static CLIENT: OnceLock<Mutex<Option<(String, DiscordIpcClient)>>> = OnceLock::new();
fn slot() -> &'static Mutex<Option<(String, DiscordIpcClient)>> {
    CLIENT.get_or_init(|| Mutex::new(None))
}

#[derive(Deserialize)]
pub struct Presence {
    client_id: String,
    details: String,
    state: String,
    start: Option<i64>,
    large_image: Option<String>,
    large_text: Option<String>,
    small_image: Option<String>,
    small_text: Option<String>,
    #[serde(default)]
    buttons: Vec<Btn>,
}

#[derive(Deserialize)]
pub struct Btn {
    label: String,
    url: String,
}

fn set(p: &Presence) -> Result<(), String> {
    let mut g = slot().lock();
    if g.as_ref().map(|(id, _)| id != &p.client_id).unwrap_or(true) {
        if let Some((_, mut old)) = g.take() {
            let _ = old.close();
        }
        let mut c = DiscordIpcClient::new(&p.client_id);
        c.connect().map_err(|e| format!("discord is not running or the id is wrong: {e}"))?;
        *g = Some((p.client_id.clone(), c));
    }
    let mut assets = activity::Assets::new();
    if let Some(s) = &p.large_image { assets = assets.large_image(s.as_str()); }
    if let Some(s) = &p.large_text { assets = assets.large_text(s.as_str()); }
    if let Some(s) = &p.small_image { assets = assets.small_image(s.as_str()); }
    if let Some(s) = &p.small_text { assets = assets.small_text(s.as_str()); }
    let mut act = activity::Activity::new().details(p.details.as_str()).assets(assets);
    if !p.state.is_empty() {
        act = act.state(p.state.as_str());
    }
    if let Some(t) = p.start {
        act = act.timestamps(activity::Timestamps::new().start(t));
    }
    if !p.buttons.is_empty() {
        act = act.buttons(p.buttons.iter().take(2).map(|b| activity::Button::new(b.label.as_str(), b.url.as_str())).collect());
    }
    let (_, c) = g.as_mut().unwrap();
    if let Err(e) = c.set_activity(act) {
        // the pipe breaks when discord restarts; drop the client so the next call reconnects
        let _ = c.close();
        *g = None;
        return Err(format!("discord: {e}"));
    }
    Ok(())
}

pub fn clear() {
    if let Some((_, mut c)) = slot().lock().take() {
        let _ = c.clear_activity();
        let _ = c.close();
    }
}

#[tauri::command]
pub async fn discord_set(presence: Presence) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || set(&presence)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn discord_clear() {
    let _ = tauri::async_runtime::spawn_blocking(clear).await;
}
