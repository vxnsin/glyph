// tabs for files that are not text: images, audio and video, archives, executables, and a fallback page.
// media goes through the asset protocol (streamed, with range requests), never through ipc as one blob.
import { convertFileSrc } from "@tauri-apps/api/core";
import { EditorView, lineNumbers } from "@codemirror/view";
import { EditorState } from "@codemirror/state";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { invoke, inTauri, listen } from "../ipc";
import { basename, context, dirname, esc } from "../core";
import { languageFor } from "../contrib";
import { grammarFor, textmateHighlight } from "../textmate";
import { ask, openMenu, toast } from "./overlays";
import { refresh as refreshTree } from "./tree";
import { openExternal, reveal } from "./external";

export type ViewKind = "image" | "audio" | "video" | "archive" | "exe" | "pdf" | "binary";
type Probe = { size: number; modified: number | null; binary: boolean; magic: string | null };
type Entry = { name: string; size: number; date: string; mtime: number | null; dir: boolean };
type ExeInfo = { machine: string | null; file_version: string | null; product_version: string | null; strings: [string, string][] };

const KINDS: [ViewKind, string[]][] = [
  ["image", ["png", "jpg", "jpeg", "gif", "webp", "bmp", "ico", "svg", "avif"]],
  ["audio", ["mp3", "wav", "ogg", "oga", "flac", "m4a", "aac", "opus"]],
  ["video", ["mp4", "m4v", "webm", "mov", "ogv"]],
  ["archive", ["zip", "jar", "vsix", "nupkg", "tar", "tgz"]],
  ["exe", ["exe", "bat", "cmd", "msi", "com"]],
  ["pdf", ["pdf"]],
  ["binary", ["gz", "7z", "rar", "xz", "bz2", "dll", "so", "dylib", "bin", "dat", "db", "sqlite", "woff", "woff2", "ttf", "otf", "class", "pyc", "o", "obj", "lib", "a", "pdb", "iso", "img", "dmg", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "psd", "blend", "wasm"]],
];
const BY_EXT = new Map(KINDS.flatMap(([k, exts]) => exts.map(e => [e, k] as const)));
const BY_MAGIC: Record<string, ViewKind> = {
  png: "image", jpg: "image", gif: "image", webp: "image", bmp: "image",
  wav: "audio", ogg: "audio", flac: "audio", mp3: "audio", m4a: "audio",
  mp4: "video", webm: "video", mov: "video",
  zip: "archive", tar: "archive", exe: "exe", msi: "exe", pdf: "pdf", gz: "binary",
};
const TYPE_NAMES: Record<string, string> = {
  pdf: "PDF document", gz: "gzip data", "7z": "7-Zip archive", rar: "RAR archive", dll: "Windows library", so: "shared library", dylib: "shared library",
  exe: "Windows program", msi: "Windows installer package", bat: "batch script", cmd: "batch script", com: "DOS program",
  woff: "web font", woff2: "web font", ttf: "TrueType font", otf: "OpenType font", wasm: "WebAssembly module", sqlite: "SQLite database", db: "database",
  docx: "Word document", doc: "Word document", xlsx: "Excel workbook", xls: "Excel workbook", pptx: "PowerPoint deck", ppt: "PowerPoint deck",
};
const ICONS: Record<ViewKind, string> = { image: "▣", audio: "♪", video: "▶", archive: "▤", exe: "⚙", pdf: "▦", binary: "◆" };
export const viewerIcon = (k: ViewKind) => ICONS[k];

const extOf = (name: string) => { const n = name.toLowerCase(), i = n.lastIndexOf("."); return i > 0 ? n.slice(i + 1) : ""; };
const isWin = context.get("isWindows") === true;
const revealLabel = context.get("isMac") ? "reveal in finder" : "reveal in explorer";

/** which viewer a file needs, or null for the text editor. extension first, then a look at the bytes. */
export async function viewerKind(path: string): Promise<ViewKind | null> {
  const name = basename(path).toLowerCase();
  if (/\.tar\.gz$/.test(name)) return "archive";
  const byExt = BY_EXT.get(extOf(name));
  if (byExt) return byExt;
  if (!inTauri || languageFor(path) !== "plaintext") return null;
  const p = await invoke<Probe>("file_probe", { path }).catch(() => null);
  if (!p) return null;
  if (p.magic && BY_MAGIC[p.magic]) return BY_MAGIC[p.magic];
  return p.binary ? "binary" : null;
}

