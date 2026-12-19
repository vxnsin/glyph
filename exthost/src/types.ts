// the value types of the vscode api (Position, Range, Uri, …). behaviour follows vscode.d.ts
// closely enough for extensions that construct and compare them.
import * as path from "node:path";

export class Position {
  constructor(readonly line: number, readonly character: number) {
    if (line < 0 || character < 0) throw new Error("Illegal argument: line and character must be >= 0");
  }
  isBefore(o: Position) { return this.line < o.line || (this.line === o.line && this.character < o.character); }
  isBeforeOrEqual(o: Position) { return this.isBefore(o) || this.isEqual(o); }
  isAfter(o: Position) { return !this.isBeforeOrEqual(o); }
  isAfterOrEqual(o: Position) { return !this.isBefore(o); }
  isEqual(o: Position) { return this.line === o.line && this.character === o.character; }
  compareTo(o: Position) { return this.isBefore(o) ? -1 : this.isEqual(o) ? 0 : 1; }
  translate(a?: number | { lineDelta?: number; characterDelta?: number }, b = 0) {
    if (typeof a === "object") return new Position(this.line + (a.lineDelta ?? 0), this.character + (a.characterDelta ?? 0));
    return new Position(this.line + (a ?? 0), this.character + b);
  }
  with(a?: number | { line?: number; character?: number }, b?: number) {
    if (typeof a === "object") return new Position(a.line ?? this.line, a.character ?? this.character);
    return new Position(a ?? this.line, b ?? this.character);
  }
  toJSON() { return { line: this.line, character: this.character }; }
}

export class Range {
  readonly start: Position;
  readonly end: Position;
  constructor(a: Position | number, b: Position | number, c?: number, d?: number) {
    let s: Position, e: Position;
    if (typeof a === "number") { s = new Position(a, b as number); e = new Position(c!, d!); }
    else { s = a; e = b as Position; }
    if (e.isBefore(s)) [s, e] = [e, s];
    this.start = s; this.end = e;
  }
  get isEmpty() { return this.start.isEqual(this.end); }
  get isSingleLine() { return this.start.line === this.end.line; }
  contains(x: Position | Range): boolean {
    if (x instanceof Range) return this.contains(x.start) && this.contains(x.end);
    return x.isAfterOrEqual(this.start) && x.isBeforeOrEqual(this.end);
  }
  isEqual(o: Range) { return this.start.isEqual(o.start) && this.end.isEqual(o.end); }
  intersection(o: Range) {
    const s = this.start.isAfter(o.start) ? this.start : o.start;
    const e = this.end.isBefore(o.end) ? this.end : o.end;
    return s.isAfter(e) ? undefined : new Range(s, e);
  }
  union(o: Range) {
    return new Range(this.start.isBefore(o.start) ? this.start : o.start, this.end.isAfter(o.end) ? this.end : o.end);
  }
  with(a?: Position | { start?: Position; end?: Position }, b?: Position) {
    if (a && !(a instanceof Position)) return new Range(a.start ?? this.start, a.end ?? this.end);
    return new Range((a as Position) ?? this.start, b ?? this.end);
  }
  toJSON() { return { start: this.start, end: this.end }; }
}

export class Selection extends Range {
  readonly anchor: Position;
  readonly active: Position;
  constructor(a: Position | number, b: Position | number, c?: number, d?: number) {
    const anchor = typeof a === "number" ? new Position(a, b as number) : a;
    const active = typeof a === "number" ? new Position(c!, d!) : (b as Position);
    super(anchor, active);
    this.anchor = anchor; this.active = active;
  }
  get isReversed() { return this.anchor.isAfter(this.active); }
}

