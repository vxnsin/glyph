// extensions in the left bar: open vsx search (popular ones when the box is empty), installed and
// built-in lists. a click on a card opens the extension's own page as an editor tab.
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { invoke, inTauri } from "../ipc";
import { bus, esc } from "../core";
import { contrib, type Installed } from "../contrib";
import { hostRequest, hostState, restartHost } from "../exthost";
import { toast } from "./overlays";

const OVSX = "https://open-vsx.org/api";
let host: HTMLElement;
let query = "";
let results: any[] | null = null, popular: any[] | null = null;
let searching = false, tab: "market" | "installed" = "market";
export let status: { extensions: { id: string; active: boolean; error?: string }[]; gaps: { name: string; count: number }[] } | null = null;

export async function searchOvsx(q: string, size = 30): Promise<any[]> {
  const u = `${OVSX}/-/search?size=${size}&sortOrder=desc&sortBy=${q ? "relevance" : "downloadCount"}${q ? `&query=${encodeURIComponent(q)}` : ""}`;
  try {
    const r = await fetch(u);
    if (!r.ok) throw new Error(`open vsx answered ${r.status}`);
    return (await r.json()).extensions ?? [];
  } catch (e) {
    // the webview may be offline for fetch but the extension host can still reach it
    if (hostState === "running" && q) return hostRequest("openvsx/search", { query: q });
    throw e;
  }
}

export function mountExtensions(el: HTMLElement) {
  host = el;
  bus.on("extensions", () => { void loadStatus(); render(); });
  bus.on("ext:activated", () => void loadStatus());
  bus.on("exthost", () => void loadStatus());
  host.addEventListener("click", onClick);
  render();
}

/** called when the view becomes visible */
export function showExtensions() {
  if (!popular) searchOvsx("", 30).then(r => { popular = r; render(); }).catch(() => { popular = []; render(); });
  render();
}

async function loadStatus() {
  if (hostState !== "running") { status = null; return render(); }
  try { status = await hostRequest("host/status", {}); } catch { status = null; }
  render();
  bus.emit("ext:status");
}

export const isInstalled = (ns: string, name: string) => contrib.exts.some(e => e.id === `${ns}.${name}`.toLowerCase());

function installedRow(e: Installed) {
  const st = status?.extensions.find(s => s.id === e.id);
  const dot = e.manifest.main ? (st?.error ? `<span class="mo-a" title="${esc(st.error)}">✗</span>` : st?.active ? `<span class="mo-ok" title="active">●</span>` : `<span class="mo-d" title="idle">○</span>`) : `<span class="mo-d">·</span>`;
  const icon = e.manifest.icon ? `<img data-ext-icon="${esc(e.path + "/" + e.manifest.icon)}" alt="">` : `<span>${esc((e.manifest.displayName ?? e.manifest.name)[0])}</span>`;
  return `<div class="xr" data-open="${esc(e.id)}" title="${esc(st?.error ?? e.manifest.description ?? "")}">
    <div class="xr__ic">${icon}</div>
    <div class="xr__b"><div class="xr__t">${esc(e.manifest.displayName ?? e.manifest.name)}</div><div class="xr__d">${esc(e.manifest.description ?? e.id)}</div></div>
    <div class="xr__s">${dot}</div>
  </div>`;
}

function resultRow(x: any) {
  const have = isInstalled(x.namespace, x.name);
  const icon = x.files?.icon ? `<img src="${esc(x.files.icon)}" alt="" loading="lazy">` : `<span>${esc((x.displayName ?? x.name)[0] ?? "?")}</span>`;
  return `<div class="xr" data-open="${esc(x.namespace)}.${esc(x.name)}" data-remote="1">
    <div class="xr__ic">${icon}</div>
    <div class="xr__b"><div class="xr__t">${esc(x.displayName ?? x.name)}</div><div class="xr__d">${esc(x.description ?? "")}</div>
      <div class="xr__m">${esc(x.namespace)} · ${Number(x.downloadCount ?? x.downloads ?? 0).toLocaleString("en")} ↓</div></div>
    <button class="mo-btn mo-btn--sm ${have ? "mo-btn--ghost" : "mo-btn--primary"} xr__go" data-ns="${esc(x.namespace)}" data-n="${esc(x.name)}" ${have ? "disabled" : ""}>${have ? "✓" : "install"}</button>
  </div>`;
}

