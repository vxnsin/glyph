import "@fontsource/jetbrains-mono/400.css";
import "@fontsource/jetbrains-mono/700.css";
import "@fontsource/jetbrains-mono/800.css";
import "./styles/mosaic.css";
import "./styles/app.css";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { invoke, inTauri, listen } from "./ipc";
import { APP, basename, bus, command, commands, context, esc, eventKey, normKey, prettyKey, rel, run, settings, state, when } from "./core";
import { contrib, languageName, loadContributions, clearLanguageConfigCache } from "./contrib";
import { applyTheme } from "./theme";
import { resetGrammars } from "./textmate";
import { clearSnippetCache } from "./snippets";
import * as ed from "./editor";
import { editorBridge, runExtCommand, startHost, restartHost, hostRequest } from "./exthost";
import { diagnostics } from "./lsp";
import { mountTree, refresh as refreshTree, collapseAll } from "./ui/tree";
import { mountTerminal, newTerminal, focusTerminal, kill as killTerminal, sendTo, terminalCount } from "./ui/terminal";
import { mountExtensions, installVsixDialog, installFromOpenVsx } from "./ui/extview";
import { mountStatusbar, toggleStatusbar } from "./ui/statusbar";
import { openMenu, toast } from "./ui/overlays";
import { palette } from "./ui/palette";
import { channels, render as renderOutput, shownChannel, show as showOutput, log } from "./ui/output";
import { startBackground } from "./fx/background";
import { mountGit, refreshGit } from "./ui/git";
import { mountGithub, refreshGithub } from "./ui/github";
import { renderSettingsPage } from "./ui/pages";
import "./styles/motion.css";
import { renderExtPage } from "./ui/extpage";
import { changelogAfterUpdate, renderChangelog } from "./ui/changelog";
import { showExtensions } from "./ui/extview";
import { openUrl } from "@tauri-apps/plugin-opener";
import { loadIconTheme } from "./icons";
import { startPresence } from "./presence";
import { startUpdater, checkForUpdates } from "./updater";
import { mountSearch, focusSearch } from "./ui/search";
import { dragOut, externalItems } from "./ui/external";
import { startAutoSave, toggleAutoSave } from "./autosave";
import { renderViewer, viewerIcon, viewerKind } from "./ui/viewers";
import { canPreview, mountPreview, togglePreview } from "./ui/preview";

const LOGO = [
  " ██████  ██      ██    ██ ██████  ██   ██",
  "██       ██       ██  ██  ██   ██ ██   ██",
  "██   ███ ██        ████   ██████  ███████",
  "██    ██ ██         ██    ██      ██   ██",
  " ██████  ███████    ██    ██      ██   ██",
].join("\n");

// ---------- layout ----------
const app = document.getElementById("app")!;
// macos gets its own traffic lights on the left (tauri.macos.conf.json), everything else our buttons on the right
const IS_MAC = navigator.userAgent.includes("Mac");
document.documentElement.classList.toggle("os-mac", IS_MAC);
app.innerHTML = `
  <header class="tb" data-tauri-drag-region>
    <span class="tb__logo" data-tauri-drag-region><img src="/icon.png" alt="" class="tb__icon">${APP.name}</span>
    <nav class="cats" role="tablist">
      <button class="cat" data-cat="files"><span class="cat__k">1</span>editor</button>
      <button class="cat" data-cat="settings"><span class="cat__k">2</span>settings</button>
    </nav>
    <div class="tb__title" data-tauri-drag-region></div>
    <button class="tb__btn" data-cmd="workbench.action.showCommands">commands<span class="mo-kbd">ctrl+shift+p</span></button>
    ${IS_MAC ? "" : `<div class="tb__win">
      <button data-win="min" title="minimise"><svg viewBox="0 0 10 10"><path d="M0 5.5h10"/></svg></button>
      <button data-win="max" title="maximise"><svg viewBox="0 0 10 10"><path d="M.5.5h9v9h-9z"/></svg></button>
      <button data-win="close" class="tb__x" title="close"><svg viewBox="0 0 10 10"><path d="M0 0l10 10M10 0L0 10"/></svg></button>
    </div>`}
  </header>
  <div class="main">
    <nav class="act" aria-label="views">
      <button class="act__it act__it--on" data-side="files" title="file manager · ctrl+shift+e"><svg viewBox="0 0 16 16"><path d="M2 2h5l2 2h5v10H2z"/></svg></button>
      <button class="act__it" data-side="search" title="search · ctrl+shift+f"><svg viewBox="0 0 16 16"><circle cx="6.8" cy="6.8" r="4.3"/><path d="M10 10l4.3 4.3"/></svg></button>
      <button class="act__it" data-side="git" title="source control / github · ctrl+shift+g"><svg viewBox="0 0 16 16"><circle cx="4" cy="3.5" r="1.8"/><circle cx="4" cy="12.5" r="1.8"/><circle cx="12" cy="6" r="1.8"/><path d="M4 5.3v5.4M12 7.8c0 3-8 1.5-8 3"/></svg><span class="act__n" data-n="git"></span></button>
      <button class="act__it" data-side="github" title="github · pull requests, issues, actions"><svg viewBox="0 0 16 16"><path d="M6 13.5c-3 1-3-1.5-4.5-2M10 15v-2.5c0-.8.1-1.2-.4-1.7 1.8-.2 3.6-.9 3.6-4a3 3 0 0 0-.8-2.1c.1-.3.4-1.2-.1-2.3 0 0-.7-.2-2.2.8a7.6 7.6 0 0 0-4 0C4.6.2 3.9.4 3.9.4c-.5 1.1-.2 2-.1 2.3A3 3 0 0 0 3 4.8c0 3.1 1.8 3.8 3.6 4-.4.4-.6.9-.6 1.6V15"/></svg></button>
      <button class="act__it" data-side="ext" title="installed extensions · ctrl+shift+x"><svg viewBox="0 0 16 16"><path d="M2 2h5v5H2zM9 9h5v5H9zM2 9h5v5H2zM10 1.5l4.5 4.5L10 10.5 5.5 6z"/></svg></button>
      <span class="act__sp"></span>
      <button class="act__it" data-cat="settings" title="settings · ctrl+,"><svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="2.3"/><path d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M3.4 12.6l1.4-1.4M11.2 4.8l1.4-1.4"/></svg></button>
    </nav>
    <aside class="side">
      <div class="side__hd"></div>
      <div class="side__body" data-view="files"></div>
      <div class="side__body" data-view="search" style="display:none"></div>
      <div class="side__body" data-view="git" style="display:none"></div>
      <div class="side__body" data-view="github" style="display:none"></div>
      <div class="side__body" data-view="ext" style="display:none"></div>
      <div class="side__resize"></div>
    </aside>
    <section class="work">
      <div class="tabs" role="tablist"></div>
      <div class="editors"><div class="vpages"></div><div class="nofile"><span class="mo-a">›</span> no file open · <span class="mo-kbd">ctrl+p</span> go to file · <span class="mo-kbd">ctrl+o</span> open folder</div></div>
      <div class="panel">
        <div class="panel__resize"></div>
        <div class="panel__bar">
          <button class="panel__tab" data-panel="terminal">terminal</button>
          <button class="panel__tab" data-panel="output">output</button>
          <button class="panel__tab" data-panel="problems">problems<span class="n"></span></button>
          <span class="term-tabs"></span>
          <select class="out-sel mo-input" style="width:auto;padding:1px 6px;font-size:10.5px;margin-left:10px;display:none"></select>
          <div class="panel__end">
            <button class="mo-btn mo-btn--sm mo-btn--ghost" data-cmd="glyph.terminal.new" title="new terminal">+</button>
            <button class="mo-btn mo-btn--sm mo-btn--ghost" data-cmd="glyph.terminal.kill" title="kill terminal">kill</button>
            <button class="mo-btn mo-btn--sm mo-btn--ghost" data-cmd="workbench.action.togglePanel" title="close panel">×</button>
          </div>
        </div>
        <div class="panel__body">
          <div class="panel__view" data-pv="terminal"></div>
          <pre class="panel__view out" data-pv="output"></pre>
          <div class="panel__view probs" data-pv="problems"></div>
        </div>
      </div>
      <div class="page welcome" data-page="start"></div>
      <div class="page" data-page="settings"></div>
    </section>
  </div>
  <footer class="sb"></footer>`;

