// glyph extension host. started by the rust core as `node host.js`, talks json lines on stdio.
import "./rpc";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import Module from "node:module";
import { log, notify, onNotify, onRequest } from "./rpc";
import * as api from "./api";
import { Disposable, MarkdownString, Position, Range, SnippetString, Uri, keyOf } from "./types";
import { TextDocument, docs, onDidChange, onDidClose, onDidOpen, onDidSave } from "./documents";

type Ext = { id: string; path: string; manifest: any };

const vscode = api.buildApi();

// make require("vscode") resolve to our api, for every extension
const M = Module as any;
const origResolve = M._resolveFilename;
M._resolveFilename = function (request: string, ...rest: any[]) {
  if (request === "vscode") return "vscode";
  return origResolve.call(this, request, ...rest);
};
const apis = new Map<string, any>();
function apiOf(file?: string) {
  const at = file && path.resolve(file).toLowerCase();
  const e = at && [...exts.values()].find(x => at.startsWith(path.resolve(x.path).toLowerCase() + path.sep));
  if (!e) return vscode;
  if (!apis.has(e.id)) apis.set(e.id, api.apiFor(e.id, vscode));
  return apis.get(e.id);
}
const origLoad = M._load;
M._load = function (request: string, ...rest: any[]) {
  if (request === "vscode") return apiOf(rest[0]?.filename);
  return origLoad.call(this, request, ...rest);
};

const exts = new Map<string, Ext>();
const activating = new Map<string, Promise<void>>();
const failed = new Map<string, string>();
const stateDir = path.join(process.env.GLYPH_HOME || path.join(os.homedir(), ".glyph"), "state");

function memento(file: string) {
  let data: Record<string, any> = {};
  try { data = JSON.parse(fs.readFileSync(file, "utf8")); } catch {}
  return {
    keys: () => Object.keys(data),
    get: (k: string, d?: any) => (k in data ? data[k] : d),
    async update(k: string, v: any) {
      if (v === undefined) delete data[k]; else data[k] = v;
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(data, null, 2));
    },
    setKeysForSync() {},
  };
}

function activationEvents(e: Ext): string[] {
  const ev: string[] = [...(e.manifest.activationEvents ?? [])];
  // since vscode 1.74, contributed commands and languages activate implicitly
  for (const c of e.manifest.contributes?.commands ?? []) ev.push(`onCommand:${c.command}`);
  for (const l of e.manifest.contributes?.languages ?? []) ev.push(`onLanguage:${l.id}`);
  return ev;
}

async function activate(id: string): Promise<void> {
  if (activating.has(id)) return activating.get(id);
  const e = exts.get(id);
  if (!e) return;
  const p = (async () => {
    const lx = api.loaded.get(id)!;
    const main = e.manifest.main;
    if (!main) { lx.isActive = true; return; } // contributions only (themes, grammars, snippets)
    const sub: Disposable[] = [];
    const storage = path.join(stateDir, id);
    const ctx = {
      subscriptions: sub,
      extensionPath: e.path,
      extensionUri: Uri.file(e.path),
      extension: lx,
      extensionMode: vscode.ExtensionMode.Production,
      asAbsolutePath: (rel: string) => path.join(e.path, rel),
      globalState: memento(path.join(storage, "global.json")),
      workspaceState: memento(path.join(storage, "workspace.json")),
      secrets: (() => { const m = new Map<string, string>(); return { get: async (k: string) => m.get(k), store: async (k: string, v: string) => void m.set(k, v), delete: async (k: string) => void m.delete(k), onDidChange: () => new Disposable(() => {}) }; })(),
      storagePath: storage, globalStoragePath: storage, logPath: storage,
      storageUri: Uri.file(storage), globalStorageUri: Uri.file(storage), logUri: Uri.file(storage),
      environmentVariableCollection: { replace() {}, append() {}, prepend() {}, get() {}, forEach() {}, delete() {}, clear() {}, persistent: false, getScoped() { return this; } },
      languageModelAccessInformation: { onDidChange: () => new Disposable(() => {}), canSendRequest: () => undefined },
    };
    const started = Date.now();
    try {
      const mod = require(path.resolve(e.path, main));
      const exports = typeof mod.activate === "function" ? await mod.activate(ctx) : undefined;
      lx.exports = exports;
      lx.isActive = true;
      log("info", `activated ${id} in ${Date.now() - started}ms`);
      notify("ext/activated", { id });
    } catch (err: any) {
      failed.set(id, err?.message ?? String(err));
      log("error", `${id} failed to activate: ${err?.stack ?? err}`);
      notify("ext/failed", { id, error: err?.message ?? String(err) });
    }
  })();
  activating.set(id, p);
  return p;
}

