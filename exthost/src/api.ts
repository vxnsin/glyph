// the `vscode` module as extensions see it. what is implemented here is listed in the
// README's compatibility table; everything else answers through a proxy that records the
// call (see `gaps`) and returns something harmless, so one missing function doesn't kill
// an extension's whole activate().
import * as fs from "node:fs";
import * as fsp from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { log, notify, request } from "./rpc";
import * as T from "./types";
import { Disposable, EventEmitter, Position, Range, Selection, Uri, keyOf } from "./types";
import { TextDocument, docs, onDidChange, onDidClose, onDidOpen, onDidSave } from "./documents";

export const VERSION = "1.95.0";

/** unsupported api names that extensions touched, with a count */
export const gaps = new Map<string, number>();
function gap(name: string) {
  const first = !gaps.has(name);
  gaps.set(name, (gaps.get(name) ?? 0) + 1);
  if (first) log("warn", `unsupported api: ${name}`);
}

/** wraps a namespace so unknown members become recorded no-ops instead of TypeErrors */
function withGaps<T extends object>(ns: string, impl: T): T {
  return new Proxy(impl, {
    get(t, k) {
      if (k in t || typeof k === "symbol" || k === "then") return (t as any)[k];
      const name = `${ns}.${String(k)}`;
      if (/^on[A-Z]/.test(String(k))) { gap(name); return () => new Disposable(() => {}); }
      return (..._: any[]) => { gap(name); return stub(name); };
    },
  });
}
function stub(name: string): any {
  return new Proxy(function () {}, {
    get(_t, k) {
      if (k === "dispose") return () => {};
      if (k === "then") return undefined;
      if (typeof k === "symbol") return undefined;
      if (/^on[A-Z]/.test(String(k))) return () => new Disposable(() => {});
      return stub(`${name}.${String(k)}`);
    },
    apply() { return stub(name); },
    set() { return true; },
  });
}

// ---------- state shared with host.ts ----------

export const state = {
  workspaceFolders: [] as string[],
  /** user settings, flat: { "editor.tabSize": 2, "sortLines.filterBlankLines": true } */
  settings: {} as Record<string, any>,
  /** defaults from every extension's contributes.configuration */
  defaults: {} as Record<string, any>,
  /** called before a command runs so onCommand activation can happen */
  activateFor: async (_event: string) => {},
};

// ---------- commands ----------

const commandMap = new Map<string, (...a: any[]) => any>();

export const commands = withGaps("commands", {
  registerCommand(id: string, fn: (...a: any[]) => any, thisArg?: any) {
    commandMap.set(id, thisArg ? fn.bind(thisArg) : fn);
    notify("commands/registered", { id });
    return new Disposable(() => commandMap.delete(id));
  },
  registerTextEditorCommand(id: string, fn: (editor: any, edit: any, ...a: any[]) => any, thisArg?: any) {
    return commands.registerCommand(id, async (...args: any[]) => {
      const ed = window.activeTextEditor;
      if (!ed) return;
      const edits: T.TextEdit[] = [];
      const builder = editBuilder(edits);
      await fn.call(thisArg, ed, builder, ...args);
      if (edits.length) await applyEdits(ed.document.key, edits);
    });
  },
  async executeCommand(id: string, ...args: any[]) {
    if (!commandMap.has(id)) await state.activateFor(`onCommand:${id}`);
    const fn = commandMap.get(id);
    if (fn) return fn(...args);
    if (id === "setContext") return notify("context/set", { key: args[0], value: args[1] });
    // let the editor handle its own commands (save, open file, …)
    return request("commands/executeUi", { id, args: jsonable(args) });
  },
  async getCommands(_filterInternal?: boolean) {
    const ui: string[] = await request("commands/listUi", {}).catch(() => []);
    return [...commandMap.keys(), ...ui];
  },
});

export function hasCommand(id: string) { return commandMap.has(id); }
export async function runCommand(id: string, args: any[]) {
  return commands.executeCommand(id, ...args);
}

