// up to two codemirror views (panes, for split editing); each open file keeps its own EditorState and a pane swaps
// them in. `view` is always the focused pane. a file shown in both panes stays in sync by forwarding changes.
// every edit is forwarded to the rust core (rope, language servers, extension host).
import { EditorView, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter, drawSelection, dropCursor, rectangularSelection, crosshairCursor, highlightSpecialChars } from "@codemirror/view";
import { EditorState, EditorSelection, Transaction, Compartment, type Extension, type ChangeSpec } from "@codemirror/state";
import { history, defaultKeymap, historyKeymap, indentWithTab, toggleComment } from "@codemirror/commands";
import { searchKeymap, highlightSelectionMatches, search } from "@codemirror/search";
import { autocompletion, completionKeymap, closeBrackets, closeBracketsKeymap, snippet } from "@codemirror/autocomplete";
import { indentUnit, bracketMatching, foldGutter, foldKeymap, foldService, indentOnInput } from "@codemirror/language";
import { lintGutter, lintKeymap } from "@codemirror/lint";
import { invoke } from "./ipc";
import { basename, bus, settings, state, type Doc } from "./core";
import { languageConfig, languageFor } from "./contrib";
import { grammarFor, textmateHighlight, refreshHighlight } from "./textmate";
import { completionSource, definition, ensureServer, hover, lspToPos, posToLsp, pushDiagnostics, formatEdits } from "./lsp";
import { hostNotify } from "./exthost";
import { toTemplate } from "./snippets";
import { toast } from "./ui/overlays";
import { inlineBlame } from "./github/blame";

export let view: EditorView;

type Pane = { view: EditorView; path: string; el: HTMLElement };
export const panes: Pane[] = [];
let fi = 0;
let host: HTMLElement;
const paneOf = (v: EditorView) => panes.find(p => p.view === v);
export const isSplit = () => panes.length > 1;

/** live state of a document: the focused pane if it shows it, else any pane that does, else the stored state */
export function stateOf(path: string): EditorState | undefined {
  if (panes[fi]?.path === path) return panes[fi].view.state;
  const p = panes.find(p => p.path === path);
  return p ? p.view.state : state.docs.get(path)?.state;
}
const langComp = new Compartment();
const wrapComp = new Compartment();
const tabComp = new Compartment();

/** folds by indentation, since textmate grammars carry no syntax tree */
const indentFold = foldService.of((st, from) => {
  const line = st.doc.lineAt(from);
  const ind = (s: string) => (/\S/.test(s) ? s.search(/\S/) : -1);
  const base = ind(line.text);
  if (base < 0 || line.number >= st.doc.lines) return null;
  let next = st.doc.line(line.number + 1);
  if (ind(next.text) <= base && ind(next.text) !== -1) return null;
  let end = line.number;
  for (let n = line.number + 1; n <= st.doc.lines; n++) {
    const t = st.doc.line(n).text, i = ind(t);
    if (i === -1) continue;
    if (i <= base) break;
    end = n;
  }
  return end > line.number ? { from: line.to, to: st.doc.line(end).to } : null;
});

const docPath = (v?: EditorView) => (v && paneOf(v)?.path) || state.active;
const docLang = (v?: EditorView) => state.docs.get(docPath(v))?.language ?? "plaintext";

