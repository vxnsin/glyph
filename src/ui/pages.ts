// the settings page behind the top "settings" tab: glyph's own options, discord presence with a
// live preview, language servers (src/ui/servers.ts), and one section per extension built from its
// contributes.configuration, so extension settings are edited here instead of in json.
import { APP, bus, esc, run, settings } from "../core";
import { contrib } from "../contrib";
import { invoke } from "../ipc";
import { toast } from "./overlays";
import { DISCORD_DEFAULTS, PLACEHOLDERS, fill, presenceNow } from "../presence";
import { lastCheck } from "../updater";
import { bindServers, serversHtml } from "./servers";

type Field = { key: string; label: string; hint?: string } & (
  | { kind: "select"; options: () => { v: string; l: string }[]; def: string }
  | { kind: "number"; def: number; min?: number; max?: number }
  | { kind: "bool"; def: boolean }
  | { kind: "text"; def: string; placeholder?: string }
  | { kind: "json"; def: unknown }
);
type Section = { id: string; title: string; sub?: string; fields: Field[]; extra?: () => string };

const D = DISCORD_DEFAULTS;
const BASE: Section[] = [
  { id: "look", title: "look", fields: [
    { key: "workbench.colorTheme", label: "color theme", kind: "select", def: "glyph crimson", options: () => contrib.themes.map(t => ({ v: t.label, l: `${t.label}  ·  ${t.ext}` })) },
    { key: "workbench.iconTheme", label: "file icons", kind: "select", def: "material-icon-theme", options: () => [...contrib.iconThemes.map(t => ({ v: t.id, l: `${t.label}  ·  ${t.ext}` })), { v: "glyph", l: "glyph (plain characters)" }] },
    { key: "workbench.asciiBackground", label: "ascii background on the start screen", kind: "bool", def: true },
  ] },
  { id: "editor", title: "editor", fields: [
    { key: "editor.fontSize", label: "font size", kind: "number", def: 13, min: 8, max: 32 },
    { key: "editor.tabSize", label: "tab size", kind: "number", def: 4, min: 1, max: 12 },
    { key: "editor.wordWrap", label: "word wrap", kind: "select", def: "off", options: () => [{ v: "off", l: "off" }, { v: "on", l: "on" }] },
    { key: "editor.wordBasedSuggestions", label: "suggest words from the open file", kind: "bool", def: true },
    { key: "lsp.suggestInstall", label: "offer to install missing language servers", kind: "bool", def: true },
  ] },
  { id: "files", title: "files", fields: [
    { key: "files.autoSave", label: "auto save", kind: "select", def: "off", options: () => [
      { v: "off", l: "off" }, { v: "afterDelay", l: "after a short pause" }, { v: "onFocusChange", l: "when switching files or leaving the window" }, { v: "onWindowChange", l: "when leaving the window" },
    ] },
    { key: "files.autoSaveDelay", label: "pause before saving (ms)", kind: "number", def: 1000, min: 100, max: 60000, hint: "only for \"after a short pause\"" },
  ] },
  { id: "statusbar", title: "status bar", fields: [
    { key: "workbench.statusBar.visible", label: "show the status bar", kind: "bool", def: true, hint: "right-click the status bar to pick which items it shows" },
  ] },
  { id: "terminal", title: "terminal", fields: [
    { key: "terminal.integrated.shell", label: "shell", kind: "text", def: "", placeholder: "pwsh / powershell.exe / bash …", hint: "empty picks pwsh, then powershell" },
  ] },
  { id: "updates", title: "updates", extra: updateRow, fields: [
    { key: "update.checkOnStart", label: "look for updates on start", kind: "bool", def: true },
    { key: "update.autoInstall", label: "install updates without asking", kind: "bool", def: false, hint: "glyph still asks before restarting" },
    { key: "update.showChangelog", label: "show what's new after an update", kind: "bool", def: true },
  ] },
  { id: "system", title: "windows", sub: "explorer menu", extra: shellRow, fields: [] },
  { id: "discord", title: "discord", sub: "rich presence", extra: discordPreview, fields: [
    { key: "discord.enabled", label: "show what you're doing on discord", kind: "bool", def: D["discord.enabled"] },
    { key: "discord.clientId", label: "application id", kind: "text", def: "", placeholder: "123456789012345678", hint: "discord.com/developers → new application → copy the application id. upload art named \"glyph\" (and language ids like \"rust\") under rich presence → art assets" },
    { key: "discord.details", label: "first line", kind: "text", def: D["discord.details"] },
    { key: "discord.state", label: "second line", kind: "text", def: D["discord.state"] },
    { key: "discord.idleDetails", label: "first line, no file open", kind: "text", def: D["discord.idleDetails"] },
    { key: "discord.idleState", label: "second line, no file open", kind: "text", def: D["discord.idleState"] },
    { key: "discord.largeImage", label: "big image (asset name or url)", kind: "text", def: D["discord.largeImage"] },
    { key: "discord.largeText", label: "big image tooltip", kind: "text", def: D["discord.largeText"] },
    { key: "discord.showLanguageIcon", label: "small language icon", kind: "bool", def: D["discord.showLanguageIcon"] },
    { key: "discord.showElapsed", label: "show elapsed time", kind: "bool", def: D["discord.showElapsed"] },
    { key: "discord.resetElapsedPerFile", label: "restart the timer for each file", kind: "bool", def: D["discord.resetElapsedPerFile"] },
    { key: "discord.hideProject", label: "hide the project name", kind: "bool", def: D["discord.hideProject"] },
    { key: "discord.buttonLabel", label: "button text", kind: "text", def: "", placeholder: "view on github" },
    { key: "discord.buttonUrl", label: "button link", kind: "text", def: "", placeholder: "https://github.com/you/repo", hint: "https only. leave empty for no button" },
  ] },
];