export function fmtSize(n: number) {
  if (n < 1024) return `${n} B`;
  const u = ["KB", "MB", "GB", "TB"];
  let i = -1;
  do { n /= 1024; i++; } while (n >= 1024 && i < u.length - 1);
  return `${n < 10 ? n.toFixed(1) : Math.round(n)} ${u[i]}`;
}
function fmtDate(secs: number | null) {
  if (!secs) return "";
  const d = new Date(secs * 1000), p = (x: number) => String(x).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
const fmtTime = (s: number) => {
  if (!isFinite(s)) return "0:00";
  s = Math.floor(s);
  const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, x = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${x}` : `${m}:${x}`;
};

type Ctx = { el: HTMLElement; path: string; name: string; probe: Probe; cleanup: (() => void)[]; asText: () => void };

/** fills `el` with the viewer and returns a function that releases it (stops playback, drops views) */
export function renderViewer(el: HTMLElement, path: string, kind: ViewKind, asText: () => void): () => void {
  const ctx: Ctx = { el, path, name: basename(path), probe: { size: 0, modified: null, binary: true, magic: null }, cleanup: [], asText };
  let dead = false;
  el.innerHTML = `<div class="vw"><div class="vw__bar"><span class="vw__name">${esc(ctx.name)}</span><span class="vw__meta">loading<span class="mo-cur">█</span></span></div></div>`;
  void (async () => {
    try {
      ctx.probe = await invoke<Probe>("file_probe", { path });
      if (dead) return;
      if (kind === "image") await image(ctx);
      else if (kind === "audio" || kind === "video") await media(ctx, kind);
      else if (kind === "archive") await archive(ctx);
      else if (kind === "exe") await exe(ctx);
      else if (kind === "pdf") await pdf(ctx);
      else fallback(ctx);
    } catch (e) {
      if (!dead) el.innerHTML = `<div class="vw"><div class="vw__bar"><span class="vw__name">${esc(ctx.name)}</span></div><div class="vw__msg">${esc(String(e))}</div></div>`;
    }
  })();
  return () => { dead = true; for (const f of ctx.cleanup) f(); ctx.cleanup = []; };
}

function shell(ctx: Ctx, meta: string, buttons: string, body: string) {
  ctx.el.innerHTML = `<div class="vw" tabindex="-1">
    <div class="vw__bar"><span class="vw__name" title="${esc(ctx.path)}">${esc(ctx.name)}</span><span class="vw__meta">${meta}</span><span class="vw__sp"></span>${buttons}</div>
    <div class="vw__body">${body}</div></div>`;
  ctx.el.querySelector<HTMLElement>("[data-v=system]")?.addEventListener("click", () => openExternal(ctx.path));
  ctx.el.querySelector<HTMLElement>("[data-v=reveal]")?.addEventListener("click", () => reveal(ctx.path));
  ctx.el.querySelector<HTMLElement>("[data-v=text]")?.addEventListener("click", () => ctx.asText());
  return ctx.el.querySelector<HTMLElement>(".vw__body")!;
}
const btn = (v: string, label: string, title = "") => `<button class="mo-btn mo-btn--sm mo-btn--ghost" data-v="${v}"${title ? ` title="${esc(title)}"` : ""}>${label}</button>`;

async function codeView(parent: HTMLElement, text: string, name: string) {
  const grammar = await grammarFor(languageFor(name)).catch(() => null);
  return new EditorView({
    parent,
    state: EditorState.create({ doc: text, extensions: [lineNumbers(), EditorState.readOnly.of(true), EditorView.editable.of(false), grammar ? textmateHighlight(grammar) : []] }),
  });
}

// ---------- images ----------

async function image(ctx: Ctx) {
  await invoke("asset_allow", { path: ctx.path });
  const svg = extOf(ctx.name) === "svg";
  const body = shell(ctx, esc(fmtSize(ctx.probe.size)),
    `${btn("out", "−", "zoom out")}<span class="vw__zoom">100%</span>${btn("in", "+", "zoom in")}${btn("fit", "fit", "fit to tab")}${btn("one", "1:1", "actual size")}${svg ? btn("src", "source", "show the svg source") : ""}${btn("system", "open with system app")}`,
    `<div class="vw__stage vw__check"><img alt="" draggable="false"></div><div class="vw__src" hidden></div>`);
  const stage = body.querySelector<HTMLElement>(".vw__stage")!, img = stage.querySelector("img")!;
  const zoomEl = ctx.el.querySelector<HTMLElement>(".vw__zoom")!, meta = ctx.el.querySelector<HTMLElement>(".vw__meta")!;
  let w = 0, h = 0, scale = 1, fit = true;
  const apply = () => {
    img.style.width = w * scale + "px";
    img.style.height = h * scale + "px";
    img.classList.toggle("vw__px", scale >= 3);
    zoomEl.textContent = Math.round(scale * 100) + "%";
  };
  const fitScale = () => Math.min(1, (stage.clientWidth - 32) / w, (stage.clientHeight - 32) / h);
  const setScale = (s: number, at?: { x: number; y: number }) => {
    const r = stage.getBoundingClientRect(), x = at ? at.x - r.left : r.width / 2, y = at ? at.y - r.top : r.height / 2;
    const fx = (stage.scrollLeft + x) / stage.scrollWidth, fy = (stage.scrollTop + y) / stage.scrollHeight;
    scale = Math.max(0.02, Math.min(32, s));
    apply();
    stage.scrollLeft = fx * stage.scrollWidth - x;
    stage.scrollTop = fy * stage.scrollHeight - y;
  };
  const step = (dir: number, at?: { x: number; y: number }) => { fit = false; setScale(dir > 0 ? scale * 1.25 : scale / 1.25, at); };
  img.onload = () => {
    w = img.naturalWidth || 300; h = img.naturalHeight || 150;
    meta.textContent = `${img.naturalWidth && img.naturalHeight ? `${w} × ${h} · ` : ""}${fmtSize(ctx.probe.size)}`;
    scale = fitScale(); apply();
  };
  img.onerror = () => { stage.innerHTML = `<div class="vw__msg">this image can't be shown here.</div>`; };
  img.src = convertFileSrc(ctx.path);
  const ro = new ResizeObserver(() => { if (fit && w) { scale = fitScale(); apply(); } });
  ro.observe(stage);
  ctx.cleanup.push(() => ro.disconnect());
  stage.addEventListener("wheel", e => { if (!(e.ctrlKey || e.metaKey)) return; e.preventDefault(); step(-e.deltaY, { x: e.clientX, y: e.clientY }); }, { passive: false });
  stage.addEventListener("mousedown", e => {
    if (e.button !== 0) return;
    const sx = e.clientX, sy = e.clientY, sl = stage.scrollLeft, st = stage.scrollTop;
    stage.classList.add("vw__stage--drag");
    const move = (m: MouseEvent) => { stage.scrollLeft = sl - (m.clientX - sx); stage.scrollTop = st - (m.clientY - sy); };
    const up = () => { stage.classList.remove("vw__stage--drag"); removeEventListener("mousemove", move); removeEventListener("mouseup", up); };
    addEventListener("mousemove", move); addEventListener("mouseup", up);
  });
  const on = (v: string, f: () => void) => ctx.el.querySelector<HTMLElement>(`[data-v=${v}]`)?.addEventListener("click", f);
  on("in", () => step(1));
  on("out", () => step(-1));
  on("fit", () => { fit = true; scale = fitScale(); apply(); });
  on("one", () => { fit = false; setScale(1); });
  ctx.el.querySelector<HTMLElement>(".vw")!.addEventListener("keydown", e => {
    if ((e.ctrlKey || e.metaKey) && (e.key === "+" || e.key === "=")) { e.preventDefault(); step(1); }
    else if ((e.ctrlKey || e.metaKey) && e.key === "-") { e.preventDefault(); step(-1); }
    else if ((e.ctrlKey || e.metaKey) && e.key === "0") { e.preventDefault(); fit = true; scale = fitScale(); apply(); }
  });
  if (svg) {
    const src = body.querySelector<HTMLElement>(".vw__src")!, srcBtn = ctx.el.querySelector<HTMLElement>("[data-v=src]")!;
    let view: EditorView | null = null;
    ctx.cleanup.push(() => view?.destroy());
    srcBtn.onclick = async () => {
      const showSrc = src.hidden;
      if (showSrc && !view) {
        try { view = await codeView(src, await invoke<string>("read_text", { path: ctx.path }), ctx.name); }
        catch (e) { toast(String(e), "err"); return; }
      }
      src.hidden = !showSrc;
      stage.hidden = showSrc;
      srcBtn.classList.toggle("mo-btn--on", showSrc);
      srcBtn.textContent = showSrc ? "image" : "source";
      ctx.el.querySelectorAll<HTMLElement>("[data-v=in],[data-v=out],[data-v=fit],[data-v=one],.vw__zoom").forEach(b => (b.hidden = showSrc));
    };
    srcBtn.insertAdjacentHTML("afterend", btn("text", "edit", "edit the svg as text"));
    ctx.el.querySelector<HTMLElement>("[data-v=text]")!.onclick = () => ctx.asText();
  }
}

// ---------- audio and video ----------

const PLAY = `<svg viewBox="0 0 16 16"><path d="M4.5 2.5v11l9-5.5z"/></svg>`;
const PAUSE = `<svg viewBox="0 0 16 16"><path d="M4 2.5h2.6v11H4zM9.4 2.5H12v11H9.4z"/></svg>`;
const SPEAKER = `<svg viewBox="0 0 16 16"><path d="M2 6h3l4-3.5v11L5 10H2z"/><path class="mp__wave" d="M11.5 5.5c1.2 1.4 1.2 3.6 0 5M13.4 3.6c2.2 2.4 2.2 6.4 0 8.8" fill="none"/></svg>`;

async function media(ctx: Ctx, kind: "audio" | "video") {
  await invoke("asset_allow", { path: ctx.path });
  const ext = extOf(ctx.name);
  const body = shell(ctx, `${esc(fmtSize(ctx.probe.size))} · ${esc(ext || kind)}`, btn("system", "open with system app") + btn("reveal", revealLabel),
    `<div class="mp mp--${kind}">
      <div class="mp__screen">${kind === "video" ? `<video preload="metadata" playsinline></video>` : `<div class="mp__art"><span>♪</span><b>${esc(ctx.name)}</b></div><audio preload="metadata"></audio>`}</div>
      <div class="mp__ctl">
        <button class="mp__btn mp__play" title="play · space">${PLAY}</button>
        <span class="mp__t">0:00</span>
        <input class="mp__range mp__seek" type="range" min="0" max="1000" step="1" value="0" aria-label="seek">
        <span class="mp__t mp__dur">0:00</span>
        <button class="mp__btn mp__mute" title="mute · m">${SPEAKER}</button>
        <input class="mp__range mp__vol" type="range" min="0" max="100" step="1" aria-label="volume">
      </div>
    </div>`);
  const m = body.querySelector<HTMLMediaElement>("video, audio")!;
  const play = body.querySelector<HTMLElement>(".mp__play")!, seek = body.querySelector<HTMLInputElement>(".mp__seek")!;
  const vol = body.querySelector<HTMLInputElement>(".mp__vol")!, mute = body.querySelector<HTMLElement>(".mp__mute")!;
  const cur = body.querySelector<HTMLElement>(".mp__t")!, dur = body.querySelector<HTMLElement>(".mp__dur")!;
  const fill = (r: HTMLInputElement) => r.style.setProperty("--p", (Number(r.value) / Number(r.max)) * 100 + "%");
  let seeking = false;
  m.volume = Math.max(0, Math.min(1, Number(localStorage.getItem("glyph.viewer.volume") ?? 0.8)));
  vol.value = String(Math.round(m.volume * 100)); fill(vol);
  const toggle = () => (m.paused || m.ended ? m.play().catch(e => toast(String(e), "err")) : m.pause());
  m.addEventListener("loadedmetadata", () => {
    dur.textContent = fmtTime(m.duration);
    if (m instanceof HTMLVideoElement && m.videoWidth) ctx.el.querySelector(".vw__meta")!.textContent = `${m.videoWidth} × ${m.videoHeight} · ${fmtTime(m.duration)} · ${fmtSize(ctx.probe.size)} · ${ext}`;
    else ctx.el.querySelector(".vw__meta")!.textContent = `${fmtTime(m.duration)} · ${fmtSize(ctx.probe.size)} · ${ext}`;
  });
  m.addEventListener("timeupdate", () => {
    cur.textContent = fmtTime(m.currentTime);
    if (!seeking && m.duration) { seek.value = String(Math.round((m.currentTime / m.duration) * 1000)); fill(seek); }
  });
  const state = () => { play.innerHTML = m.paused ? PLAY : PAUSE; play.title = (m.paused ? "play" : "pause") + " · space"; };
  m.addEventListener("play", state); m.addEventListener("pause", state); m.addEventListener("ended", state);
  m.addEventListener("volumechange", () => { mute.classList.toggle("mp__btn--off", m.muted || m.volume === 0); });
  m.addEventListener("error", () => {
    body.querySelector(".mp__screen")!.innerHTML = `<div class="vw__msg">this ${kind} format can't be played here.<br><button class="mo-btn mo-btn--sm" data-v="system2">open with system app</button></div>`;
    body.querySelector<HTMLElement>("[data-v=system2]")!.onclick = () => openExternal(ctx.path);
    body.querySelector<HTMLElement>(".mp__ctl")!.hidden = true;
  });
  play.onclick = toggle;
  if (m instanceof HTMLVideoElement) m.onclick = toggle;
  seek.addEventListener("input", () => { seeking = true; fill(seek); if (m.duration) cur.textContent = fmtTime((Number(seek.value) / 1000) * m.duration); });
  seek.addEventListener("change", () => { if (m.duration) m.currentTime = (Number(seek.value) / 1000) * m.duration; seeking = false; });
  vol.addEventListener("input", () => { m.volume = Number(vol.value) / 100; m.muted = false; fill(vol); localStorage.setItem("glyph.viewer.volume", String(m.volume)); });
  mute.onclick = () => { m.muted = !m.muted; };
  ctx.el.querySelector<HTMLElement>(".vw")!.addEventListener("keydown", e => {
    if ((e.target as HTMLElement).closest("input[type=range]") && e.key.startsWith("Arrow")) return;
    if (e.key === " " || e.key === "k") { e.preventDefault(); void toggle(); }
    else if (e.key === "ArrowRight") { e.preventDefault(); m.currentTime = Math.min(m.duration || 0, m.currentTime + 5); }
    else if (e.key === "ArrowLeft") { e.preventDefault(); m.currentTime = Math.max(0, m.currentTime - 5); }
    else if (e.key === "m") m.muted = !m.muted;
  });
  m.src = convertFileSrc(ctx.path);
  ctx.cleanup.push(() => { m.pause(); m.removeAttribute("src"); m.load(); });
  ctx.el.querySelector<HTMLElement>(".vw")!.focus();
}

// ---------- archives ----------

type Node = { name: string; path: string; rel: string; dir: boolean; size: number; date: string; kids: Map<string, Node> };
const MAX_ROWS = 5000;
const PREVIEW_TEXT = 2 << 20, PREVIEW_IMAGE = 32 << 20;
const IMAGE_MIME: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", bmp: "image/bmp", ico: "image/x-icon", svg: "image/svg+xml", avif: "image/avif" };

async function archive(ctx: Ctx) {
  const body = shell(ctx, esc(fmtSize(ctx.probe.size)), `<span class="ar__prog" hidden><i></i><em></em><button class="mo-btn mo-btn--sm mo-btn--ghost" data-v="cancel">cancel</button></span>` + btn("here", "extract here", "unpack into a folder next to the archive") + btn("to", "extract to…") + btn("system", "open with system app") + btn("reveal", revealLabel),
    `<div class="ar"><div class="ar__list"><div class="ar__hd"><span>name</span><span>size</span><span>modified</span></div><div class="ar__rows"><div class="vw__msg">reading<span class="mo-cur">█</span></div></div></div><div class="ar__pv" hidden></div></div>`);
  const entries = await invoke<Entry[]>("archive_list", { path: ctx.path });
  const root: Node = { name: "", path: "", rel: "", dir: true, size: 0, date: "", kids: new Map() };
  let files = 0, total = 0;
  for (const e of entries) {
    // windows powershell writes zips with backslashes, tar often starts paths with ./
    const parts = e.name.replace(/\\/g, "/").split("/").filter(p => p && p !== ".");
    if (!parts.length) continue;
    let n = root;
    parts.forEach((part, i) => {
      const last = i === parts.length - 1;
      let k = n.kids.get(part);
      if (!k) { const rel = parts.slice(0, i + 1).join("/") + (last && !e.dir ? "" : "/"); k = { name: part, path: rel, rel, dir: !last || e.dir, size: 0, date: "", kids: new Map() }; n.kids.set(part, k); }
      if (last) { k.date = e.date || fmtDate(e.mtime); if (!e.dir) { k.size = e.size; k.path = e.name; files++; total += e.size; } }
      n = k;
    });
  }
  ctx.el.querySelector(".vw__meta")!.textContent = `${files} file${files === 1 ? "" : "s"} · ${fmtSize(total)} unpacked · ${fmtSize(ctx.probe.size)}${entries.length >= 100_000 ? " · first 100000 entries" : ""}`;
  const expanded = new Set<Node>();
  const rowsEl = body.querySelector<HTMLElement>(".ar__rows")!, pv = body.querySelector<HTMLElement>(".ar__pv")!;
  const sorted = (n: Node) => [...n.kids.values()].sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }));
  const flat: { n: Node; d: number }[] = [];
  let selected: Node | null = null;
  const render = () => {
    flat.length = 0;
    const walk = (n: Node, d: number) => { for (const k of sorted(n)) { if (flat.length >= MAX_ROWS) return; flat.push({ n: k, d }); if (k.dir && expanded.has(k)) walk(k, d + 1); } };
    walk(root, 0);
    rowsEl.innerHTML = flat.map(({ n, d }, i) => `<div class="ar__row${n === selected ? " ar__row--on" : ""}" data-i="${i}" style="--d:${d}"><span class="ar__n"><span class="ar__tw">${n.dir ? (expanded.has(n) ? "▾" : "▸") : ""}</span>${esc(n.name)}${n.dir ? "/" : ""}</span><span>${n.dir ? "" : esc(fmtSize(n.size))}</span><span>${esc(n.date)}</span></div>`).join("")
      + (flat.length >= MAX_ROWS ? `<div class="vw__msg">showing the first ${MAX_ROWS} rows</div>` : "")
      + (!flat.length ? `<div class="vw__msg">the archive is empty.</div>` : "");
  };
  render();
  let pvView: EditorView | null = null, pvUrl = "", token = 0;
  const clearPv = () => { pvView?.destroy(); pvView = null; if (pvUrl) URL.revokeObjectURL(pvUrl); pvUrl = ""; };
  ctx.cleanup.push(clearPv);
  const preview = async (n: Node) => {
    const t = ++token;
    clearPv();
    pv.hidden = false;
    const ext = extOf(n.name), mime = IMAGE_MIME[ext];
    const head = `<div class="ar__pvhd"><b>${esc(n.rel)}</b><span>${esc(fmtSize(n.size))}</span><button class="mo-btn mo-btn--sm mo-btn--ghost ar__x" title="close preview">×</button></div>`;
    pv.innerHTML = head + `<div class="vw__msg">reading<span class="mo-cur">█</span></div>`;
    pv.querySelector<HTMLElement>(".ar__x")!.onclick = () => { token++; clearPv(); pv.hidden = true; selected = null; render(); };
    const looksText = !mime && languageFor(n.name) !== "plaintext";
    try {
      const buf = new Uint8Array(await invoke<ArrayBuffer>("archive_read", { path: ctx.path, entry: n.path, limit: mime ? PREVIEW_IMAGE : PREVIEW_TEXT }));
      if (t !== token) return;
      const cut = buf[buf.length - 1] === 1, data = buf.subarray(0, buf.length - 1);
      const box = document.createElement("div");
      box.className = "ar__pvb";
      pv.innerHTML = head;
      pv.querySelector<HTMLElement>(".ar__x")!.onclick = () => { token++; clearPv(); pv.hidden = true; selected = null; render(); };
      pv.append(box);
      if (mime && !cut) {
        pvUrl = URL.createObjectURL(new Blob([data], { type: mime }));
        box.innerHTML = `<div class="vw__stage vw__check"><img alt="" src="${pvUrl}"></div>`;
        const img = box.querySelector("img")!;
        img.onload = () => pv.querySelector(".ar__pvhd span")!.textContent = `${img.naturalWidth} × ${img.naturalHeight} · ${fmtSize(n.size)}`;
        return;
      }
      const sample = data.subarray(0, 8192);
      if (!mime && (looksText || !sample.includes(0))) {
        const text = new TextDecoder("utf-8", { fatal: false }).decode(data);
        if (looksText || !text.slice(0, 8192).includes("\ufffd")) {
          pvView = await codeView(box, text + (cut ? `\n\n… cut off after ${fmtSize(PREVIEW_TEXT)}` : ""), n.name);
          return;
        }
      }
      box.innerHTML = `<div class="vw__msg">${cut ? "too large to preview" : "no preview for this entry"} · ${esc(fmtSize(n.size))}</div>`;
    } catch (e) {
      if (t === token) pv.innerHTML = head + `<div class="vw__msg">${esc(String(e))}</div>`;
    }
  };
  rowsEl.onclick = e => {
    const r = (e.target as HTMLElement).closest<HTMLElement>(".ar__row");
    if (!r) return;
    const { n } = flat[Number(r.dataset.i)];
    if (n.dir) { if (expanded.has(n)) expanded.delete(n); else expanded.add(n); }
    else { selected = n; void preview(n); }
    render();
  };

  // ----- extracting -----
  const prog = ctx.el.querySelector<HTMLElement>(".ar__prog")!, bar = prog.querySelector("i")!, label = prog.querySelector("em")!;
  const archiveDir = dirname(ctx.path);
  const sumOf = (n: Node): [number, number] => n.dir ? [...n.kids.values()].map(sumOf).reduce((a, b) => [a[0] + b[0], a[1] + b[1]], [0, 0]) : [1, n.size];
  let running: number | null = null;
  const extract = async (dest: string, node: Node | null) => {
    if (running !== null) { toast("an extraction is already running", "warn"); return; }
    const id = Math.floor(Math.random() * 2 ** 31);
    const [nFiles, nBytes] = sumOf(node ?? root);
    running = id;
    prog.hidden = false;
    const show = (files: number, bytes: number) => {
      bar.style.width = (nBytes ? Math.min(1, bytes / nBytes) : 1) * 140 + "px";
      label.textContent = `${files} / ${nFiles} files · ${fmtSize(bytes)}`;
    };
    show(0, 0);
    const stop = await listen<{ id: number; files: number; bytes: number }>("glyph://extract", p => { if (p.id === id) show(p.files, p.bytes); });
    try {
      const r = await invoke<{ files: number; existing: string[]; refused: string[] }>("archive_extract", { id, path: ctx.path, dest, only: node?.rel ?? null });
      const notes = [r.existing.length ? `${r.existing.length}${r.existing.length >= 50 ? "+" : ""} already there, left alone` : "", r.refused.length ? `${r.refused.length}${r.refused.length >= 50 ? "+" : ""} refused (path outside the folder, or a link)` : ""].filter(Boolean);
      toast(`extracted ${r.files} file${r.files === 1 ? "" : "s"} to ${basename(dest)}${notes.length ? " · " + notes.join(" · ") : ""}`, r.refused.length ? "warn" : "ok", notes.length ? 6000 : 3000);
      if (r.refused.length) console.warn("refused archive entries", r.refused);
      void refreshTree();
    } catch (e) {
      toast(String(e) === "cancelled" ? "extraction cancelled; files written so far stay" : `extract failed: ${e}`, String(e) === "cancelled" ? "warn" : "err", 5000);
      void refreshTree();
    } finally {
      stop();
      running = null;
      prog.hidden = true;
    }
  };
  ctx.cleanup.push(() => { if (running !== null) void invoke("archive_cancel", { id: running }); });
  prog.querySelector<HTMLElement>("[data-v=cancel]")!.onclick = () => { if (running !== null) void invoke("archive_cancel", { id: running }); };
  /** a folder next to the archive named after it; "name (2)" when that exists */
  const hereFolder = async () => {
    const stem = ctx.name.replace(/\.(tar\.gz|tgz|tar|zip|jar|vsix|nupkg)$/i, "") || ctx.name + ".d";
    for (let i = 1; ; i++) {
      const p = `${archiveDir}/${stem}${i > 1 ? ` (${i})` : ""}`;
      if (!(await invoke<boolean>("path_exists", { path: p }))) return p;
    }
  };
  const pickFolder = async () => {
    const d = await openDialog({ directory: true, multiple: false, defaultPath: archiveDir });
    return typeof d === "string" ? d.replace(/\\/g, "/") : null;
  };
  ctx.el.querySelector<HTMLElement>("[data-v=here]")!.onclick = async () => void extract(await hereFolder(), null);
  ctx.el.querySelector<HTMLElement>("[data-v=to]")!.onclick = async () => { const d = await pickFolder(); if (d) void extract(d, null); };
  rowsEl.oncontextmenu = e => {
    const r = (e.target as HTMLElement).closest<HTMLElement>(".ar__row");
    if (!r) return;
    e.preventDefault();
    const { n } = flat[Number(r.dataset.i)];
    openMenu(e.clientX, e.clientY, [
      { head: n.rel },
      ...(!n.dir ? [{ label: "preview", run: () => { selected = n; render(); void preview(n); } }] : []),
      { label: "extract here", hint: basename(archiveDir) + "/", run: () => extract(archiveDir, n) },
      { label: "extract to…", run: async () => { const d = await pickFolder(); if (d) await extract(d, n); } },
      { sep: true },
      { label: "copy path in archive", run: () => navigator.clipboard.writeText(n.rel) },
    ]);
  };
}

