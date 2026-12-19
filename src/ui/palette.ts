// the command palette, styled after rofi: a prompt, a filtered list, mode tabs at the bottom.
// prefixes switch mode like in vscode: ">" commands, ":" go to line, nothing = files.
import { commands, esc, prettyKey, state, when, invokeFiles } from "./palette-deps";

export type PalItem = { label: string; description?: string; key?: string; sep?: boolean };

/** subsequence match; returns score and matched indices, or null */
export function fuzzy(q: string, s: string): { score: number; hits: number[] } | null {
  if (!q) return { score: 0, hits: [] };
  const ql = q.toLowerCase(), sl = s.toLowerCase();
  const hits: number[] = [];
  let score = 0, j = 0, prev = -2;
  for (let i = 0; i < sl.length && j < ql.length; i++) {
    if (sl[i] === ql[j]) {
      hits.push(i);
      score += i === prev + 1 ? 6 : 1;
      if (i === 0 || "/._- :".includes(s[i - 1])) score += 4;
      prev = i; j++;
    }
  }
  if (j < ql.length) return null;
  // shorter strings and matches near the end (file names) rank higher
  return { score: score - s.length * 0.02 + (hits[0] > s.lastIndexOf("/") ? 3 : 0), hits };
}

function mark(s: string, hits: number[]) {
  if (!hits.length) return esc(s);
  let out = "", set = new Set(hits);
  for (let i = 0; i < s.length; i++) out += set.has(i) ? `<em>${esc(s[i])}</em>` : esc(s[i]);
  return out;
}

type Mode = "files" | "commands" | "line" | "pick";
type Open = { mode?: Mode; items?: PalItem[]; placeholder?: string; title?: string; value?: string };

let current: { close: (v: number | null) => void } | null = null;

