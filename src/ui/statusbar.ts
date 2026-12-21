// bottom status bar: mode block, file, cursor, language, lsp, extension items
import { bus, esc, rel, run, settings, state } from "../core";
import { openMenu, type MenuItem } from "./overlays";
import { cursorInfo } from "../editor";
import { languageName } from "../contrib";
import { servers } from "../lsp";
import { hostState, runExtCommand, statusItems } from "../exthost";
import { diagnostics } from "../lsp";
import { inTauri } from "../ipc";
import { autoSaveMode } from "../autosave";

let el: HTMLElement;
let raf = 0;

export function mountStatusbar(host: HTMLElement) {
  el = host;
  for (const ev of ["active", "cursor", "dirty", "lsp", "exthost", "statusbar", "diagnostics", "docs", "autosave", "settings"]) bus.on(ev, schedule);
  el.addEventListener("contextmenu", e => { e.preventDefault(); e.stopPropagation(); openMenu(e.clientX, e.clientY, menu()); });
  applyVisible();
  bus.on("settings", applyVisible);
  el.addEventListener("click", e => {
    const b = (e.target as HTMLElement).closest<HTMLElement>("button[data-cmd]");
    if (!b) return;
    const args = b.dataset.args ? JSON.parse(b.dataset.args) : [];
    const cmd = b.dataset.cmd!;
    if (cmd.startsWith("ui:")) void run(cmd.slice(3), ...args);
    else void runExtCommand(cmd, args);
  });
  render();
}

function schedule() { cancelAnimationFrame(raf); raf = requestAnimationFrame(render); }

function counts() {
  let err = 0, warn = 0;
  for (const owners of diagnostics.values()) for (const list of owners.values()) for (const d of list) { if ((d.severity ?? 1) === 1) err++; else if (d.severity === 2) warn++; }
  return { err, warn };
}

function extItem(p: any) {
  const text = esc(p.text).replace(/\$\(([\w-]+)(~spin)?\)/g, (_m, name, spin) => (spin ? "⠋" : name === "check" ? "✓" : name === "error" ? "✗" : name === "warning" ? "!" : "·"));
  const tag = p.command ? "button" : "span";
  return `<${tag} class="sb__it sb__it--ext" ${p.command ? `data-cmd="${esc(p.command)}" data-args='${esc(JSON.stringify(p.args ?? []))}'` : ""} title="${esc(p.tooltip ?? p.name ?? "")}">${text}</${tag}>`;
}

const HIDDEN = "workbench.statusBar.hidden";
const hidden = () => new Set(settings.get<string[]>(HIDDEN, []));
const extKey = (i: any) => "ext:" + i.id;

// the built-in items, in order. each one can be hidden from the status bar's right-click menu
type Item = { id: string; label: string; side: "l" | "r"; html: () => string };
function builtins(): Item[] {
  const d = state.docs.get(state.active);
  const c = cursorInfo();
  const { err, warn } = counts();
  const lsp = d ? servers.get(d.language) : undefined;
  const host = !inTauri ? "preview" : hostState === "running" ? "ext ●" : hostState === "starting" ? "ext ⠋" : hostState === "failed" ? "ext ✗" : "ext ○";
  return [
    { id: "mode", label: "mode (edit / mod / idle)", side: "l", html: () => `<span class="sb__mode">${d ? (d.dirty ? "MOD" : "EDIT") : "IDLE"}</span>` },
    { id: "problems", label: "problems", side: "l", html: () => `<button class="sb__it" data-cmd="ui:workbench.actions.view.problems"><span class="${err ? "a" : ""}">✗ ${err}</span><span>! ${warn}</span></button>` },
    { id: "file", label: "file path", side: "l", html: () => (d ? `<span class="sb__it">${esc(rel(d.path))}${d.dirty ? ' <span class="a">●</span>' : ""}</span>` : "") },
    { id: "cursor", label: "cursor position", side: "r", html: () => (c ? `<button class="sb__it" data-cmd="ui:editor.action.gotoLine">ln ${c.line}, col ${c.col}${c.selected ? ` <span class="a">(${c.selected} sel)</span>` : ""}${c.cursors > 1 ? ` · ${c.cursors} cursors` : ""}</button>` : "") },
    { id: "language", label: "language", side: "r", html: () => (d ? `<button class="sb__it" data-cmd="ui:workbench.action.editor.changeLanguageMode">${esc(languageName(d.language))}</button>` : "") },
    { id: "lsp", label: "language server", side: "r", html: () => (d && lsp ? (lsp === "missing" || lsp === "failed" ? `<button class="sb__it" data-cmd="ui:glyph.lsp.install" title="no language server running. click to install">lsp ${lsp === "missing" ? "○" : "✗"}</button>` : `<span class="sb__it" title="language server">lsp ${lsp === "running" ? '<span class="a">●</span>' : "⠋"}</span>`) : "") },
    { id: "exthost", label: "extension host", side: "r", html: () => `<button class="sb__it" data-cmd="ui:workbench.view.extensions">${host}</button>` },
    { id: "autosave", label: "auto save", side: "r", html: () => `<button class="sb__it" data-cmd="ui:workbench.action.toggleAutoSave" title="auto save: ${autoSaveMode()} · click to toggle">${autoSaveMode() === "off" ? "auto save off" : '<span class="a">●</span> auto save'}</button>` },
    { id: "encoding", label: "encoding and line endings", side: "r", html: () => `<span class="sb__it">utf-8 · lf</span>` },
  ];
}

function render() {
  const off = hidden();
  const all = builtins().filter(i => !off.has(i.id));
  const items = [...statusItems.values()].filter(i => i.visible && !off.has(extKey(i))).sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
  const left = items.filter(i => i.alignment !== 2), right = items.filter(i => i.alignment === 2);
  const mode = all.find(i => i.id === "mode");
  const l = all.filter(i => i.side === "l" && i !== mode), r = all.filter(i => i.side === "r");
  el.innerHTML = `
    ${mode ? mode.html() : ""}
    <div class="sb__grp">
      ${l.map(i => i.html()).join("")}
      ${left.map(extItem).join("")}
    </div>
    <div class="sb__grp sb__grp--r">
      ${right.map(extItem).join("")}
      ${r.map(i => i.html()).join("")}
    </div>`;
}

async function toggleItem(id: string) {
  const off = hidden();
  off.has(id) ? off.delete(id) : off.add(id);
  await settings.set(HIDDEN, [...off]);
  schedule();
}

function menu(): MenuItem[] {
  const off = hidden();
  const ext = [...statusItems.values()].filter(i => i.visible || off.has(extKey(i)));
  return [
    { head: "status bar" },
    ...builtins().map(i => ({ label: `${off.has(i.id) ? "[ ]" : "[x]"} ${i.label}`, run: () => toggleItem(i.id) })),
    ...(ext.length ? [{ sep: true } as const, ...ext.map(i => ({ label: `${off.has(extKey(i)) ? "[ ]" : "[x]"} ${i.name ?? i.id}`, run: () => toggleItem(extKey(i)) }))] : []),
    { sep: true },
    { label: "show all", disabled: !off.size, run: async () => { await settings.set(HIDDEN, []); schedule(); } },
    { label: "hide status bar", run: () => toggleStatusbar() },
  ];
}

function applyVisible() {
  document.getElementById("app")?.classList.toggle("sb-off", settings.get<boolean>("workbench.statusBar.visible", true) === false);
}

export async function toggleStatusbar() {
  await settings.set("workbench.statusBar.visible", settings.get<boolean>("workbench.statusBar.visible", true) === false);
  applyVisible();
}
