// extensions view: installed list with what each one contributes, open vsx search, .vsix install.
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { invoke, inTauri } from "../ipc";
import { bus, esc } from "../core";
import { contrib, type Installed } from "../contrib";
import { hostRequest, hostState, restartHost } from "../exthost";
import { toast } from "./overlays";

let host: HTMLElement;
let query = "";
let results: any[] | null = null;
let searching = false;
let status: { extensions: { id: string; active: boolean; error?: string }[]; gaps: { name: string; count: number }[] } | null = null;

export function mountExtensions(el: HTMLElement) {
  host = el;
  bus.on("extensions", () => { void loadStatus(); render(); });
  bus.on("ext:activated", () => void loadStatus());
  bus.on("exthost", () => void loadStatus());
  host.addEventListener("click", onClick);
  render();
}

async function loadStatus() {
  if (hostState !== "running") { status = null; return render(); }
  try { status = await hostRequest("host/status", {}); } catch { status = null; }
  render();
}

function tags(e: Installed) {
  const c = e.manifest.contributes ?? {};
  const t: string[] = [];
  if (c.themes?.length) t.push("theme");
  if (c.grammars?.length) t.push("grammar");
  if (c.languages?.length) t.push("language");
  if (c.snippets?.length) t.push("snippets");
  if (c.commands?.length) t.push(`${c.commands.length} commands`);
  if (c.keybindings?.length) t.push("keys");
  if (e.manifest.main) t.push("code");
  else if (e.manifest.browser) t.push("web only");
  return t;
}

function installedCard(e: Installed) {
  const st = status?.extensions.find(s => s.id === e.id);
  const state = e.manifest.main ? (st?.error ? `<span class="mo-chip mo-chip--accent">failed</span>` : st?.active ? `<span class="mo-chip mo-chip--ok">active</span>` : `<span class="mo-chip mo-chip--dim">idle</span>`) : "";
  return `<div class="ext${st?.error ? " ext--err" : ""}" title="${esc(st?.error ?? e.path)}">
    <div class="ext__t">${esc(e.manifest.displayName ?? e.manifest.name)}</div>
    <div class="ext__id">${esc(e.id)} · ${esc(e.manifest.version)}${e.builtin ? " · built-in" : ""}</div>
    ${e.manifest.description ? `<div class="ext__d">${esc(e.manifest.description)}</div>` : ""}
    <div class="ext__tags">${state}${tags(e).map(t => `<span class="mo-chip mo-chip--dim">${esc(t)}</span>`).join("")}</div>
    ${e.builtin ? "" : `<button class="mo-btn mo-btn--sm mo-btn--ghost mo-btn--danger ext__act" data-un="${esc(e.id)}">remove</button>`}
  </div>`;
}

function resultCard(x: any) {
  const id = `${x.namespace}.${x.name}`.toLowerCase();
  const have = contrib.exts.find(e => e.id === id);
  return `<div class="ext">
    <div class="ext__t">${esc(x.displayName ?? x.name)}</div>
    <div class="ext__id">${esc(x.namespace)}.${esc(x.name)} · ${esc(x.version)} · ${Number(x.downloads ?? 0).toLocaleString()} ↓</div>
    ${x.description ? `<div class="ext__d">${esc(x.description)}</div>` : ""}
    <button class="mo-btn mo-btn--sm ${have ? "mo-btn--ghost" : "mo-btn--primary"} ext__act" data-ns="${esc(x.namespace)}" data-n="${esc(x.name)}" ${have ? "disabled" : ""}>${have ? "installed" : "install"}</button>
  </div>`;
}

export function render() {
  if (!host) return;
  const installed = contrib.exts;
  const user = installed.filter(e => !e.builtin), builtin = installed.filter(e => e.builtin);
  const focused = document.activeElement?.classList.contains("exts__q");
  host.innerHTML = `<div class="exts">
    <input class="mo-input exts__q" placeholder="search open vsx… ↵" value="${esc(query)}" spellcheck="false">
    <div style="display:flex;gap:6px;margin-top:8px">
      <button class="mo-btn mo-btn--sm" data-act="vsix">install .vsix</button>
      <button class="mo-btn mo-btn--sm mo-btn--ghost" data-act="restart">restart host</button>
    </div>
    ${searching ? `<div class="exts__hd">searching<span class="mo-cur">█</span></div>` : ""}
    ${results ? `<div class="exts__hd">open vsx · ${results.length}</div>${results.map(resultCard).join("") || `<div class="ext__d">nothing found</div>`}` : ""}
    <div class="exts__hd">installed · ${user.length}</div>
    ${user.map(installedCard).join("") || `<div class="ext__d" style="margin-bottom:8px">nothing yet. search above, or try "dracula" or "sort lines".</div>`}
    <div class="exts__hd">built-in · ${builtin.length}</div>
    ${builtin.map(installedCard).join("")}
    ${status?.gaps.length ? `<div class="exts__hd">api gaps hit</div><div class="ext__d" style="-webkit-line-clamp:unset">${status.gaps.map(g => `${esc(g.name)} ×${g.count}`).join("<br>")}</div>` : ""}
  </div>`;
  const q = host.querySelector<HTMLInputElement>(".exts__q")!;
  q.onkeydown = e => { if (e.key === "Enter") { query = q.value.trim(); void search(); } e.stopPropagation(); };
  if (focused) { q.focus(); q.setSelectionRange(q.value.length, q.value.length); }
}

async function search() {
  if (!query) { results = null; return render(); }
  if (hostState !== "running") { toast("open vsx search runs in the extension host, which is not running", "err"); return; }
  searching = true; render();
  try { results = await hostRequest("openvsx/search", { query }); }
  catch (e) { toast(String(e), "err"); }
  searching = false; render();
}

export async function installFromOpenVsx(namespace: string, name: string) {
  toast(`downloading ${namespace}.${name}…`);
  try {
    const file = await hostRequest<string>("openvsx/download", { namespace, name });
    const id = await invoke<string>("ext_install_vsix", { path: file });
    await restartHost();
    toast(`installed ${id}`, "ok");
    return id;
  } catch (e) { toast(String(e), "err", 5000); return null; }
}

async function onClick(e: MouseEvent) {
  const t = (e.target as HTMLElement).closest<HTMLButtonElement>("button");
  if (!t) return;
  if (t.dataset.ns) { t.disabled = true; t.textContent = "…"; await installFromOpenVsx(t.dataset.ns, t.dataset.n!); render(); return; }
  if (t.dataset.un) {
    try { await invoke("ext_uninstall", { id: t.dataset.un }); await restartHost(); toast(`removed ${t.dataset.un}`, "ok"); }
    catch (err) { toast(String(err), "err"); }
    return;
  }
  if (t.dataset.act === "vsix") await installVsixDialog();
  if (t.dataset.act === "restart") { await restartHost(); toast("extension host restarted", "ok"); }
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
