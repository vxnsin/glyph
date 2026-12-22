// live preview beside the editor for svg and markdown files, like the markdown preview in vs code.
// svg renders through an <img> from a blob, markdown in an iframe without scripts: nothing in the file runs.
import { basename, bus, state } from "../core";
import * as ed from "../editor";
import { MdView } from "./mdview";

type Kind = "svg" | "md";
const kindOf = (p: string): Kind | null => (/\.svg$/i.test(p) ? "svg" : /\.(md|markdown|mdown|mkdn?|mdc)$/i.test(p) ? "md" : null);
export const canPreview = (p: string) => !!kindOf(p);

const on = new Set<string>();
let host: HTMLElement, panel: HTMLElement, img: HTMLImageElement, note: HTMLElement, toggle: HTMLButtonElement, md: MdView;
let shown = "", url = "", timer = 0, token = 0;

export function mountPreview(editors: HTMLElement, openFile: (path: string, mode?: "viewer") => Promise<void>) {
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
    <button class="mo-btn mo-btn--sm mo-btn--ghost" data-a="full" title="hide the text and only show the preview">full</button>
    <button class="mo-btn mo-btn--sm mo-btn--ghost" data-a="close" title="close preview">×</button></div>
    <div class="svgpv__body vw__check"><img alt=""></div><div class="svgpv__md"></div>`;
  img = panel.querySelector("img")!;
  note = panel.querySelector(".svgpv__note")!;
  md = new MdView(panel.querySelector(".svgpv__md")!, async path => {
    await openFile(path);
    if (kindOf(path) === "md") togglePreview(true, path);
  });
  const btn = (a: string) => panel.querySelector<HTMLElement>(`[data-a=${a}]`)!;
  btn("close").onclick = () => togglePreview(false);
  btn("viewer").onclick = () => state.active && void openFile(state.active, "viewer");
  btn("full").onclick = () => btn("full").classList.toggle("mo-btn--on", host.classList.toggle("editors--pvfull"));
  // the toggle sits at the right end of the tab bar
  editors.parentElement!.append(toggle);
  editors.append(panel);
  bus.on("active", sync);
  bus.on("cursor", schedule);
  bus.on("theme", () => { if (panel.dataset.kind === "md") render(true); });
  editors.addEventListener("scroll", follow, { capture: true, passive: true });
  sync();
}

/** turns the preview on or off for the active file (or the given one) */
export function togglePreview(force?: boolean, path = state.active) {
  if (!path || !kindOf(path)) return;
  const want = force ?? !on.has(path);
  if (want) on.add(path); else on.delete(path);
  sync();
}

function sync() {
  const p = state.active, kind = p ? kindOf(p) : null, show = !!kind && on.has(p);
  toggle.hidden = !kind;
  host.parentElement!.classList.toggle("work--svg", !!kind);
  toggle.classList.toggle("mo-btn--on", show);
  host.classList.toggle("editors--pv", show);
  panel.querySelector(".svgpv__t")!.textContent = show ? `preview · ${basename(p)}` : "preview";
  if (!show) return;
  panel.dataset.kind = kind!;
  panel.classList.remove("svgpv--bad");
  note.textContent = "";
  render(true);
}

function schedule() {
  if (!host.classList.contains("editors--pv")) return;
  clearTimeout(timer);
  timer = window.setTimeout(() => render(false), 250);
}

/** keeps the preview at the line on top of the editor */
function follow(e: Event) {
  if (panel.dataset.kind !== "md" || !host.classList.contains("editors--pv") || e.target !== ed.view.scrollDOM) return;
  md.scrollToLine(topLine());
}
function topLine() {
  const v = ed.view, b = v.lineBlockAtHeight(v.scrollDOM.scrollTop);
  return v.state.doc.lineAt(b.from).number - 1 + (b.height ? Math.max(0, v.scrollDOM.scrollTop - b.top) / b.height : 0);
}

function render(force: boolean) {
  const path = state.active, st = ed.stateOf(path);
  if (!st) return;
  const text = st.doc.toString();
  if (!force && text === shown) return;
  shown = text;
  if (kindOf(path) === "md") void md.show(text, path).then(fresh => fresh && md.scrollToLine(topLine()));
  else renderSvg(text);
}

function renderSvg(text: string) {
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