const $ = <T extends HTMLElement = HTMLElement>(s: string) => app.querySelector<T>(s)!;
const mainEl = $(".main"), work = $(".work"), tabsEl = $(".tabs"), welcome = $(".welcome"), titleEl = $(".tb__title"), nofile = $(".nofile");

// ---------- categories (top tabs) ----------
type Cat = "start" | "files" | "settings";
let cat: Cat = "start", settingsFocus: string | undefined;
function showCat(c: Cat) {
  cat = c;
  app.querySelectorAll<HTMLElement>(".cat").forEach(b => b.classList.toggle("cat--on", b.dataset.cat === c));
  app.querySelectorAll<HTMLElement>(".page").forEach(p => p.classList.toggle("page--on", p.dataset.page === c));
  work.classList.toggle("work--page", c !== "files");
  if (c === "start") { renderWelcome(); startWelcomeFx(); } else stopWelcomeFx();
  if (c === "settings") renderSettingsPage(app.querySelector<HTMLElement>("[data-page=settings]")!, settingsFocus);
  settingsFocus = undefined;
  if (c === "files") requestAnimationFrame(() => ed.view?.focus());
}
app.querySelectorAll<HTMLElement>("[data-cat]").forEach(b => b.onclick = () => showCat(b.dataset.cat as Cat));
let booting = true;
bus.on("active", (p: string) => { if (p && cat !== "files" && !booting) showCat("files"); });
// keys 1-4 with alt switch the top tabs
for (const [i, c] of (["files", "settings"] as Cat[]).entries()) command({ id: "glyph.cat." + c, title: c === "files" ? "go to editor" : "go to settings", category: "view", key: "alt+" + (i + 1), run: () => showCat(c), source: "glyph" });
command({ id: "glyph.welcome", title: "start screen", category: "view", run: () => showCat("start"), source: "glyph" });
$(".tb__logo").onclick = () => showCat(cat === "start" ? "files" : "start");
bus.on("settings:open", (id?: string) => { settingsFocus = id ? "ext:" + id : undefined; showCat("settings"); });

// ---------- window controls ----------
app.querySelectorAll<HTMLElement>("[data-win]").forEach(b => b.onclick = async () => {
  if (!inTauri) return;
  const w = getCurrentWindow();
  if (b.dataset.win === "close") await w.close();
  else if (b.dataset.win === "min") await w.minimize();
  else await w.toggleMaximize();
});
app.addEventListener("click", e => {
  const b = (e.target as HTMLElement).closest<HTMLElement>("[data-cmd]");
  if (b && !b.closest(".sb")) void run(b.dataset.cmd!);
});

// every way of closing (our button, the traffic lights, alt+f4) asks about unsaved files first
if (inTauri) void getCurrentWindow().onCloseRequested(async e => {
  e.preventDefault();
  if (await confirmCloseAll()) await getCurrentWindow().destroy();
});

async function confirmCloseAll() {
  for (const p of [...state.order]) if (state.docs.get(p)?.dirty) { await ed.activate(p); if (!(await ed.closeDoc(p))) return false; }
  return true;
}

// ---------- sidebar ----------

type Side = "files" | "search" | "git" | "github" | "ext";
let side: Side = "files";
const SIDE_TITLES: Record<Side, string> = { files: "file manager", search: "search", git: "source control", github: "github", ext: "extensions" };
function showSide(which: Side, toggle = false) {
  if (toggle && which === side && !mainEl.classList.contains("side-off")) { mainEl.classList.add("side-off"); return; }
  side = which;
  mainEl.classList.remove("side-off");
  app.querySelectorAll<HTMLElement>(".act__it[data-side]").forEach(t => t.classList.toggle("act__it--on", t.dataset.side === which));
  app.querySelectorAll<HTMLElement>(".side__body").forEach(v => (v.style.display = v.dataset.view === which ? "" : "none"));
  $(".side__hd").textContent = SIDE_TITLES[which];
  if (which === "git") void refreshGit();
  if (which === "github") void refreshGithub();
  if (which === "ext") showExtensions();
  if (which === "search") requestAnimationFrame(() => focusSearch());
}
app.querySelectorAll<HTMLElement>(".act__it[data-side]").forEach(t => t.onclick = () => showSide(t.dataset.side as Side, true));
dragResize($(".side__resize"), "x", w => { mainEl.style.setProperty("--side-w", Math.max(160, Math.min(560, w)) + "px"); });