async function fire(event: string) {
  const hits = [...exts.values()].filter(e => {
    const ev = activationEvents(e);
    return ev.includes(event) || ev.includes("*");
  });
  await Promise.all(hits.map(e => activate(e.id)));
}
api.state.activateFor = fire;

function collectDefaults(list: Ext[]) {
  const d: Record<string, any> = {};
  for (const e of list) {
    const conf = e.manifest.contributes?.configuration;
    for (const c of Array.isArray(conf) ? conf : conf ? [conf] : []) {
      for (const [k, v] of Object.entries<any>(c.properties ?? {})) if ("default" in v) d[k] = v.default;
    }
  }
  return d;
}

function languageResolver(list: Ext[]) {
  const byExt = new Map<string, string>(), byName = new Map<string, string>();
  for (const e of list) for (const l of e.manifest.contributes?.languages ?? []) {
    for (const x of l.extensions ?? []) byExt.set(x.toLowerCase(), l.id);
    for (const n of l.filenames ?? []) byName.set(n.toLowerCase(), l.id);
  }
  return (p: string) => {
    const base = path.basename(p).toLowerCase();
    if (byName.has(base)) return byName.get(base)!;
    const dot = base.indexOf(".");
    for (let i = dot; i >= 0 && i < base.length; i = base.indexOf(".", i + 1)) {
      const hit = byExt.get(base.slice(i));
      if (hit) return hit;
    }
    return "plaintext";
  };
}

// ---------- requests from the editor ----------

onRequest("host/init", async (p: { extensions: Ext[]; workspaceFolders: string[]; settings: Record<string, any> }) => {
  exts.clear();
  for (const e of p.extensions) {
    exts.set(e.id, e);
    if (!api.loaded.has(e.id)) {
      api.loaded.set(e.id, {
        id: e.id, extensionPath: e.path, packageJSON: e.manifest, isActive: false, exports: undefined,
        extensionUri: Uri.file(e.path), extensionKind: 1,
        activate: async () => { await activate(e.id); return api.loaded.get(e.id)?.exports; },
      });
    }
  }
  api.state.workspaceFolders = p.workspaceFolders.map(keyOf);
  api.state.settings = p.settings ?? {};
  api.state.defaults = collectDefaults(p.extensions);
  api.setLanguageResolver(languageResolver(p.extensions));
  await fire("*");
  // onStartupFinished shouldn't block the editor's startup
  setTimeout(() => fire("onStartupFinished"), 200);
  if (api.state.workspaceFolders.length) {
    for (const e of p.extensions) for (const ev of activationEvents(e)) {
      if (!ev.startsWith("workspaceContains:")) continue;
      const pat = ev.slice("workspaceContains:".length);
      api.workspace.findFiles(pat, undefined, 1).then(r => { if (r.length) void activate(e.id); });
    }
  }
  return { node: process.version, api: api.VERSION };
});

onRequest("commands/execute", async (p: { command: string; args?: any[] }) => {
  const r = await api.runCommand(p.command, p.args ?? []);
  try { return JSON.parse(JSON.stringify(r ?? null)); } catch { return null; }
});

onRequest("commands/has", (p: { command: string }) => api.hasCommand(p.command));

onRequest("language/activate", async (p: { languageId: string }) => { await fire(`onLanguage:${p.languageId}`); });