function jsonable(x: any) {
  try { return JSON.parse(JSON.stringify(x ?? null)); } catch { return null; }
}

// ---------- editors ----------

type EditBuilder = { replace(r: Range | Selection | Position, t: string): void; insert(p: Position, t: string): void; delete(r: Range): void; setEndOfLine(): void };
function editBuilder(edits: T.TextEdit[]): EditBuilder {
  return {
    replace: (r, t) => edits.push(new T.TextEdit(r instanceof Position ? new Range(r, r) : r, t)),
    insert: (p, t) => edits.push(T.TextEdit.insert(p, t)),
    delete: r => edits.push(T.TextEdit.delete(r)),
    setEndOfLine: () => gap("TextEditorEdit.setEndOfLine"),
  };
}

const plainRange = (r: Range) => ({ start: { line: r.start.line, character: r.start.character }, end: { line: r.end.line, character: r.end.character } });

async function applyEdits(key: string, edits: T.TextEdit[], snippet = false): Promise<boolean> {
  const ok = await request<boolean>("editor/applyEdits", {
    path: key,
    snippet,
    edits: edits.map(e => ({ range: plainRange(e.range), text: e.newText })),
  });
  return !!ok;
}

export class TextEditor {
  selections: Selection[] = [new Selection(0, 0, 0, 0)];
  visibleRanges: Range[] = [];
  options = { tabSize: 4, insertSpaces: true, cursorStyle: T.TextEditorCursorStyle.Block, lineNumbers: 1 };
  viewColumn = T.ViewColumn.One;
  constructor(readonly document: TextDocument) {}
  get selection() { return this.selections[0]; }
  set selection(s: Selection) { this.selections = [s]; this.pushSelections(); }
  setSelections(s: Selection[]) { this.selections = s; this.pushSelections(); }
  private pushSelections() {
    notify("editor/setSelections", {
      path: this.document.key,
      selections: this.selections.map(s => ({ anchor: s.anchor.toJSON(), active: s.active.toJSON() })),
    });
  }
  async edit(cb: (b: EditBuilder) => void, _opts?: any) {
    const edits: T.TextEdit[] = [];
    cb(editBuilder(edits));
    return edits.length ? applyEdits(this.document.key, edits) : true;
  }
  async insertSnippet(s: T.SnippetString | string, where?: Position | Range | readonly (Position | Range)[]) {
    const value = typeof s === "string" ? s : s.value;
    const targets = where ? (Array.isArray(where) ? where : [where]) : this.selections;
    const edits = targets.map((t: Position | Range) => new T.TextEdit(t instanceof Position ? new Range(t, t) : t, value));
    return applyEdits(this.document.key, edits, true);
  }
  revealRange(r: Range, _type?: T.TextEditorRevealType) { notify("editor/reveal", { path: this.document.key, range: plainRange(r) }); }
  setDecorations(_type: any, _ranges: any[]) { gap("TextEditor.setDecorations"); }
  show() { notify("editor/show", { path: this.document.key }); }
  hide() {}
}

const editors = new Map<string, TextEditor>();
let activeKey: string | undefined;
const onActiveEditor = new EventEmitter<TextEditor | undefined>();
const onSelection = new EventEmitter<{ textEditor: TextEditor; selections: Selection[]; kind?: number }>();
const onVisibleEditors = new EventEmitter<TextEditor[]>();

export function editorFor(key: string) {
  const d = docs.get(key);
  if (!d) return undefined;
  let e = editors.get(key);
  if (!e || e.document !== d) { e = new TextEditor(d); editors.set(key, e); }
  return e;
}

type Sel = { anchor: { line: number; character: number }; active: { line: number; character: number } };
const toSel = (s: Sel) => new Selection(s.anchor.line, s.anchor.character, s.active.line, s.active.character);