// ---------- bottom panel ----------
let panelView: "terminal" | "output" | "problems" = "terminal";
function showPanel(v: typeof panelView) {
  panelView = v;
  work.classList.add("panel-on");
  app.querySelectorAll<HTMLElement>(".panel__tab").forEach(t => t.classList.toggle("panel__tab--on", t.dataset.panel === v));
  app.querySelectorAll<HTMLElement>(".panel__view").forEach(x => x.classList.toggle("panel__view--on", x.dataset.pv === v));
  $(".term-tabs").style.display = v === "terminal" ? "" : "none";
  $(".out-sel").style.display = v === "output" ? "" : "none";
  if (v === "terminal") void focusTerminal();
  if (v === "output") { renderOutSelect(); renderOutput($(".out")); }
  if (v === "problems") renderProblems();
}
const hidePanel = () => { work.classList.remove("panel-on"); ed.view?.focus(); };
app.querySelectorAll<HTMLElement>(".panel__tab").forEach(t => t.onclick = () => showPanel(t.dataset.panel as any));
dragResize($(".panel__resize"), "y", (_v, e) => {
  const r = work.getBoundingClientRect();
  work.style.setProperty("--panel-h", Math.max(80, Math.min(r.height - 120, r.bottom - e.clientY)) + "px");
});
bus.on("panel:show", (v: any) => showPanel(v));
bus.on("output:append", (l: { text: string; cls?: string }) => {
  if (panelView !== "output") return;
  const out = $(".out");
  const stick = out.scrollTop + out.clientHeight >= out.scrollHeight - 4;
  out.insertAdjacentHTML("beforeend", l.cls ? `<span class="${l.cls}">${esc(l.text)}</span>` : esc(l.text));
  if (stick) out.scrollTop = out.scrollHeight;
});
bus.on("output:render", () => { if (panelView === "output") renderOutput($(".out")); });
bus.on("output:channels", renderOutSelect);
function renderOutSelect() {
  const sel = $<HTMLSelectElement>(".out-sel");
  sel.innerHTML = [...channels.keys()].map(c => `<option ${c === shownChannel ? "selected" : ""}>${esc(c)}</option>`).join("");
  sel.onchange = () => showOutput(sel.value);
}

function renderProblems() {
  const list: { path: string; d: any }[] = [];
  for (const [path, owners] of diagnostics) for (const ds of owners.values()) for (const d of ds) list.push({ path, d });
  list.sort((a, b) => (a.d.severity ?? 1) - (b.d.severity ?? 1) || a.path.localeCompare(b.path));
  const n = list.filter(x => (x.d.severity ?? 1) <= 2).length;
  $(".panel__tab[data-panel=problems] .n").textContent = n ? String(n) : "";
  const el = $(".probs");
  el.innerHTML = list.length ? list.map((x, i) => `<div class="prob" data-i="${i}"><span class="prob__sev prob__sev--${x.d.severity ?? 1}">${(x.d.severity ?? 1) === 1 ? "✗" : (x.d.severity ?? 1) === 2 ? "!" : "·"}</span><span class="prob__msg">${esc(x.d.message.split("\n")[0])}</span><span class="prob__where">${esc(rel(x.path))}:${x.d.range.start.line + 1}:${x.d.range.start.character + 1}${x.d.source ? ` · ${esc(x.d.source)}` : ""}</span></div>`).join("") : `<div class="tree__empty">no problems.</div>`;
  el.onclick = e => {
    const r = (e.target as HTMLElement).closest<HTMLElement>(".prob");
    if (!r) return;
    const x = list[Number(r.dataset.i)];
    void ed.openDoc(x.path, { selection: { anchor: x.d.range.start, active: x.d.range.start } }).then(() => ed.reveal(x.path, x.d.range));
  };
}
bus.on("diagnostics", () => renderProblems());

// ---------- tabs ----------
// ---------- extension pages as editor tabs ----------
const vtabs: { id: string; name: string; el: HTMLElement; path?: string; icon?: string; dispose?: () => void }[] = [];
let vActive: string | null = null;
function openExtTab(id: string, remote?: any) {
  const key = "ext:" + id.toLowerCase();
  let t = vtabs.find(x => x.id === key);
  if (!t) {
    const el = document.createElement("div");
    el.className = "vpage";
    $(".vpages").append(el);
    t = { id: key, name: remote?.displayName ?? contrib.exts.find(e => e.id === id.toLowerCase())?.manifest.displayName ?? id, el };
    vtabs.push(t);
    void renderExtPage(el, id, remote);
  }
  showVtab(key);
}
function showVtab(key: string | null) {
  vActive = key;
  for (const t of vtabs) t.el.classList.toggle("vpage--on", t.id === key);
  $(".editors").classList.toggle("editors--v", !!key);
  if (key && cat !== "files") showCat("files");
  renderTabs();
}
/** opens a file: a viewer tab for images, media, archives and other binaries, the editor for text */
async function openFile(path: string, mode: "auto" | "text" | "viewer" = "auto") {
  path = path.replace(/\\/g, "/");
  const key = "view:" + path;
  if (mode === "viewer" || (mode === "auto" && !state.docs.has(path))) {
    if (vtabs.some(t => t.id === key)) return showVtab(key);
    const kind = await viewerKind(path);
    if (kind) {
      const el = document.createElement("div");
      el.className = "vpage";
      $(".vpages").append(el);
      const t = { id: key, name: basename(path), el, path, icon: viewerIcon(kind), dispose: undefined as undefined | (() => void) };
      vtabs.push(t);
      // an svg goes to the editor with the live preview next to it
      t.dispose = renderViewer(el, path, kind, () => { closeVtab(key); void openFile(path, "text").then(() => togglePreview(true, path)); });
      return showVtab(key);
    }
  }
  if (vtabs.some(t => t.id === key)) closeVtab(key);
  await ed.openDoc(path);
}

