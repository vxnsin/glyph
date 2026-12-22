// file tree in the sidebar. folders load lazily; expanded folders are remembered per root.
import { invoke } from "../ipc";
import { basename, bus, dirname, esc, run, state } from "../core";
import { openMenu, prompt, ask, toast, type MenuItem } from "./overlays";
import { dropFileCache } from "./palette-deps";
import { iconFor } from "../icons";
import { dragOut, externalItems } from "./external";
import { searchIn } from "./search";
import { canPreview } from "./preview";

type Entry = { name: string; path: string; dir: boolean };
const children = new Map<string, Entry[]>();
const expanded = new Set<string>();
let host: HTMLElement;
let renaming: string | null = null;

const icon = (e: Entry) => iconFor(e.name, e.dir, expanded.has(e.path));

async function load(path: string) {
  try { children.set(path, await invoke<Entry[]>("list_dir", { path })); }
  catch (e) { children.set(path, []); toast(String(e), "err"); }
}

export async function mountTree(el: HTMLElement) {
  host = el;
  host.addEventListener("click", onClick);
  host.addEventListener("contextmenu", onContext);
  host.addEventListener("keydown", onKey);
  dragOut(host, ".tree__row[data-path]", el => el.dataset.path);
  host.tabIndex = 0;
  bus.on("active", render);
  bus.on("dirty", render);
  bus.on("docs", render);
  bus.on("icons", render);
  await refresh();
}

export async function refresh() {
  if (!state.root) return render();
  const saved = JSON.parse(localStorage.getItem("glyph.expanded:" + state.root) ?? "[]") as string[];
  if (!expanded.size) saved.forEach(p => expanded.add(p));
  children.clear();
  await load(state.root);
  for (const p of [...expanded]) if (p.startsWith(state.root)) await load(p);
  dropFileCache();
  render();
}

function persist() {
  localStorage.setItem("glyph.expanded:" + state.root, JSON.stringify([...expanded]));
}

function rows(path: string, depth: number, out: string[]) {
  for (const e of children.get(path) ?? []) {
    const doc = state.docs.get(e.path);
    const cls = ["tree__row", e.dir ? "tree__row--dir" : "", state.active === e.path ? "tree__row--on" : "", doc?.dirty ? "tree__row--dirty" : ""].join(" ");
    const name = renaming === e.path
      ? `<input class="tree__rename" value="${esc(e.name)}" spellcheck="false">`
      : `<span class="tree__name">${esc(e.name)}</span>`;
    out.push(`<div class="${cls}" style="--d:${depth}" data-path="${esc(e.path)}" data-dir="${e.dir ? 1 : 0}" title="${esc(e.path)}">${e.dir ? `<span class="tree__tw">${expanded.has(e.path) ? "▾" : "▸"}</span>` : `<span class="tree__tw"></span>`}<span class="tree__ic">${icon(e)}</span>${name}</div>`);
    if (e.dir && expanded.has(e.path)) rows(e.path, depth + 1, out);
  }
}

export function render() {
  if (!host) return;
  if (!state.root) {
    host.innerHTML = `<div class="tree__empty">no folder open.<br><button class="mo-btn mo-btn--primary" data-act="open">open folder <span class="mo-btn__go">→</span></button></div>`;
    return;
  }
  const out: string[] = [];
  rows(state.root, 0, out);
  host.innerHTML = `<div class="tree"><div class="tree__root" data-path="${esc(state.root)}" data-dir="1"><span class="tree__ic">${iconFor(basename(state.root), true, true, true)}</span><b>${esc(basename(state.root))}</b></div>${out.join("")}</div>`;
  const input = host.querySelector<HTMLInputElement>(".tree__rename");
  if (input) {
    input.focus();
    const dot = input.value.lastIndexOf(".");
    input.setSelectionRange(0, dot > 0 ? dot : input.value.length);
    input.onkeydown = e => {
      if (e.key === "Enter") { e.preventDefault(); void finishRename(input.value); }
      if (e.key === "Escape") { renaming = null; render(); }
      e.stopPropagation();
    };
    input.onblur = () => { if (renaming) void finishRename(input.value); };
  }
}