export function setActiveEditor(key: string | undefined, sels?: Sel[]) {
  activeKey = key;
  const e = key ? editorFor(key) : undefined;
  if (e && sels?.length) e.selections = sels.map(toSel);
  onActiveEditor.fire(e);
  onVisibleEditors.fire(e ? [e] : []);
}
export function setSelections(key: string, sels: Sel[]) {
  const e = editorFor(key);
  if (!e) return;
  e.selections = sels.map(toSel);
  onSelection.fire({ textEditor: e, selections: e.selections });
}
export function forgetEditor(key: string) {
  editors.delete(key);
  if (activeKey === key) setActiveEditor(undefined);
}

// ---------- window ----------

type StatusItem = { id: string; ext?: string; text: string; tooltip?: string; command?: any; alignment: number; priority?: number; color?: any; backgroundColor?: any; name?: string; visible: boolean };
let statusSeq = 0;
function makeStatusItem(alignment = T.StatusBarAlignment.Left, priority?: number, id?: string, ext?: string) {
  const s: StatusItem = { id: id ?? `sb${++statusSeq}`, ext, text: "", alignment, priority, visible: false };
  const push = () => notify("statusbar/set", {
    ...s,
    command: typeof s.command === "string" ? s.command : s.command?.command,
    args: typeof s.command === "object" ? jsonable(s.command.arguments) : undefined,
    color: s.color instanceof T.ThemeColor ? s.color.id : s.color,
    backgroundColor: s.backgroundColor?.id,
  });
  let timer: NodeJS.Timeout | undefined;
  const later = () => { clearTimeout(timer); timer = setTimeout(push, 16); };
  return new Proxy(s as any, {
    get(t, k) {
      if (k === "show") return () => { t.visible = true; later(); };
      if (k === "hide") return () => { t.visible = false; later(); };
      if (k === "dispose") return () => { t.visible = false; notify("statusbar/remove", { id: t.id }); };
      return t[k];
    },
    set(t, k, v) { t[k] = v; if (t.visible) later(); return true; },
  });
}

const channels = new Map<string, any>();
function outputChannel(name: string) {
  if (channels.has(name)) return channels.get(name);
  const ch = {
    name,
    append: (s: string) => notify("output/append", { channel: name, text: String(s) }),
    appendLine: (s: string) => notify("output/append", { channel: name, text: String(s) + "\n" }),
    replace: (s: string) => { notify("output/clear", { channel: name }); ch.append(s); },
    clear: () => notify("output/clear", { channel: name }),
    show: () => notify("output/show", { channel: name }),
    hide: () => {},
    dispose: () => channels.delete(name),
    // LogOutputChannel
    trace: (s: string) => ch.appendLine(`[trace] ${s}`), debug: (s: string) => ch.appendLine(`[debug] ${s}`),
    info: (s: string) => ch.appendLine(`[info] ${s}`), warn: (s: string) => ch.appendLine(`[warn] ${s}`), error: (s: any) => ch.appendLine(`[error] ${s}`),
    logLevel: 2, onDidChangeLogLevel: () => new Disposable(() => {}),
  };
  channels.set(name, ch);
  return ch;
}

async function showMessage(type: "info" | "warn" | "error", message: string, ...rest: any[]) {
  // signature: (message, options?, ...items) where items are strings or { title }
  const items = rest.filter(x => typeof x === "string" || (x && typeof x === "object" && "title" in x));
  const picked = await request<number | null>("window/showMessage", {
    type, message: String(message), items: items.map(i => (typeof i === "string" ? i : i.title)),
  });
  return picked == null ? undefined : items[picked];
}