function closeVtab(key: string) {
  const i = vtabs.findIndex(t => t.id === key);
  if (i < 0) return;
  vtabs[i].dispose?.();
  vtabs[i].el.remove();
  vtabs.splice(i, 1);
  if (vActive === key) showVtab(vtabs[i]?.id ?? vtabs[i - 1]?.id ?? null);
  else renderTabs();
}
bus.on("ext:open", (x: { id: string; remote?: any }) => openExtTab(x.id, x.remote));
bus.on("page:open", (p: { key: string; name: string; render: (el: HTMLElement) => unknown; fresh?: boolean }) => {
  let t = vtabs.find(x => x.id === p.key);
  if (!t) {
    const el = document.createElement("div");
    el.className = "vpage";
    $(".vpages").append(el);
    t = { id: p.key, name: p.name, el };
    vtabs.push(t);
    void p.render(el);
  } else if (p.fresh) void p.render(t.el);
  showVtab(p.key);
});
bus.on("page:close", (key: string) => closeVtab(key));
bus.on("active", () => { if (vActive && state.active) showVtab(null); });
bus.on("changelog:open", () => {
  if (!vtabs.some(t => t.id === "changelog")) {
    const el = document.createElement("div");
    el.className = "vpage";
    $(".vpages").append(el);
    vtabs.push({ id: "changelog", name: "what's new", el });
    renderChangelog(el);
  }
  showVtab("changelog");
});

function renderTabs() {
  tabsEl.innerHTML = state.order.map(p => {
    const d = state.docs.get(p)!;
    const side = p !== state.active && ed.panes.some(x => x.path === p && x.view !== ed.view);
    return `<div class="tab${p === state.active ? " tab--on" : ""}${side ? " tab--side" : ""}${d.dirty ? " tab--dirty" : ""}" data-path="${esc(p)}" title="${esc(p)}" role="tab"><span class="tab__ic">■</span>${esc(d.name)}<button class="tab__x" aria-label="close"></button></div>`;
  }).join("") + vtabs.map(t => `<div class="tab tab--v${t.id === vActive ? " tab--on" : ""}" data-vtab="${esc(t.id)}"${t.path ? ` title="${esc(t.path)}"` : ""} role="tab"><span class="tab__ic">${t.icon ?? "⧉"}</span>${esc(t.name)}<button class="tab__x" aria-label="close"></button></div>`).join("");
  if (vActive) tabsEl.querySelectorAll(".tab:not(.tab--v)").forEach(x => x.classList.remove("tab--on"));
  tabsEl.querySelector(".tab--on")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  nofile.style.display = state.active || vActive ? "none" : "";
  const d = state.docs.get(state.active), vpath = vtabs.find(t => t.id === vActive)?.path;
  if (vpath) titleEl.innerHTML = `${state.root ? esc(basename(state.root)) + " › " : ""}<b>${esc(rel(vpath))}</b>`;
  else titleEl.innerHTML = d ? `${state.root ? esc(basename(state.root)) + " › " : ""}<b>${esc(rel(d.path))}</b>${d.dirty ? " ●" : ""}` : state.root ? `<b>${esc(basename(state.root))}</b>` : "";
  persistSession();
}
tabsEl.addEventListener("mousedown", e => {
  const tab = (e.target as HTMLElement).closest<HTMLElement>(".tab");
  if (!tab) return;
  if (tab.dataset.vtab) {
    if (e.button === 1 || (e.target as HTMLElement).closest(".tab__x")) { e.preventDefault(); closeVtab(tab.dataset.vtab); }
    else if (e.button === 0) showVtab(tab.dataset.vtab);
    return;
  }
  if (e.button === 1 || (e.target as HTMLElement).closest(".tab__x")) { e.preventDefault(); void ed.closeDoc(tab.dataset.path!); return; }
  if (e.button === 0) { if (vActive) showVtab(null); ed.activate(tab.dataset.path!); }
});
tabsEl.addEventListener("contextmenu", e => {
  const tab = (e.target as HTMLElement).closest<HTMLElement>(".tab");
  if (!tab) return;
  e.preventDefault();
  if (tab.dataset.vtab) {
    const key = tab.dataset.vtab, vp = vtabs.find(t => t.id === key)?.path;
    openMenu(e.clientX, e.clientY, [
      { head: vtabs.find(t => t.id === key)?.name ?? "" },
      { label: "close", hint: "ctrl+w", run: () => closeVtab(key) },
      { label: "close all viewers", run: () => { for (const t of [...vtabs]) closeVtab(t.id); } },
      ...(vp ? [{ sep: true as const }, { label: "open as text", run: () => { closeVtab(key); void openFile(vp, "text"); } }, { label: "copy path", run: () => navigator.clipboard.writeText(vp) }, ...externalItems(vp, false)] : []),
    ]);
    return;
  }
  const p = tab.dataset.path!;
  openMenu(e.clientX, e.clientY, [
    { head: basename(p) },
    { label: "close", hint: "ctrl+w", run: () => ed.closeDoc(p) },
    { label: "open to the side", hint: "ctrl+\\", run: () => ed.split(p) },
    ...(canPreview(p) ? [{ label: "open preview", hint: "ctrl+k v", run: () => run("glyph.svg.preview", p) }] : []),
    { label: "close others", run: async () => { for (const x of [...state.order]) if (x !== p) await ed.closeDoc(x); } },
    { label: "close all", run: async () => { for (const x of [...state.order]) await ed.closeDoc(x); } },
    { sep: true },
    { label: "copy path", run: () => navigator.clipboard.writeText(p) },
    { label: "reveal in tree", run: () => showSide("files") },
    ...externalItems(p, false),
  ]);
});
dragOut(tabsEl, ".tab[data-path]", el => el.dataset.path);
dragOut(tabsEl, ".tab[data-vtab^='view:']", el => el.dataset.vtab!.slice(5));
for (const ev of ["active", "dirty", "docs"]) bus.on(ev, renderTabs);