function baseExtensions(): Extension[] {
  return [
    lineNumbers(), highlightActiveLineGutter(), foldGutter({ markerDOM: open => { const s = document.createElement("span"); s.textContent = open ? "▾" : "▸"; s.style.color = "var(--mo-dim)"; return s; } }),
    lintGutter(), highlightSpecialChars(), history(), drawSelection(), dropCursor(), EditorState.allowMultipleSelections.of(true),
    indentOnInput(), bracketMatching(), closeBrackets(), rectangularSelection(), crosshairCursor(), highlightActiveLine(), highlightSelectionMatches(),
    search({ top: true }), indentFold,
    autocompletion({ override: [completionSource(docPath, docLang)], icons: true, activateOnTyping: true, maxRenderedOptions: 80 }),
    hover(docPath, docLang),
    inlineBlame(docPath),
    keymap.of([...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap, ...historyKeymap, ...foldKeymap, ...completionKeymap, ...lintKeymap, indentWithTab]),
    tabComp.of(tabExt()),
    wrapComp.of(settings.get<string>("editor.wordWrap", "off") === "on" ? EditorView.lineWrapping : []),
    EditorView.updateListener.of(u => {
      // only the focused pane talks to the core; the other one gets its changes forwarded below
      const pane = paneOf(u.view);
      if (!pane || pane !== panes[fi]) return;
      const d = state.docs.get(pane.path);
      if (!d || u.state !== u.view.state) return;
      d.state = u.state;
      if (u.docChanged) {
        // codemirror reports positions in the old document; the core applies changes in sequence
        const changes: { from: number; to: number; insert: string }[] = [];
        let delta = 0;
        u.changes.iterChanges((fromA, toA, _fromB, _toB, ins) => {
          const insert = ins.toString();
          changes.push({ from: fromA + delta, to: toA + delta, insert });
          delta += insert.length - (toA - fromA);
        });
        void invoke("doc_change", { path: d.path, changes }).catch(e => console.warn(e));
        for (const o of panes) if (o !== pane && o.path === d.path) o.view.dispatch({ changes: u.changes, annotations: Transaction.addToHistory.of(false) });
        const dirty = u.state.doc.length !== d.savedText.length || u.state.doc.toString() !== d.savedText;
        if (dirty !== d.dirty) { d.dirty = dirty; bus.emit("dirty", d.path); }
        if (dirty) bus.emit("edited", d.path);
      }
      if (u.selectionSet || u.docChanged) {
        bus.emit("cursor");
        hostNotify("editor/selection", { path: d.path, selections: selectionsOf(u.state) });
      }
    }),
    EditorView.domEventHandlers({
      mousedown(e, v) {
        const i = panes.findIndex(p => p.view === v);
        if (i >= 0 && i !== fi) focusPane(i);
        if (!(e.ctrlKey || e.metaKey) || e.button !== 0) return false;
        const pos = v.posAtCoords({ x: e.clientX, y: e.clientY });
        if (pos == null) return false;
        e.preventDefault();
        void goToDefinition(pos);
        return true;
      },
    }),
  ];
}

const tabExt = () => {
  const n = settings.get("editor.tabSize", 4);
  return [EditorState.tabSize.of(n), indentUnit.of(" ".repeat(n))];
};

export function selectionsOf(st: EditorState) {
  return st.selection.ranges.map(r => ({ anchor: posToLsp(st.doc, r.anchor), active: posToLsp(st.doc, r.head) }));
}

/** language-dependent parts: highlighting and comment tokens */
async function languageExtensions(language: string): Promise<Extension[]> {
  const ext: Extension[] = [];
  const grammar = await grammarFor(language);
  if (grammar) ext.push(textmateHighlight(grammar));
  const conf = await languageConfig(language);
  if (conf?.comments) {
    const c = conf.comments;
    ext.push(EditorState.languageData.of(() => [{ commentTokens: { line: c.lineComment, block: c.blockComment ? { open: c.blockComment[0], close: c.blockComment[1] } : undefined } }]));
  }
  if (conf?.autoClosingPairs) {
    const brackets = conf.autoClosingPairs.map((p: any) => (Array.isArray(p) ? p[0] : p.open)).filter((s: string) => s.length === 1);
    ext.push(EditorState.languageData.of(() => [{ closeBrackets: { brackets } }]));
  }
  return ext;
}

