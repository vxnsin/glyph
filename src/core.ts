// shared state, a tiny event bus, the command registry and the settings file.
import { parse as parseJsonc, modify, applyEdits } from "jsonc-parser";
import { invoke } from "./ipc";
import type { EditorState } from "@codemirror/state";

export const APP = { name: "glyph", version: "0.1.0" };

// ---------- events ----------
type Fn = (p?: any) => void;
const subs = new Map<string, Set<Fn>>();
export const bus = {
  on(ev: string, fn: Fn) { if (!subs.has(ev)) subs.set(ev, new Set()); subs.get(ev)!.add(fn); return () => subs.get(ev)!.delete(fn); },
  emit(ev: string, p?: any) { subs.get(ev)?.forEach(f => { try { f(p); } catch (e) { console.error(ev, e); } }); },
};

// ---------- open documents ----------
export type Doc = {
  path: string;
  name: string;
  language: string;
  state: EditorState;
  dirty: boolean;
  /** the text as last saved, to drop the dirty flag when an undo gets back to it */
  savedText: string;
};
export const state = {
  root: "" as string,
  docs: new Map<string, Doc>(),
  order: [] as string[],
  active: "" as string,
};

export const basename = (p: string) => p.replace(/\/+$/, "").split("/").pop() ?? p;
export const dirname = (p: string) => p.replace(/\/[^/]*$/, "");
export const rel = (p: string) => (state.root && p.startsWith(state.root + "/") ? p.slice(state.root.length + 1) : p);
export const esc = (s: unknown) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// ---------- context keys (for `when` clauses) ----------
export const context = new Map<string, unknown>([["isWindows", navigator.userAgent.includes("Windows")], ["isMac", navigator.userAgent.includes("Mac")], ["isLinux", navigator.userAgent.includes("Linux")]]);

/** evaluates the common subset of vscode `when` clauses: ! && || == != =~ and bare keys */
export function when(expr: string | undefined, extra: Record<string, unknown> = {}): boolean {
  if (!expr) return true;
  const val = (k: string): unknown => (k in extra ? extra[k] : context.get(k));
  const atom = (s: string): boolean => {
    s = s.trim();
    if (!s) return true;
    if (s.startsWith("!")) return !atom(s.slice(1));
    let m = /^(\S+)\s*(==|!=)\s*(.+)$/.exec(s);
    if (m) { const v = String(val(m[1]) ?? ""); const r = m[3].trim().replace(/^'(.*)'$/, "$1"); return m[2] === "==" ? v === r : v !== r; }
    m = /^(\S+)\s*=~\s*\/(.*)\/([a-z]*)$/.exec(s);
    if (m) { try { return new RegExp(m[2], m[3]).test(String(val(m[1]) ?? "")); } catch { return false; } }
    if (s === "true") return true;
    if (s === "false") return false;
    return !!val(s);
  };
  return expr.split("||").some(part => part.split("&&").every(atom));
}

// ---------- commands ----------
export type Command = { id: string; title: string; category?: string; key?: string; when?: string; run: (...args: any[]) => unknown; source?: string; /** internal: callable, but not listed in the palette */ hidden?: boolean };
export const commands = new Map<string, Command>();
export function command(c: Command) { commands.set(c.id, c); }
export async function run(id: string, ...args: any[]) {
  const c = commands.get(id);
  if (!c) throw new Error(`command not found: ${id}`);
  return c.run(...args);
}

/** "ctrl+shift+p" -> normalised form used for lookups */
export function normKey(k: string) {
  return k.toLowerCase().split(/\s+/)[0].split("+").map(p => (p === "cmd" || p === "meta" ? "ctrl" : p)).sort((a, b) => order(a) - order(b) || a.localeCompare(b)).join("+");
}
const order = (p: string) => ["ctrl", "shift", "alt"].indexOf(p) + 1 || 9;
export function eventKey(e: KeyboardEvent) {
  const parts: string[] = [];
  if (e.ctrlKey || e.metaKey) parts.push("ctrl");
  if (e.shiftKey) parts.push("shift");
  if (e.altKey) parts.push("alt");
  let k = e.key.toLowerCase();
  if (e.code.startsWith("Key")) k = e.code.slice(3).toLowerCase();
  else if (e.code.startsWith("Digit")) k = e.code.slice(5);
  else if (e.code === "Backquote") k = "`";
  else if (k === " ") k = "space";
  else if (k === "arrowup") k = "up"; else if (k === "arrowdown") k = "down"; else if (k === "arrowleft") k = "left"; else if (k === "arrowright") k = "right";
  else if (k === "escape") k = "escape";
  parts.push(k);
  return normKey(parts.join("+"));
}
/** keys are shown lowercase, the way the website writes them */
export const prettyKey = (k?: string) => (k ? k.toLowerCase() : "");

// ---------- settings ----------
const DEFAULT_SETTINGS = `// glyph settings. same keys as vscode where it makes sense.
// extensions read their own keys from here too, e.g. "sortLines.filterBlankLines": true
{
  "workbench.colorTheme": "glyph crimson",
  "editor.fontSize": 13,
  "editor.tabSize": 4,
  "editor.wordWrap": "off",
  "workbench.asciiBackground": true,
  "terminal.integrated.shell": "",
  // language servers: started when a file of that language opens, if the command is on PATH
  "lsp.servers": {
    "rust": { "command": "rust-analyzer", "args": [] },
    "typescript": { "command": "typescript-language-server", "args": ["--stdio"] },
    "javascript": { "command": "typescript-language-server", "args": ["--stdio"] },
    "python": { "command": "pylsp", "args": [] },
    "go": { "command": "gopls", "args": [] }
  }
}
`;
export const settings = {
  path: "",
  text: "",
  values: {} as Record<string, any>,
  async load() {
    const [p, t] = await invoke<[string, string]>("settings_read");
    this.path = p;
    this.text = t || DEFAULT_SETTINGS;
    if (!t) await invoke("settings_write", { text: this.text }).catch(() => {});
    this.values = parseJsonc(this.text) ?? {};
  },
  get<T = any>(key: string, def?: T): T {
    return (key in this.values ? this.values[key] : def) as T;
  },
  async set(key: string, value: unknown) {
    const edits = modify(this.text, [key], value, { formattingOptions: { insertSpaces: true, tabSize: 2 } });
    this.text = applyEdits(this.text, edits);
    this.values = parseJsonc(this.text) ?? {};
    await invoke("settings_write", { text: this.text });
    bus.emit("settings", this.values);
  },
  /** re-read after the settings file was edited in the editor */
  reload(text: string) {
    this.text = text;
    this.values = parseJsonc(text) ?? {};
    bus.emit("settings", this.values);
  },
};