/** sections for every installed extension that declares settings */
export function extSections(): Section[] {
  const out: Section[] = [];
  for (const e of contrib.exts) {
    const confs = Array.isArray(e.manifest.contributes?.configuration) ? e.manifest.contributes.configuration : e.manifest.contributes?.configuration ? [e.manifest.contributes.configuration] : [];
    const fields: Field[] = [];
    for (const c of confs) for (const [key, p] of Object.entries<any>(c.properties ?? {})) {
      if (p.deprecationMessage || p.markdownDeprecationMessage) continue;
      const label = key.split(".").slice(1).join(".").replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase() || key;
      const hint = (p.markdownDescription ?? p.description ?? "").replace(/`#?([\w.]+)#?`/g, "$1").replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").slice(0, 220);
      const type = Array.isArray(p.type) ? p.type[0] : p.type;
      if (p.enum) fields.push({ key, label, hint, kind: "select", def: p.default ?? p.enum[0], options: () => p.enum.map((v: any, i: number) => ({ v: String(v), l: String(v) + (p.enumDescriptions?.[i] ? `  ·  ${p.enumDescriptions[i]}` : "") })) });
      else if (type === "boolean") fields.push({ key, label, hint, kind: "bool", def: !!p.default });
      else if (type === "number" || type === "integer") fields.push({ key, label, hint, kind: "number", def: p.default ?? 0, min: p.minimum, max: p.maximum });
      else if (type === "string") fields.push({ key, label, hint, kind: "text", def: p.default ?? "" });
      else fields.push({ key, label, hint, kind: "json", def: p.default ?? null });
    }
    if (fields.length) out.push({ id: "ext:" + e.id, title: e.manifest.displayName ?? e.manifest.name, sub: e.id, fields });
  }
  return out.sort((a, b) => a.title.localeCompare(b.title));
}

