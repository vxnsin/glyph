// editor-tab pages that only need git: a commit, the history of one file and the commit graph.
// openPage is shared with the github pages (pull requests, issues, workflow runs).
import { basename, bus, esc, rel, run, state } from "../core";
import { iconFor } from "../icons";
import { toast } from "../ui/overlays";
import { ago, currentRepo, git, linkRefs } from "./api";
import { parsePatch, renderDiff, splitGitDiff, statusMark, type DFile } from "./diff";

export type Page = { key: string; name: string; render: (el: HTMLElement) => unknown; fresh?: boolean };
const wired = new WeakSet<HTMLElement>();

/** opens (or shows again) an editor tab; `fresh` renders it again when it was open already */
export function openPage(p: Page) {
  bus.emit("page:open", { ...p, render: (el: HTMLElement) => { if (!wired.has(el)) { wired.add(el); wire(el); } return p.render(el); } });
}

// web links open in the browser, #123 opens the issue or pull request, hashes the commit, paths the file
function wire(el: HTMLElement) {
  el.addEventListener("click", e => {
    const a = (e.target as HTMLElement).closest<HTMLElement>("[data-url],[data-issue],[data-commit],[data-open]");
    if (!a) return;
    e.preventDefault();
    if (a.dataset.url) void run("glyph.openExternal", a.dataset.url);
    else if (a.dataset.issue) void run("glyph.github.openIssue", Number(a.dataset.issue));
    else if (a.dataset.commit) void run("glyph.git.showCommit", a.dataset.commit);
    else if (a.dataset.open) void run("glyph.openFile", state.root + "/" + a.dataset.open);
  });
}

export const loading = (el: HTMLElement, what = "loading") => { el.innerHTML = `<div class="ghp"><div class="mo-d">${esc(what)}…</div></div>`; };
export const failed = (el: HTMLElement, err: unknown) => { el.innerHTML = `<div class="ghp"><div class="ghp__err">${esc(String(err))}</div></div>`; };

export function fileBlock(f: DFile, open: boolean, body = renderDiff(parsePatch(f.patch))) {
  const name = f.path.split("/").pop()!;
  return `<details class="dvf" ${open ? "open" : ""} data-path="${esc(f.path)}"><summary><span class="git__s git__s--${statusMark(f.status)}">${statusMark(f.status)}</span><span class="git__ic">${iconFor(name, false)}</span><span class="dvf__p">${esc(f.from ? `${f.from} → ${f.path}` : f.path)}</span><span class="dvf__n"><span class="dv-add">+${f.add}</span> <span class="dv-del">−${f.del}</span></span>${f.status === "removed" ? "" : `<button class="mo-btn mo-btn--sm mo-btn--ghost" data-open="${esc(f.path)}" title="open the file">open</button>`}</summary>${body}</details>`;
}

// ---------- one commit ----------
export function showCommit(hash: string) {
  openPage({
    key: "commit:" + hash, name: hash.slice(0, 7), render: async el => {
      loading(el);
      try {
        const [out, repo] = await Promise.all([git(["show", "--find-renames", "--diff-merges=first-parent", "--format=%H%x1f%an%x1f%ae%x1f%at%x1f%P%x1f%D%x1f%B%x1e", "--patch", hash]), currentRepo()]);
        const cut = out.indexOf("\x1e");
        const [full, an, ae, at, parents, refs, body] = out.slice(0, cut).split("\x1f");
        const files = splitGitDiff(out.slice(cut + 1));
        const [subject, ...rest] = body.trim().split("\n");
        el.innerHTML = `<div class="ghp">
          <div class="ghp__hd"><div class="ghp__title">${linkRefs(subject)}</div>
            <div class="ghp__meta"><b>${esc(an)}</b> <span class="mo-d">${esc(ae)}</span> · ${new Date(+at * 1000).toLocaleString()} (${ago(+at * 1000)})</div>
            <div class="ghp__meta"><span class="mo-a">${esc(full)}</span>${parents.trim() ? ` · parents ${parents.trim().split(" ").map(p => `<a href="#" data-commit="${esc(p)}">${esc(p.slice(0, 7))}</a>`).join(" ")}` : ""}${refs.trim() ? ` · ${refs.split(", ").map(r => `<span class="mo-chip mo-chip--accent">${esc(r)}</span>`).join(" ")}` : ""}</div>
            ${repo ? `<div class="ghp__acts"><button class="mo-btn mo-btn--sm" data-url="${esc(`${repo.web}/commit/${full}`)}">open on github ↗</button></div>` : ""}</div>
          ${rest.join("\n").trim() ? `<pre class="ghp__msg">${linkRefs(rest.join("\n").trim())}</pre>` : ""}
          <div class="exts__hd">${files.length} file${files.length === 1 ? "" : "s"} · <span class="dv-add">+${files.reduce((s, f) => s + f.add, 0)}</span> <span class="dv-del">−${files.reduce((s, f) => s + f.del, 0)}</span></div>
          ${files.map((f, i) => (i < 12 ? fileBlock(f, true) : fileBlock(f, false, "").replace("<details ", `<details data-lazy="${i}" `))).join("")}
        </div>`;
        // big commits: closed files get their diff when they are opened
        el.addEventListener("toggle", e => {
          const d = e.target as HTMLDetailsElement;
          if (!d.open || !d.dataset.lazy) return;
          d.insertAdjacentHTML("beforeend", renderDiff(parsePatch(files[Number(d.dataset.lazy)].patch)));
          delete d.dataset.lazy;
        }, true);
      } catch (e) { failed(el, e); }
    },
  });
}