function makePane(): Pane {
  const el = document.createElement("div");
  el.className = "pane";
  el.innerHTML = `<div class="pane__hd"><span class="pane__name"></span><button class="pane__x" title="close this side">×</button></div>`;
  host.querySelector(".panes")!.append(el);
  const v = new EditorView({ parent: el, state: EditorState.create({ doc: "", extensions: [baseExtensions(), langComp.of([])] }) });
  v.dom.classList.add("is-hidden");
  const pane: Pane = { view: v, path: "", el };
  el.addEventListener("focusin", () => { const i = panes.indexOf(pane); if (i >= 0) focusPane(i); });
  el.querySelector(".pane__x")!.addEventListener("click", () => closePane(panes.indexOf(pane)));
  panes.push(pane);
  return pane;
}

function paneHeaders() {
  host.classList.toggle("editors--split", panes.length > 1);
  panes.forEach((p, i) => {
    p.el.classList.toggle("pane--on", i === fi);
    p.el.querySelector(".pane__name")!.textContent = p.path ? basename(p.path) + (state.docs.get(p.path)?.dirty ? " ●" : "") : "empty";
  });
}

/** moves focus (and `view`, `state.active`) to pane i */
export function focusPane(i: number, focusDom = false) {
  if (!panes[i]) return;
  if (i !== fi) {
    const cur = panes[fi], d = state.docs.get(cur.path);
    if (d) d.state = cur.view.state;
    fi = i;
    view = panes[i].view;
    const p = panes[i].path, d2 = state.docs.get(p);
    if (d2) d2.state = view.state;
    state.active = d2 ? p : "";
    if (d2) { pushDiagnostics(view, p); hostNotify("editor/active", { path: p, selections: selectionsOf(view.state) }); }
    else hostNotify("editor/active", {});
    bus.emit("active", state.active);
  }
  paneHeaders();
  if (focusDom) view.focus();
}

/** split: a second pane showing the current file (or the given one) */
export async function split(path = state.active) {
  if (panes.length > 1) {
    focusPane(fi === 0 ? 1 : 0, true);
    if (path && path !== state.active) await openDoc(path);
    return;
  }
  const pane = makePane();
  paneHeaders();
  focusPane(1);
  if (path) { pane.view.setState(stateOf(path) ?? state.docs.get(path)!.state); await openDoc(path); }
}

export function closePane(i: number) {
  if (panes.length < 2 || i < 0) return;
  const p = panes[i];
  if (i === fi) { const d = state.docs.get(p.path); if (d && !panes.some((o, j) => j !== i && o.path === p.path)) d.state = p.view.state; }
  focusPane(i === 0 ? 1 : 0);
  panes.splice(i, 1);
  fi = panes.indexOf(panes.find(x => x.view === view)!);
  p.view.destroy();
  p.el.remove();
  paneHeaders();
  view.focus();
}

export function mountEditor(parent: HTMLElement) {
  host = parent;
  const wrap = document.createElement("div");
  wrap.className = "panes";
  parent.prepend(wrap);
  view = makePane().view;
  paneHeaders();
  bus.on("dirty", () => paneHeaders());
  bus.on("settings", () => {
    for (const { view } of panes) view.dispatch({ effects: [wrapComp.reconfigure(settings.get<string>("editor.wordWrap", "off") === "on" ? EditorView.lineWrapping : []), tabComp.reconfigure(tabExt())] });
    document.documentElement.style.setProperty("--editor-fs", settings.get("editor.fontSize", 13) + "px");
  });
  document.documentElement.style.setProperty("--editor-fs", settings.get("editor.fontSize", 13) + "px");
  bus.on("diagnostics", (path: string) => { for (const p of panes) if (p.path === path) pushDiagnostics(p.view, path); });
  // colour ids change with the theme, so the visible lines need new decorations
  bus.on("theme", () => { for (const p of panes) p.view.dispatch({ effects: refreshHighlight.of(null) }); });
}