function field(f: Field, section = "") {
  const v = settings.get<any>(f.key, f.def);
  let input = "";
  if (f.kind === "select") {
    const opts = f.options();
    if (!opts.some(o => o.v === String(v))) opts.unshift({ v: String(v), l: String(v) });
    input = `<select class="mo-input" data-set="${esc(f.key)}">${opts.map(o => `<option value="${esc(o.v)}" ${o.v === String(v) ? "selected" : ""}>${esc(o.l)}</option>`).join("")}</select>`;
  }
  if (f.kind === "number") input = `<input class="mo-input" type="number" ${f.min != null ? `min="${f.min}"` : ""} ${f.max != null ? `max="${f.max}"` : ""} value="${esc(String(v))}" data-set="${esc(f.key)}" data-num>`;
  if (f.kind === "bool") input = `<button class="st__sw${v ? " st__sw--on" : ""}" data-set="${esc(f.key)}" data-bool aria-pressed="${!!v}">${v ? "[x] on" : "[ ] off"}</button>`;
  if (f.kind === "text") input = `<input class="mo-input" value="${esc(String(v ?? ""))}" placeholder="${esc((f as any).placeholder ?? "")}" data-set="${esc(f.key)}" spellcheck="false">`;
  if (f.kind === "json") input = `<textarea class="mo-input st__json" data-set="${esc(f.key)}" data-json spellcheck="false" rows="${Math.min(6, JSON.stringify(v, null, 1)?.split("\n").length ?? 1)}">${esc(JSON.stringify(v, null, 1) ?? "")}</textarea>`;
  const changed = JSON.stringify(v) !== JSON.stringify(f.def);
  return `<label class="st__row" data-search="${esc((section + " " + f.label + " " + f.key + " " + (f.hint ?? "") + (f.kind === "select" ? " " + f.options().map(o => o.l).join(" ") : "")).toLowerCase())}"><span class="st__l">${esc(f.label)}${changed ? `<i class="st__mod" title="changed">●</i>` : ""}<span class="st__k">${esc(f.key)}</span>${f.hint ? `<span class="st__h">${esc(f.hint)}</span>` : ""}</span>${input}</label>`;
}

// ---------- updates ----------
function updateRow() {
  const c = lastCheck;
  const st = !c ? "not checked yet" : c.error ? `last check failed: ${c.error.slice(0, 120)}` : c.version ? `glyph ${c.version} is available` : `up to date · checked ${new Date(c.at).toLocaleTimeString()}`;
  return `<div class="st__row" data-search="update updates version check changelog what's new"><span class="st__l">glyph v${esc(APP.version)}<span class="st__h st__upd">${esc(st)}</span></span><span class="st__acts"><button class="mo-btn mo-btn--sm" data-cmd="glyph.checkForUpdates">check for updates</button><button class="mo-btn mo-btn--sm mo-btn--ghost" data-cmd="glyph.changelog">what's new</button></span></div>`;
}
bus.on("update:checked", () => { const el = document.querySelector(".page--on .st__upd"); if (el) el.outerHTML = updateRow().match(/<span class="st__h st__upd">.*?<\/span>/)![0]; });

// ---------- explorer integration ----------
let shellOn: boolean | null = null;
function shellRow() {
  if (shellOn === null) invoke<boolean>("shell_integration_state").then(v => { shellOn = v; const b = document.querySelector<HTMLElement>(".page--on [data-shell]"); if (b) b.outerHTML = shellBtn(); }).catch(() => {});
  return `<label class="st__row" data-search="windows explorer context menu right click open with glyph"><span class="st__l">"open with glyph" in the explorer right-click menu<span class="st__h">for files, folders and the empty space in a folder. the installer sets this up too. to make glyph the default for a file type: right-click a file → open with → choose another app → glyph → always.</span></span>${shellBtn()}</label>`;
}
const shellBtn = () => `<button class="st__sw${shellOn ? " st__sw--on" : ""}" data-shell>${shellOn === null ? "…" : shellOn ? "[x] on" : "[ ] off"}</button>`;