// ---------- history of one file ----------
export function fileHistory(path = state.active) {
  if (!path || !state.root || !path.startsWith(state.root + "/")) return toast("open a file of the folder first", "warn");
  const relPath = rel(path);
  openPage({
    key: "history:" + path, name: "history · " + basename(path), fresh: true, render: async el => {
      loading(el);
      try {
        const out = await git(["log", "--follow", "-n", "300", "--format=%x1e%H%x1f%an%x1f%at%x1f%s", "--name-only", "--", relPath]);
        const commits = out.split("\x1e").slice(1).map(rec => {
          const [meta, ...names] = rec.split("\n");
          const [hash, author, at, subject] = meta.split("\x1f");
          return { hash, author, at: +at * 1000, subject, path: names.find(n => n.trim())?.trim() ?? relPath };
        });
        el.innerHTML = `<div class="ghp">
          <div class="ghp__hd"><div class="ghp__title">${esc(relPath)}</div><div class="ghp__meta">${commits.length}${commits.length === 300 ? "+" : ""} commits · click one to see what it changed in this file</div></div>
          ${commits.map(c => `<div class="hist" data-h="${esc(c.hash)}" data-p="${esc(c.path)}"><div class="hist__row"><span class="mo-a">${esc(c.hash.slice(0, 7))}</span><span class="hist__s">${linkRefs(c.subject)}</span><span class="mo-d">${esc(c.author)} · ${ago(c.at)}</span></div><div class="hist__diff"></div></div>`).join("") || `<div class="mo-d">no commits touch this file yet.</div>`}
        </div>`;
        el.onclick = async e => {
          const t = e.target as HTMLElement;
          const row = !t.closest("a") && t.closest<HTMLElement>(".hist__row");
          if (!row) return;
          const h = row.parentElement!;
          const box = h.querySelector<HTMLElement>(".hist__diff")!;
          if (!h.classList.toggle("hist--open") || box.innerHTML) return;
          box.innerHTML = `<div class="mo-d">loading…</div>`;
          try {
            const f = splitGitDiff(await git(["show", "--format=", "--find-renames", h.dataset.h!, "--", h.dataset.p!]))[0];
            box.innerHTML = (f ? renderDiff(parsePatch(f.patch)) : `<div class="mo-d">no textual change.</div>`) + `<button class="mo-btn mo-btn--sm" data-commit="${esc(h.dataset.h!)}">whole commit</button>`;
          } catch (err) { box.innerHTML = `<div class="ghp__err">${esc(String(err))}</div>`; }
        };
      } catch (e) { failed(el, e); }
    },
  });
}

// ---------- commit graph ----------
const LANE_COLORS = ["var(--mo-accent)", "#75beff", "#73c991", "#d7ba7d", "#c586c0", "#4ec9b0", "#ce9178", "#9cdcfe"];
const ROW = 24, COL = 14;
const laneColor = (i: number) => LANE_COLORS[i % LANE_COLORS.length];

type GCommit = { hash: string; parents: string[]; author: string; at: number; refs: string; subject: string };
type GRow = GCommit & { col: number; before: (string | null)[]; after: (string | null)[] };

