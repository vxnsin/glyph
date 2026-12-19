// full-width pages behind the top tabs: the open vsx marketplace and the settings form.
import { bus, esc, run, settings } from "../core";
import { contrib } from "../contrib";
import { hostRequest, hostState } from "../exthost";
import { installFromOpenVsx } from "./extview";
import { toast } from "./overlays";

// ---------- marketplace ----------
const OVSX = "https://open-vsx.org/api";
let mq = "", mSort: "downloadCount" | "relevance" | "rating" = "downloadCount", mCat = "";
let mItems: any[] | null = null, mBusy = false, mErr = "";
const CATS = ["", "Themes", "Programming Languages", "Linters", "Formatters", "Snippets", "Debuggers", "Other"];

async function searchOvsx(q: string, sort: string, category: string): Promise<any[]> {
  const u = `${OVSX}/-/search?size=48&sortOrder=desc&sortBy=${sort}${q ? `&query=${encodeURIComponent(q)}` : ""}${category ? `&category=${encodeURIComponent(category)}` : ""}`;
  try {
    const r = await fetch(u);
    if (!r.ok) throw new Error(`open vsx answered ${r.status}`);
    return (await r.json()).extensions ?? [];
  } catch (e) {
    // the webview may block the request; the extension host can always reach it
    if (hostState === "running" && q) return hostRequest("openvsx/search", { query: q });
    throw e;
  }
}

async function loadMarket(el: HTMLElement) {
  mBusy = true; mErr = ""; renderMarket(el, false);
  try { mItems = await searchOvsx(mq, mq ? (mSort === "downloadCount" ? "relevance" : mSort) : mSort, mCat); }
  catch (e) { mErr = String(e); mItems = []; }
  mBusy = false; renderMarket(el, false);
}

function card(x: any) {
  const id = `${x.namespace}.${x.name}`.toLowerCase();
  const have = contrib.exts.some(e => e.id === id);
  const icon = x.files?.icon ? `<img src="${esc(x.files.icon)}" alt="" loading="lazy">` : `<span>${esc((x.displayName ?? x.name)[0] ?? "?")}</span>`;
  return `<div class="mk">
    <div class="mk__ic">${icon}</div>
    <div class="mk__b">
      <div class="mk__t">${esc(x.displayName ?? x.name)}</div>
      <div class="mk__id">${esc(x.namespace)} · ${esc(x.version ?? "")} · ${Number(x.downloadCount ?? x.downloads ?? 0).toLocaleString("en")} ↓${x.averageRating ? ` · ★ ${Number(x.averageRating).toFixed(1)}` : ""}</div>
      <div class="mk__d">${esc(x.description ?? "")}</div>
    </div>
    <button class="mo-btn mo-btn--sm ${have ? "mo-btn--ghost" : "mo-btn--primary"} mk__go" data-ns="${esc(x.namespace)}" data-n="${esc(x.name)}" ${have ? "disabled" : ""}>${have ? "installed" : "install"}</button>
  </div>`;
}

