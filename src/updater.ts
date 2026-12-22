// updates from github releases (latest.json; the setup it points to is checked against the
// minisign key in tauri.conf.json before it runs). on start: check quietly if "update.checkOnStart"
// is on; "update.autoInstall" downloads without asking. the panel shows the changelog, a block
// progress bar and the restart step; on windows the app closes and glyph's setup takes over.
import { check, type Update } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import { inTauri } from "./ipc";
import { APP, bus, esc, run, settings, state } from "./core";
import { notify } from "./ui/notify";
import { toast } from "./ui/overlays";
import { log } from "./ui/output";
import "./styles/update.css";

export let lastCheck: { at: number; version?: string; error?: string } | null = null;
let busy = false;
let pending: Update | null = null;
let ready = false;

export async function checkForUpdates(manual = false) {
  if (!inTauri) { if (manual) toast("updates need the desktop app", "warn"); return; }
  if (busy) return;
  if (pending && manual) return void openPanel(pending);
  busy = true;
  try {
    const u = await check();
    lastCheck = { at: Date.now(), version: u?.version };
    bus.emit("update:checked", lastCheck);
    if (!u) { if (manual) toast(`glyph ${APP.version} is the latest version`, "ok"); return; }
    pending = u;
    if (manual) return void openPanel(u);
    if (settings.get("update.skip", "") === u.version) return;
    if (settings.get("update.autoInstall", false)) return void openPanel(u, true);
    const r = await notify({
      title: `glyph ${u.version} is out`,
      body: `you have ${APP.version}.${u.body ? " " + firstLine(u.body) : ""}`,
      actions: [{ label: "what's new", primary: true }, { label: "later" }],
    });
    if (r.action === 0) openPanel(u);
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

// images and links don't fit in here, the "what's new" page shows them after the update
const plain = (s: string) => s.replace(/^\s*!\[[^\]]*\]\([^)]*\)\s*$/gm, "").replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/\*\*/g, "");
const firstLine = (s: string) => plain(s).split("\n").map(l => l.replace(/^[-*#\s]+/, "")).find(Boolean)?.slice(0, 140) ?? "";

// the notes come from latest.json, which isn't signed: plain text with "- " lists and "#" headings
function notesHtml(body?: string) {
  const lines = plain(body ?? "").trim().split("\n").filter(l => l.trim());
  if (!lines.length) return `<p class="up__none">no notes for this release.</p>`;
  let out = "", list = false;
  for (const raw of lines) {
    const l = raw.trim();
    const item = /^[-*]\s+/.test(l);
    if (item && !list) { out += "<ul>"; list = true; }
    if (!item && list) { out += "</ul>"; list = false; }
    const text = esc(l.replace(/^([-*]|#+)\s+/, "")).replace(/`([^`]+)`/g, "<code>$1</code>");
    out += item ? `<li>${text}</li>` : /^#/.test(l) ? `<h4>${text}</h4>` : `<p>${text}</p>`;
  }
  return out + (list ? "</ul>" : "");
}

const BLOCKS = 32;
const mb = (n: number) => (n / 1048576).toFixed(1);
let panel: HTMLElement | null = null;

function closePanel() {
  panel?.remove();
  panel = null;
}

function openPanel(u: Update, autostart = false) {
  closePanel();
  const date = u.date ? new Date(u.date.replace(" ", "T").split(".")[0]).toISOString().slice(0, 10) : "";
  const el = document.createElement("div");
  el.className = "up-back";
  el.innerHTML = `<div class="up" role="dialog" aria-label="glyph update">
    <div class="up__hd"><span class="up__dot">■</span><b>update</b><span class="up__ver">${esc(APP.version)} › <em>${esc(u.version)}</em></span><button class="up__x" aria-label="close" title="close">×</button></div>
    <div class="up__title">glyph ${esc(u.version)} is out</div>
    <div class="up__meta">${date ? `released ${date} · ` : ""}signed with the glyph release key</div>
    <div class="up__notes">${notesHtml(u.body)}</div>
    <div class="up__prog" hidden>
      <div class="up__bar">${'<i></i>'.repeat(BLOCKS)}</div><span class="up__pct">0%</span>
    </div>
    <div class="up__status"></div>
    <div class="up__ft">
      <button class="up__skip mo-btn mo-btn--sm mo-btn--ghost">skip ${esc(u.version)}</button>
      <span class="up__sp"></span>
      <button class="up__later mo-btn mo-btn--ghost">later</button>
      <button class="up__go mo-btn mo-btn--primary">download</button>
    </div>
  </div>`;
  document.body.append(el);
  panel = el;
  const $ = <T extends HTMLElement>(s: string) => el.querySelector<T>(s)!;
  const status = (s: string, tone = "") => { $(".up__status").className = `up__status ${tone}`; $(".up__status").innerHTML = s; };
  const go = $<HTMLButtonElement>(".up__go");
  let downloading = false;

  const setReady = () => {
    ready = true;
    $(".up__prog").hidden = false;
    el.querySelectorAll(".up__bar i").forEach(b => b.classList.add("on"));
    $(".up__pct").textContent = "100%";
    $(".up__skip").hidden = true;
    const dirty = [...state.docs.values()].filter(d => d.dirty).length;
    status(dirty
      ? `› downloaded and verified. <b>${dirty} unsaved file${dirty > 1 ? "s" : ""}</b>: they get saved before glyph closes.`
      : "› downloaded and verified. glyph closes, the setup updates it and starts it again.");
    go.textContent = dirty ? "save all & restart" : "restart now";
    go.disabled = false;
  };

  const download = async () => {
    downloading = true;
    go.disabled = true;
    $(".up__skip").hidden = true;
    $(".up__prog").hidden = false;
    status("› downloading…");
    let total = 0, got = 0;
    try {
      await u.download(ev => {
        if (ev.event === "Started") total = ev.data.contentLength ?? 0;
        if (ev.event === "Progress") {
          got += ev.data.chunkLength;
          const f = total ? got / total : 0;
          const lit = Math.round(f * BLOCKS);
          el.querySelectorAll(".up__bar i").forEach((b, i) => b.classList.toggle("on", i < lit));
          $(".up__pct").textContent = `${Math.floor(f * 100)}%`;
          status(`› downloading · ${mb(got)}${total ? ` / ${mb(total)}` : ""} MB`);
        }
        if (ev.event === "Finished") status("› checking the signature…");
      });
      setReady();
    } catch (e) {
      status(`✗ ${esc(String(e)).slice(0, 220)}`, "up__status--err");
      go.textContent = "retry";
      go.disabled = false;
      log("updates", String(e), "warn");
    } finally {
      downloading = false;
    }
  };

  const restart = async () => {
    go.disabled = true;
    if ([...state.docs.values()].some(d => d.dirty)) {
      status("› saving files…");
      await run("workbench.action.files.saveAll");
      if ([...state.docs.values()].some(d => d.dirty)) {
        status("✗ some files couldn't be saved. save or close them, then restart.", "up__status--err");
        go.disabled = false;
        return;
      }
    }
    status("› starting the setup…");
    bus.emit("app:before-restart");
    try {
      // windows: the setup runs and this process exits inside install()
      await u.install();
      await relaunch();
    } catch (e) {
      status(`✗ ${esc(String(e)).slice(0, 220)}`, "up__status--err");
      go.disabled = false;
    }
  };

  go.onclick = () => void (ready ? restart() : download());
  $(".up__later").onclick = () => {
    closePanel();
    if (ready) toast(`glyph ${u.version} is ready. run "check for updates" to restart into it`, "info", 5000);
  };
  $(".up__x").onclick = () => { if (!downloading) closePanel(); };
  $(".up__skip").onclick = async () => {
    closePanel();
    await settings.set("update.skip", u.version);
    toast(`skipping ${u.version}. "check for updates" still finds it`, "info", 4000);
  };
  el.addEventListener("keydown", e => { if (e.key === "Escape" && !downloading) closePanel(); });
  el.addEventListener("mousedown", e => { if (e.target === el && !downloading) closePanel(); });

  if (ready) setReady();
  else if (autostart) void download();
  go.focus();
}

export function startUpdater() {
  if (!inTauri || !settings.get("update.checkOnStart", true)) return;
  setTimeout(() => void checkForUpdates(false), 8000);
  // and once a day for windows that stay open
  setInterval(() => { if (settings.get("update.checkOnStart", true) && !pending) void checkForUpdates(false); }, 24 * 3600 * 1000);
}