export class Uri {
  private constructor(readonly scheme: string, readonly authority: string, readonly path: string, readonly query: string, readonly fragment: string) {}
  static file(p: string) {
    let s = p.replace(/\\/g, "/");
    if (!s.startsWith("/")) s = "/" + s;
    return new Uri("file", "", s, "", "");
  }
  static parse(v: string) {
    const m = /^([a-zA-Z][\w+.-]*):(?:\/\/([^/?#]*))?([^?#]*)(?:\?([^#]*))?(?:#(.*))?$/.exec(v);
    if (!m) return new Uri("file", "", v, "", "");
    return new Uri(m[1], m[2] ?? "", decodeURIComponent(m[3] ?? ""), m[4] ?? "", m[5] ?? "");
  }
  static joinPath(base: Uri, ...parts: string[]) {
    return base.with({ path: path.posix.join(base.path, ...parts) });
  }
  static from(c: { scheme: string; authority?: string; path?: string; query?: string; fragment?: string }) {
    return new Uri(c.scheme, c.authority ?? "", c.path ?? "", c.query ?? "", c.fragment ?? "");
  }
  get fsPath() {
    let p = this.path;
    if (/^\/[a-zA-Z]:/.test(p)) p = p[1].toUpperCase() + p.slice(2);
    return process.platform === "win32" ? p.replace(/\//g, "\\") : p;
  }
  with(c: { scheme?: string; authority?: string; path?: string; query?: string; fragment?: string }) {
    return new Uri(c.scheme ?? this.scheme, c.authority ?? this.authority, c.path ?? this.path, c.query ?? this.query, c.fragment ?? this.fragment);
  }
  toString() {
    const enc = this.path.split("/").map(s => encodeURIComponent(s).replace(/%3A/g, ":")).join("/");
    return `${this.scheme}://${this.authority}${enc}${this.query ? "?" + this.query : ""}${this.fragment ? "#" + this.fragment : ""}`;
  }
  toJSON() { return { scheme: this.scheme, path: this.path, fsPath: this.fsPath, external: this.toString() }; }
}

/** editor paths are "C:/x/y.ts"; this keeps that form the single key everywhere */
export const keyOf = (u: Uri | string) => {
  const p = typeof u === "string" ? u : u.fsPath;
  let k = p.replace(/\\/g, "/");
  if (/^[a-z]:/.test(k)) k = k[0].toUpperCase() + k.slice(1);
  return k;
};

export class Disposable {
  private fn?: () => void;
  constructor(fn: () => void) { this.fn = fn; }
  static from(...ds: { dispose(): any }[]) { return new Disposable(() => ds.forEach(d => d?.dispose?.())); }
  dispose() { this.fn?.(); this.fn = undefined; }
}

export type Event<T> = (listener: (e: T) => any, thisArg?: any, disposables?: Disposable[]) => Disposable;

export class EventEmitter<T> {
  private listeners = new Set<(e: T) => any>();
  readonly event: Event<T> = (l, thisArg, ds) => {
    const fn = thisArg ? l.bind(thisArg) : l;
    this.listeners.add(fn);
    const d = new Disposable(() => this.listeners.delete(fn));
    ds?.push(d);
    return d;
  };
  fire(e: T) {
    for (const l of [...this.listeners]) {
      try { l(e); } catch (err) { console.error("listener failed", err); }
    }
  }
  dispose() { this.listeners.clear(); }
}

export class CancellationTokenSource {
  private emitter = new EventEmitter<void>();
  token = { isCancellationRequested: false, onCancellationRequested: this.emitter.event };
  cancel() { this.token.isCancellationRequested = true; this.emitter.fire(); }
  dispose() { this.emitter.dispose(); }
}

export class TextEdit {
  constructor(public range: Range, public newText: string) {}
  static replace(r: Range, t: string) { return new TextEdit(r, t); }
  static insert(p: Position, t: string) { return new TextEdit(new Range(p, p), t); }
  static delete(r: Range) { return new TextEdit(r, ""); }
}

export class WorkspaceEdit {
  private map = new Map<string, { uri: Uri; edits: TextEdit[] }>();
  private bucket(uri: Uri) {
    const k = keyOf(uri);
    if (!this.map.has(k)) this.map.set(k, { uri, edits: [] });
    return this.map.get(k)!.edits;
  }
  replace(uri: Uri, range: Range, text: string) { this.bucket(uri).push(new TextEdit(range, text)); }
  insert(uri: Uri, pos: Position, text: string) { this.bucket(uri).push(TextEdit.insert(pos, text)); }
  delete(uri: Uri, range: Range) { this.bucket(uri).push(TextEdit.delete(range)); }
  set(uri: Uri, edits: TextEdit[]) { this.bucket(uri).splice(0, Infinity, ...edits); }
  has(uri: Uri) { return this.map.has(keyOf(uri)); }
  get(uri: Uri) { return this.map.get(keyOf(uri))?.edits ?? []; }
  entries(): [Uri, TextEdit[]][] { return [...this.map.values()].map(v => [v.uri, v.edits]); }
  get size() { return this.map.size; }
}

export class SnippetString {
  constructor(public value = "") {}
  appendText(s: string) { this.value += s.replace(/[$}\\]/g, "\\$&"); return this; }
  appendPlaceholder(s: string, n = 1) { this.value += `\${${n}:${s}}`; return this; }
  appendTabstop(n = 0) { this.value += `$${n}`; return this; }
  appendVariable(name: string, def: string) { this.value += `\${${name}:${def}}`; return this; }
}

export class MarkdownString {
  constructor(public value = "", public supportThemeIcons = false) {}
  isTrusted?: boolean;
  appendText(s: string) { this.value += s.replace(/[\\`*_{}[\]()#+\-.!]/g, "\\$&"); return this; }
  appendMarkdown(s: string) { this.value += s; return this; }
  appendCodeblock(code: string, lang = "") { this.value += "\n```" + lang + "\n" + code + "\n```\n"; return this; }
}

export enum CompletionItemKind { Text, Method, Function, Constructor, Field, Variable, Class, Interface, Module, Property, Unit, Value, Enum, Keyword, Snippet, Color, File, Reference, Folder, EnumMember, Constant, Struct, Event, Operator, TypeParameter, User, Issue }
export class CompletionItem {
  detail?: string; documentation?: string | MarkdownString; insertText?: string | SnippetString; sortText?: string; filterText?: string; range?: Range; command?: any;
  constructor(public label: string | { label: string; description?: string; detail?: string }, public kind?: CompletionItemKind) {}
}
export class CompletionList { constructor(public items: CompletionItem[] = [], public isIncomplete = false) {} }
export class Hover { contents: (MarkdownString | string)[]; constructor(c: any, public range?: Range) { this.contents = Array.isArray(c) ? c : [c]; } }
export class Location { constructor(public uri: Uri, public range: Range | Position) {} }

export enum DiagnosticSeverity { Error, Warning, Information, Hint }
export class Diagnostic {
  source?: string; code?: string | number; tags?: number[]; relatedInformation?: any[];
  constructor(public range: Range, public message: string, public severity = DiagnosticSeverity.Error) {}
}

export enum StatusBarAlignment { Left = 1, Right = 2 }
export enum ConfigurationTarget { Global = 1, Workspace = 2, WorkspaceFolder = 3 }
export enum EndOfLine { LF = 1, CRLF = 2 }
export enum ViewColumn { Active = -1, Beside = -2, One = 1, Two = 2, Three = 3 }
export enum TextEditorRevealType { Default, InCenter, InCenterIfOutsideViewport, AtTop }
export enum ProgressLocation { SourceControl = 1, Window = 10, Notification = 15 }
export enum ExtensionMode { Production = 1, Development = 2, Test = 3 }
export enum FileType { Unknown = 0, File = 1, Directory = 2, SymbolicLink = 64 }
export enum TextEditorCursorStyle { Line = 1, Block = 2, Underline = 3 }
export enum OverviewRulerLane { Left = 1, Center = 2, Right = 4, Full = 7 }
export enum DecorationRangeBehavior { OpenOpen, ClosedClosed, OpenClosed, ClosedOpen }
export enum TreeItemCollapsibleState { None, Collapsed, Expanded }
export enum QuickPickItemKind { Separator = -1, Default = 0 }
export enum DiagnosticTag { Unnecessary = 1, Deprecated = 2 }
export enum IndentAction { None, Indent, IndentOutdent, Outdent }
export enum SymbolKind { File, Module, Namespace, Package, Class, Method, Property, Field, Constructor, Enum, Interface, Function, Variable, Constant, String, Number, Boolean, Array, Object, Key, Null, EnumMember, Struct, Event, Operator, TypeParameter }

export class ThemeColor { constructor(public id: string) {} }
export class ThemeIcon { static File = new ThemeIcon("file"); static Folder = new ThemeIcon("folder"); constructor(public id: string, public color?: ThemeColor) {} }
export class TreeItem { constructor(public label: any, public collapsibleState?: TreeItemCollapsibleState) {} }
export class RelativePattern { constructor(public base: any, public pattern: string) {} }
export class CodeAction { constructor(public title: string, public kind?: any) {} }
export class CodeActionKind {
  static Empty = new CodeActionKind(""); static QuickFix = new CodeActionKind("quickfix"); static Refactor = new CodeActionKind("refactor");
  static Source = new CodeActionKind("source"); static SourceOrganizeImports = new CodeActionKind("source.organizeImports");
  constructor(public value: string) {}
  append(p: string) { return new CodeActionKind(this.value ? this.value + "." + p : p); }
}
