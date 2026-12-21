// terminal panel: xterm.js on top of a pty in the rust core. several tabs, one visible.
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { invoke, listen, inTauri } from "../ipc";
import { basename, bus, esc, settings, state } from "../core";
import { terminalTheme } from "../theme";
import { openMenu, toast, type MenuItem } from "./overlays";

type Tab = { id: number; name: string; term: Terminal; fit: FitAddon; el: HTMLElement; alive: boolean; cwd?: string; shell?: string };
type Shell = { label: string; cmd: string };
const tabs: Tab[] = [];
let current: Tab | null = null;
let host: HTMLElement, tabBar: HTMLElement, view: HTMLElement;

listen<{ id: number; data: string }>("pty://data", p => tabs.find(t => t.id === p.id)?.term.write(p.data));
listen<number>("pty://exit", id => {
  const t = tabs.find(x => x.id === id);
  if (!t) return;
  t.alive = false;
  renderTabs();
  t.term.write("\r\n\x1b[90m[process exited · press any key to close]\x1b[0m");
});

const WIN = navigator.userAgent.includes("Windows");
let shellList: Promise<Shell[]> | null = null;
/** the shells this machine has, looked up once */
export function shells(): Promise<Shell[]> {
  return (shellList ??= (async () => {
    const cand: Shell[] = WIN
      ? [{ label: "pwsh", cmd: "pwsh" }, { label: "powershell", cmd: "powershell" }, { label: "cmd", cmd: "cmd" }, { label: "wsl", cmd: "wsl" }]
      : [{ label: "zsh", cmd: "zsh" }, { label: "bash", cmd: "bash" }, { label: "fish", cmd: "fish" }, { label: "sh", cmd: "sh" }];
    const [found] = await invoke<[boolean[], string]>("lsp_which", { commands: cand.map(s => s.cmd) }).catch(() => [cand.map(() => false), ""] as [boolean[], string]);
    const out = cand.filter((_, i) => found[i]);
    const gitBash = "C:/Program Files/Git/bin/bash.exe";
    if (WIN && await invoke<boolean>("path_exists", { path: gitBash }).catch(() => false)) out.splice(out.length - (out.some(s => s.cmd === "wsl") ? 1 : 0), 0, { label: "git bash", cmd: gitBash });
    return out;
  })());
}

/** the terminal view: the running terminal on the left, the list of all of them on the right */
export function mountTerminal(el: HTMLElement, bar: HTMLElement) {
  view = el;
  el.innerHTML = `<div class="term-main"></div>
    <aside class="term-list">
      <div class="term-list__hd"><span>terminals</span><span class="term-list__n"></span>
        <button class="term-list__b" data-t="new" title="new terminal (ctrl+shift+\`)">+</button><button class="term-list__b" data-t="pick" title="new terminal with…">▾</button></div>
      <div class="term-list__items"></div>
    </aside>`;
  host = el.querySelector<HTMLElement>(".term-main")!;
  tabBar = el.querySelector<HTMLElement>(".term-list__items")!;
  renderTabs();
  new ResizeObserver(() => fitCurrent()).observe(host);
  bus.on("theme", () => tabs.forEach(t => (t.term.options.theme = terminalTheme())));
  host.addEventListener("contextmenu", e => { e.preventDefault(); e.stopPropagation(); openMenu(e.clientX, e.clientY, areaMenu()); });
  const list = el.querySelector<HTMLElement>(".term-list")!;
  list.addEventListener("contextmenu", e => {
    if ((e.target as HTMLElement).closest(".term-item")) return;
    e.preventDefault(); e.stopPropagation();
    void newMenu().then(items => openMenu(e.clientX, e.clientY, items));
  });
  list.querySelector<HTMLElement>("[data-t=new]")!.onclick = () => void newTerminal();
  list.querySelector<HTMLElement>("[data-t=pick]")!.onclick = e => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    void newMenu().then(items => openMenu(r.left - 120, r.bottom + 2, items));
  };
  // the panel bar's free space offers the same, while the terminal is shown
  bar.closest(".panel__bar")?.addEventListener("contextmenu", (e: Event) => {
    if (!view.classList.contains("panel__view--on") || (e.target as HTMLElement).closest("button,select,input")) return;
    e.preventDefault(); e.stopPropagation();
    void newMenu().then(items => openMenu((e as MouseEvent).clientX, (e as MouseEvent).clientY, items));
  });
}

