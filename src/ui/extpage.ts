// an extension's own page, opened as an editor tab: header, install/remove, what it contributes,
// and its readme. the readme is untrusted html from the internet, so it renders in a sandboxed
// iframe where scripts cannot run (plus a csp), so it never reaches the app's ipc.
import { marked } from "marked";
import { invoke } from "../ipc";
import { bus, esc, run, settings } from "../core";
import { contrib } from "../contrib";
import { extIconUrl, installFromOpenVsx, isInstalled, status, uninstall } from "./extview";

const OVSX = "https://open-vsx.org/api";
const metaCache = new Map<string, any>();

async function remoteMeta(id: string) {
  if (metaCache.has(id)) return metaCache.get(id);
  const [ns, name] = id.split(/\.(.+)/);
  const r = await fetch(`${OVSX}/${ns}/${name}`);
  if (!r.ok) throw new Error(`open vsx: ${r.status}`);
  const j = await r.json();
  metaCache.set(id, j);
  return j;
}

async function localReadme(path: string) {
  for (const f of ["README.md", "readme.md", "Readme.md", "README.MD"]) {
    try { return await invoke<string>("read_text", { path: `${path}/${f}` }); } catch {}
  }
  return "";
}

function css() {
  const cs = getComputedStyle(document.documentElement);
  const v = (n: string) => cs.getPropertyValue(n).trim();
  return `body{margin:0;padding:4px 2px 40px;background:transparent;color:${v("--mo-fg")};font:12.5px/1.65 "JetBrains Mono",ui-monospace,monospace}
a{color:${v("--mo-accent")}}h1,h2,h3{color:${v("--mo-strong")};font-weight:700;border-bottom:1px dashed ${v("--mo-line")};padding-bottom:4px}
h1{font-size:18px}h2{font-size:15px}h3{font-size:13px}code{background:${v("--mo-g1")};padding:1px 4px}
pre{background:${v("--mo-g1")};border:1px solid ${v("--mo-line")};padding:10px;overflow:auto}pre code{background:none;padding:0}
img{max-width:100%}table{border-collapse:collapse}td,th{border:1px solid ${v("--mo-line")};padding:4px 8px}
blockquote{margin:0;padding-left:12px;border-left:2px solid ${v("--mo-accent")};color:${v("--mo-muted")}}hr{border:0;border-top:1px dashed ${v("--mo-line")}}`;
}

// untranslated "%key%" titles (remote manifests come without package.nls.json): show the id instead
const nls = (v: any, fb: string) => (typeof v === "string" && !/^%.*%$/.test(v) ? v : fb);
function contributes(m: any) {
  const c = m?.contributes ?? {};
  const rows: [string, string[]][] = [
    ["themes", (c.themes ?? []).map((t: any) => nls(t.label, t.id ?? t.path))],
    ["icon themes", (c.iconThemes ?? []).map((t: any) => t.label ?? t.id)],
    ["languages", (c.languages ?? []).map((l: any) => l.aliases?.[0] ?? l.id)],
    ["commands", (c.commands ?? []).map((x: any) => { const t = nls(x.title, x.command); const cat = nls(x.category, ""); return (cat ? `${cat}: ` : "") + t; })],
    ["settings", (Array.isArray(c.configuration) ? c.configuration : c.configuration ? [c.configuration] : []).flatMap((x: any) => Object.keys(x.properties ?? {}))],
    ["keybindings", (c.keybindings ?? []).map((k: any) => `${k.key} → ${k.command}`)],
    ["snippets", (c.snippets ?? []).map((s: any) => s.language)],
  ];
  return rows.filter(([, v]) => v.length);
}