onRequest("host/status", () => ({
  extensions: [...exts.keys()].map(id => ({ id, active: !!api.loaded.get(id)?.isActive, error: failed.get(id) })),
  gaps: [...api.gaps.entries()].map(([name, count]) => ({ name, count })),
}));

const docFor = (p: string) => docs.get(keyOf(p));
const posOf = (p: { line: number; character: number }) => new Position(p.line, p.character);
const plainRange = (r?: Range) => r && { start: { line: r.start.line, character: r.start.character }, end: { line: r.end.line, character: r.end.character } };
const mdText = (x: any): string => (x == null ? "" : typeof x === "string" ? x : x instanceof MarkdownString || "value" in x ? (x.language ? "```" + x.language + "\n" + x.value + "\n```" : x.value) : String(x));
const token = { isCancellationRequested: false, onCancellationRequested: () => new Disposable(() => {}) };

function sorted(list: api.Provider[], d: TextDocument) {
  return list.map(p => ({ p, s: api.matchScore(p.selector, d) })).filter(x => x.s > 0).sort((a, b) => b.s - a.s).map(x => x.p);
}

onRequest("provider/completion", async (p: { path: string; position: any; triggerCharacter?: string }) => {
  const d = docFor(p.path);
  if (!d) return [];
  const out: any[] = [];
  for (const pr of sorted(api.providers.completion, d)) {
    try {
      const r = await pr.impl.provideCompletionItems(d, posOf(p.position), token, { triggerKind: p.triggerCharacter ? 1 : 0, triggerCharacter: p.triggerCharacter });
      const items = Array.isArray(r) ? r : r?.items ?? [];
      for (const it of items) {
        const label = typeof it.label === "string" ? it.label : it.label.label;
        const insert = it.insertText instanceof SnippetString ? { snippet: it.insertText.value } : { text: it.insertText ?? label };
        const range = it.range && ("start" in it.range ? it.range : it.range.replacing);
        out.push({ label, kind: it.kind, detail: it.detail, documentation: mdText(it.documentation), sortText: it.sortText, filterText: it.filterText, range: plainRange(range), ...insert });
      }
    } catch (e: any) { log("error", `completion provider: ${e?.message ?? e}`); }
  }
  return out;
});

onRequest("provider/hover", async (p: { path: string; position: any }) => {
  const d = docFor(p.path);
  if (!d) return null;
  const parts: string[] = [];
  for (const pr of sorted(api.providers.hover, d)) {
    try {
      const h = await pr.impl.provideHover(d, posOf(p.position), token);
      if (h) parts.push(...h.contents.map(mdText));
    } catch (e: any) { log("error", `hover provider: ${e?.message ?? e}`); }
  }
  return parts.length ? parts.join("\n\n---\n\n") : null;
});

onRequest("provider/definition", async (p: { path: string; position: any }) => {
  const d = docFor(p.path);
  if (!d) return null;
  for (const pr of sorted(api.providers.definition, d)) {
    const r = await pr.impl.provideDefinition(d, posOf(p.position), token);
    const loc = Array.isArray(r) ? r[0] : r;
    if (loc) {
      const uri = loc.uri ?? loc.targetUri;
      const range = loc.range ?? loc.targetSelectionRange ?? loc.targetRange;
      return { path: keyOf(uri), range: plainRange(range instanceof Position ? new Range(range, range) : range) };
    }
  }
  return null;
});

onRequest("provider/format", async (p: { path: string; options: any }) => {
  const d = docFor(p.path);
  if (!d) return null;
  for (const pr of sorted(api.providers.formatting, d)) {
    const edits = await pr.impl.provideDocumentFormattingEdits(d, p.options ?? { tabSize: 4, insertSpaces: true }, token);
    if (edits?.length) return edits.map((e: any) => ({ range: plainRange(e.range), text: e.newText }));
  }
  return null;
});