function fitCurrent() {
  if (!current || !host.offsetParent) return;
  try {
    current.fit.fit();
    if (current.alive) void invoke("pty_resize", { id: current.id, cols: current.term.cols, rows: current.term.rows });
  } catch {}
}

let dragging: Tab | null = null;
const shellLabel = (t: Tab) => (t.shell ? basename(t.shell).replace(/\.exe$/i, "") : "shell");
function renderTabs() {
  tabBar.innerHTML = "";
  const n = view?.querySelector(".term-list__n");
  if (n) n.textContent = tabs.length ? String(tabs.length) : "";
  if (!tabs.length) tabBar.innerHTML = `<div class="term-list__empty">no terminal running.<br>click + or right-click here.</div>`;
  tabs.forEach((t, i) => {
    const b = document.createElement("div");
    b.className = `term-item${t === current ? " term-item--on" : ""}${t.alive ? "" : " term-item--dead"}`;
    b.draggable = true;
    const where = basename(t.cwd ?? state.root ?? "") || "~";
    b.innerHTML = `<span class="term-item__k">${i + 1}</span><span class="term-item__t"><span class="term-item__n">${esc(t.name)}</span><span class="term-item__s">${esc(shellLabel(t))} · ${esc(where)}${t.alive ? "" : " · exited"}</span></span><span class="term-item__x" title="kill">×</span>`;
    b.title = `${t.shell ?? "default shell"}${t.cwd ? ` · ${t.cwd}` : ""}\nclick to switch · double click to rename · middle click to close · drag to reorder`;
    b.onclick = e => { if ((e.target as HTMLElement).closest(".term-item__x")) kill(t); else show(t); };
    b.ondblclick = () => rename(t);
    b.onauxclick = e => { if (e.button === 1) kill(t); };
    b.oncontextmenu = e => { e.preventDefault(); e.stopPropagation(); show(t); openMenu(e.clientX, e.clientY, tabMenu(t)); };
    b.ondragstart = () => { dragging = t; };
    b.ondragover = e => { if (dragging && dragging !== t) e.preventDefault(); };
    b.ondrop = e => {
      e.preventDefault();
      if (!dragging || dragging === t) return;
      tabs.splice(tabs.indexOf(dragging), 1);
      tabs.splice(tabs.indexOf(t) + (e.offsetY > b.offsetHeight / 2 ? 1 : 0), 0, dragging);
      dragging = null;
      renderTabs();
    };
    b.ondragend = () => { dragging = null; };
    tabBar.append(b);
  });
}

function rename(t: Tab) {
  const b = tabBar.children[tabs.indexOf(t)]?.querySelector<HTMLElement>(".term-item__n");
  if (!b) return;
  const input = document.createElement("input");
  input.className = "term-item__in";
  input.value = t.name;
  input.spellcheck = false;
  input.onclick = e => e.stopPropagation();
  b.replaceWith(input);
  input.focus(); input.select();
  let done = false;
  const finish = (keep: boolean) => {
    if (done) return;
    done = true;
    if (keep && input.value.trim()) t.name = input.value.trim();
    renderTabs();
    t.term.focus();
  };
  input.onkeydown = e => { e.stopPropagation(); if (e.key === "Enter") finish(true); if (e.key === "Escape") finish(false); };
  input.onblur = () => finish(true);
}

function tabMenu(t: Tab): MenuItem[] {
  const others = tabs.filter(x => x !== t);
  return [
    { head: t.name },
    { label: "rename", run: () => rename(t) },
    { label: "duplicate", run: () => newTerminal(t.cwd, undefined, t.shell) },
    { label: "clear", run: () => t.term.clear() },
    { sep: true },
    { label: "move up", disabled: tabs.indexOf(t) === 0, run: () => move(t, -1) },
    { label: "move down", disabled: tabs.indexOf(t) === tabs.length - 1, run: () => move(t, 1) },
    { sep: true },
    { label: "kill", run: () => kill(t) },
    { label: "kill others", disabled: !others.length, run: () => others.forEach(x => kill(x)) },
    { label: "kill all", run: () => [...tabs].forEach(x => kill(x)) },
  ];
}

function move(t: Tab, by: number) {
  const i = tabs.indexOf(t);
  tabs.splice(i, 1);
  tabs.splice(i + by, 0, t);
  renderTabs();
}

const activeDir = () => {
  const p = state.active;
  return p && !p.startsWith("glyph:") ? p.slice(0, p.lastIndexOf("/")) : undefined;
};