// ---------- discord preview ----------
function discordPreview() {
  return `<div class="dc" aria-label="preview">${discordCard()}</div>
    <div class="st__h dc__ph">placeholders: ${PLACEHOLDERS.map(([k, d]) => `<code title="${esc(d)}">${esc(k)}</code>`).join(" ")}</div>`;
}
let dcStatus = "";
bus.on("discord", (s: { ok: boolean; error?: string }) => { dcStatus = s.ok ? "connected" : s.error ?? ""; refreshPreview(); });
function discordCard() {
  const p = presenceNow();
  const elapsed = p.start ? Math.max(0, Math.floor(Date.now() / 1000) - p.start) : null;
  const mm = elapsed != null ? `${String(Math.floor(elapsed / 60)).padStart(2, "0")}:${String(elapsed % 60).padStart(2, "0")}` : "";
  const on = settings.get("discord.enabled", false);
  return `<div class="dc__card${on ? "" : " dc__card--off"}">
    <div class="dc__hd">playing a game${on ? "" : " · preview (off)"}</div>
    <div class="dc__row">
      <div class="dc__art">${p.large_image ? `<div class="dc__big" title="${esc(p.large_text ?? "")}">g<span>_</span></div>` : ""}${p.small_image ? `<div class="dc__small" title="${esc(p.small_text ?? "")}">${esc((p.small_text ?? "?").slice(0, 2).toLowerCase())}</div>` : ""}</div>
      <div class="dc__txt"><b>${esc(APP.name)}</b><div>${esc(p.details)}</div>${p.state ? `<div>${esc(p.state)}</div>` : ""}${mm ? `<div class="dc__time">${mm} elapsed</div>` : ""}</div>
    </div>
    ${p.buttons.map(b => `<div class="dc__btn">${esc(b.label)}</div>`).join("")}
    ${dcStatus ? `<div class="dc__st">${esc(dcStatus)}</div>` : ""}
  </div>`;
}
function refreshPreview() {
  const el = document.querySelector<HTMLElement>(".page--on .dc");
  if (el) el.innerHTML = discordCard();
}
setInterval(refreshPreview, 1000);

