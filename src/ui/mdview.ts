// renders a local markdown file into a sandboxed iframe (no scripts, plus a csp) and updates it in
// place, so typing doesn't lose the scroll position or reload pictures.
import { convertFileSrc } from "@tauri-apps/api/core";
import { marked } from "marked";
import { contrib, languageFor } from "../contrib";
import { basename, dirname, esc, run, state } from "../core";
import { invoke, inTauri } from "../ipc";
import { grammarFor, highlightHtml, tokenCss } from "../textmate";
import { mdCss, mdFrame } from "./mdframe";
import { toast } from "./overlays";

const DROP = "script,style,link,meta,base,iframe,frame,object,embed,form";
const allowed = new Map<string, Promise<unknown>>();

/** a path written in the file as a path on disk. network shares are refused: opening one would sign in there */
export function resolvePath(ref: string, file: string): string | null {
  let p = ref.replace(/[?#].*$/, "");
  try { p = decodeURIComponent(p); } catch {}
  p = p.replace(/\\/g, "/");
  if (!p || p.startsWith("//")) return null;
  const drive = /^[a-z]:\//i.test(p);
  if (!drive && /^[a-z][\w+.-]*:/i.test(p)) return null;
  const full = drive ? p : p.startsWith("/") ? (state.root || "") + p : dirname(file) + "/" + p;
  const lead = /^\/*/.exec(full)![0], out: string[] = [];
  for (const s of full.split("/")) if (s === "..") out.pop(); else if (s && s !== ".") out.push(s);
  return lead + out.join("/");
}

const slug = (t: string) => t.trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, "").replace(/\s/g, "-");

async function localImage(ref: string, file: string) {
  if (/^(https:|data:image\/)/i.test(ref)) return ref;
  const path = resolvePath(ref, file);
  if (!path || !inTauri) return "";
  if (!allowed.has(path)) allowed.set(path, invoke("asset_allow", { path }).catch(() => {}));
  await allowed.get(path);
  return convertFileSrc(path);
}

async function highlight(code: HTMLElement) {
  const name = /(?:^|\s)language-(\S+)/.exec(code.className)?.[1]?.toLowerCase();
  if (!name) return;
  const id = [...contrib.languages.values()].find(l => l.id === name || l.aliases.some(a => a.toLowerCase() === name))?.id ?? languageFor("x." + name);
  const grammar = await grammarFor(id).catch(() => null);
  if (grammar) code.innerHTML = highlightHtml(grammar, code.textContent ?? "");
}

/** the page as nodes, and the source line of every marker (<i class="l">) between its blocks */
async function build(text: string, file: string) {
  const lines: number[] = [];
  let line = 0, html = "";
  const front = /^---\r?\n[\s\S]*?\n---[ \t]*(?:\r?\n|$)/.exec(text)?.[0] ?? "";
  if (front) { line = front.split("\n").length - 1; html = `<pre><code class="language-yaml">${esc(front.split("\n").slice(1, line - 1).join("\n"))}</code></pre>`; }
  const tokens = marked.lexer(text.slice(front.length));
  for (const t of tokens) {
    if (t.type !== "space") { lines.push(line); html += `<i class="l"></i>` + marked.parser(Object.assign([t], { links: tokens.links })); }
    line += t.raw.split("\n").length - 1;
  }
  const doc = new DOMParser().parseFromString(html, "text/html");
  doc.querySelectorAll(DROP).forEach(x => x.remove());
  const seen = new Map<string, number>();
  doc.querySelectorAll("h1,h2,h3,h4,h5,h6").forEach(h => {
    const s = slug(h.textContent ?? ""), n = seen.get(s) ?? 0;
    seen.set(s, n + 1);
    h.id ||= n ? `${s}-${n}` : s;
  });
  await Promise.all([
    ...[...doc.querySelectorAll("img[src]")].map(async i => i.setAttribute("src", await localImage(i.getAttribute("src")!, file))),
    ...[...doc.querySelectorAll("source[srcset]")].map(async s => s.setAttribute("srcset", (await localImage(s.getAttribute("srcset")!.trim().split(/\s/)[0], file)).replace(/[\s,]/g, encodeURIComponent))),
    ...[...doc.querySelectorAll<HTMLElement>("pre>code")].map(highlight),
  ]);
  return { body: doc.body, lines };
}

export class MdView {
  private frame: HTMLIFrameElement;
  private ready: Promise<Document>;
  private lines: number[] = [];
  private file = "";
  private token = 0;

  constructor(box: HTMLElement, private open: (path: string) => unknown) {
    box.innerHTML = mdFrame("markdown preview");
    this.frame = box.querySelector("iframe")!;
    this.ready = new Promise(done => {
      this.frame.onload = () => {
        const d = this.frame.contentDocument!;
        d.addEventListener("click", e => this.click(e));
        done(d);
      };
    });
    this.frame.srcdoc = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src https: data: asset: http://asset.localhost; style-src 'unsafe-inline'"><style></style><body>`;
  }

  /** false when a newer call took over */
  async show(text: string, file: string) {
    const t = ++this.token;
    const [d, next] = await Promise.all([this.ready, build(text, file)]);
    if (t !== this.token) return false;
    const css = mdCss() + tokenCss() + `*{scrollbar-width:thin;scrollbar-color:${getComputedStyle(document.documentElement).getPropertyValue("--mo-dim")} transparent}` + "body{padding:14px 18px 60px;overflow-wrap:anywhere}i.l{font-size:0}li:has(>input){list-style:none;margin-left:-20px}summary{cursor:pointer}";
    const style = d.querySelector("style")!;
    if (style.textContent !== css) style.textContent = css;
    // only the nodes between the unchanged start and end are replaced
    const old = [...d.body.childNodes], now = [...next.body.childNodes].map(n => d.importNode(n, true));
    let a = 0, z = 0;
    if (file === this.file) {
      while (a < old.length && a < now.length && old[a].isEqualNode(now[a])) a++;
      while (z < old.length - a && z < now.length - a && old[old.length - 1 - z].isEqualNode(now[now.length - 1 - z])) z++;
    }
    const end = z ? old[old.length - z] : null;
    for (const n of old.slice(a, old.length - z)) n.remove();
    for (const n of now.slice(a, now.length - z)) d.body.insertBefore(n, end);
    this.lines = next.lines;
    this.file = file;
    return true;
  }

  scrollToLine(line: number) {
    const w = this.frame.contentWindow, d = this.frame.contentDocument;
    if (!w || !d) return;
    const marks = d.querySelectorAll("i.l");
    let i = this.lines.length - 1;
    while (i > 0 && this.lines[i] > line) i--;
    if (i < 0 || !marks[i]) return;
    const y = (k: number) => marks[k].getBoundingClientRect().top + w.scrollY;
    const from = y(i), to = marks[i + 1] ? y(i + 1) : d.documentElement.scrollHeight;
    const span = (this.lines[i + 1] ?? line + 1) - this.lines[i];
    w.scrollTo(0, line <= 0 ? 0 : from + (to - from) * Math.min(1, Math.max(0, (line - this.lines[i]) / span)) - 14);
  }

  private click(e: MouseEvent) {
    const a = (e.target as Element).closest?.("a");
    if (!a) return;
    e.preventDefault();
    const href = a.getAttribute("href") ?? "", d = this.frame.contentDocument!;
    if (href.startsWith("#")) {
      let id = href.slice(1);
      try { id = decodeURIComponent(id); } catch {}
      return d.getElementById(id)?.scrollIntoView();
    }
    if (/^(https?|mailto):/i.test(href)) return void run("glyph.openExternal", href);
    const path = resolvePath(href, this.file);
    if (!path) return;
    void invoke<boolean>("path_exists", { path }).then(ok => (ok ? this.open(path) : toast(`${basename(path)} doesn't exist`, "warn")));
  }
}