export async function openDoc(path: string, opts: { focus?: boolean; selection?: any } = {}) {
  let d = state.docs.get(path);
  if (!d) {
    let text: string;
    const language = languageFor(path);
    try { text = await invoke<string>("doc_open", { path, language }); }
    catch (e) { toast(String(e), "err"); return; }
    const st = EditorState.create({ doc: text, extensions: [baseExtensions(), langComp.of(await languageExtensions(language))] });
    d = { path, name: basename(path), language, state: st, dirty: false, savedText: text };
    state.docs.set(path, d);
    state.order.push(path);
    void ensureServer(language);
  }
  activate(path);
  if (opts.selection) setSelection(path, opts.selection);
  if (opts.focus !== false) view.focus();
}

export function activate(path: string) {
  const d = state.docs.get(path);
  if (!d) return;
  const pane = panes[fi];
  const cur = state.docs.get(pane.path);
  if (cur && pane.path !== path) cur.state = view.state;
  state.active = path;
  pane.path = path;
  // shown on the other side too: start from that live state so both agree
  const twin = panes.find(p => p !== pane && p.path === path);
  if (twin && pane.view.state !== twin.view.state) pane.view.setState(twin.view.state);
  else if (pane.view.state !== d.state) pane.view.setState(d.state);
  view.dom.classList.remove("is-hidden");
  paneHeaders();
  pushDiagnostics(view, path);
  hostNotify("editor/active", { path, selections: selectionsOf(d.state) });
  bus.emit("active", path);
}

export async function closeDoc(path: string, force = false): Promise<boolean> {
  const d = state.docs.get(path);
  if (!d) return true;
  if (d.dirty && !force) {
    const { ask } = await import("./ui/overlays");
    const r = await ask(`${d.name} has unsaved changes.`, ["save", "don't save", "cancel"]);
    if (r === null || r === 2) return false;
    if (r === 0 && !(await saveDoc(path))) return false;
  }
  state.docs.delete(path);
  const i = state.order.indexOf(path);
  state.order.splice(i, 1);
  void invoke("doc_close", { path });
  // a side showing it closes while the split is open; a single pane moves on to the next file
  for (let j = panes.length - 1; j >= 0 && panes.length > 1; j--) if (panes[j].path === path) closePane(j);
  if (panes[fi].path === path || state.active === path) {
    panes[fi].path = "";
    state.active = "";
    const next = state.order[Math.min(i, state.order.length - 1)];
    if (next) activate(next);
    else { view.dom.classList.add("is-hidden"); paneHeaders(); bus.emit("active", ""); hostNotify("editor/active", {}); }
  }
  bus.emit("docs");
  return true;
}

export async function saveDoc(path = state.active): Promise<boolean> {
  const d = state.docs.get(path);
  if (!d) return false;
  try {
    await invoke("doc_save", { path });
    d.savedText = (stateOf(path) ?? d.state).doc.toString();
    d.dirty = false;
    bus.emit("dirty", path);
    if (path === (await import("./core")).settings.path) (await import("./core")).settings.reload(d.savedText);
    return true;
  } catch (e) {
    toast(`save failed: ${e}`, "err");
    return false;
  }
}

/** applies lsp-style edits (relative to the current text) to an open document */
export async function applyEdits(path: string, edits: { range: any; text: string }[], asSnippet = false): Promise<boolean> {
  if (!state.docs.has(path)) await openDoc(path, { focus: false });
  const d = state.docs.get(path);
  if (!d) return false;
  const isActive = path === state.active;
  const shown = !isActive ? panes.find(p => p.path === path) : undefined;
  const st = isActive ? view.state : shown ? shown.view.state : d.state;
  const changes: ChangeSpec[] = edits.map(e => ({ from: lspToPos(st.doc, e.range.start), to: lspToPos(st.doc, e.range.end), insert: e.text }));
  if (asSnippet && isActive && edits.length === 1) {
    const c = changes[0] as { from: number; to: number; insert: string };
    snippet(toTemplate(c.insert, path))(view, null as any, c.from, c.to);
    return true;
  }
  if (isActive) { view.dispatch({ changes, userEvent: "input.extension" }); return true; }
  // background document (maybe on the unfocused side): update its state and tell the core ourselves
  const tr = st.update({ changes });
  if (shown) shown.view.dispatch(tr);
  d.state = tr.state;
  const flat: { from: number; to: number; insert: string }[] = [];
  let delta = 0;
  tr.changes.iterChanges((fromA, toA, _a, _b, ins) => { const insert = ins.toString(); flat.push({ from: fromA + delta, to: toA + delta, insert }); delta += insert.length - (toA - fromA); });
  await invoke("doc_change", { path, changes: flat });
  d.dirty = true;
  bus.emit("dirty", path);
  return true;
}

