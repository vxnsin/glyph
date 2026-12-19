// text documents mirrored from the editor. the editor sends codemirror changes with utf-16
// offsets, which is exactly how js strings index, so applying them is a slice.
import { EventEmitter, Position, Range, Uri, keyOf } from "./types";
import { EndOfLine } from "./types";

export class TextLine {
  constructor(readonly lineNumber: number, readonly text: string, private start: number) {}
  get range() { return new Range(this.lineNumber, 0, this.lineNumber, this.text.length); }
  get rangeIncludingLineBreak() { return new Range(this.lineNumber, 0, this.lineNumber + 1, 0); }
  get firstNonWhitespaceCharacterIndex() { const m = /\S/.exec(this.text); return m ? m.index : this.text.length; }
  get isEmptyOrWhitespace() { return this.text.trim().length === 0; }
}

export class TextDocument {
  private lineStarts: number[] = [0];
  isClosed = false;
  isUntitled = false;
  readonly eol = EndOfLine.LF;
  savedVersion: number;

  constructor(readonly uri: Uri, public languageId: string, public version: number, private text: string) {
    this.index();
    this.savedVersion = version;
  }
  get fileName() { return this.uri.fsPath; }
  get isDirty() { return this.version !== this.savedVersion; }
  get lineCount() { return this.lineStarts.length; }
  get key() { return keyOf(this.uri); }

  private index() {
    this.lineStarts = [0];
    for (let i = 0; i < this.text.length; i++) if (this.text.charCodeAt(i) === 10) this.lineStarts.push(i + 1);
  }
  /** internal: applies editor changes */
  _apply(changes: { from: number; to: number; insert: string }[], version: number) {
    for (const c of changes) this.text = this.text.slice(0, c.from) + c.insert + this.text.slice(c.to);
    this.index();
    this.version = version;
  }
  _setText(t: string) { this.text = t; this.index(); }

  getText(r?: Range) {
    if (!r) return this.text;
    const v = this.validateRange(r);
    return this.text.slice(this.offsetAt(v.start), this.offsetAt(v.end));
  }
  lineAt(x: number | Position) {
    const n = typeof x === "number" ? x : x.line;
    if (n < 0 || n >= this.lineCount) throw new Error(`Illegal value for line: ${n}`);
    const s = this.lineStarts[n];
    const e = n + 1 < this.lineCount ? this.lineStarts[n + 1] - 1 : this.text.length;
    return new TextLine(n, this.text.slice(s, e), s);
  }
  offsetAt(p: Position) {
    const v = this.validatePosition(p);
    return this.lineStarts[v.line] + v.character;
  }
  positionAt(off: number) {
    off = Math.max(0, Math.min(off, this.text.length));
    let lo = 0, hi = this.lineStarts.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (this.lineStarts[mid] <= off) lo = mid; else hi = mid - 1; }
    return new Position(lo, off - this.lineStarts[lo]);
  }
  validatePosition(p: Position) {
    const line = Math.max(0, Math.min(p.line, this.lineCount - 1));
    const len = this.lineAt(line).text.length;
    return new Position(line, Math.max(0, Math.min(p.character, len)));
  }
  validateRange(r: Range) { return new Range(this.validatePosition(r.start), this.validatePosition(r.end)); }
  getWordRangeAtPosition(p: Position, re?: RegExp) {
    const line = this.lineAt(p.line).text;
    const rx = new RegExp(re ? re.source : "(-?\\d*\\.\\d\\w*)|([^\\`\\~\\!\\@\\#\\$\\%\\^\\&\\*\\(\\)\\-\\=\\+\\[\\{\\]\\}\\\\\\|\\;\\:\\'\\\"\\,\\.\\<\\>\\/\\?\\s]+)", (re?.flags ?? "").replace("g", "") + "g");
    let m: RegExpExecArray | null;
    while ((m = rx.exec(line))) {
      if (m[0].length === 0) { rx.lastIndex++; continue; }
      if (m.index <= p.character && p.character <= m.index + m[0].length) return new Range(p.line, m.index, p.line, m.index + m[0].length);
    }
    return undefined;
  }
  async save() { return true; }
}

export const docs = new Map<string, TextDocument>();

export const onDidOpen = new EventEmitter<TextDocument>();
export const onDidClose = new EventEmitter<TextDocument>();
export const onDidSave = new EventEmitter<TextDocument>();
export const onDidChange = new EventEmitter<{ document: TextDocument; contentChanges: any[]; reason?: number }>();
