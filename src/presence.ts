// discord rich presence. needs discord.enabled and the id of a discord application you made
// yourself (discord.com/developers). the big image is the app icon by url (the same one as the taskbar);
// the small one uses language ids (rust, typescript…) as asset names you upload there. texts are templates, see FIELDS.
import { invoke, inTauri } from "./ipc";
import { APP, basename, bus, rel, settings, state } from "./core";
import { languageName } from "./contrib";
import { diagnostics } from "./lsp";
import { log } from "./ui/output";
import { cursorInfo } from "./editor";

export const PLACEHOLDERS: [string, string][] = [
  ["{file}", "file name"], ["{path}", "path in the project"], ["{folder}", "folder of the file"], ["{lang}", "language"],
  ["{project}", "opened folder"], ["{line}", "cursor line"], ["{lines}", "line count"], ["{problems}", "errors in the file"], ["{version}", "glyph version"],
];
export const DISCORD_DEFAULTS = {
  "discord.enabled": false,
  "discord.clientId": "",
  "discord.details": "editing {file}",
  "discord.state": "in {project}",
  "discord.idleDetails": "idle",
  "discord.idleState": "{project}",
  "discord.largeImage": "https://raw.githubusercontent.com/vxnsin/glyph/main/src-tauri/icons/icon.png",
  "discord.largeText": "glyph {version}",
  "discord.showLanguageIcon": true,
  "discord.showElapsed": true,
  "discord.resetElapsedPerFile": false,
  "discord.hideProject": false,
  "discord.buttonLabel": "",
  "discord.buttonUrl": "",
};
const get = <K extends keyof typeof DISCORD_DEFAULTS>(k: K): (typeof DISCORD_DEFAULTS)[K] => settings.get(k, DISCORD_DEFAULTS[k]);

const started = Math.floor(Date.now() / 1000);
let fileStarted = started, lastFile = "";
let timer = 0, last = "", on = false, warned = "";
export let cursorLine = 1;

function vars(): Record<string, string> {
  const d = state.docs.get(state.active);
  const hide = get("discord.hideProject");
  let problems = 0;
  for (const ds of diagnostics.get(state.active)?.values() ?? []) problems += ds.filter((x: any) => (x.severity ?? 1) === 1).length;
  const r = d ? rel(d.path) : "";
  return {
    file: d?.name ?? "", path: r, folder: r.includes("/") ? r.slice(0, r.lastIndexOf("/")) : "", lang: d ? languageName(d.language) : "",
    project: hide ? "a project" : state.root ? basename(state.root) : "no folder", line: String(cursorLine),
    lines: d ? String(d.state.doc.lines) : "0", problems: String(problems), version: APP.version,
  };
}
export const fill = (t: string, v = vars()) => t.replace(/\{(\w+)\}/g, (m, k) => (k in v ? v[k] : m)).trim();

/** what discord would show right now, also used by the preview in settings */
export function presenceNow() {
  const d = state.docs.get(state.active);
  const v = vars();
  if (d && d.path !== lastFile) { lastFile = d.path; fileStarted = Math.floor(Date.now() / 1000); }
  const btnUrl = fill(get("discord.buttonUrl"), v), btnLabel = fill(get("discord.buttonLabel"), v);
  return {
    details: fill(d ? get("discord.details") : get("discord.idleDetails"), v) || "glyph",
    state: fill(d ? get("discord.state") : get("discord.idleState"), v),
    start: get("discord.showElapsed") ? (get("discord.resetElapsedPerFile") ? fileStarted : started) : null,
    large_image: get("discord.largeImage") || null,
    large_text: fill(get("discord.largeText"), v) || null,
    small_image: d && get("discord.showLanguageIcon") ? d.language : null,
    small_text: d && get("discord.showLanguageIcon") ? v.lang : null,
    buttons: btnLabel && /^https:\/\//.test(btnUrl) ? [{ label: btnLabel.slice(0, 32), url: btnUrl }] : [],
  };
}

function push() {
  clearTimeout(timer);
  timer = window.setTimeout(send, 800);
}

async function send() {
  if (!inTauri) return;
  const id = String(get("discord.clientId")).trim();
  const enabled = get("discord.enabled") && /^\d{15,22}$/.test(id);
  if (!enabled) {
    if (on) { on = false; last = ""; await invoke("discord_clear").catch(() => {}); }
    return;
  }
  const presence = { client_id: id, ...presenceNow() };
  const key = JSON.stringify(presence);
  if (key === last) return;
  try {
    await invoke("discord_set", { presence });
    last = key; on = true; warned = "";
    bus.emit("discord", { ok: true });
  } catch (e) {
    last = "";
    bus.emit("discord", { ok: false, error: String(e) });
    if (warned !== String(e)) { warned = String(e); log("discord", String(e), "warn"); }
  }
}

export function startPresence() {
  for (const ev of ["active", "settings", "docs", "diagnostics"]) bus.on(ev, push);
  bus.on("cursor", () => { const line = cursorInfo()?.line ?? 1; if (line !== cursorLine) { cursorLine = line; if (/\{line\}/.test(get("discord.details") + get("discord.state"))) push(); } });
  push();
}
