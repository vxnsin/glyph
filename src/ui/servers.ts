// the language servers section of the settings page: installed servers by default, the whole
// catalog (src/lsp-catalog.json plus glyph's own defaults) while something is typed in the search
import { bus, esc } from "../core";
import type { ServerRow } from "../lsp";

let rows: ServerRow[] | null = null;
let query = "";

export function setServerRows(r: ServerRow[]) {
  rows = r;
  const list = document.querySelector<HTMLElement>(".page--on[data-page=settings] .ls__list");
  if (list) list.innerHTML = listHtml();
  const q = document.querySelector<HTMLInputElement>(".page--on[data-page=settings] .ls__q");
  if (q) q.placeholder = placeholder();
}

const placeholder = () => (rows ? `search all ${rows.length} language servers` : "search language servers");

export const serversHtml = () => `<div class="ls">
  <div class="ls__top"><span class="mo-a">›</span><input class="mo-input ls__q" placeholder="${esc(placeholder())}" value="${esc(query)}" spellcheck="false"></div>
  <div class="ls__list">${listHtml()}</div>
</div>`;

export function bindServers(el: HTMLElement) {
  const q = el.querySelector<HTMLInputElement>(".ls__q");
  const list = el.querySelector<HTMLElement>(".ls__list");
  if (!q || !list) return;
  q.oninput = () => { query = q.value; list.innerHTML = listHtml(); };
  list.onclick = e => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>("button");
    if (b?.dataset.lspInstall) bus.emit(b.dataset.lspInstall.startsWith("glyph:") ? "lsp:install" : "lsp:catalog-install", b.dataset.lspInstall.replace(/^glyph:/, ""));
    if (b?.dataset.lspUse) bus.emit("lsp:use", b.dataset.lspUse);
    if (b?.dataset.lspRemove) bus.emit("lsp:remove", b.dataset.lspRemove);
  };
}

const MAX = 80;
function listHtml() {
  if (!rows) return `<span class="st__h">checking…</span>`;
  const f = query.trim().toLowerCase();
  let pick: ServerRow[];
  if (f) {
    const score = (r: ServerRow) => (r.name.toLowerCase() === f ? 0 : r.ids.includes(f) || r.langs.toLowerCase().split(", ").includes(f) ? 1 : r.name.toLowerCase().startsWith(f) ? 2 : 3);
    pick = rows.filter(r => r.hay.includes(f)).sort((a, b) => score(a) - score(b) || Number(b.installed) - Number(a.installed) || Number(b.standard) - Number(a.standard) || a.ids.length - b.ids.length || a.name.localeCompare(b.name));
  } else pick = rows.filter(r => r.installed || r.busy).sort((a, b) => Number(!!b.active.length) - Number(!!a.active.length) || a.name.localeCompare(b.name));
  if (!pick.length) return f
    ? `<span class="st__h">nothing matches "${esc(query)}"</span>`
    : `<span class="st__h">no language servers installed yet. search above, by name or language.</span>`;
  const more = pick.length > MAX ? `<span class="st__h">${pick.length - MAX} more, keep typing</span>` : "";
  return pick.slice(0, MAX).map(row).join("") + more;
}

function row(r: ServerRow) {
  const on = r.active.length ? `on for ${r.active.slice(0, 3).join(", ")}${r.active.length > 3 ? ` +${r.active.length - 3}` : ""}` : "";
  const remove = r.canRemove ? `<button class="mo-btn mo-btn--sm mo-btn--ghost" data-lsp-remove="${esc(r.key)}" title="delete it from ~/.glyph/servers">uninstall</button>` : "";
  const end = r.busy ? `<span class="st__h">${r.installed ? "uninstalling…" : "installing…"}</span>`
    : r.installed ? remove + (on ? `<span class="st__h" title="${esc(r.active.join(", "))}">${esc(on)}</span>` : r.key.includes(":") ? `<span class="st__h">installed</span>` : `<button class="mo-btn mo-btn--sm mo-btn--ghost" data-lsp-use="${esc(r.key)}" title="start this server for ${esc(r.ids.join(", "))}">use</button>`)
    : r.canInstall ? `<button class="mo-btn mo-btn--sm" data-lsp-install="${esc(r.key)}" title="${esc(r.how ?? "")}">install</button>`
    : r.home ? `<button class="mo-btn mo-btn--sm mo-btn--ghost" data-url="${esc(r.home)}" title="glyph can't install this one on windows">homepage</button>`
    : `<span class="st__h">${esc(r.how ?? "not on PATH")}</span>`;
  const meta = [r.langs, r.version && `${r.kind} ${r.version}`].filter(Boolean).join(" · ");
  return `<div class="ls__r"><span class="${r.installed ? "mo-ok" : "mo-d"}">${r.installed ? "●" : "○"}</span>
    <div class="ls__t"><div><b>${esc(r.name)}</b>${r.standard ? ` <span class="ls__tag">default</span>` : ""} <span class="ls__m">${esc(meta)}</span></div>${r.desc ? `<div class="ls__d" title="${esc(r.desc)}">${esc(r.desc)}</div>` : ""}</div><span class="ls__e">${end}</span></div>`;
}