// ---------- welcome screen with the ascii background ----------
let stopFx: (() => void) | null = null;
function renderWelcome() {
  const recent = recents().slice(0, 6);
  welcome.innerHTML = `
    <div class="mo-bg"><pre class="mo-bg__a"></pre><pre class="mo-bg__b"></pre></div>
    <div class="mo-crt mo-crt--contained"></div>
    <div class="welcome__in">
      <pre class="welcome__logo">${LOGO}</pre>
      <p class="welcome__sub"><span class="mo-a">›</span> every glyph counts. <span class="mo-cur">█</span></p>
      <div class="mo-box">
        <div class="mo-tb"><span class="mo-tb__dot"></span><span class="mo-tb__dot"></span><span class="mo-tb__dot"></span><span class="mo-tb__t">~/start</span></div>
        <div class="welcome__acts">
          <button class="welcome__act" data-cmd="workbench.action.files.openFolder">open folder <span class="mo-kbd">ctrl+o</span></button>
          <button class="welcome__act" data-cmd="workbench.action.quickOpen">go to file <span class="mo-kbd">ctrl+p</span></button>
          <button class="welcome__act" data-cmd="workbench.action.showCommands">commands <span class="mo-kbd">ctrl+shift+p</span></button>
          <button class="welcome__act" data-cmd="workbench.view.extensions">extensions <span class="mo-kbd">ctrl+shift+x</span></button>
          <button class="welcome__act" data-cmd="workbench.view.scm">source control <span class="mo-kbd">ctrl+shift+g</span></button>
          <button class="welcome__act" data-cmd="glyph.cat.settings">settings <span class="mo-kbd">ctrl+,</span></button>
          <button class="welcome__act" data-cmd="workbench.action.selectTheme">theme <span class="mo-kbd">ctrl+k t</span></button>
          <button class="welcome__act" data-cmd="workbench.action.terminal.toggleTerminal">terminal <span class="mo-kbd">ctrl+\`</span></button>
        </div>
        ${recent.length ? `<div class="welcome__recent"><div class="exts__hd" style="margin-top:0">recent</div>${recent.map(r => `<button data-recent="${esc(r)}">${esc(r)}</button>`).join("")}</div>` : ""}
      </div>
      <div class="welcome__foot"><span>v${APP.version}</span><button data-url="https://github.com/vxnsin/glyph">github.com/vxnsin/glyph</button><button data-url="https://vensin.dev">vensin.dev</button></div>
    </div>`;
  welcome.querySelectorAll<HTMLElement>("[data-url]").forEach(b => b.onclick = () => void run("glyph.openExternal", b.dataset.url));
  welcome.querySelectorAll<HTMLElement>("[data-recent]").forEach(b => b.onclick = () => openFolder(b.dataset.recent!));
}
function startWelcomeFx() {
  if (stopFx || !settings.get("workbench.asciiBackground", true)) return;
  const a = welcome.querySelector<HTMLElement>(".mo-bg__a"), b = welcome.querySelector<HTMLElement>(".mo-bg__b");
  if (a && b) stopFx = startBackground(a, b, { fontSize: 14, hoverSelector: ".welcome__act,.welcome__recent button" });
}
function stopWelcomeFx() { stopFx?.(); stopFx = null; }

// ---------- folders, recents, session ----------
const recents = (): string[] => JSON.parse(localStorage.getItem("glyph.recent") ?? "[]");
function pushRecent(p: string) { localStorage.setItem("glyph.recent", JSON.stringify([p, ...recents().filter(x => x !== p)].slice(0, 12))); }
function persistSession() {
  if (!state.root) return;
  localStorage.setItem("glyph.session:" + state.root, JSON.stringify({ open: state.order, active: state.active }));
}

async function openFolder(path?: string) {
  if (!path) {
    if (!inTauri) path = "/demo";
    else {
      const picked = await openDialog({ directory: true, multiple: false });
      if (!picked) return;
      path = String(picked);
    }
  }
  path = path.replace(/\\/g, "/").replace(/\/$/, "");
  if (state.root && !(await confirmCloseAll())) return;
  for (const p of [...state.order]) await ed.closeDoc(p, true);
  state.root = path;
  bus.emit("root", path);
  context.set("workspaceFolderCount", 1);
  pushRecent(path);
  localStorage.setItem("glyph.lastRoot", path);
  await refreshTree();
  renderTabs();
  showSide("files");
  if (!booting) showCat("files");
  void restartHost();
  const session = JSON.parse(localStorage.getItem("glyph.session:" + path) ?? "null");
  if (session?.open?.length) {
    for (const p of session.open) if (await invoke<boolean>("path_exists", { path: p }).catch(() => false)) await ed.openDoc(p, { focus: false });
    if (session.active && state.docs.has(session.active)) ed.activate(session.active);
  }
}

// ---------- editor bridge for the extension host ----------
editorBridge.applyEdits = (p, edits, snippet) => ed.applyEdits(p, edits, snippet);
editorBridge.setSelections = (p, sels) => ed.setSelection(p, sels);
editorBridge.reveal = (p, r) => ed.reveal(p, r);
editorBridge.open = async (p, sel) => { await ed.openDoc(p, sel ? { selection: sel } : {}); if (sel) ed.reveal(p, sel.start ? sel : { start: sel.anchor ?? sel.start }); };
editorBridge.setLanguage = (p, l) => void ed.setLanguage(p, l);
editorBridge.terminal = (name, cwd) => { showPanel("terminal"); void newTerminal(cwd, name); };
editorBridge.terminalSend = (name, text) => sendTo(name, text);

