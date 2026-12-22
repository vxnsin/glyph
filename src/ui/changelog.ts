// "what's new": the changelog/<version>.md files, bundled with the app. it opens by itself on the
// first start after an update. images stay on github, at the tag of their version.
import { APP, bus, esc, run, settings } from "../core";
import { fillMdFrame, mdFrame } from "./mdframe";

const KEY = "glyph.version";
const files = import.meta.glob<string>("../../changelog/*.md", { query: "?raw", import: "default", eager: true });

const cmp = (a: string, b: string) => {
  const x = a.split(".").map(Number), y = b.split(".").map(Number);
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
};

const entries = Object.entries(files)
  .map(([p, md]) => ({ version: p.split("/").pop()!.replace(/\.md$/, ""), md }))
  .filter(e => import.meta.env.DEV || cmp(e.version, APP.version) <= 0)
  .sort((a, b) => cmp(b.version, a.version));

// read before this start writes anything: versions up to 0.2.0 didn't store theirs, but left recent folders behind
const last = localStorage.getItem(KEY) ?? (localStorage.getItem("glyph.recent") ? "0.0.0" : null);
let fresh = new Set<string>();

export function changelogAfterUpdate() {
  localStorage.setItem(KEY, APP.version);
  if (!last || cmp(APP.version, last) <= 0 || !settings.get("update.showChangelog", true)) return;
  // coming from a version that stored nothing: only the current one counts as new
  const news = entries.filter(e => (last === "0.0.0" ? e.version === APP.version : cmp(e.version, last) > 0 && cmp(e.version, APP.version) <= 0));
  if (!news.length) return;
  fresh = new Set(news.map(e => e.version));
  bus.emit("changelog:open");
}

const base = (v: string) => (import.meta.env.DEV ? `${location.origin}/changelog/` : `https://raw.githubusercontent.com/vxnsin/glyph/v${v}/changelog/`);

export function renderChangelog(el: HTMLElement) {
  const open = fresh.size ? fresh : new Set([entries[0]?.version]);
  el.innerHTML = `<div class="xp cl">
    <h1 class="xp__t">what's new</h1>
    <div class="xp__id">glyph ${esc(APP.version)}</div>
    ${entries.map(e => `<details class="cl__v" data-v="${esc(e.version)}"${open.has(e.version) ? " open" : ""}>
      <summary><b>${esc(e.version)}</b>${fresh.has(e.version) ? `<span class="mo-chip mo-chip--accent">new</span>` : ""}<button class="mo-btn mo-btn--sm mo-btn--ghost" data-url="https://github.com/vxnsin/glyph/releases/tag/v${esc(e.version)}">github</button></summary>
      <div class="xp__readme"></div>
    </details>`).join("") || `<div class="ext__d">no changelog for this version</div>`}
  </div>`;
  el.onclick = e => {
    const b = (e.target as HTMLElement).closest<HTMLElement>("[data-url]");
    if (!b) return;
    e.preventDefault();
    void run("glyph.openExternal", b.dataset.url);
  };
  el.querySelectorAll<HTMLDetailsElement>(".cl__v").forEach(d => {
    const fill = () => {
      const box = d.querySelector<HTMLElement>(".xp__readme")!;
      if (!d.open || box.firstChild) return;
      box.innerHTML = mdFrame(`changes in ${d.dataset.v}`);
      void fillMdFrame(box.querySelector("iframe")!, entries.find(e => e.version === d.dataset.v)!.md, base(d.dataset.v!));
    };
    fill();
    d.addEventListener("toggle", fill);
  });
}
