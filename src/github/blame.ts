// inline blame: who last touched the cursor line, dimmed at its end. hovering shows the whole commit.
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { bus, esc, rel, run, settings, state } from "../core";
import { ago, currentRepo, git, linkRefs } from "./api";

type Blame = { hash: string; author: string; mail: string; time: number; summary: string };
const cache = new Map<string, Blame | null>();
const NOT_COMMITTED = /^0+$/;

bus.on("dirty", (p: string) => { for (const k of cache.keys()) if (k.startsWith(p + ":")) cache.delete(k); });
bus.on("git:refresh", () => cache.clear());

async function blameLine(path: string, line: number): Promise<Blame | null> {
  const key = `${path}:${line}`;
  if (cache.has(key)) return cache.get(key)!;
  let b: Blame | null = null;
  try {
    const out = await git(["blame", "--porcelain", "-L", `${line},${line}`, "--", rel(path)]);
    const lines = out.split("\n");
    const field = (k: string) => lines.find(l => l.startsWith(k + " "))?.slice(k.length + 1) ?? "";
    b = { hash: lines[0].split(" ")[0], author: field("author"), mail: field("author-mail").replace(/[<>]/g, ""), time: Number(field("author-time")) * 1000, summary: field("summary") };
  } catch {}
  cache.set(key, b);
  return b;
}

class BlameWidget extends WidgetType {
  constructor(readonly b: Blame, readonly path: string) { super(); }
  eq(o: BlameWidget) { return o.b.hash === this.b.hash && o.path === this.path; }
  toDOM() {
    const s = document.createElement("span");
    s.className = "cm-blame";
    s.textContent = NOT_COMMITTED.test(this.b.hash) ? "you · not committed yet" : `${this.b.author}, ${ago(this.b.time)} · ${this.b.summary}`;
    s.onmouseenter = () => void showTip(s, this.b, this.path);
    s.onmouseleave = () => hideTipSoon();
    return s;
  }
  ignoreEvent() { return false; }
}

export function inlineBlame(pathOf: (v: EditorView) => string) {
  return ViewPlugin.fromClass(class {
    deco: DecorationSet = Decoration.none;
    timer = 0;
    line = -1;
    constructor(readonly view: EditorView) { this.schedule(); }
    update(u: ViewUpdate) {
      if (u.docChanged) { this.deco = Decoration.none; this.line = -1; }
      if (u.selectionSet || u.docChanged || u.focusChanged) this.schedule();
    }
    schedule() {
      clearTimeout(this.timer);
      this.timer = window.setTimeout(() => void this.load(), 250);
    }
    async load() {
      const v = this.view, path = pathOf(v);
      const doc = state.docs.get(path);
      if (!settings.get("git.blame.inline", true) || !state.root || !path.startsWith(state.root + "/") || !doc || doc.dirty) return this.set(Decoration.none, -1);
      const line = v.state.doc.lineAt(v.state.selection.main.head);
      if (line.number === this.line) return;
      const b = await blameLine(path, line.number);
      if (pathOf(v) !== path || v.state.doc.lineAt(v.state.selection.main.head).number !== line.number) return;
      this.set(b ? Decoration.set([Decoration.widget({ widget: new BlameWidget(b, path), side: 1 }).range(line.to)]) : Decoration.none, line.number);
    }
    set(d: DecorationSet, line: number) {
      this.line = line;
      if (d === Decoration.none && this.deco === Decoration.none) return;
      this.deco = d;
      this.view.dispatch({});
    }
    destroy() { clearTimeout(this.timer); }
  }, { decorations: p => p.deco });
}

// ---------- hover card ----------
let tip: HTMLElement | null = null, hideTimer = 0;
function hideTipSoon() { clearTimeout(hideTimer); hideTimer = window.setTimeout(() => { tip?.remove(); tip = null; }, 220); }

async function showTip(anchor: HTMLElement, b: Blame, path: string) {
  clearTimeout(hideTimer);
  tip?.remove();
  const el = document.createElement("div");
  el.className = "cm-tooltip cm-tooltip-hover gh-tip";
  el.onmouseenter = () => clearTimeout(hideTimer);
  el.onmouseleave = () => hideTipSoon();
  tip = el;
  const r = anchor.getBoundingClientRect();
  el.style.left = Math.max(8, Math.min(r.left, innerWidth - 500)) + "px";
  el.style.top = r.bottom + 4 + "px";
  document.body.append(el);
  const head = `<div class="gh-tip__hd"><b>${esc(b.author)}</b> <span class="mo-d">${esc(b.mail)}</span></div><div class="mo-d">${new Date(b.time).toLocaleString()} · ${ago(b.time)}</div>`;
  if (NOT_COMMITTED.test(b.hash)) { el.innerHTML = `<div class="mo-d">this line has changes that are not committed yet.</div>`; return; }
  el.innerHTML = `${head}<div class="gh-tip__msg">${linkRefs(b.summary)}</div>`;
  const [body, stat, repo] = await Promise.all([
    git(["show", "-s", "--format=%B%x1f%H", b.hash]).catch(() => ""),
    git(["show", "--shortstat", "--format=", b.hash]).catch(() => ""),
    currentRepo(),
  ]);
  if (tip !== el) return;
  const [msg, full0] = body.split("\x1f");
  const full = full0?.trim() || b.hash;
  el.innerHTML = `${head}
    <div class="gh-tip__msg">${linkRefs(msg?.trim() || b.summary)}</div>
    <div class="mo-d">${esc(stat.trim())}</div>
    <div class="gh-tip__acts"><span class="mo-a">${esc(b.hash.slice(0, 8))}</span>
      <button class="mo-btn mo-btn--sm" data-a="commit">show commit</button>
      <button class="mo-btn mo-btn--sm" data-a="history">file history</button>
      ${repo ? `<button class="mo-btn mo-btn--sm" data-a="web">open on github ↗</button>` : ""}</div>`;
  el.onclick = e => {
    const t = e.target as HTMLElement;
    const issue = t.closest<HTMLElement>("[data-issue]");
    if (issue) { e.preventDefault(); void run("glyph.github.openIssue", Number(issue.dataset.issue)); }
    const a = t.closest<HTMLElement>("[data-a]")?.dataset.a;
    if (a === "commit") void run("glyph.git.showCommit", full);
    if (a === "history") void run("glyph.git.fileHistory", path);
    if (a === "web" && repo) void run("glyph.openExternal", `${repo.web}/commit/${full}`);
    if (a || issue) { tip?.remove(); tip = null; }
  };
}