async function toggle(path: string) {
  if (expanded.has(path)) expanded.delete(path);
  else { expanded.add(path); if (!children.has(path)) await load(path); }
  persist();
  render();
}

async function onClick(e: MouseEvent) {
  const t = e.target as HTMLElement;
  if (t.closest("[data-act=open]")) return run("workbench.action.files.openFolder");
  const row = t.closest<HTMLElement>(".tree__row");
  if (!row || t.closest(".tree__rename")) return;
  const path = row.dataset.path!;
  if (row.dataset.dir === "1") await toggle(path);
  else await run("glyph.openFile", path);
}

async function finishRename(name: string) {
  const from = renaming!;
  renaming = null;
  name = name.trim();
  if (!name || name === basename(from)) return render();
  const to = dirname(from) + "/" + name;
  try {
    await invoke("rename_path", { from, to });
    if (state.docs.has(from)) {
      await invoke("doc_rename", { from, to });
      const d = state.docs.get(from)!;
      state.docs.delete(from);
      d.path = to; d.name = name;
      state.docs.set(to, d);
      state.order = state.order.map(p => (p === from ? to : p));
      if (state.active === from) state.active = to;
      bus.emit("docs");
    }
    await reload(dirname(from));
  } catch (err) { toast(String(err), "err"); render(); }
}

async function reload(dir: string) {
  await load(dir);
  dropFileCache();
  render();
}

async function create(dir: string, kind: "file" | "folder") {
  const name = await prompt({ prompt: `new ${kind} in ${basename(dir)}/`, placeHolder: kind === "file" ? "name.ext" : "name" });
  if (!name) return;
  const path = dir + "/" + name.replace(/\\/g, "/");
  try {
    await invoke(kind === "file" ? "create_file" : "create_dir", { path });
    expanded.add(dir); persist();
    await reload(dir);
    if (kind === "file") await run("glyph.openFile", path);
  } catch (err) { toast(String(err), "err"); }
}

async function remove(path: string) {
  const r = await ask(`delete ${basename(path)}? this can't be undone.`, ["delete", "cancel"]);
  if (r !== 0) return;
  try {
    await invoke("delete_path", { path });
    for (const p of [...state.docs.keys()]) if (p === path || p.startsWith(path + "/")) await run("glyph.closeFile", p, true);
    await reload(dirname(path));
  } catch (err) { toast(String(err), "err"); }
}

// copy / cut in the tree, pasted into the folder that's right-clicked
let clip: { path: string; cut: boolean } | null = null;

/** "name copy.ext", "name copy 2.ext" … next to the original */
async function freeName(dir: string, name: string) {
  const dot = name.lastIndexOf(".") > 0 ? name.lastIndexOf(".") : name.length;
  const stem = name.slice(0, dot), ext = name.slice(dot);
  for (let i = 1; ; i++) {
    const cand = `${dir}/${stem} copy${i > 1 ? " " + i : ""}${ext}`;
    if (!(await invoke<boolean>("path_exists", { path: cand }))) return cand;
  }
}

async function paste(dir: string) {
  if (!clip) return;
  const { path, cut } = clip;
  try {
    if (cut) {
      const to = dir + "/" + basename(path);
      if (to === path) return;
      await invoke("rename_path", { from: path, to });
      for (const p of [...state.docs.keys()]) if (p === path || p.startsWith(path + "/")) await run("glyph.closeFile", p, true);
      clip = null;
      await load(dirname(path));
    } else await invoke("copy_path", { from: path, to: dirname(path) === dir ? await freeName(dir, basename(path)) : dir + "/" + basename(path) });
    expanded.add(dir); persist();
    await reload(dir);
  } catch (err) { toast(String(err), "err"); }
}