export const window = withGaps("window", {
  get activeTextEditor() { return activeKey ? editorFor(activeKey) : undefined; },
  get visibleTextEditors() { const e = activeKey ? editorFor(activeKey) : undefined; return e ? [e] : []; },
  onDidChangeActiveTextEditor: onActiveEditor.event,
  onDidChangeTextEditorSelection: onSelection.event,
  onDidChangeVisibleTextEditors: onVisibleEditors.event,
  onDidChangeTextEditorOptions: new EventEmitter<any>().event,
  onDidChangeTextEditorVisibleRanges: new EventEmitter<any>().event,
  onDidChangeWindowState: new EventEmitter<any>().event,
  onDidChangeActiveColorTheme: new EventEmitter<any>().event,
  state: { focused: true, active: true },
  activeColorTheme: { kind: 2 },
  terminals: [] as any[],
  showInformationMessage: (m: string, ...r: any[]) => showMessage("info", m, ...r),
  showWarningMessage: (m: string, ...r: any[]) => showMessage("warn", m, ...r),
  showErrorMessage: (m: string, ...r: any[]) => showMessage("error", m, ...r),
  async showQuickPick(items: any, opts: any = {}) {
    const list: any[] = await items;
    const labels = list.map(i => (typeof i === "string" ? { label: i } : { label: i.label, description: i.description, detail: i.detail, kind: i.kind }));
    const r = await request<number[] | number | null>("window/showQuickPick", { items: labels, placeHolder: opts.placeHolder ?? opts.title, canPickMany: !!opts.canPickMany });
    if (r == null) return undefined;
    return Array.isArray(r) ? r.map(i => list[i]) : list[r];
  },
  async showInputBox(opts: any = {}) {
    const r = await request<string | null>("window/showInputBox", { prompt: opts.prompt, placeHolder: opts.placeHolder, value: opts.value, password: !!opts.password, title: opts.title });
    if (r != null && opts.validateInput) {
      const err = await opts.validateInput(r);
      if (err) { await showMessage("error", typeof err === "string" ? err : err.message); return undefined; }
    }
    return r ?? undefined;
  },
  createStatusBarItem(a?: any, b?: any, c?: any) {
    // overloads: (alignment?, priority?) or (id, alignment?, priority?)
    if (typeof a === "string") return makeStatusItem(b, c, a);
    return makeStatusItem(a, b);
  },
  setStatusBarMessage(text: string, hideAfter?: number | Thenable<any>) {
    const item = makeStatusItem(T.StatusBarAlignment.Left, 1000);
    item.text = text; item.show();
    if (typeof hideAfter === "number") setTimeout(() => item.dispose(), hideAfter);
    else if (hideAfter && typeof (hideAfter as any).then === "function") (hideAfter as any).then(() => item.dispose());
    return new Disposable(() => item.dispose());
  },
  createOutputChannel: (name: string, _opts?: any) => outputChannel(name),
  async showTextDocument(d: any, opts?: any) {
    const uri: Uri = d instanceof Uri ? d : d.uri;
    const key = keyOf(uri);
    await request("window/showTextDocument", { path: key, selection: opts?.selection ? plainRange(opts.selection) : undefined });
    return editorFor(key) ?? new TextEditor(docs.get(key) ?? new TextDocument(uri, "plaintext", 0, ""));
  },
  async withProgress(opts: any, task: (p: any, token: any) => Thenable<any>) {
    const item = makeStatusItem(T.StatusBarAlignment.Left, 999);
    item.text = `⠋ ${opts.title ?? "working"}`; item.show();
    const src = new T.CancellationTokenSource();
    try {
      return await task({ report: (v: any) => { if (v?.message) item.text = `⠋ ${opts.title ?? ""} ${v.message}`; } }, src.token);
    } finally { item.dispose(); }
  },
  createTextEditorDecorationType(_o: any) { gap("window.createTextEditorDecorationType"); return { key: "deco", dispose() {} }; },
  registerTreeDataProvider(id: string) { gap(`window.registerTreeDataProvider(${id})`); return new Disposable(() => {}); },
  createTreeView(id: string) { gap(`window.createTreeView(${id})`); return stub("TreeView"); },
  createWebviewPanel() { gap("window.createWebviewPanel"); return stub("WebviewPanel"); },
  registerWebviewViewProvider() { gap("window.registerWebviewViewProvider"); return new Disposable(() => {}); },
  registerUriHandler() { return new Disposable(() => {}); },
  createTerminal(opts?: any) {
    const name = typeof opts === "string" ? opts : opts?.name ?? "extension";
    notify("terminal/create", { name, cwd: opts?.cwd ? String(opts.cwd.fsPath ?? opts.cwd) : undefined });
    return { name, sendText: (text: string, nl = true) => notify("terminal/send", { name, text: text + (nl ? "\r" : "") }), show() {}, hide() {}, dispose() {}, processId: Promise.resolve(undefined) };
  },
});