// ---------- executables ----------

const STRING_LABELS: [string, string][] = [["FileDescription", "description"], ["ProductName", "product"], ["CompanyName", "company"], ["LegalCopyright", "copyright"], ["OriginalFilename", "original name"]];

async function exe(ctx: Ctx) {
  const ext = extOf(ctx.name), script = ext === "bat" || ext === "cmd";
  const info = ext === "exe" || ext === "com" || ctx.probe.magic === "exe" ? await invoke<ExeInfo>("exe_info", { path: ctx.path }).catch(() => null) : null;
  const rows: [string, string][] = [
    ["type", TYPE_NAMES[ext] ?? (ctx.probe.magic === "exe" ? "Windows program" : "program")],
    ["size", fmtSize(ctx.probe.size)],
    ["modified", fmtDate(ctx.probe.modified)],
  ];
  if (info?.machine) rows.push(["architecture", info.machine]);
  if (info?.file_version) rows.push(["file version", info.file_version]);
  if (info?.product_version && info.product_version !== info.file_version) rows.push(["product version", info.product_version]);
  for (const [k, label] of STRING_LABELS) { const v = info?.strings.find(s => s[0] === k)?.[1]; if (v) rows.push([label, v]); }
  rows.push(["path", ctx.path]);
  const page = shell(ctx, esc(rows[0][1]), "", `<div class="vw__info">
    <div class="xp__hd"><div class="xp__ic">${script ? "&gt;_" : "⚙"}</div><div class="xp__b">
      <h1 class="xp__t">${esc(info?.strings.find(s => s[0] === "FileDescription")?.[1] || ctx.name)}</h1>
      <div class="xp__id">${esc(ctx.name)}</div>
      <div class="xp__acts">${isWin ? `<button class="mo-btn" data-v="run">run…</button>` : ""}${btn("reveal", revealLabel)}${script ? btn("text", "edit as text") : ""}</div>
    </div></div>
    <table class="vw__tbl">${rows.map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`).join("")}</table>
    ${isWin ? `<p class="vw__note">glyph never starts this file by itself. run… asks first, then hands it to windows like a double-click would.</p>` : `<p class="vw__note">this is a Windows file and can't be run on this system.</p>`}
  </div>`);
  page.querySelector<HTMLElement>("[data-v=run]")?.addEventListener("click", async () => {
    const r = await ask(`run ${ctx.name}? it starts with your user rights. only run files you trust.`, ["run", "cancel"]);
    if (r === 0) void openExternal(ctx.path);
  });
}

// ---------- pdf ----------

// the webview's own pdf viewer (Edge in WebView2, PDFKit in WebKit) brings zoom, pages and search
async function pdf(ctx: Ctx) {
  await invoke("asset_allow", { path: ctx.path });
  const body = shell(ctx, `PDF · ${fmtSize(ctx.probe.size)}`, `${btn("system", "open with system app")}${btn("reveal", revealLabel)}`, "");
  const frame = document.createElement("iframe");
  frame.className = "vw__pdf";
  frame.title = ctx.name;
  frame.src = convertFileSrc(ctx.path);
  body.append(frame);
}

// ---------- everything else ----------

function fallback(ctx: Ctx) {
  const ext = extOf(ctx.name), type = TYPE_NAMES[ext] ?? TYPE_NAMES[ctx.probe.magic ?? ""] ?? (ext ? `${ext.toUpperCase()} file` : "binary file");
  const rows: [string, string][] = [["type", type], ["size", fmtSize(ctx.probe.size)], ["modified", fmtDate(ctx.probe.modified)], ["path", ctx.path]];
  shell(ctx, esc(type), "", `<div class="vw__info">
    <div class="xp__hd"><div class="xp__ic">${esc((ext || "bin").slice(0, 4))}</div><div class="xp__b">
      <h1 class="xp__t">${esc(ctx.name)}</h1>
      <div class="xp__id">glyph has no viewer for this file.</div>
      <div class="xp__acts"><button class="mo-btn" data-v="system">open with system app</button>${btn("reveal", revealLabel)}${btn("text", "open as text anyway")}</div>
    </div></div>
    <table class="vw__tbl">${rows.map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`).join("")}</table>
  </div>`);
}
