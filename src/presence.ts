// discord rich presence: "editing main.rs · in glyph". needs discord.enabled and the id of a
// discord application you made yourself (discord.com/developers). image keys are the asset
// names you upload there: "glyph" for the big one, language ids (rust, typescript…) for the small one.
import { invoke, inTauri } from "./ipc";
import { basename, bus, settings, state } from "./core";
import { languageName } from "./contrib";
import { log } from "./ui/output";

const started = Math.floor(Date.now() / 1000);
let timer = 0, last = "", on = false, warned = "";

function push() {
  clearTimeout(timer);
  timer = window.setTimeout(send, 800);
}

async function send() {
  if (!inTauri) return;
  const id = String(settings.get("discord.clientId", "")).trim();
  const enabled = settings.get("discord.enabled", false) && /^\d{15,22}$/.test(id);
  if (!enabled) {
    if (on) { on = false; last = ""; await invoke("discord_clear").catch(() => {}); }
    return;
  }
  const d = state.docs.get(state.active);
  const showName = settings.get("discord.showFileName", true);
  const project = state.root ? basename(state.root) : "";
  const presence = {
    client_id: id,
    details: d ? (showName ? `editing ${d.name}` : `editing ${languageName(d.language)}`) : "idle",
    state: project ? `in ${project}` : "no folder open",
    start: started,
    large_image: "glyph",
    large_text: "glyph",
    small_image: d?.language,
    small_text: d ? languageName(d.language) : undefined,
  };
  const key = JSON.stringify(presence);
  if (key === last) return;
  try {
    await invoke("discord_set", { presence });
    last = key; on = true; warned = "";
  } catch (e) {
    last = "";
    if (warned !== String(e)) { warned = String(e); log("discord", String(e), "warn"); }
  }
}

export function startPresence() {
  for (const ev of ["active", "settings", "docs"]) bus.on(ev, push);
  push();
}