onRequest("providers/info", () => ({
  completion: api.providers.completion.map(p => ({ selector: p.selector, triggers: p.triggers ?? [] })),
  hover: api.providers.hover.map(p => p.selector),
  definition: api.providers.definition.map(p => p.selector),
  formatting: api.providers.formatting.map(p => p.selector),
}));

// open vsx: search and download (the core unpacks the vsix)
const OVSX = "https://open-vsx.org/api";
onRequest("openvsx/search", async (p: { query: string; size?: number }) => {
  const r = await fetch(`${OVSX}/-/search?query=${encodeURIComponent(p.query)}&size=${p.size ?? 24}&sortBy=relevance`);
  if (!r.ok) throw new Error(`open vsx: ${r.status}`);
  const j: any = await r.json();
  return (j.extensions ?? []).map((x: any) => ({ namespace: x.namespace, name: x.name, version: x.version, displayName: x.displayName, description: x.description, downloads: x.downloadCount }));
});
onRequest("openvsx/download", async (p: { namespace: string; name: string; version?: string }) => {
  const meta = await fetch(`${OVSX}/${p.namespace}/${p.name}${p.version ? "/" + p.version : ""}`);
  if (!meta.ok) throw new Error(`${p.namespace}.${p.name} not found on open vsx`);
  const j: any = await meta.json();
  const url = j.files?.download;
  if (!url) throw new Error("no download for this extension");
  const bin = await fetch(url);
  if (!bin.ok) throw new Error(`download failed: ${bin.status}`);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "glyph-vsix-"));
  const file = path.join(dir, `${p.namespace}.${p.name}-${j.version}.vsix`);
  fs.writeFileSync(file, Buffer.from(await bin.arrayBuffer()));
  return file.replace(/\\/g, "/");
});

// ---------- notifications from the editor / core ----------

onNotify("doc/open", (p: { path: string; languageId: string; version: number; text: string }) => {
  const key = keyOf(p.path);
  const d = new TextDocument(Uri.file(key), p.languageId, p.version, p.text);
  docs.set(key, d);
  onDidOpen.fire(d);
  fire(`onLanguage:${p.languageId}`);
});
onNotify("doc/change", (p: { path: string; version: number; changes: { from: number; to: number; insert: string }[] }) => {
  const d = docFor(p.path);
  if (!d) return;
  const contentChanges = p.changes.map(c => {
    const range = new Range(d.positionAt(c.from), d.positionAt(c.to));
    return { range, rangeOffset: c.from, rangeLength: c.to - c.from, text: c.insert };
  });
  d._apply(p.changes, p.version);
  onDidChange.fire({ document: d, contentChanges });
});
onNotify("doc/save", (p: { path: string }) => {
  const d = docFor(p.path);
  if (d) { d.savedVersion = d.version; onDidSave.fire(d); }
});
onNotify("doc/close", (p: { path: string }) => {
  const key = keyOf(p.path);
  const d = docs.get(key);
  if (!d) return;
  docs.delete(key);
  d.isClosed = true;
  api.forgetEditor(key);
  onDidClose.fire(d);
});
onNotify("editor/active", (p: { path?: string; selections?: any[] }) => api.setActiveEditor(p.path ? keyOf(p.path) : undefined, p.selections));
onNotify("editor/selection", (p: { path: string; selections: any[] }) => api.setSelections(keyOf(p.path), p.selections));
onNotify("config/changed", (p: { settings: Record<string, any> }) => {
  const before = api.state.settings;
  api.state.settings = p.settings;
  const keys = new Set([...Object.keys(before), ...Object.keys(p.settings)]);
  const changed = [...keys].filter(k => JSON.stringify(before[k]) !== JSON.stringify(p.settings[k]));
  if (changed.length) api.configChanged(changed);
});
onNotify("workspace/folders", (p: { folders: string[] }) => { api.state.workspaceFolders = p.folders.map(keyOf); });

process.on("uncaughtException", e => log("error", `uncaught: ${e?.stack ?? e}`));
process.on("unhandledRejection", e => log("error", `unhandled rejection: ${(e as any)?.stack ?? e}`));

notify("host/ready", { pid: process.pid, node: process.version });