type Thenable<T> = PromiseLike<T>;

// ---------- workspace ----------

function configFor(section?: string, _scope?: any) {
  const prefix = section ? section + "." : "";
  const lookup = (key: string) => {
    const full = prefix + key;
    if (full in state.settings) return state.settings[full];
    if (full in state.defaults) return state.defaults[full];
    // nested objects: getConfiguration("a").get("b") when settings hold "a.b.c"
    const nested: Record<string, any> = {};
    let found = false;
    for (const src of [state.defaults, state.settings]) {
      for (const k in src) if (k.startsWith(full + ".")) { nested[k.slice(full.length + 1)] = src[k]; found = true; }
    }
    return found ? nested : undefined;
  };
  const obj: any = {
    get(key: string, def?: any) { const v = lookup(key); return v === undefined ? def : v; },
    has(key: string) { return lookup(key) !== undefined; },
    inspect(key: string) {
      const full = prefix + key;
      return { key: full, defaultValue: state.defaults[full], globalValue: state.settings[full] };
    },
    async update(key: string, value: any) {
      state.settings[prefix + key] = value;
      await request("config/update", { key: prefix + key, value: jsonable(value) });
    },
  };
  // direct property access: config.someKey
  return new Proxy(obj, { get: (t, k) => (k in t ? t[k] : typeof k === "string" ? lookup(k) : undefined) });
}

const onConfig = new EventEmitter<{ affectsConfiguration(s: string): boolean }>();
export function configChanged(changed: string[]) {
  onConfig.fire({ affectsConfiguration: (s: string) => changed.some(k => k === s || k.startsWith(s + ".") || s.startsWith(k + ".")) });
}

async function openTextDocument(arg?: any): Promise<TextDocument> {
  if (arg && typeof arg === "object" && !(arg instanceof Uri) && ("content" in arg || "language" in arg)) {
    const uri = Uri.from({ scheme: "untitled", path: `/Untitled-${Date.now()}` });
    const d = new TextDocument(uri, arg.language ?? "plaintext", 1, arg.content ?? "");
    d.isUntitled = true;
    return d;
  }
  const uri = typeof arg === "string" ? Uri.file(arg) : (arg as Uri);
  const key = keyOf(uri);
  const open = docs.get(key);
  if (open) return open;
  const text = (await fsp.readFile(uri.fsPath, "utf8")).replace(/\r\n/g, "\n");
  return new TextDocument(uri, languageForPath(key), 0, text);
}

/** set by host.ts from contributes.languages */
export let languageForPath = (_p: string) => "plaintext";
export function setLanguageResolver(fn: (p: string) => string) { languageForPath = fn; }

function walk(root: string, max: number, out: string[] = []) {
  const stack = [root];
  while (stack.length && out.length < max) {
    const d = stack.pop()!;
    let ents: fs.Dirent[] = [];
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { continue; }
    for (const e of ents) {
      if (e.name === "node_modules" || e.name === ".git" || e.name === "target") continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) stack.push(p); else out.push(p);
    }
  }
  return out;
}
/** glob subset: **, *, ?, {a,b} */
function globToRegex(g: string) {
  let re = "";
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === "*") { if (g[i + 1] === "*") { re += ".*"; i++; if (g[i + 1] === "/") i++; } else re += "[^/]*"; }
    else if (c === "?") re += "[^/]";
    else if (c === "{") re += "(";
    else if (c === "}") re += ")";
    else if (c === "," ) re += "|";
    else re += c.replace(/[.+^$()|[\]\\]/g, "\\$&");
  }
  return new RegExp("^" + re + "$", "i");
}