async function duplicate(path: string) {
  try {
    const to = await freeName(dirname(path), basename(path));
    await invoke("copy_path", { from: path, to });
    await reload(dirname(path));
    renaming = to; render();
  } catch (err) { toast(String(err), "err"); }
}

function findIn(folder: string) {
  run("workbench.action.findInFiles");
  requestAnimationFrame(() => searchIn(folder === state.root ? "" : folder.slice(state.root.length + 1)));
}

function onContext(e: MouseEvent) {
  if (!state.root) return;
  const row = (e.target as HTMLElement).closest<HTMLElement>(".tree__row, .tree__root");
  e.preventDefault();
  e.stopPropagation();
  // empty space below the files: the workspace folder itself
  const path = row?.dataset.path ?? state.root, dir = row ? row.dataset.dir === "1" : true;
  const folder = dir ? path : dirname(path);
  const isRoot = path === state.root;
  const rel = isRoot ? "" : path.slice(state.root.length + 1);
  const items: MenuItem[] = [
    { head: isRoot ? basename(path) : rel },
    ...(!dir ? [
      { label: "open", run: () => run("glyph.openFile", path) },
      { label: "open to the side", run: async () => { await run("glyph.openFile", path); run("workbench.action.splitEditor"); } },
      ...(canPreview(path) ? [{ label: "open preview", run: () => run("glyph.svg.preview", path) }] : []),
    ] : []),
    { label: "new file", run: () => create(folder, "file") },
    { label: "new folder", run: () => create(folder, "folder") },
    { sep: true },
    ...(isRoot ? [] : [
      { label: "cut", hint: "ctrl+x", run: () => { clip = { path, cut: true }; } },
      { label: "copy", hint: "ctrl+c", run: () => { clip = { path, cut: false }; } },
    ]),
    ...(clip ? [{ label: `paste ${basename(clip.path)}`, hint: "ctrl+v", run: () => paste(folder) }] : []),
    ...(isRoot ? [] : [
      { label: "duplicate", run: () => duplicate(path) },
      { sep: true as const },
      { label: "rename", hint: "F2", run: () => { renaming = path; render(); } },
      { label: "delete", hint: "del", run: () => remove(path) },
    ]),
    { sep: true },
    { label: dir ? "find in folder" : "find in this folder", run: () => findIn(folder) },
    { label: "open in terminal", run: () => run("glyph.terminal.new", folder) },
    ...externalItems(path, dir),
    { sep: true },
    { label: "copy name", run: () => navigator.clipboard.writeText(basename(path)) },
    { label: "copy path", run: () => navigator.clipboard.writeText(path) },
    ...(isRoot ? [] : [{ label: "copy relative path", run: () => navigator.clipboard.writeText(rel) }]),
    { sep: true },
    { label: "collapse all", run: () => collapseAll() },
    { label: "refresh", run: () => refresh() },
  ];
  openMenu(e.clientX, e.clientY, items.filter((it, i) => !("sep" in it && "sep" in (items[i - 1] ?? {}))));
}

function onKey(e: KeyboardEvent) {
  const on = host.querySelector<HTMLElement>(".tree__row--on");
  if (renaming) return;
  if (e.ctrlKey && e.key === "v" && clip) { e.preventDefault(); return void paste(on ? (on.dataset.dir === "1" ? on.dataset.path! : dirname(on.dataset.path!)) : state.root); }
  if (!on) return;
  if (e.ctrlKey && (e.key === "c" || e.key === "x")) { e.preventDefault(); clip = { path: on.dataset.path!, cut: e.key === "x" }; return; }
  if (e.key === "F2") { e.preventDefault(); renaming = on.dataset.path!; render(); }
  if (e.key === "Delete") { e.preventDefault(); void remove(on.dataset.path!); }
}

export function collapseAll() { expanded.clear(); persist(); render(); }