export function palette(o: Open = {}): Promise<number | null> {
  current?.close(null);
  return new Promise(resolve => {
    const back = document.createElement("div");
    back.className = "pal-back";
    back.innerHTML = `
      <div class="pal" role="dialog" aria-label="command palette">
        <div class="pal__in"><span class="pal__mode"></span><input spellcheck="false" autocomplete="off"><span class="pal__count"></span></div>
        <div class="pal__list" role="listbox"></div>
        <div class="pal__modes"><span data-m="files">files</span><span data-m="commands">&gt; commands</span><span data-m="line">: line</span><span class="hint">↑↓ move · ↵ run · esc close</span></div>
      </div>`;
    const input = back.querySelector("input")!;
    const list = back.querySelector(".pal__list") as HTMLElement;
    const modeEl = back.querySelector(".pal__mode") as HTMLElement;
    const count = back.querySelector(".pal__count") as HTMLElement;
    const fixed = o.mode === "pick";
    if (fixed) (back.querySelector(".pal__modes") as HTMLElement).innerHTML = `<span class="on">${esc(o.title ?? "pick")}</span><span class="hint">↑↓ move · ↵ pick · esc close</span>`;
    input.placeholder = o.placeholder ?? "";
    input.value = o.value ?? (o.mode === "commands" ? ">" : o.mode === "line" ? ":" : "");

    let files: string[] | null = null;
    let rows: { label: string; description?: string; key?: string; run: () => number | null | void; hits: number[]; sep?: boolean }[] = [];
    let sel = 0;

    const close = (v: number | null) => {
      back.remove();
      current = null;
      document.removeEventListener("keydown", onKey, true);
      resolve(v);
    };
    current = { close };

    const modeOf = (): Mode => (fixed ? "pick" : input.value.startsWith(">") ? "commands" : input.value.startsWith(":") ? "line" : "files");

    const render = () => {
      const m = modeOf();
      modeEl.textContent = m === "pick" ? (o.title ?? "pick") : m;
      back.querySelectorAll(".pal__modes span[data-m]").forEach(s => s.classList.toggle("on", (s as HTMLElement).dataset.m === m));
      const q = m === "files" || m === "pick" ? input.value.trim() : input.value.slice(1).trim();
      rows = [];
      if (m === "pick") {
        (o.items ?? []).forEach((it, i) => {
          if (it.sep) { if (!q) rows.push({ label: it.label, sep: true, hits: [], run: () => {} }); return; }
          const f = fuzzy(q, it.label + (it.description ? " " + it.description : ""));
          if (f) rows.push({ label: it.label, description: it.description, key: it.key, hits: f.hits.filter(h => h < it.label.length), run: () => i, ...{ score: f.score } } as any);
        });
        if (q) rows.sort((a: any, b: any) => b.score - a.score);
      } else if (m === "commands") {
        const all = [...commands.values()].filter(c => !c.hidden && when(c.when));
        const scored = all.map(c => {
          const label = c.category ? `${c.category}: ${c.title}` : c.title;
          return { c, label, f: fuzzy(q, label) };
        }).filter(x => x.f);
        scored.sort((a, b) => (q ? b.f!.score - a.f!.score : a.label.localeCompare(b.label)));
        rows = scored.slice(0, 300).map(x => ({ label: x.label, description: x.c.source !== "glyph" ? x.c.source : undefined, key: prettyKey(x.c.key), hits: x.f!.hits, run: () => { setTimeout(() => x.c.run()); } }));
      } else if (m === "line") {
        const n = parseInt(q, 10);
        rows = [{ label: Number.isFinite(n) ? `go to line ${n}` : "type a line number", hits: [], run: () => { if (Number.isFinite(n)) setTimeout(() => commands.get("editor.gotoLine")?.run(n)); } }];
      } else {
        if (!state.root) rows = [{ label: "open a folder first", description: "ctrl+o", hits: [], run: () => { setTimeout(() => commands.get("workbench.action.files.openFolder")?.run()); } }];
        else if (!files) { rows = [{ label: "indexing…", hits: [], run: () => null }]; }
        else {
          const scored: { p: string; f: { score: number; hits: number[] } }[] = [];
          for (const p of files) { const f = fuzzy(q, p); if (f) scored.push({ p, f }); }
          if (q) scored.sort((a, b) => b.f.score - a.f.score);
          // recently opened files first when the query is empty
          else scored.sort((a, b) => Number(state.docs.has(state.root + "/" + b.p)) - Number(state.docs.has(state.root + "/" + a.p)));
          rows = scored.slice(0, 200).map(({ p, f }) => {
            const slash = p.lastIndexOf("/");
            const name = p.slice(slash + 1), dir = slash >= 0 ? p.slice(0, slash) : "";
            return { label: name, description: dir, hits: f.hits.filter(h => h > slash).map(h => h - slash - 1), run: () => { setTimeout(() => commands.get("glyph.openFile")?.run(state.root + "/" + p)); } };
          });
        }
      }
      sel = Math.min(sel, Math.max(0, rows.length - 1));
      while (rows[sel]?.sep) sel++;
      count.textContent = m === "files" && files ? `${rows.length}/${files.length}` : `${rows.filter(r => !r.sep).length}`;
      list.innerHTML = rows.length ? rows.map((r, i) => r.sep
        ? `<div class="pal__row pal__row--sep">${esc(r.label)}</div>`
        : `<div class="pal__row${i === sel ? " pal__row--on" : ""}" data-i="${i}" role="option"><span class="ar">›</span><span class="lb">${mark(r.label, r.hits)}</span>${r.description ? `<span class="ds">${esc(r.description)}</span>` : ""}${r.key ? `<span class="k">${esc(r.key)}</span>` : ""}</div>`).join("")
        : `<div class="pal__empty">nothing matches</div>`;
      list.querySelector(".pal__row--on")?.scrollIntoView({ block: "nearest" });
    };

    const pick = (i: number) => {
      const r = rows[i];
      if (!r || r.sep) return;
      const v = r.run();
      close(typeof v === "number" ? v : null);
    };
    const move = (d: number) => {
      if (!rows.length) return;
      let n = sel;
      do { n = (n + d + rows.length) % rows.length; } while (rows[n]?.sep && n !== sel);
      sel = n;
      list.querySelectorAll(".pal__row").forEach(el => el.classList.toggle("pal__row--on", Number((el as HTMLElement).dataset.i) === sel));
      list.querySelector(".pal__row--on")?.scrollIntoView({ block: "nearest" });
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(null); }
      else if (e.key === "ArrowDown" || (e.key === "Tab" && !e.shiftKey)) { e.preventDefault(); move(1); }
      else if (e.key === "ArrowUp" || (e.key === "Tab" && e.shiftKey)) { e.preventDefault(); move(-1); }
      else if (e.key === "PageDown") { e.preventDefault(); move(10); }
      else if (e.key === "PageUp") { e.preventDefault(); move(-10); }
      else if (e.key === "Enter") { e.preventDefault(); pick(sel); }
    };
    document.addEventListener("keydown", onKey, true);
    input.oninput = () => { sel = 0; render(); };
    list.onmousedown = e => { const r = (e.target as HTMLElement).closest(".pal__row") as HTMLElement | null; if (r?.dataset.i) { e.preventDefault(); pick(Number(r.dataset.i)); } };
    list.onmousemove = e => { const r = (e.target as HTMLElement).closest(".pal__row") as HTMLElement | null; if (r?.dataset.i && Number(r.dataset.i) !== sel) { sel = Number(r.dataset.i); list.querySelectorAll(".pal__row").forEach(el => el.classList.toggle("pal__row--on", el === r)); } };
    back.onmousedown = e => { if (e.target === back) close(null); };
    back.querySelectorAll(".pal__modes span[data-m]").forEach(s => (s as HTMLElement).onmousedown = e => {
      e.preventDefault();
      const m = (s as HTMLElement).dataset.m;
      const q = input.value.replace(/^[>:]/, "");
      input.value = (m === "commands" ? ">" : m === "line" ? ":" : "") + q;
      input.focus(); render();
    });

    document.body.append(back);
    input.focus();
    render();
    if (!fixed && state.root) invokeFiles(state.root).then(f => { files = f; if (back.isConnected) render(); });
  });
}
