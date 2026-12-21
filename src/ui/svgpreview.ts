// live preview beside the editor for svg files, like the markdown preview in vs code.
// the svg renders through an <img> from a blob, so scripts inside it never run.
import { basename, bus, state } from "../core";
import * as ed from "../editor";

const isSvg = (p: string) => /\.svg$/i.test(p);
const on = new Set<string>();
let host: HTMLElement, panel: HTMLElement, img: HTMLImageElement, note: HTMLElement, toggle: HTMLButtonElement;
let shownText = "", url = "", timer = 0, token = 0;

export function mountSvgPreview(editors: HTMLElement, openViewer: (path: string) => void) {
  host = editors;
  toggle = document.createElement("button");
  toggle.className = "svgpv__tg mo-btn mo-btn--sm mo-btn--ghost";
  toggle.textContent = "preview";
  toggle.title = "live preview · ctrl+k v";
  toggle.onclick = () => togglePreview();
  panel = document.createElement("div");
  panel.className = "svgpv";
  panel.innerHTML = `<div class="svgpv__hd"><span class="svgpv__t">preview</span><span class="svgpv__note"></span><span class="vw__sp"></span>
    <button class="mo-btn mo-btn--sm mo-btn--ghost" data-a="viewer" title="open the saved file in the image viewer">viewer</button>
    <button class="mo-btn mo-btn--sm mo-btn--ghost" data-a="close" title="close preview">×</button></div>
    <div class="svgpv__body vw__check"><img alt=""></div>`;
  img = panel.querySelector("img")!;
  note = panel.querySelector(".svgpv__note")!;
  panel.querySelector<HTMLElement>("[data-a=close]")!.onclick = () => togglePreview(false);
  panel.querySelector<HTMLElement>("[data-a=viewer]")!.onclick = () => state.active && openViewer(state.active);
  // the toggle sits at the right end of the tab bar
  editors.parentElement!.append(toggle);
  editors.append(panel);
  bus.on("active", sync);
  bus.on("cursor", schedule);
  sync();
}

/** turns the preview on or off for the active file (or the given one) */
export function togglePreview(force?: boolean, path = state.active) {
  if (!path || !isSvg(path)) return;
  const want = force ?? !on.has(path);
  if (want) on.add(path); else on.delete(path);
  sync();
}

function sync() {
  const p = state.active, svg = !!p && isSvg(p), show = svg && on.has(p);
  toggle.hidden = !svg;
  host.parentElement!.classList.toggle("work--svg", svg);
  toggle.classList.toggle("mo-btn--on", show);
  host.classList.toggle("editors--pv", show);
  panel.querySelector(".svgpv__t")!.textContent = show ? `preview · ${basename(p)}` : "preview";
  if (show) render(true);
}

function schedule() {
  if (!host.classList.contains("editors--pv")) return;
  clearTimeout(timer);
  timer = window.setTimeout(() => render(false), 250);
}

function render(force: boolean) {
  const st = ed.stateOf(state.active);
  if (!st) return;
  const text = st.doc.toString();
  if (!force && text === shownText) return;
  shownText = text;
  // decode first and swap only on success, so a typo keeps the last good picture on screen
  const next = URL.createObjectURL(new Blob([text], { type: "image/svg+xml" })), t = ++token, probe = new Image();
  probe.onload = () => {
    if (t !== token) return URL.revokeObjectURL(next);
    if (url) URL.revokeObjectURL(url);
    url = img.src = next;
    note.textContent = probe.naturalWidth ? `${probe.naturalWidth} × ${probe.naturalHeight}` : "";
    panel.classList.remove("svgpv--bad");
  };
  probe.onerror = () => {
    URL.revokeObjectURL(next);
    if (t !== token) return;
    note.textContent = "can't render this svg, showing the last good version";
    panel.classList.add("svgpv--bad");
  };
  probe.src = next;
}