// ---------- page ----------
let filter = "";
export function renderSettingsPage(el: HTMLElement, focus?: string) {
  const exts = extSections();
  // the explorer menu only exists on windows
  const base = BASE.filter(s => s.id !== "system" || navigator.userAgent.includes("Windows"));
  const sections = [...base, ...exts];
  const nav = [...base.map(s => [s.id, s.title]), ["lsp", "language servers"], ...(exts.length ? [["-", "extensions"]] : []), ...exts.map(s => [s.id, s.title])];
  el.innerHTML = `<div class="st">
    <nav class="st__nav">${nav.map(([id, t]) => id === "-" ? `<div class="st__navhd">${esc(t)}</div>` : `<button data-go="${esc(id)}">${esc(t)}</button>`).join("")}</nav>
    <div class="st__main">
      <div class="st__top"><span class="mo-a">›</span><input class="mo-input st__q" placeholder="search settings" value="${esc(filter)}" spellcheck="false"><button class="mo-btn mo-btn--sm mo-btn--ghost" data-cmd="workbench.action.openSettingsJson">settings.json</button></div>
      ${sections.map(s => `<section class="st__sec" id="st-${esc(s.id)}"><div class="pg__hd">${esc(s.title)}${s.sub ? ` <span class="st__k">${esc(s.sub)}</span>` : ""}</div>${s.extra ? s.extra() : ""}${s.fields.map(f => field(f, s.title)).join("")}</section>`).join("")}
      <section class="st__sec" id="st-lsp"><div class="pg__hd">language servers</div>
        <p class="st__h" style="margin:0 0 8px" data-search="language servers lsp completion hover diagnostics">completion, hover, errors and go to definition. a server starts when you open a file of its language. installed servers live in ~/.glyph/servers.</p>
        ${serversHtml()}</section>
      <p class="st__h st__none" hidden>no setting matches. try fewer words, or open settings.json.</p>
      <p class="st__h st__path">${esc(settings.path)}</p>
      <footer class="st__foot"><button data-url="https://vensin.dev">made with <span class="mo-a">♥</span> by vensin</button><span>glyph v${esc(APP.version)}</span></footer>
    </div>
  </div>`;
  const main = el.querySelector<HTMLElement>(".st__main")!;
  const q = el.querySelector<HTMLInputElement>(".st__q")!;
  // every word has to match somewhere: "auto save" finds files.autoSave, "terminal shell" the shell field
  const applyFilter = () => {
    const words = filter.toLowerCase().split(/\s+/).filter(Boolean);
    const hit = (t: string) => words.every(w => t.includes(w) || t.replace(/[.\s]/g, "").includes(w));
    let any = !words.length;
    main.querySelectorAll<HTMLElement>("[data-search]").forEach(r => { const ok = !words.length || hit(r.dataset.search!); r.style.display = ok ? "" : "none"; any ||= ok; });
    main.querySelectorAll<HTMLElement>(".st__sec").forEach(s => {
      const ok = !words.length || !!s.querySelector("[data-search]:not([style*='none'])") || hit(s.querySelector(".pg__hd")?.textContent?.toLowerCase() ?? "");
      if (ok && words.length) s.querySelectorAll<HTMLElement>("[data-search]").forEach(r => { if (hit(s.querySelector(".pg__hd")?.textContent?.toLowerCase() ?? "")) r.style.display = ""; });
      s.style.display = ok ? "" : "none";
      any ||= ok;
      el.querySelector<HTMLElement>(`[data-go="${CSS.escape(s.id.slice(3))}"]`)?.classList.toggle("st__nav--dim", !ok);
    });
    main.querySelector<HTMLElement>(".st__none")!.hidden = any;
  };
  q.oninput = () => { filter = q.value; applyFilter(); };
  applyFilter();
  el.oninput = el.onchange = e => {
    const t = e.target as HTMLInputElement;
    const key = t.dataset.set;
    if (!key || t.dataset.bool !== undefined) return;
    if (t.dataset.json !== undefined) {
      if (e.type !== "change") return;
      try { void settings.set(key, JSON.parse(t.value)); t.classList.remove("st__bad"); } catch { t.classList.add("st__bad"); }
      return;
    }
    if (e.type === "input" && t.tagName === "SELECT") return;
    if (e.type === "input" && t.dataset.num === undefined) return void debounce(key, () => settings.set(key, t.value));
    void settings.set(key, t.dataset.num !== undefined ? Number(t.value) : t.value);
  };
  el.onclick = e => {
    const t = (e.target as HTMLElement).closest<HTMLButtonElement>("button");
    if (!t) return;
    if (t.dataset.bool !== undefined) {
      const on = !t.classList.contains("st__sw--on");
      t.classList.toggle("st__sw--on", on); t.textContent = on ? "[x] on" : "[ ] off";
      void settings.set(t.dataset.set!, on);
    }
    if (t.dataset.go) main.querySelector(`#st-${CSS.escape(t.dataset.go)}`)?.scrollIntoView({ block: "start", behavior: "smooth" });
    if (t.dataset.url) void run("glyph.openExternal", t.dataset.url);
    if (t.dataset.shell !== undefined) {
      const want = !shellOn;
      invoke("shell_integration", { enable: want }).then(() => { shellOn = want; t.outerHTML = shellBtn(); toast(want ? "added to the explorer menu" : "removed from the explorer menu", "ok"); }).catch(err => toast(String(err), "err", 5000));
    }
  };
  el.onkeydown = e => {
    e.stopPropagation();
    if (e.ctrlKey && e.key === "f") { e.preventDefault(); q.focus(); q.select(); }
    if (e.key === "Escape" && document.activeElement === q && q.value) { q.value = filter = ""; applyFilter(); }
  };
  bindServers(el);
  bus.emit("lsp:status");
  if (focus) requestAnimationFrame(() => main.querySelector(`#st-${CSS.escape(focus)}`)?.scrollIntoView({ block: "start" }));
}
bus.on("settings", () => refreshPreview());
const timers = new Map<string, number>();
function debounce(k: string, f: () => void) { clearTimeout(timers.get(k)); timers.set(k, window.setTimeout(f, 400)); }
export { fill };