export function renderMarket(el: HTMLElement, fetchIfEmpty = true) {
  if (fetchIfEmpty && mItems === null && !mBusy) { void loadMarket(el); return; }
  const focused = document.activeElement?.classList.contains("mk-q");
  el.innerHTML = `<div class="pg">
    <div class="mo-box pg__box">
      <div class="mo-tb"><span class="mo-tb__dot"></span><span class="mo-tb__dot"></span><span class="mo-tb__dot"></span><span class="mo-tb__t">~/extensions · open-vsx.org</span></div>
      <div class="pg__in">
        <div class="mk-bar">
          <span class="mo-a">›</span><input class="mo-input mk-q" placeholder="search extensions… ↵" value="${esc(mq)}" spellcheck="false">
          <select class="mo-input mk-sort">${[["downloadCount", "most downloaded"], ["rating", "best rated"], ["relevance", "relevance"]].map(([v, l]) => `<option value="${v}" ${v === mSort ? "selected" : ""}>${l}</option>`).join("")}</select>
          <button class="mo-btn mo-btn--sm" data-mk="vsix">install .vsix</button>
        </div>
        <div class="mk-cats">${CATS.map(c => `<button class="mo-chip ${c === mCat ? "mo-chip--accent" : "mo-chip--dim"}" data-mcat="${esc(c)}">${esc(c || "all")}</button>`).join("")}</div>
        ${mBusy ? `<div class="pg__hd">loading<span class="mo-cur">█</span></div>` : ""}
        ${mErr ? `<div class="pg__hd mo-a">${esc(mErr)}</div>` : ""}
        <div class="mk-grid">${(mItems ?? []).map(card).join("")}</div>
        ${mItems && !mItems.length && !mBusy && !mErr ? `<div class="pg__hd">nothing found</div>` : ""}
        <p class="pg__note">installed extensions and what each one does are in the left bar (≡ icon). extensions run in a node host with part of the vs code api, see the readme for what works.</p>
      </div>
    </div>
  </div>`;
  const q = el.querySelector<HTMLInputElement>(".mk-q")!;
  q.onkeydown = e => { e.stopPropagation(); if (e.key === "Enter") { mq = q.value.trim(); void loadMarket(el); } };
  if (focused) { q.focus(); q.setSelectionRange(q.value.length, q.value.length); }
  el.querySelector<HTMLSelectElement>(".mk-sort")!.onchange = e => { mSort = (e.target as HTMLSelectElement).value as any; void loadMarket(el); };
  el.onclick = async e => {
    const t = (e.target as HTMLElement).closest<HTMLButtonElement>("button");
    if (!t) return;
    if (t.dataset.mcat !== undefined) { mCat = t.dataset.mcat; void loadMarket(el); }
    else if (t.dataset.mk === "vsix") void run("workbench.extensions.action.installVSIX");
    else if (t.dataset.ns) {
      if (hostState !== "running") return toast("downloads go through the extension host, which is not running", "err");
      t.disabled = true; t.textContent = "…";
      await installFromOpenVsx(t.dataset.ns, t.dataset.n!);
      renderMarket(el, false);
    }
  };
}

// ---------- settings ----------
type Field = { key: string; label: string; hint?: string } & (
  | { kind: "select"; options: () => { v: string; l: string }[]; def: string }
  | { kind: "number"; def: number; min: number; max: number }
  | { kind: "bool"; def: boolean }
  | { kind: "text"; def: string; placeholder?: string }
);
const SECTIONS: { title: string; fields: Field[] }[] = [
  { title: "look", fields: [
    { key: "workbench.colorTheme", label: "color theme", kind: "select", def: "glyph crimson", options: () => contrib.themes.map(t => ({ v: t.label, l: `${t.label}  ·  ${t.ext}` })) },
    { key: "workbench.iconTheme", label: "file icons", kind: "select", def: "material-icon-theme", options: () => [...contrib.iconThemes.map(t => ({ v: t.id, l: `${t.label}  ·  ${t.ext}` })), { v: "glyph", l: "glyph (plain characters)" }] },
    { key: "workbench.asciiBackground", label: "ascii background on the start page", kind: "bool", def: true },
  ] },
  { title: "editor", fields: [
    { key: "editor.fontSize", label: "font size", kind: "number", def: 13, min: 8, max: 32 },
    { key: "editor.tabSize", label: "tab size", kind: "number", def: 4, min: 1, max: 12 },
    { key: "editor.wordWrap", label: "word wrap", kind: "select", def: "off", options: () => [{ v: "off", l: "off" }, { v: "on", l: "on" }] },
    { key: "editor.wordBasedSuggestions", label: "suggest words from the open file", kind: "bool", def: true },
  ] },
  { title: "terminal", fields: [
    { key: "terminal.integrated.shell", label: "shell", kind: "text", def: "", placeholder: "pwsh / powershell.exe / bash …", hint: "empty picks pwsh, then powershell" },
  ] },
  { title: "discord", fields: [
    { key: "discord.enabled", label: "show what you edit on discord", kind: "bool", def: false },
    { key: "discord.clientId", label: "application id", kind: "text", def: "", placeholder: "from discord.com/developers", hint: "create an application named glyph there and paste its id" },
    { key: "discord.showFileName", label: "include the file name", kind: "bool", def: true },
  ] },
];