export function setSelection(path: string, sel: any) {
  if (path !== state.active) return;
  const st = view.state;
  const list = Array.isArray(sel) ? sel : [sel];
  const ranges = list.map((s: any) => {
    const a = s.anchor ?? s.start, h = s.active ?? s.end;
    return { anchor: lspToPos(st.doc, a), head: lspToPos(st.doc, h) };
  });
  if (!ranges.length) return;
  const max = st.doc.length, clamp = (n: number) => Math.max(0, Math.min(max, n));
  view.dispatch({ selection: EditorSelection.create(ranges.map((r: { anchor: number; head: number }) => EditorSelection.range(clamp(r.anchor), clamp(r.head))), 0), effects: EditorView.scrollIntoView(clamp(ranges[0].head), { y: "center" }) });
}

export function reveal(path: string, range: any) {
  if (path !== state.active) return;
  const pos = lspToPos(view.state.doc, range.start);
  view.dispatch({ effects: EditorView.scrollIntoView(pos, { y: "center" }) });
}

export async function setLanguage(path: string, language: string) {
  const d = state.docs.get(path);
  if (!d) return;
  d.language = language;
  const ext = await languageExtensions(language);
  reconfigureLang(path, ext);
  void ensureServer(language);
  bus.emit("active", state.active);
}

function reconfigureLang(path: string, ext: Extension[]) {
  const d = state.docs.get(path)!;
  const shown = panes.filter(p => p.path === path);
  for (const p of shown) p.view.dispatch({ effects: langComp.reconfigure(ext) });
  if (!shown.length) d.state = d.state.update({ effects: langComp.reconfigure(ext) }).state;
}

/** re-applies highlighting after grammars or themes changed */
export async function refreshLanguages() {
  for (const d of state.docs.values()) {
    const ext = await languageExtensions(d.language);
    reconfigureLang(d.path, ext);
  }
}

export async function goToDefinition(pos = view.state.selection.main.head) {
  const d = state.docs.get(state.active);
  if (!d) return;
  const r = await definition(d.path, d.language, view.state, pos);
  if (!r) { toast("no definition found"); return; }
  await openDoc(r.path, { selection: { anchor: r.range.start, active: r.range.start } });
  reveal(r.path, r.range);
}

export async function formatDocument() {
  const d = state.docs.get(state.active);
  if (!d) return;
  const edits = await formatEdits(d.path, d.language);
  if (!edits?.length) { toast(`no formatter for ${d.language}`); return; }
  await applyEdits(d.path, edits);
}

export function gotoLine(n: number) {
  if (!state.active) return;
  const line = view.state.doc.line(Math.max(1, Math.min(n, view.state.doc.lines)));
  view.dispatch({ selection: { anchor: line.from }, effects: EditorView.scrollIntoView(line.from, { y: "center" }) });
  view.focus();
}

export function commentLine() { toggleComment(view); }

export function cursorInfo() {
  if (!state.active) return null;
  const st = view.state, h = st.selection.main.head, line = st.doc.lineAt(h);
  const selected = st.selection.ranges.reduce((n, r) => n + (r.to - r.from), 0);
  return { line: line.number, col: h - line.from + 1, selected, cursors: st.selection.ranges.length };
}

export type { Doc };