export const fsApi = {
  async readFile(u: Uri) { return new Uint8Array(await fsp.readFile(u.fsPath)); },
  async writeFile(u: Uri, data: Uint8Array) { await fsp.mkdir(path.dirname(u.fsPath), { recursive: true }); await fsp.writeFile(u.fsPath, data); },
  async stat(u: Uri) {
    const s = await fsp.stat(u.fsPath);
    return { type: s.isDirectory() ? T.FileType.Directory : T.FileType.File, ctime: s.ctimeMs, mtime: s.mtimeMs, size: s.size };
  },
  async readDirectory(u: Uri) {
    const ents = await fsp.readdir(u.fsPath, { withFileTypes: true });
    return ents.map(e => [e.name, e.isDirectory() ? T.FileType.Directory : T.FileType.File] as [string, number]);
  },
  async createDirectory(u: Uri) { await fsp.mkdir(u.fsPath, { recursive: true }); },
  async delete(u: Uri, o?: { recursive?: boolean }) { await fsp.rm(u.fsPath, { recursive: !!o?.recursive, force: true }); },
  async rename(a: Uri, b: Uri) { await fsp.rename(a.fsPath, b.fsPath); },
  async copy(a: Uri, b: Uri) { await fsp.cp(a.fsPath, b.fsPath, { recursive: true }); },
  isWritableFileSystem: () => true,
};

export const workspace = withGaps("workspace", {
  get workspaceFolders() {
    return state.workspaceFolders.length ? state.workspaceFolders.map((p, index) => ({ uri: Uri.file(p), name: path.basename(p), index })) : undefined;
  },
  get rootPath() { return state.workspaceFolders[0] ? Uri.file(state.workspaceFolders[0]).fsPath : undefined; },
  get name() { return state.workspaceFolders[0] ? path.basename(state.workspaceFolders[0]) : undefined; },
  get textDocuments() { return [...docs.values()]; },
  workspaceFile: undefined,
  isTrusted: true,
  fs: fsApi,
  getConfiguration: configFor,
  onDidChangeConfiguration: onConfig.event,
  onDidOpenTextDocument: onDidOpen.event,
  onDidCloseTextDocument: onDidClose.event,
  onDidChangeTextDocument: onDidChange.event,
  onDidSaveTextDocument: onDidSave.event,
  onWillSaveTextDocument: new EventEmitter<any>().event,
  onDidChangeWorkspaceFolders: new EventEmitter<any>().event,
  onDidGrantWorkspaceTrust: new EventEmitter<any>().event,
  onDidCreateFiles: new EventEmitter<any>().event,
  onDidDeleteFiles: new EventEmitter<any>().event,
  onDidRenameFiles: new EventEmitter<any>().event,
  openTextDocument,
  async applyEdit(we: T.WorkspaceEdit) {
    let ok = true;
    for (const [uri, edits] of we.entries()) {
      const key = keyOf(uri);
      if (docs.has(key)) ok = (await applyEdits(key, edits)) && ok;
      else {
        // file not open in the editor: edit on disk, back to front so offsets stay valid
        const d = await openTextDocument(uri);
        const sorted = [...edits].sort((a, b) => d.offsetAt(b.range.start) - d.offsetAt(a.range.start));
        let text = d.getText();
        for (const e of sorted) text = text.slice(0, d.offsetAt(e.range.start)) + e.newText + text.slice(d.offsetAt(e.range.end));
        await fsp.writeFile(uri.fsPath, text);
      }
    }
    return ok;
  },
  async findFiles(include: any, exclude?: any, max = 10_000) {
    const root = state.workspaceFolders[0];
    if (!root) return [];
    const inc = globToRegex(typeof include === "string" ? include : include.pattern);
    const exc = exclude ? globToRegex(typeof exclude === "string" ? exclude : exclude.pattern) : null;
    const rel = (p: string) => path.relative(root, p).replace(/\\/g, "/");
    return walk(root, 50_000).filter(p => inc.test(rel(p)) && !(exc && exc.test(rel(p)))).slice(0, max).map(p => Uri.file(p));
  },
  asRelativePath(p: any) {
    const full = typeof p === "string" ? p : p.fsPath;
    const root = state.workspaceFolders[0];
    return root ? path.relative(root, full).replace(/\\/g, "/") : full;
  },
  getWorkspaceFolder(u: Uri) {
    const k = keyOf(u);
    const root = state.workspaceFolders.find(f => k.startsWith(f));
    return root ? { uri: Uri.file(root), name: path.basename(root), index: 0 } : undefined;
  },
  createFileSystemWatcher() {
    gap("workspace.createFileSystemWatcher (events never fire)");
    const never = () => new Disposable(() => {});
    return { onDidCreate: never, onDidChange: never, onDidDelete: never, dispose() {}, ignoreCreateEvents: false, ignoreChangeEvents: false, ignoreDeleteEvents: false };
  },
  registerTextDocumentContentProvider() { gap("workspace.registerTextDocumentContentProvider"); return new Disposable(() => {}); },
  registerFileSystemProvider() { gap("workspace.registerFileSystemProvider"); return new Disposable(() => {}); },
  async saveAll() { return request("commands/executeUi", { id: "workbench.action.files.saveAll", args: [] }); },
});

