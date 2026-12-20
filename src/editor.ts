// one codemirror view; each open file keeps its own EditorState and the view swaps them.
// every edit is forwarded to the rust core (rope, language servers, extension host).
import { EditorView, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter, drawSelection, dropCursor, rectangularSelection, crosshairCursor, highlightSpecialChars } from "@codemirror/view";
import { EditorState, EditorSelection, Compartment, type Extension, type ChangeSpec } from "@codemirror/state";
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

export let view: EditorView;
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

const docPath = () => state.active;
const docLang = () => state.docs.get(state.active)?.language ?? "plaintext";

function baseExtensions(): Extension[] {
  return [
    lineNumbers(), highlightActiveLineGutter(), foldGutter({ markerDOM: open => { const s = document.createElement("span"); s.textContent = open ? "▾" : "▸"; s.style.color = "var(--mo-dim)"; return s; } }),
    lintGutter(), highlightSpecialChars(), history(), drawSelection(), dropCursor(), EditorState.allowMultipleSelections.of(true),
    indentOnInput(), bracketMatching(), closeBrackets(), rectangularSelection(), crosshairCursor(), highlightActiveLine(), highlightSelectionMatches(),
    search({ top: true }), indentFold,
    autocompletion({ override: [completionSource(docPath, docLang)], icons: true, activateOnTyping: true, maxRenderedOptions: 80 }),
    hover(docPath, docLang),
    keymap.of([...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap, ...historyKeymap, ...foldKeymap, ...completionKeymap, ...lintKeymap, indentWithTab]),
    tabComp.of(tabExt()),
    wrapComp.of(settings.get<string>("editor.wordWrap", "off") === "on" ? EditorView.lineWrapping : []),
    EditorView.updateListener.of(u => {
      const d = state.docs.get(state.active);
      if (!d || u.state !== view.state) return;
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
        const dirty = u.state.doc.length !== d.savedText.length || u.state.doc.toString() !== d.savedText;
        if (dirty !== d.dirty) { d.dirty = dirty; bus.emit("dirty", d.path); }
      }
      if (u.selectionSet || u.docChanged) {
        bus.emit("cursor");
        hostNotify("editor/selection", { path: d.path, selections: selectionsOf(u.state) });
      }
    }),
    EditorView.domEventHandlers({
      mousedown(e, v) {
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

export function mountEditor(parent: HTMLElement) {
  view = new EditorView({ parent, state: EditorState.create({ doc: "", extensions: [baseExtensions(), langComp.of([])] }) });
  view.dom.classList.add("is-hidden");
  bus.on("settings", () => {
    view.dispatch({ effects: [wrapComp.reconfigure(settings.get<string>("editor.wordWrap", "off") === "on" ? EditorView.lineWrapping : []), tabComp.reconfigure(tabExt())] });
    document.documentElement.style.setProperty("--editor-fs", settings.get("editor.fontSize", 13) + "px");
  });
  document.documentElement.style.setProperty("--editor-fs", settings.get("editor.fontSize", 13) + "px");
  bus.on("diagnostics", (path: string) => { if (path === state.active) pushDiagnostics(view, path); });
  // colour ids change with the theme, so the visible lines need new decorations
  bus.on("theme", () => view.dispatch({ effects: refreshHighlight.of(null) }));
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
  const cur = state.docs.get(state.active);
  if (cur) cur.state = view.state;
  state.active = path;
  view.setState(d.state);
  view.dom.classList.remove("is-hidden");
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
  if (state.active === path) {
    state.active = "";
    const next = state.order[Math.min(i, state.order.length - 1)];
    if (next) activate(next);
    else { view.dom.classList.add("is-hidden"); bus.emit("active", ""); hostNotify("editor/active", {}); }
  }
  bus.emit("docs");
  return true;
}

export async function saveDoc(path = state.active): Promise<boolean> {
  const d = state.docs.get(path);
  if (!d) return false;
  try {
    await invoke("doc_save", { path });
    d.savedText = (path === state.active ? view.state : d.state).doc.toString();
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
  const st = isActive ? view.state : d.state;
  const changes: ChangeSpec[] = edits.map(e => ({ from: lspToPos(st.doc, e.range.start), to: lspToPos(st.doc, e.range.end), insert: e.text }));
  if (asSnippet && isActive && edits.length === 1) {
    const c = changes[0] as { from: number; to: number; insert: string };
    snippet(toTemplate(c.insert, path))(view, null as any, c.from, c.to);
    return true;
  }
  if (isActive) { view.dispatch({ changes, userEvent: "input.extension" }); return true; }
  // background document: update its state and tell the core ourselves
  const tr = st.update({ changes });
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
  if (path === state.active) view.dispatch({ effects: langComp.reconfigure(ext) });
  else d.state = d.state.update({ effects: langComp.reconfigure(ext) }).state;
  void ensureServer(language);
  bus.emit("active", state.active);
}

/** re-applies highlighting after grammars or themes changed */
export async function refreshLanguages() {
  for (const d of state.docs.values()) {
    const ext = await languageExtensions(d.language);
    if (d.path === state.active) view.dispatch({ effects: langComp.reconfigure(ext) });
    else d.state = d.state.update({ effects: langComp.reconfigure(ext) }).state;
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