export async function renderExtPage(el: HTMLElement, id: string, remoteHint?: any) {
  const lid = id.toLowerCase();
  const local = contrib.exts.find(e => e.id === lid);
  el.innerHTML = `<div class="xp"><div class="pg__hd">loading<span class="mo-cur">█</span></div></div>`;
  let meta: any = remoteHint ?? null, readme = "";
  try { meta = await remoteMeta(id); } catch { /* offline or not on open vsx */ }
  const m = local?.manifest ?? meta;
  if (!m) { el.innerHTML = `<div class="xp"><div class="pg__hd">${esc(id)} not found</div></div>`; return; }
  if (local) readme = await localReadme(local.path);
  else if (meta?.files?.manifest && !meta.manifest) { try { meta.manifest = await (await fetch(meta.files.manifest)).json(); } catch {} }
  if (!readme && meta?.files?.readme) { try { readme = await (await fetch(meta.files.readme)).text(); } catch {} }

  const [ns, name] = [m.publisher ?? meta?.namespace ?? id.split(".")[0], m.name ?? id.split(".").slice(1).join(".")];
  const installed = !!local || isInstalled(ns, name);
  const st = status?.extensions.find(s => s.id === lid);
  const iconSrc = local?.manifest.icon ? extIconUrl(local.path + "/" + local.manifest.icon) : meta?.files?.icon;
  const repo = typeof m.repository === "string" ? m.repository : m.repository?.url ?? meta?.repository;
  const conf = contributes(local?.manifest ?? meta?.manifest ?? m);
  const themes = (local?.manifest.contributes?.themes ?? []) as any[];
  el.innerHTML = `<div class="xp">
    <div class="xp__hd">
      <div class="xp__ic">${iconSrc ? `<img src="${esc(iconSrc)}" alt="">` : `<span>${esc((m.displayName ?? name)[0])}</span>`}</div>
      <div class="xp__b">
        <h1 class="xp__t">${esc(m.displayName ?? name)}</h1>
        <div class="xp__id">${esc(ns)}.${esc(name)} · v${esc(local?.manifest.version ?? meta?.version ?? "")}${local?.builtin ? " · built-in" : ""}${meta?.downloadCount ? ` · ${Number(meta.downloadCount).toLocaleString("en")} ↓` : ""}${meta?.averageRating ? ` · ★ ${Number(meta.averageRating).toFixed(1)}` : ""}${m.license ?? meta?.license ? ` · ${esc(m.license ?? meta.license)}` : ""}</div>
        <p class="xp__d">${esc(m.description ?? "")}</p>
        <div class="xp__acts">
          ${installed
            ? (local?.builtin ? `<span class="mo-chip mo-chip--dim">built-in</span>` : `<button class="mo-btn mo-btn--sm mo-btn--ghost mo-btn--danger" data-x="remove">uninstall</button>`)
            : `<button class="mo-btn mo-btn--sm mo-btn--primary" data-x="install">install</button>`}
          ${themes.length ? `<button class="mo-btn mo-btn--sm" data-x="theme">use theme</button>` : ""}
          ${installed && conf.some(([k]) => k === "settings") ? `<button class="mo-btn mo-btn--sm" data-x="settings">settings</button>` : ""}
          ${repo ? `<button class="mo-btn mo-btn--sm mo-btn--ghost" data-x="repo" title="${esc(repo)}">repository</button>` : ""}
          ${st ? (st.error ? `<span class="mo-chip mo-chip--accent" title="${esc(st.error)}">failed</span>` : st.active ? `<span class="mo-chip mo-chip--ok">active</span>` : `<span class="mo-chip mo-chip--dim">idle</span>`) : ""}
        </div>
      </div>
    </div>
    <div class="xp__body">
      <div class="xp__readme">${readme ? `<iframe sandbox="allow-same-origin" referrerpolicy="no-referrer" title="readme"></iframe>` : `<div class="ext__d">no readme</div>`}</div>
      <aside class="xp__side">${conf.map(([k, v]) => `<div class="pg__hd">${esc(k)} · ${v.length}</div><ul>${v.slice(0, 40).map(x => `<li>${esc(x)}</li>`).join("")}${v.length > 40 ? `<li class="mo-d">…</li>` : ""}</ul>`).join("") || `<div class="ext__d">contributes nothing glyph can show</div>`}</aside>
    </div>
  </div>`;
  const frame = el.querySelector<HTMLIFrameElement>("iframe");
  if (frame) {
    const html = await marked.parse(readme.replace(/<script[\s\S]*?<\/script>/gi, ""), { async: true });
    frame.srcdoc = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src https: data:; style-src 'unsafe-inline'"><style>${css()}</style>${html}`;
    // no allow-scripts: nothing in the readme runs, so letting us read its height is safe
    frame.onload = () => {
      const d = frame.contentDocument;
      if (!d) return;
      const fit = () => (frame.style.height = d.documentElement.scrollHeight + 20 + "px");
      fit();
      d.querySelectorAll("img").forEach(i => i.addEventListener("load", fit));
      d.addEventListener("click", ev => {
        const a = (ev.target as HTMLElement).closest?.("a");
        if (!a) return;
        ev.preventDefault();
        if (/^https?:/.test(a.href)) void run("glyph.openExternal", a.href);
      });
    };
  }
  el.onclick = async e => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-x]");
    if (!b) return;
    const x = b.dataset.x;
    if (x === "install") { b.disabled = true; b.textContent = "installing…"; if (await installFromOpenVsx(ns, name)) setTimeout(() => void renderExtPage(el, id), 1500); else { b.disabled = false; b.textContent = "install"; } }
    if (x === "remove") { b.disabled = true; if (await uninstall(lid)) setTimeout(() => void renderExtPage(el, id, meta), 1200); }
    if (x === "theme" && themes[0]) await settings.set("workbench.colorTheme", themes[0].label ?? themes[0].id);
    if (x === "settings") bus.emit("settings:open", lid);
    if (x === "repo" && repo) void run("glyph.openExternal", repo.replace(/^git\+/, "").replace(/\.git$/, ""));
  };
}