// ---------- languages ----------

type Selector = string | { language?: string; scheme?: string; pattern?: string } | (string | { language?: string; scheme?: string; pattern?: string })[];
export function matchScore(sel: Selector, d: { languageId: string; uri?: Uri }): number {
  if (Array.isArray(sel)) return Math.max(0, ...sel.map(s => matchScore(s, d)));
  if (typeof sel === "string") return sel === "*" ? 5 : sel === d.languageId ? 10 : 0;
  if (sel.language && sel.language !== "*" && sel.language !== d.languageId) return 0;
  if (sel.scheme && d.uri && sel.scheme !== "*" && sel.scheme !== d.uri.scheme) return 0;
  if (sel.pattern && d.uri && !globToRegex(sel.pattern.startsWith("**") ? sel.pattern : "**/" + sel.pattern).test(keyOf(d.uri))) return 0;
  return sel.language === d.languageId ? 10 : 5;
}

export type Provider = { selector: Selector; impl: any; triggers?: string[] };
export const providers = {
  completion: [] as Provider[],
  hover: [] as Provider[],
  definition: [] as Provider[],
  formatting: [] as Provider[],
};
function addProvider(list: Provider[], selector: Selector, impl: any, triggers?: string[]) {
  const p = { selector, impl, triggers };
  list.push(p);
  notify("providers/changed", {});
  return new Disposable(() => { const i = list.indexOf(p); if (i >= 0) list.splice(i, 1); });
}

const diagnosticsByOwner = new Map<string, Map<string, T.Diagnostic[]>>();
function diagnosticCollection(name = `diag${diagnosticsByOwner.size}`) {
  const map = new Map<string, T.Diagnostic[]>();
  diagnosticsByOwner.set(name, map);
  const push = (key: string) => notify("diagnostics/set", {
    owner: name, path: key,
    diagnostics: (map.get(key) ?? []).map(d => ({ range: plainRange(d.range), message: d.message, severity: d.severity, source: d.source ?? name })),
  });
  return {
    name,
    set(a: any, b?: T.Diagnostic[]) {
      if (Array.isArray(a)) { for (const [u, ds] of a) { map.set(keyOf(u), ds ?? []); push(keyOf(u)); } return; }
      map.set(keyOf(a), b ?? []); push(keyOf(a));
    },
    delete(u: Uri) { map.delete(keyOf(u)); push(keyOf(u)); },
    clear() { for (const k of [...map.keys()]) { map.delete(k); push(k); } },
    get(u: Uri) { return map.get(keyOf(u)); },
    has(u: Uri) { return map.has(keyOf(u)); },
    forEach(cb: (u: Uri, d: T.Diagnostic[]) => void) { map.forEach((d, k) => cb(Uri.file(k), d)); },
    dispose() { this.clear(); diagnosticsByOwner.delete(name); },
  };
}