function field(f: Field) {
  const v = settings.get<any>(f.key, f.def);
  let input = "";
  if (f.kind === "select") input = `<select class="mo-input" data-set="${f.key}">${f.options().map(o => `<option value="${esc(o.v)}" ${o.v === v ? "selected" : ""}>${esc(o.l)}</option>`).join("")}</select>`;
  if (f.kind === "number") input = `<input class="mo-input" type="number" min="${f.min}" max="${f.max}" value="${esc(String(v))}" data-set="${f.key}" data-num>`;
  if (f.kind === "bool") input = `<button class="st__sw${v ? " st__sw--on" : ""}" data-set="${f.key}" data-bool aria-pressed="${!!v}">${v ? "[x] on" : "[ ] off"}</button>`;
  if (f.kind === "text") input = `<input class="mo-input" value="${esc(String(v))}" placeholder="${esc(f.placeholder ?? "")}" data-set="${f.key}" spellcheck="false">`;
  return `<label class="st__row"><span class="st__l">${esc(f.label)}<span class="st__k">${esc(f.key)}</span>${f.hint ? `<span class="st__h">${esc(f.hint)}</span>` : ""}</span>${input}</label>`;
}

let lspStatus: { lang: string; label: string; cmd: string; found: boolean; install?: string; via?: string }[] | null = null;
export function setLspStatus(s: typeof lspStatus) {
  lspStatus = s;
  const el = document.querySelector<HTMLElement>(".page--on[data-page=settings] .st__lsp");
  if (el) el.innerHTML = lspRows();
}
const lspRows = () => lspStatus ? lspStatus.map(l => `<div class="st__lr"><span class="${l.found ? "mo-ok" : "mo-a"}">${l.found ? "●" : "○"}</span><b>${esc(l.label)}</b><code title="${esc(l.cmd)}">${esc(l.cmd)}</code>${l.found ? `<span class="st__h">ready</span>` : l.install ? `<button class="mo-btn mo-btn--sm" data-lsp="${esc(l.lang)}" title="npm install ${esc(l.install)}">install</button>` : `<span class="st__h" title="${esc(l.via ?? "")}">${esc(l.via ?? "not on PATH")}</span>`}</div>`).join("") : `<span class="st__h">checking…</span>`;

export function renderSettingsPage(el: HTMLElement) {
  el.innerHTML = `<div class="pg">
    <div class="mo-box pg__box">
      <div class="mo-tb"><span class="mo-tb__dot"></span><span class="mo-tb__dot"></span><span class="mo-tb__dot"></span><span class="mo-tb__t">~/settings</span></div>
      <div class="pg__in">
        ${SECTIONS.map(s => `<div class="pg__hd">${esc(s.title)}</div>${s.fields.map(field).join("")}`).join("")}
        <div class="pg__hd">language servers</div>
        <p class="st__h" style="margin:0 0 8px">completion, hover, errors and go to definition. started when you open a file of that language. npm ones install into ~/.glyph/servers.</p>
        <div class="st__lsp">${lspRows()}</div>
        <div class="st__end">
          <button class="mo-btn mo-btn--sm" data-cmd="workbench.action.openSettingsJson">open settings.json</button>
          <span class="st__h">${esc(settings.path)}</span>
        </div>
      </div>
    </div>
  </div>`;
  el.oninput = el.onchange = e => {
    const t = e.target as HTMLInputElement;
    const key = t.dataset.set;
    if (!key || t.dataset.bool !== undefined) return;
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
    if (t.dataset.lsp) bus.emit("lsp:install", t.dataset.lsp);
  };
  el.onkeydown = e => e.stopPropagation();
  bus.emit("lsp:status");
}
const timers = new Map<string, number>();
function debounce(k: string, f: () => void) { clearTimeout(timers.get(k)); timers.set(k, window.setTimeout(f, 400)); }
