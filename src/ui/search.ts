// search across the workspace (ctrl+shift+f). the rust core walks the files; this view shows hits grouped by file.
import { invoke } from "../ipc";
import { bus, esc, settings, state } from "../core";
import { iconFor } from "../icons";
import { ask, toast } from "./overlays";
import * as ed from "../editor";

type Hit = { path: string; line: number; from: number; to: number; text: string; col: number };
type Result = { hits: Hit[]; files: number; truncated: boolean };
type Query = { root: string; text: string; regex: boolean; case: boolean; word: boolean; include: string; exclude: string };
type Edit = { line: number; from: number; to: number; text: string };

let el: HTMLElement;
let timer = 0, seq = 0;
const collapsed = new Set<string>();
let last: Result | null = null;
let lastQuery: Query | null = null;

const opt = (k: string) => settings.get("search." + k, false) as boolean;

export function mountSearch(host: HTMLElement) {
  el = host;
  el.innerHTML = `
    <div class="sr__form">
      <div class="sr__q">
        <input class="mo-input sr__in" data-f="text" placeholder="search" spellcheck="false" autocomplete="off">
        <div class="sr__opts">
          <button class="sr__o" data-o="case" title="match case">Aa</button>
          <button class="sr__o" data-o="word" title="whole word">ab|</button>
          <button class="sr__o" data-o="regex" title="regular expression">.*</button>
        </div>
      </div>
      <button class="sr__more" title="files to include / exclude">···</button>
      <div class="sr__q">
        <input class="mo-input sr__in sr__in--rep" data-f="replace" placeholder="replace" spellcheck="false" autocomplete="off">
      </div>
      <button class="sr__all" title="replace all · ctrl+alt+enter" disabled>⇄ all</button>
      <div class="sr__globs" hidden>
        <input class="mo-input sr__in" data-f="include" placeholder="files to include  (*.ts, src/**)" spellcheck="false">
        <input class="mo-input sr__in" data-f="exclude" placeholder="files to exclude" spellcheck="false">
      </div>
    </div>
    <div class="sr__sum"></div>
    <div class="sr__res"></div>`;
  for (const b of el.querySelectorAll<HTMLElement>(".sr__o")) b.classList.toggle("sr__o--on", opt(b.dataset.o!));
  el.addEventListener("input", e => {
    const t = e.target as HTMLElement;
    if (t.matches(".sr__in--rep")) return render();
    if (t.matches(".sr__in")) schedule();
  });
  el.addEventListener("keydown", e => {
    if (e.key === "Enter" && e.ctrlKey && e.altKey) { e.preventDefault(); return void replaceAll(); }
    if (e.key === "Enter" && (e.target as HTMLElement).matches(".sr__in")) { clearTimeout(timer); void runSearch(); }
    if (e.key === "Escape") ed.view?.focus();
  });
  el.addEventListener("click", e => {
    const t = e.target as HTMLElement;
    const o = t.closest<HTMLElement>(".sr__o");
    if (o) {
      const k = o.dataset.o!;
      settings.set("search." + k, !opt(k));
      o.classList.toggle("sr__o--on", opt(k));
      return void runSearch();
    }
    if (t.closest(".sr__all")) return void replaceAll();
    const rf = t.closest<HTMLElement>(".sr__fr");
    if (rf) { e.stopPropagation(); return void replaceIn([rf.dataset.rf!]); }
    if (t.closest(".sr__more")) { const g = el.querySelector<HTMLElement>(".sr__globs")!; g.hidden = !g.hidden; return; }
    const file = t.closest<HTMLElement>(".sr__file");
    if (file) {
      const p = file.dataset.path!;
      collapsed.has(p) ? collapsed.delete(p) : collapsed.add(p);
      return render();
    }
    const hit = t.closest<HTMLElement>(".sr__hit");
    if (hit && last) {
      const h = last.hits[Number(hit.dataset.i)];
      el.querySelectorAll(".sr__hit--on").forEach(x => x.classList.remove("sr__hit--on"));
      hit.classList.add("sr__hit--on");
      const len = h.to - h.from;
      void ed.openDoc(state.root + "/" + h.path, {
        selection: { anchor: { line: h.line - 1, character: h.col }, active: { line: h.line - 1, character: h.col + len } },
      });
    }
  });
}

export function focusSearch(text?: string) {
  const inp = el.querySelector<HTMLInputElement>('[data-f="text"]')!;
  if (text) { inp.value = text; void runSearch(); }
  inp.focus();
  inp.select();
}

/** limits the search to one folder of the workspace ("" = everything) */
export function searchIn(rel: string) {
  const inc = el.querySelector<HTMLInputElement>('[data-f="include"]')!;
  inc.value = rel ? `${rel}/**` : "";
  el.querySelector<HTMLElement>(".sr__globs")!.hidden = !rel;
  focusSearch();
  void runSearch();
}

function schedule() { clearTimeout(timer); timer = window.setTimeout(() => void runSearch(), 250); }