export function render() {
  if (!host) return;
  const user = contrib.exts.filter(e => !e.builtin), builtin = contrib.exts.filter(e => e.builtin);
  const focused = document.activeElement?.classList.contains("exts__q");
  const list = results ?? popular;
  host.innerHTML = `<div class="exts">
    <input class="mo-input exts__q" placeholder="search open vsx… ↵" value="${esc(query)}" spellcheck="false">
    <div class="exts__tabs">
      <button class="${tab === "market" ? "on" : ""}" data-tab="market">${results ? `results · ${results.length}` : "popular"}</button>
      <button class="${tab === "installed" ? "on" : ""}" data-tab="installed">installed · ${user.length + builtin.length}</button>
      <button data-act="vsix" title="install a .vsix file">.vsix</button>
    </div>
    ${tab === "market" ? `
      ${searching || (!list && !results) ? `<div class="exts__hd">loading<span class="mo-cur">█</span></div>` : ""}
      ${list ? list.map(resultRow).join("") || `<div class="ext__d">nothing found</div>` : ""}
    ` : `
      <div class="exts__hd">yours · ${user.length}</div>
      ${user.map(installedRow).join("") || `<div class="ext__d">nothing yet. search above.</div>`}
      <div class="exts__hd">built-in · ${builtin.length}</div>
      ${builtin.map(installedRow).join("")}
      ${status?.gaps.length ? `<div class="exts__hd">api gaps hit</div><div class="ext__d" style="-webkit-line-clamp:unset">${status.gaps.map(g => `${esc(g.name)} ×${g.count}`).join("<br>")}</div>` : ""}
      <button class="mo-btn mo-btn--sm mo-btn--ghost" data-act="restart" style="margin-top:10px">restart extension host</button>
    `}
  </div>`;
  const q = host.querySelector<HTMLInputElement>(".exts__q")!;
  q.onkeydown = e => {
    e.stopPropagation();
    if (e.key === "Enter") { query = q.value.trim(); tab = "market"; void search(); }
    if (e.key === "Escape") { q.value = ""; query = ""; results = null; render(); }
  };
  if (focused) { q.focus(); q.setSelectionRange(q.value.length, q.value.length); }
  void loadIcons();
}

// icons of installed extensions are files on disk: read them through the core once
const iconCache = new Map<string, string>();
async function loadIcons() {
  for (const img of host.querySelectorAll<HTMLImageElement>("img[data-ext-icon]")) {
    const p = img.dataset.extIcon!;
    if (!iconCache.has(p)) {
      try {
        const bytes = await invoke<number[]>("read_bytes", { path: p });
        iconCache.set(p, URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: p.endsWith(".svg") ? "image/svg+xml" : "image/png" })));
      } catch { iconCache.set(p, ""); }
    }
    if (iconCache.get(p)) img.src = iconCache.get(p)!; else img.replaceWith(Object.assign(document.createElement("span"), { textContent: "·" }));
  }
}
export const extIconUrl = (p: string) => iconCache.get(p);

async function search() {
  if (!query) { results = null; return render(); }
  searching = true; render();
  try { results = await searchOvsx(query); }
  catch (e) { toast(String(e), "err"); results = []; }
  searching = false; render();
}

export async function installFromOpenVsx(namespace: string, name: string) {
  if (hostState !== "running") { toast("downloads go through the extension host, which is not running", "err"); return null; }
  toast(`downloading ${namespace}.${name}…`);
  try {
    const file = await hostRequest<string>("openvsx/download", { namespace, name });
    const id = await invoke<string>("ext_install_vsix", { path: file });
    await restartHost();
    toast(`installed ${id}`, "ok");
    return id;
  } catch (e) { toast(String(e), "err", 5000); return null; }
}

export async function uninstall(id: string) {
  try { await invoke("ext_uninstall", { id }); await restartHost(); toast(`removed ${id}`, "ok"); return true; }
  catch (err) { toast(String(err), "err"); return false; }
}

async function onClick(e: MouseEvent) {
  const t = e.target as HTMLElement;
  const b = t.closest<HTMLButtonElement>("button");
  if (b?.dataset.tab) { tab = b.dataset.tab as any; return render(); }
  if (b?.dataset.ns) { b.disabled = true; b.textContent = "…"; await installFromOpenVsx(b.dataset.ns, b.dataset.n!); render(); return; }
  if (b?.dataset.act === "vsix") return installVsixDialog();
  if (b?.dataset.act === "restart") { await restartHost(); toast("extension host restarted", "ok"); return; }
  const row = t.closest<HTMLElement>("[data-open]");
  if (row) {
    const remote = (results ?? popular ?? []).find(x => `${x.namespace}.${x.name}` === row.dataset.open);
    bus.emit("ext:open", { id: row.dataset.open, remote });
  }
}

export async function installVsixDialog() {
  if (!inTauri) return toast("needs the desktop app", "err");
  const file = await openDialog({ multiple: false, filters: [{ name: "VS Code extension", extensions: ["vsix"] }] });
  if (!file) return;
  try {
    const id = await invoke<string>("ext_install_vsix", { path: String(file) });
    await restartHost();
    toast(`installed ${id}`, "ok");
  } catch (e) { toast(String(e), "err", 5000); }
}