// ---------- editor context menu ----------
$(".editors").addEventListener("contextmenu", e => {
  if (!state.active || !(e.target as HTMLElement).closest(".cm-editor")) return;
  e.preventDefault();
  const d = state.docs.get(state.active)!;
  const sel = ed.view.state.selection.main;
  const ctx = { editorHasSelection: !sel.empty, editorLangId: d.language, resourceLangId: d.language, editorTextFocus: true, resourceExtname: "." + d.name.split(".").pop(), resourceFilename: d.name };
  const extItems = (contrib.menus.get("editor/context") ?? []).filter(m => when(m.when, ctx)).map(m => {
    const c = contrib.commands.find(x => x.command === m.command);
    return { label: c ? (c.category ? `${c.category}: ${c.title}` : c.title) : m.command, run: () => runExtCommand(m.command) };
  });
  openMenu(e.clientX, e.clientY, [
    { head: d.name },
    { label: "go to definition", hint: "f12", run: () => ed.goToDefinition() },
    { label: "format document", hint: "shift+alt+f", run: () => ed.formatDocument() },
    { label: "toggle comment", hint: "ctrl+/", run: () => ed.commentLine() },
    { sep: true },
    { label: "cut", hint: "ctrl+x", disabled: sel.empty, run: () => { void navigator.clipboard.writeText(ed.view.state.sliceDoc(sel.from, sel.to)); ed.view.dispatch({ changes: { from: sel.from, to: sel.to } }); } },
    { label: "copy", hint: "ctrl+c", disabled: sel.empty, run: () => navigator.clipboard.writeText(ed.view.state.sliceDoc(sel.from, sel.to)) },
    { label: "paste", hint: "ctrl+v", run: async () => { const t = await navigator.clipboard.readText(); ed.view.dispatch(ed.view.state.replaceSelection(t)); } },
    ...(extItems.length ? [{ sep: true as const }, ...extItems.slice(0, 12)] : []),
    { sep: true },
    { label: "command palette", hint: "ctrl+shift+p", run: () => run("workbench.action.showCommands") },
  ]);
});
// right-click elsewhere: our menu instead of the browser's (shift+right-click keeps the native one)
app.addEventListener("contextmenu", e => {
  if (e.defaultPrevented || e.shiftKey) return;
  const t = e.target as HTMLElement;
  if (t.closest("input,textarea,.xterm")) return;
  e.preventDefault();
  openMenu(e.clientX, e.clientY, [
    { head: APP.name },
    { label: "command palette", hint: "ctrl+shift+p", run: () => run("workbench.action.showCommands") },
    { label: "go to file", hint: "ctrl+p", run: () => run("workbench.action.quickOpen") },
    { label: "open folder", hint: "ctrl+o", run: () => run("workbench.action.files.openFolder") },
    { sep: true },
    { label: "toggle sidebar", hint: "ctrl+b", run: () => run("workbench.action.toggleSidebarVisibility") },
    { label: "toggle panel", hint: "ctrl+j", run: () => run("workbench.action.togglePanel") },
    { label: "color theme", run: () => run("workbench.action.selectTheme") },
  ]);
});

// ---------- commands ----------
const g = (id: string, title: string, runFn: (...a: any[]) => unknown, key?: string, category = "glyph", hidden = false) => command({ id, title, category, key, run: runFn, source: "glyph", hidden });