async function runSearch() {
  const val = (f: string) => el.querySelector<HTMLInputElement>(`[data-f="${f}"]`)!.value;
  const text = val("text");
  const sum = el.querySelector<HTMLElement>(".sr__sum")!;
  if (!text) { last = null; sum.textContent = ""; el.querySelector(".sr__res")!.innerHTML = ""; return; }
  if (!state.root) { sum.textContent = "open a folder to search it"; return; }
  const my = ++seq;
  sum.textContent = "searching…";
  try {
    const query: Query = { root: state.root, text, regex: opt("regex"), case: opt("case"), word: opt("word"), include: val("include"), exclude: val("exclude") };
    // unsaved edits count: search what the editor shows, not what is on disk
    const overrides: Record<string, string> = {};
    for (const d of state.docs.values()) {
      if (!d.dirty || !d.path.startsWith(state.root + "/")) continue;
      overrides[d.path.slice(state.root.length + 1)] = (ed.stateOf(d.path) ?? d.state).doc.toString();
    }
    const r = await invoke<Result>("search", { query: { ...query, overrides } });
    if (my !== seq) return;
    last = r;
    lastQuery = query;
    render();
  } catch (e) {
    if (my !== seq) return;
    last = null;
    el.querySelector(".sr__res")!.innerHTML = "";
    sum.innerHTML = `<span class="sr__err">${esc(String(e).split("\n").pop() ?? String(e))}</span>`;
  }
}

function render() {
  const sum = el.querySelector<HTMLElement>(".sr__sum")!;
  const res = el.querySelector<HTMLElement>(".sr__res")!;
  if (!last) return;
  const { hits, files, truncated } = last;
  // with something in the replace box, hits preview the change (regex groups show unexpanded)
  const repVal = el.querySelector<HTMLInputElement>('[data-f="replace"]')!.value;
  const rep = repVal || el.querySelector<HTMLInputElement>('[data-f="replace"]') === document.activeElement ? repVal : null;
  el.querySelector<HTMLButtonElement>(".sr__all")!.disabled = !hits.length;
  sum.textContent = hits.length ? `${hits.length}${truncated ? "+" : ""} results in ${files} file${files === 1 ? "" : "s"}` : "no results";
  const byFile = new Map<string, number[]>();
  hits.forEach((h, i) => { const a = byFile.get(h.path); a ? a.push(i) : byFile.set(h.path, [i]); });
  let html = "";
  for (const [p, idx] of byFile) {
    const name = p.split("/").pop()!, dir = p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "";
    const shut = collapsed.has(p);
    html += `<div class="sr__file${shut ? " sr__file--shut" : ""}" data-path="${esc(p)}" title="${esc(p)}"><span class="sr__tw">${shut ? "▸" : "▾"}</span><span class="git__ic">${iconFor(name, false)}</span><span class="sr__fn">${esc(name)}</span><span class="mo-d sr__dir">${esc(dir)}</span><span class="sr__n">${idx.length}</span>${rep !== null ? `<button class="sr__fr" data-rf="${esc(p)}" title="replace in this file">⇄</button>` : ""}</div>`;
    if (shut) continue;
    for (const i of idx) {
      const h = hits[i];
      // offsets are utf-16, same as js string indices
      // keep the match in view in a narrow sidebar: at most ~16 chars of lead
      const cut = h.from > 20 ? h.from - 16 : 0;
      html += `<div class="sr__hit" data-i="${i}"><span class="sr__ln">${h.line}</span><span class="sr__tx">${cut ? "…" : ""}${esc(h.text.slice(cut, h.from))}${rep !== null ? `<del>${esc(h.text.slice(h.from, h.to))}</del><ins>${esc(rep)}</ins>` : `<mark>${esc(h.text.slice(h.from, h.to))}</mark>`}${esc(h.text.slice(h.to))}</span></div>`;
    }
  }
  res.innerHTML = html;
}

// ---------- replace ----------
async function replaceAll() {
  if (!last?.hits.length || !lastQuery) return;
  const paths = [...new Set(last.hits.map(h => h.path))];
  const rep = el.querySelector<HTMLInputElement>('[data-f="replace"]')!.value;
  const closed = paths.filter(p => !state.docs.has(state.root + "/" + p)).length;
  const note = closed ? ` ${closed} file${closed === 1 ? " is" : "s are"} not open and will be written to disk right away.` : "";
  const ok = await ask(`replace ${last.hits.length}${last.truncated ? "+" : ""} matches in ${paths.length} file${paths.length === 1 ? "" : "s"} with "${rep}"?${note}`, ["replace", "cancel"]);
  if (ok === 0) await replaceIn(paths);
}

async function replaceIn(paths: string[]) {
  const q = lastQuery;
  if (!q) return;
  const rep = el.querySelector<HTMLInputElement>('[data-f="replace"]')!.value;
  let count = 0, files = 0;
  const onDisk: string[] = [];
  try {
    for (const p of paths) {
      const abs = state.root + "/" + p;
      const d = state.docs.get(abs);
      if (!d) { onDisk.push(p); continue; }
      // open files change in the editor (undoable, left unsaved), with their current text
      const text = (ed.stateOf(abs) ?? d.state).doc.toString();
      const edits = await invoke<Edit[]>("replace_edits", { query: q, replacement: rep, text });
      if (!edits.length) continue;
      await ed.applyEdits(abs, edits.map(e => ({ range: { start: { line: e.line, character: e.from }, end: { line: e.line, character: e.to } }, text: e.text })));
      count += edits.length; files++;
    }
    if (onDisk.length) {
      const r = await invoke<{ files: number; count: number; failed: string[] }>("replace_in_files", { query: q, replacement: rep, paths: onDisk });
      count += r.count; files += r.files;
      if (r.failed.length) toast(`could not write ${r.failed.join(", ")}`, "err", 6000);
    }
  } catch (e) { toast(`replace failed: ${e}`, "err", 6000); }
  toast(`replaced ${count} match${count === 1 ? "" : "es"} in ${files} file${files === 1 ? "" : "s"}`, "ok");
  bus.emit("git:refresh");
  void runSearch();
}

// a fresh folder means old results point nowhere
bus.on("root", () => { last = null; if (el) { el.querySelector(".sr__res")!.innerHTML = ""; el.querySelector(".sr__sum")!.textContent = ""; } });
