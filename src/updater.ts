// updates from github releases (latest.json, signed with the key in tauri.conf.json).
// on start: check quietly if "update.checkOnStart" is on; "update.autoInstall" installs without asking.
import { check, type Update } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import { inTauri } from "./ipc";
import { APP, bus, settings, state } from "./core";
import { notify } from "./ui/notify";
import { toast } from "./ui/overlays";
import { log } from "./ui/output";

export let lastCheck: { at: number; version?: string; error?: string } | null = null;
let busy = false;

export async function checkForUpdates(manual = false) {
  if (!inTauri) { if (manual) toast("updates need the desktop app", "warn"); return; }
  if (busy) return;
  busy = true;
  try {
    const u = await check();
    lastCheck = { at: Date.now(), version: u?.version };
    bus.emit("update:checked", lastCheck);
    if (!u) { if (manual) toast(`glyph ${APP.version} is the latest version`, "ok"); return; }
    if (settings.get("update.autoInstall", false)) return void install(u);
    const r = await notify({
      title: `glyph ${u.version} is out`,
      body: `you have ${APP.version}.${u.body ? " " + u.body.split("\n")[0].slice(0, 140) : ""}`,
      actions: [{ label: "update now", primary: true }, { label: "later" }],
    });
    if (r.action === 0) await install(u);
  } catch (e) {
    // no latest.json yet: nothing released, or the repo is private (github serves release files only for public repos)
    const msg = /valid release JSON|404/i.test(String(e)) ? "no release published yet (releases need a public repo)" : String(e);
    lastCheck = { at: Date.now(), error: msg };
    bus.emit("update:checked", lastCheck);
    log("updates", String(e), "warn");
    if (manual) toast(`update check: ${msg.slice(0, 160)}`, "warn", 6000);
  } finally {
    busy = false;
  }
}

async function install(u: Update) {
  let total = 0, got = 0, shown = 0;
  try {
    await u.downloadAndInstall(ev => {
      if (ev.event === "Started") { total = ev.data.contentLength ?? 0; toast(`downloading glyph ${u.version}…`, "info", 4000); }
      if (ev.event === "Progress") {
        got += ev.data.chunkLength;
        const pct = total ? Math.floor((got / total) * 100) : 0;
        if (pct >= shown + 25) { shown = pct; bus.emit("update:progress", pct); }
      }
    });
  } catch (e) { toast(`update failed: ${e}`, "err", 6000); return; }
  // unsaved files block the restart; ask first
  const dirty = [...state.docs.values()].filter(d => d.dirty).length;
  const r = await notify({
    title: `glyph ${u.version} is installed`,
    body: dirty ? `restart now? ${dirty} unsaved file${dirty > 1 ? "s" : ""} will ask first.` : "restart to use it.",
    actions: [{ label: "restart", primary: true }, { label: "later" }],
  });
  if (r.action === 0) { bus.emit("app:before-restart"); await relaunch(); }
}

export function startUpdater() {
  if (!inTauri || !settings.get("update.checkOnStart", true)) return;
  setTimeout(() => void checkForUpdates(false), 8000);
  // and once a day for windows that stay open
  setInterval(() => { if (settings.get("update.checkOnStart", true)) void checkForUpdates(false); }, 24 * 3600 * 1000);
}
