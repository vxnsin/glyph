// terminal panel: xterm.js on top of a pty in the rust core. several tabs, one visible.
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { invoke, listen, inTauri } from "../ipc";
import { basename, bus, settings, state } from "../core";
import { terminalTheme } from "../theme";
import { toast } from "./overlays";

type Tab = { id: number; name: string; term: Terminal; fit: FitAddon; el: HTMLElement; alive: boolean };
const tabs: Tab[] = [];
let current: Tab | null = null;
let host: HTMLElement, tabBar: HTMLElement;

listen<{ id: number; data: string }>("pty://data", p => tabs.find(t => t.id === p.id)?.term.write(p.data));
listen<number>("pty://exit", id => {
  const t = tabs.find(x => x.id === id);
  if (!t) return;
  t.alive = false;
  t.term.write("\r\n\x1b[90m[process exited · press any key to close]\x1b[0m");
});

export function mountTerminal(el: HTMLElement, bar: HTMLElement) {
  host = el; tabBar = bar;
  new ResizeObserver(() => fitCurrent()).observe(host);
  bus.on("theme", () => tabs.forEach(t => (t.term.options.theme = terminalTheme())));
}

function fitCurrent() {
  if (!current || !host.offsetParent) return;
  try {
    current.fit.fit();
    if (current.alive) void invoke("pty_resize", { id: current.id, cols: current.term.cols, rows: current.term.rows });
  } catch {}
}

function renderTabs() {
  tabBar.innerHTML = "";
  tabs.forEach((t, i) => {
    const b = document.createElement("button");
    b.className = t === current ? "on" : "";
    b.textContent = `${i + 1}:${t.name}`;
    b.title = "click to switch · middle click to close";
    b.onclick = () => show(t);
    b.onauxclick = e => { if (e.button === 1) kill(t); };
    tabBar.append(b);
  });
}

function show(t: Tab) {
  current = t;
  tabs.forEach(x => (x.el.style.display = x === t ? "" : "none"));
  renderTabs();
  requestAnimationFrame(() => { fitCurrent(); t.term.focus(); });
}

export async function newTerminal(cwd?: string, name?: string): Promise<Tab | null> {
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
  let id: number;
  try {
    id = await invoke<number>("pty_spawn", { cwd: cwd ?? (state.root || null), shell: settings.get("terminal.integrated.shell", "") || null, cols: term.cols || 80, rows: term.rows || 24 });
  } catch (e) {
    el.remove(); term.dispose();
    toast(`terminal: ${e}`, "err");
    return null;
  }
  const t: Tab = { id, name: name ?? basename(cwd ?? state.root ?? "") ?? "sh", term, fit, el, alive: true };
  if (!t.name) t.name = "sh";
  term.onData(data => {
    if (!t.alive) { kill(t); return; }
    void invoke("pty_write", { id, data });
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
  current = null;
  if (tabs.length) show(tabs[tabs.length - 1]); else renderTabs();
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