export const languages = withGaps("languages", {
  registerCompletionItemProvider: (sel: Selector, impl: any, ...triggers: string[]) => addProvider(providers.completion, sel, impl, triggers),
  registerHoverProvider: (sel: Selector, impl: any) => addProvider(providers.hover, sel, impl),
  registerDefinitionProvider: (sel: Selector, impl: any) => addProvider(providers.definition, sel, impl),
  registerDocumentFormattingEditProvider: (sel: Selector, impl: any) => addProvider(providers.formatting, sel, impl),
  createDiagnosticCollection: diagnosticCollection,
  async getLanguages() { return request<string[]>("languages/list", {}).catch(() => []); },
  match: (sel: Selector, d: TextDocument) => matchScore(sel, d),
  setLanguageConfiguration() { return new Disposable(() => {}); },
  async setTextDocumentLanguage(d: TextDocument, lang: string) { d.languageId = lang; notify("editor/setLanguage", { path: d.key, languageId: lang }); return d; },
  getDiagnostics(u?: Uri) {
    if (u) return [...diagnosticsByOwner.values()].flatMap(m => m.get(keyOf(u)) ?? []);
    return [] as any[];
  },
  onDidChangeDiagnostics: new EventEmitter<any>().event,
});

// ---------- env, extensions ----------

export const env = withGaps("env", {
  appName: "glyph",
  appRoot: path.resolve(__dirname, ".."),
  appHost: "desktop",
  uriScheme: "glyph",
  language: "en",
  machineId: os.hostname(),
  sessionId: String(Date.now()),
  shell: process.platform === "win32" ? "powershell.exe" : process.env.SHELL ?? "/bin/sh",
  uiKind: 1,
  remoteName: undefined,
  isTelemetryEnabled: false,
  onDidChangeTelemetryEnabled: new EventEmitter<boolean>().event,
  clipboard: {
    readText: () => request<string>("env/clipboardRead", {}),
    writeText: (t: string) => request("env/clipboardWrite", { text: t }),
  },
  openExternal: (u: Uri) => request<boolean>("env/openExternal", { url: u.toString() }),
  asExternalUri: async (u: Uri) => u,
});

export type LoadedExtension = { id: string; extensionPath: string; packageJSON: any; isActive: boolean; exports: any; activate: () => Promise<any>; extensionUri: Uri; extensionKind: number };
export const loaded = new Map<string, LoadedExtension>();

export const extensions = withGaps("extensions", {
  getExtension: (id: string) => loaded.get(id.toLowerCase()),
  get all() { return [...loaded.values()]; },
  onDidChange: new EventEmitter<void>().event,
});

/** the api for one extension: the same, but its status bar items carry the extension's id and keep their own id across restarts */
export function apiFor(ext: string, base: ReturnType<typeof buildApi>) {
  let n = 0;
  const createStatusBarItem = (a?: any, b?: any, c?: any) =>
    typeof a === "string" ? makeStatusItem(b, c, `${ext}/${a}`, ext) : makeStatusItem(a, b, `${ext}/${++n}`, ext);
  return { ...base, window: new Proxy(base.window, { get: (t, k) => (k === "createStatusBarItem" ? createStatusBarItem : Reflect.get(t, k)) }) };
}

/** everything an extension sees as `require("vscode")` */
export function buildApi() {
  return {
    version: VERSION,
    commands, window, workspace, languages, env, extensions,
    debug: withGaps("debug", { activeDebugSession: undefined, breakpoints: [] }),
    tasks: withGaps("tasks", { taskExecutions: [] }),
    scm: withGaps("scm", {}),
    tests: withGaps("tests", {}),
    notebooks: withGaps("notebooks", {}),
    comments: withGaps("comments", {}),
    authentication: withGaps("authentication", {}),
    l10n: { t: (m: any, ...a: any[]) => { const s = typeof m === "string" ? m : m.message; return s.replace(/\{(\d+)\}/g, (_: string, i: string) => String(a[+i] ?? "")); }, bundle: undefined, uri: undefined },
    ...T,
  };
}

export { Position, Range, Selection, Uri };