// each lane holds the hash it waits for; a commit takes the lane that waits for it and hands it to its first parent
function layout(commits: GCommit[]): GRow[] {
  let lanes: (string | null)[] = [];
  return commits.map(c => {
    const before = lanes.slice();
    let col = lanes.indexOf(c.hash);
    if (col < 0) { col = lanes.indexOf(null); if (col < 0) col = lanes.length; }
    const next = lanes.map(h => (h === c.hash ? null : h));
    next[col] = c.parents[0] ?? null;
    for (const p of c.parents.slice(1)) {
      if (next.includes(p)) continue;
      const free = next.indexOf(null);
      if (free >= 0) next[free] = p; else next.push(p);
    }
    while (next.length && next[next.length - 1] === null) next.pop();
    lanes = next;
    return { ...c, col, before, after: next.slice() };
  });
}

function graphSvg(rows: GRow[]) {
  const width = Math.max(1, ...rows.map(r => Math.max(r.before.length, r.after.length, r.col + 1))) * COL + 6;
  const x = (i: number) => i * COL + COL / 2 + 2;
  const paths: string[] = [], dots: string[] = [];
  const line = (x1: number, y1: number, x2: number, y2: number, lane: number) => {
    const d = x1 === x2 ? `M${x1} ${y1}V${y2}` : `M${x1} ${y1}C${x1} ${(y1 + y2) / 2} ${x2} ${(y1 + y2) / 2} ${x2} ${y2}`;
    paths.push(`<path d="${d}" stroke="${laneColor(lane)}"/>`);
  };
  rows.forEach((r, i) => {
    const top = i * ROW, mid = top + ROW / 2, bot = top + ROW;
    r.before.forEach((h, j) => {
      if (h === null) return;
      if (h === r.hash) line(x(j), top, x(r.col), mid, j);
      else line(x(j), top, x(j), bot, j);
    });
    r.parents.forEach((p, k) => {
      const j = r.after.indexOf(p);
      if (j >= 0) line(x(r.col), mid, x(j), bot, k === 0 ? r.col : j);
    });
    const merge = r.parents.length > 1;
    dots.push(`<circle cx="${x(r.col)}" cy="${mid}" r="${merge ? 3 : 4}" fill="${merge ? "var(--mo-bg)" : laneColor(r.col)}" stroke="${laneColor(r.col)}" stroke-width="1.6"/>`);
  });
  return { width, svg: `<svg class="graph__svg" width="${width}" height="${rows.length * ROW}" fill="none" stroke-width="1.6">${paths.join("")}${dots.join("")}</svg>` };
}

const refChip = (x: string) => `<span class="mo-chip ${x.startsWith("HEAD") ? "mo-chip--solid" : x.startsWith("tag:") ? "mo-chip--warn" : "mo-chip--accent"}">${esc(x.replace("HEAD -> ", "⌂ "))}</span>`;

export function commitGraph() {
  if (!state.root) return toast("open a folder first", "warn");
  openPage({
    key: "graph:" + state.root, name: "commit graph", fresh: true, render: async el => {
      loading(el);
      try {
        const [out, head] = await Promise.all([
          git(["log", "--all", "--topo-order", "-n", "500", "--format=%H%x1f%P%x1f%an%x1f%at%x1f%D%x1f%s"]),
          git(["rev-parse", "HEAD"]).catch(() => ""),
        ]);
        const rows = layout(out.split("\n").filter(Boolean).map(l => {
          const [hash, parents, author, at, refs, subject] = l.split("\x1f");
          return { hash, parents: parents.split(" ").filter(Boolean), author, at: +at * 1000, refs, subject };
        }));
        const { width, svg } = graphSvg(rows);
        el.innerHTML = `<div class="ghp ghp--wide">
          <div class="ghp__hd"><div class="ghp__title">commit graph · ${esc(basename(state.root))}</div><div class="ghp__meta">the ${rows.length} most recent commits on all branches</div></div>
          <div class="graph" style="--gw:${width}px">${svg}${rows.map(r => `<div class="graph__row${r.hash === head.trim() ? " graph__row--head" : ""}" data-commit="${esc(r.hash)}"><span class="graph__s">${r.refs ? r.refs.split(", ").map(refChip).join("") : ""}${esc(r.subject)}</span><span class="mo-d graph__a">${esc(r.author)}</span><span class="mo-d graph__t">${ago(r.at)}</span><span class="mo-a graph__h">${esc(r.hash.slice(0, 7))}</span></div>`).join("")}</div>
        </div>`;
      } catch (e) { failed(el, e); }
    },
  });
}