g("glyph.openFile", "open file", (p: string) => openFile(p), undefined, "glyph", true);
g("glyph.closeFile", "close file", (p: string, force?: boolean) => { closeVtab("view:" + p); return ed.closeDoc(p, force); }, undefined, "glyph", true);
g("workbench.action.files.openFolder", "open folder…", (p?: string) => openFolder(p), "ctrl+o", "file");
g("workbench.action.files.openFile", "open file…", async () => {
  if (!inTauri) return;
  const f = await openDialog({ multiple: false });
  if (f) await openFile(String(f));
}, undefined, "file");
g("workbench.action.files.save", "save", () => ed.saveDoc(), "ctrl+s", "file");
g("workbench.action.toggleStatusbarVisibility", "toggle status bar", () => toggleStatusbar(), undefined, "view");
g("workbench.action.toggleAutoSave", "toggle auto save", () => toggleAutoSave(), undefined, "file");
g("workbench.action.files.saveAll", "save all", async () => { for (const p of state.order) if (state.docs.get(p)?.dirty) await ed.saveDoc(p); }, "ctrl+alt+s", "file");
g("glyph.svg.preview", "toggle preview (markdown, svg)", async (path?: string) => {
  if (!path) return togglePreview();
  await openFile(path, "text");
  togglePreview(true, path);
}, "ctrl+k v", "view");
g("workbench.action.closeActiveEditor", "close editor", () => (vActive ? closeVtab(vActive) : state.active && ed.closeDoc(state.active)), "ctrl+w", "view");
g("workbench.action.closeAllEditors", "close all editors", async () => { for (const p of [...state.order]) await ed.closeDoc(p); }, undefined, "view");
g("workbench.action.quickOpen", "go to file", () => palette({ mode: "files", placeholder: "file name" }), "ctrl+p", "go");
g("workbench.action.showCommands", "show all commands", () => palette({ mode: "commands" }), "ctrl+shift+p", "view");
g("editor.action.gotoLine", "go to line", (n?: number) => (typeof n === "number" ? ed.gotoLine(n) : palette({ mode: "line" })), "ctrl+g", "go");
g("editor.gotoLine", "go to line (number)", (n: number) => ed.gotoLine(n), undefined, "glyph", true);
g("editor.action.revealDefinition", "go to definition", () => ed.goToDefinition(), "f12", "go");
g("editor.action.formatDocument", "format document", () => ed.formatDocument(), "shift+alt+f", "editor");
g("editor.action.commentLine", "toggle line comment", () => ed.commentLine(), undefined, "editor");
g("workbench.action.toggleSidebarVisibility", "toggle sidebar", () => mainEl.classList.toggle("side-off"), "ctrl+b", "view");
g("workbench.view.explorer", "show files", () => showSide("files"), "ctrl+shift+e", "view");
g("workbench.view.extensions", "extensions", () => { if (cat !== "files") showCat("files"); showSide("ext"); requestAnimationFrame(() => app.querySelector<HTMLInputElement>(".exts__q")?.focus()); }, "ctrl+shift+x", "view");
g("glyph.lsp.install", "install language server for this file", async () => { const d = state.docs.get(state.active); if (d) { const { installServer } = await import("./lsp"); await installServer(d.language); } }, undefined, "preferences");
g("glyph.checkForUpdates", "check for updates", () => checkForUpdates(true), undefined, "glyph");
g("glyph.openExternal", "open link in browser", (url: string) => (inTauri ? openUrl(url) : window.open(url, "_blank")), undefined, "glyph", true);
g("workbench.action.splitEditor", "split editor", () => ed.split(), "ctrl+\\", "view");
g("glyph.closeSplit", "close the other side", () => { if (ed.isSplit()) ed.closePane(ed.panes.findIndex(p => p.view !== ed.view)); }, undefined, "view");
g("workbench.action.focusFirstEditorGroup", "focus left editor", () => ed.focusPane(0, true), "ctrl+1", "view");
g("workbench.action.focusSecondEditorGroup", "focus right editor", () => (ed.isSplit() ? ed.focusPane(1, true) : ed.split()), "ctrl+2", "view");
g("workbench.action.findInFiles", "search in files", (text?: string) => {
  if (cat !== "files") showCat("files");
  // start with the selected text, like vs code
  const sel = ed.view?.state.selection.main;
  const pick = typeof text === "string" ? text : sel && !sel.empty && sel.to - sel.from < 200 ? ed.view.state.sliceDoc(sel.from, sel.to) : undefined;
  showSide("search");
  requestAnimationFrame(() => focusSearch(pick && !pick.includes("\n") ? pick : undefined));
}, "ctrl+shift+f", "view");
g("glyph.github.show", "github", () => { if (cat !== "files") showCat("files"); showSide("github"); }, undefined, "view");
g("workbench.view.scm", "source control", () => { if (cat !== "files") showCat("files"); showSide("git"); }, "ctrl+shift+g", "view");
g("workbench.action.openSettings", "settings", () => showCat("settings"), "ctrl+,", "preferences");
g("workbench.action.selectIconTheme", "file icon theme", async () => {
  const items = [...contrib.iconThemes.map(t => ({ id: t.id, label: t.label, description: t.ext })), { id: "glyph", label: "glyph", description: "plain characters" }];
  const i = await palette({ mode: "pick", title: "file icons", items });
  if (i != null) await settings.set("workbench.iconTheme", items[i].id);
}, undefined, "preferences");
g("glyph.terminal.run", "run in terminal", async (cmd: string) => {
  showPanel("terminal");
  await focusTerminal();
  sendTo("", cmd + "\r");
}, undefined, "terminal", true);
g("workbench.action.togglePanel", "toggle panel", () => (work.classList.contains("panel-on") ? hidePanel() : showPanel(panelView)), "ctrl+j", "view");
g("workbench.action.terminal.toggleTerminal", "toggle terminal", () => (work.classList.contains("panel-on") && panelView === "terminal" ? hidePanel() : showPanel("terminal")), "ctrl+`", "terminal");
g("glyph.terminal.new", "new terminal", (cwd?: string) => { showPanel("terminal"); if (terminalCount()) void newTerminal(typeof cwd === "string" ? cwd : undefined); }, "ctrl+shift+`", "terminal");
g("glyph.terminal.kill", "kill terminal", () => killTerminal(), undefined, "terminal");
g("workbench.actions.view.problems", "show problems", () => showPanel("problems"), "ctrl+shift+m", "view");
g("workbench.action.output.toggleOutput", "show output", () => showPanel("output"), "ctrl+shift+u", "view");
g("workbench.files.action.collapseExplorerFolders", "collapse folders in tree", () => collapseAll(), undefined, "view");
g("workbench.action.selectTheme", "color theme", async () => {
  const cur = settings.get("workbench.colorTheme", "glyph crimson");
  const items = contrib.themes.map(t => ({ label: t.label, description: t.ext + (t.label === cur ? " · current" : "") }));
  const i = await palette({ mode: "pick", title: "theme", items, placeholder: "pick a theme" });
  if (i == null) return;
  await settings.set("workbench.colorTheme", contrib.themes[i].label);
}, "ctrl+k t", "preferences");
g("workbench.action.openSettingsJson", "open settings (json)", () => ed.openDoc(settings.path), undefined, "preferences");
g("workbench.action.editor.changeLanguageMode", "change language mode", async () => {
  if (!state.active) return;
  const ids = [...contrib.languages.keys(), "plaintext"].sort();
  const i = await palette({ mode: "pick", title: "language", items: ids.map(id => ({ label: id, description: languageName(id) })) });
  if (i != null) await ed.setLanguage(state.active, ids[i]);
}, "ctrl+k m", "editor");
g("workbench.extensions.action.installVSIX", "install from vsix…", () => installVsixDialog(), undefined, "extensions");
g("workbench.extensions.action.installOpenVsx", "install from open vsx by id…", async () => {
  const { prompt } = await import("./ui/overlays");
  const id = await prompt({ prompt: "extension id, like publisher.name", placeHolder: "dracula-theme.theme-dracula" });
  const m = id?.trim().match(/^([\w-]+)\.([\w.-]+)$/);
  if (m) await installFromOpenVsx(m[1], m[2]);
}, undefined, "extensions");
g("workbench.action.restartExtensionHost", "restart extension host", () => restartHost(), undefined, "developer");
g("workbench.action.reloadWindow", "reload window", () => location.reload(), "ctrl+r", "developer");
g("workbench.action.nextEditor", "next editor", () => cycle(1), "ctrl+tab", "view");
g("workbench.action.previousEditor", "previous editor", () => cycle(-1), "ctrl+shift+tab", "view");
g("workbench.action.zoomIn", "bigger font", () => settings.set("editor.fontSize", settings.get("editor.fontSize", 13) + 1), "ctrl+=", "view");
g("workbench.action.zoomOut", "smaller font", () => settings.set("editor.fontSize", Math.max(8, settings.get("editor.fontSize", 13) - 1)), "ctrl+-", "view");
g("glyph.toggleWordWrap", "toggle word wrap", () => settings.set("editor.wordWrap", settings.get<string>("editor.wordWrap", "off") === "on" ? "off" : "on"), "alt+z", "view");
g("glyph.changelog", "what's new", () => bus.emit("changelog:open"));
g("glyph.about", "about", () => toast(`${APP.name} ${APP.version} · tauri + codemirror + a node extension host`, "info", 5000));

