// bottom status bar: mode block, file, cursor, language, lsp, extension items
import { bus, esc, rel, run, state } from "../core";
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

function render() {
  const d = state.docs.get(state.active);
  const c = cursorInfo();
  const { err, warn } = counts();
  const items = [...statusItems.values()].filter(i => i.visible).sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
  const left = items.filter(i => i.alignment !== 2), right = items.filter(i => i.alignment === 2);
  const lsp = d ? servers.get(d.language) : undefined;
  const host = !inTauri ? "preview" : hostState === "running" ? "ext ●" : hostState === "starting" ? "ext ⠋" : hostState === "failed" ? "ext ✗" : "ext ○";
  el.innerHTML = `
    <span class="sb__mode">${d ? (d.dirty ? "MOD" : "EDIT") : "IDLE"}</span>
    <div class="sb__grp">
      <button class="sb__it" data-cmd="ui:workbench.actions.view.problems"><span class="${err ? "a" : ""}">✗ ${err}</span><span>! ${warn}</span></button>
      ${d ? `<span class="sb__it">${esc(rel(d.path))}${d.dirty ? ' <span class="a">●</span>' : ""}</span>` : ""}
      ${left.map(extItem).join("")}
    </div>
    <div class="sb__grp sb__grp--r">
      ${right.map(extItem).join("")}
      ${c ? `<button class="sb__it" data-cmd="ui:editor.action.gotoLine">ln ${c.line}, col ${c.col}${c.selected ? ` <span class="a">(${c.selected} sel)</span>` : ""}${c.cursors > 1 ? ` · ${c.cursors} cursors` : ""}</button>` : ""}
      ${d ? `<button class="sb__it" data-cmd="ui:workbench.action.editor.changeLanguageMode">${esc(languageName(d.language))}</button>` : ""}
      ${d && lsp ? (lsp === "missing" || lsp === "failed" ? `<button class="sb__it" data-cmd="ui:glyph.lsp.install" title="no language server running. click to install">lsp ${lsp === "missing" ? "○" : "✗"}</button>` : `<span class="sb__it" title="language server">lsp ${lsp === "running" ? '<span class="a">●</span>' : "⠋"}</span>`) : ""}
      <button class="sb__it" data-cmd="ui:workbench.view.extensions">${host}</button>
      <button class="sb__it" data-cmd="ui:workbench.action.toggleAutoSave" title="auto save: ${autoSaveMode()} · click to toggle">${autoSaveMode() === "off" ? "auto save off" : '<span class="a">●</span> auto save'}</button>
      <span class="sb__it">utf-8 · lf</span>
    </div>`;
}