/** "new terminal" entries: default shell, in the open file's folder, and one per installed shell */
async function newMenu(): Promise<MenuItem[]> {
  const dir = activeDir();
  return [
    { head: "new terminal" },
    { label: "new terminal", hint: "ctrl+shift+`", run: () => newTerminal() },
    { label: "in the open file's folder", disabled: !dir, run: () => newTerminal(dir) },
    { sep: true },
    ...(await shells()).map(s => ({ label: s.label, run: () => newTerminal(undefined, undefined, s.cmd) })),
  ];
}

function areaMenu(): MenuItem[] {
  const t = current;
  const sel = t?.term.getSelection() ?? "";
  return [
    { label: "copy", hint: "ctrl+shift+c", disabled: !sel, run: () => navigator.clipboard.writeText(sel) },
    { label: "paste", hint: "ctrl+shift+v", disabled: !t?.alive, run: async () => { const s = await navigator.clipboard.readText(); if (t?.alive) void invoke("pty_write", { id: t.id, data: s }); } },
    { label: "select all", disabled: !t, run: () => t?.term.selectAll() },
    { label: "clear", disabled: !t, run: () => t?.term.clear() },
    { sep: true },
    { label: "new terminal", run: () => newTerminal() },
    { label: "new terminal with…", run: () => { const r = tabBar.getBoundingClientRect(); void newMenu().then(i => openMenu(r.left - 140, r.top, i)); } },
    ...(t ? [{ sep: true } as const, { label: "rename", run: () => rename(t) }, { label: "kill", run: () => kill(t) }] : []),
  ];
}

function show(t: Tab) {
  current = t;
  tabs.forEach(x => (x.el.style.display = x === t ? "" : "none"));
  renderTabs();
  requestAnimationFrame(() => { fitCurrent(); t.term.focus(); });
}

export async function newTerminal(cwd?: string, name?: string, shell?: string): Promise<Tab | null> {
  if (!inTauri) { toast("the terminal needs the desktop app", "err"); return null; }
  const el = document.createElement("div");
  el.className = "term-host";
  host.append(el);
  const term = new Terminal({
    fontFamily: "'JetBrains Mono', Consolas, monospace", fontSize: 12.5, lineHeight: 1.25, cursorBlink: true, cursorStyle: "block",
    allowTransparency: true, theme: terminalTheme(), scrollback: 5000,
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.open(el);
  try { fit.fit(); } catch {}
  const sh = shell || settings.get("terminal.integrated.shell", "") || null;
  let id: number;
  try {
    id = await invoke<number>("pty_spawn", { cwd: cwd ?? (state.root || null), shell: sh, cols: term.cols || 80, rows: term.rows || 24 });
  } catch (e) {
    el.remove(); term.dispose();
    toast(`terminal: ${e}`, "err");
    return null;
  }
  const shellName = shell ? basename(shell).replace(/\.exe$/i, "") : "";
  const t: Tab = { id, name: name ?? (shellName || basename(cwd ?? state.root ?? "") || "sh"), term, fit, el, alive: true, cwd, shell: sh ?? undefined };
  term.onData(data => {
    if (!t.alive) { kill(t); return; }
    void invoke("pty_write", { id, data });
  });
  // ctrl+shift+c / v copy and paste, plain ctrl+c stays the interrupt
  term.attachCustomKeyEventHandler(e => {
    if (e.type !== "keydown" || !e.ctrlKey || !e.shiftKey) return true;
    if (e.code === "KeyC") { const s = term.getSelection(); if (s) void navigator.clipboard.writeText(s); return false; }
    if (e.code === "KeyV") { void navigator.clipboard.readText().then(s => t.alive && invoke("pty_write", { id, data: s })); return false; }
    return true;
  });
  tabs.push(t);
  show(t);
  return t;
}

export function kill(t = current) {
  if (!t) return;
  void invoke("pty_kill", { id: t.id }).catch(() => {});
  t.term.dispose(); t.el.remove();
  tabs.splice(tabs.indexOf(t), 1);
  if (current === t) current = null;
  if (!current && tabs.length) show(tabs[tabs.length - 1]); else renderTabs();
}

/** opens the panel's terminal view, creating a terminal if there is none */
let creating: Promise<Tab | null> | null = null;
export async function focusTerminal() {
  if (creating) await creating;
  else if (!tabs.length) { creating = newTerminal(); await creating; creating = null; }
  else if (current) show(current);
}

export function sendTo(name: string, text: string) {
  const t = tabs.find(x => x.name === name) ?? current;
  if (t?.alive) void invoke("pty_write", { id: t.id, data: text });
}

export const terminalCount = () => tabs.length;