function cycle(d: number) {
  if (!state.order.length) return;
  const i = state.order.indexOf(state.active);
  ed.activate(state.order[(i + d + state.order.length) % state.order.length]);
}

// ---------- keyboard ----------
let chord: string | null = null, chordTimer = 0;
document.addEventListener("keydown", e => {
  if (["Control", "Shift", "Alt", "Meta"].includes(e.key)) return;
  const k = eventKey(e);
  const full = chord ? `${chord} ${k}` : k;
  const inEditor = !!(e.target as HTMLElement).closest?.(".cm-editor");
  const ctxKeys = { editorTextFocus: inEditor, editorFocus: inEditor, editorHasSelection: inEditor && !ed.view.state.selection.main.empty, editorLangId: state.docs.get(state.active)?.language, textInputFocus: inEditor, terminalFocus: !!(e.target as HTMLElement).closest?.(".xterm") };
  // extension keybindings (when-clauses are evaluated with the subset in core.when)
  for (const kb of contrib.keybindings) {
    if (normChord(kb.key) !== full || !when(kb.when, ctxKeys)) continue;
    e.preventDefault(); e.stopPropagation(); chord = null;
    void (commands.has(kb.command) ? run(kb.command, ...(kb.args !== undefined ? [kb.args] : [])) : runExtCommand(kb.command, kb.args !== undefined ? [kb.args] : []));
    return;
  }
  for (const c of commands.values()) {
    if (!c.key || c.source !== "glyph" || normChord(c.key) !== full) continue;
    // ctrl+` etc. must work from inside the terminal too, but plain editing keys stay with the editor
    e.preventDefault(); e.stopPropagation(); chord = null;
    void c.run();
    return;
  }
  // first half of a chord like "ctrl+k t"
  const starts = [...commands.values()].some(c => c.key?.includes(" ") && normChord(c.key).startsWith(k + " ")) || contrib.keybindings.some(kb => normChord(kb.key).startsWith(k + " "));
  if (!chord && starts) { chord = k; e.preventDefault(); clearTimeout(chordTimer); chordTimer = window.setTimeout(() => (chord = null), 1500); return; }
  chord = null;
}, true);
const normChord = (k: string) => k.trim().split(/\s+/).map(normKey).join(" ");

// ---------- drag helpers ----------
function dragResize(handle: HTMLElement, axis: "x" | "y", onMove: (v: number, e: PointerEvent) => void) {
  handle.addEventListener("pointerdown", e => {
    e.preventDefault();
    handle.classList.add("drag");
    handle.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => onMove(axis === "x" ? ev.clientX : ev.clientY, ev);
    const up = () => { handle.classList.remove("drag"); handle.removeEventListener("pointermove", move); handle.removeEventListener("pointerup", up); };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
  });
}

// ---------- boot ----------
bus.on("settings", async () => {
  const want = settings.get("workbench.colorTheme", "glyph crimson");
  if (want !== currentTheme) { currentTheme = want; await applyTheme(want); }
  const icons = settings.get<string>("workbench.iconTheme", "material-icon-theme");
  if (icons !== currentIcons) { currentIcons = icons; await loadIconTheme(); }
  if (!settings.get("workbench.asciiBackground", true)) stopWelcomeFx(); else if (!state.active) startWelcomeFx();
});
let currentTheme = "", currentIcons = "";

bus.on("extensions", async () => {
  resetGrammars();
  clearSnippetCache();
  clearLanguageConfigCache();
  currentTheme = "";
  await applyTheme(settings.get("workbench.colorTheme", "glyph crimson"));
  currentTheme = settings.get("workbench.colorTheme", "glyph crimson");
  await ed.refreshLanguages();
  await loadIconTheme();
});

async function boot() {
  await settings.load();
  await loadContributions();
  currentTheme = settings.get("workbench.colorTheme", "glyph crimson");
  await applyTheme(currentTheme);
  currentIcons = settings.get<string>("workbench.iconTheme", "material-icon-theme");
  await loadIconTheme();
  ed.mountEditor($(".editors"));
  mountPreview($(".editors"), openFile);
  await mountTree($("[data-view=files]"));
  mountExtensions($("[data-view=ext]"));
  mountGit($("[data-view=git]"));
  mountGithub($("[data-view=github]"));
  mountSearch($("[data-view=search]"));
  showSide("files");
  mountTerminal($("[data-pv=terminal]"), $(".term-tabs"));
  mountStatusbar($(".sb"));
  renderWelcome();
  renderTabs();
  log("glyph", `${APP.name} ${APP.version} · ${contrib.exts.length} extensions · settings in ${settings.path}`);
  // started with files or folders (explorer menu, "open with", command line): straight to the editor.
  // started plainly: the start screen, with recent folders one click away.
  const q = new URLSearchParams(location.search);
  const launched = await invoke<string[]>("launch_args").catch(() => [] as string[]);
  if (q.get("open")) launched.push(q.get("open")!);
  if (!inTauri && !launched.length) await openFolder("/demo");
  if (launched.length) await openLaunched(launched);
  else if (inTauri) void startHost();
  booting = false;
  startPresence();
  startUpdater();
  startAutoSave();
  showCat(q.get("cat") as Cat || (launched.length ? "files" : "start"));
  changelogAfterUpdate();
  listen<string[]>("glyph://launch", paths => void openLaunched(paths).then(() => showCat("files")));
}

/** folders become the workspace, files open as tabs */
async function openLaunched(paths: string[]) {
  for (const p of paths) {
    const isDir = await invoke<boolean>("is_dir", { path: p }).catch(() => p === "/demo");
    if (isDir) await openFolder(p);
    else {
      if (!state.root) void startHost();
      await openFile(p);
    }
  }
}

boot().catch(e => { console.error(e); toast(String(e), "err", 8000); });
addEventListener("beforeunload", persistSession);
// expose a little for debugging from devtools
(window as any).glyph = { state, run, settings, contrib, prettyKey, installFromOpenVsx, hostRequest, ed };
