// markdown from outside the app (readmes, changelogs), rendered in a sandboxed iframe where scripts
// cannot run (plus a csp), so it never reaches the app's ipc.
import { marked } from "marked";
import { esc, run } from "../core";

export function mdCss() {
  const cs = getComputedStyle(document.documentElement);
  const v = (n: string) => cs.getPropertyValue(n).trim();
  return `body{margin:0;padding:4px 2px 40px;background:transparent;color:${v("--mo-fg")};font:12.5px/1.65 "JetBrains Mono",ui-monospace,monospace}
a{color:${v("--mo-accent")}}h1,h2,h3{color:${v("--mo-strong")};font-weight:700;border-bottom:1px dashed ${v("--mo-line")};padding-bottom:4px}
h1{font-size:18px}h2{font-size:15px}h3{font-size:13px}code{background:${v("--mo-g1")};padding:1px 4px}
pre{background:${v("--mo-g1")};border:1px solid ${v("--mo-line")};padding:10px;overflow:auto}pre code{background:none;padding:0}
img{max-width:100%}table{border-collapse:collapse}td,th{border:1px solid ${v("--mo-line")};padding:4px 8px}
blockquote{margin:0;padding-left:12px;border-left:2px solid ${v("--mo-accent")};color:${v("--mo-muted")}}hr{border:0;border-top:1px dashed ${v("--mo-line")}}`;
}

export const mdFrame = (title: string) => `<iframe sandbox="allow-same-origin" referrerpolicy="no-referrer" title="${esc(title)}"></iframe>`;

/** base: where relative images and links point */
export async function fillMdFrame(frame: HTMLIFrameElement, md: string, base?: string) {
  const html = await marked.parse(md.replace(/<script[\s\S]*?<\/script>/gi, ""), { async: true });
  const img = "https: data:" + (import.meta.env.DEV ? " " + location.origin : "");
  // no allow-scripts: nothing in here runs, so letting us read its height is safe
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
  frame.srcdoc = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${img}; style-src 'unsafe-inline'">${base ? `<base href="${esc(base)}">` : ""}<style>${mdCss()}</style>${html}`;
}
