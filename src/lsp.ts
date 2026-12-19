// language features in the editor: completion, hover, diagnostics, go to definition, format.
// sources are the rust lsp client (servers from settings) and providers that extensions
// registered in the extension host. both answer in lsp-ish shapes.
import { type CompletionContext, type CompletionResult, type Completion, snippetCompletion } from "@codemirror/autocomplete";
import { hoverTooltip, type EditorView } from "@codemirror/view";
import { setDiagnostics, type Diagnostic } from "@codemirror/lint";
import type { EditorState, Text } from "@codemirror/state";
import { invoke, listen } from "./ipc";
import { bus, esc, settings, state } from "./core";
import { hostRequest, hostProviders } from "./exthost";
import { snippetsFor, toTemplate } from "./snippets";
import { log } from "./ui/output";

type LspPos = { line: number; character: number };
type LspRange = { start: LspPos; end: LspPos };

export const servers = new Map<string, "starting" | "running" | "failed">();

export function posToLsp(doc: Text, pos: number): LspPos {
  const l = doc.lineAt(pos);
  return { line: l.number - 1, character: pos - l.from };
}
export function lspToPos(doc: Text, p: LspPos): number {
  const n = Math.min(Math.max(p.line + 1, 1), doc.lines);
  const l = doc.line(n);
  return Math.min(l.from + p.character, l.to);
}

export async function ensureServer(language: string) {
  if (servers.has(language)) return;
  const conf = settings.get<Record<string, { command: string; args?: string[] }>>("lsp.servers", {})[language];
  if (!conf?.command) return;
  servers.set(language, "starting");
  bus.emit("lsp", null);
  try {
    await invoke("lsp_start", { language, command: conf.command, args: conf.args ?? [], root: state.root || null });
    servers.set(language, "running");
    log("lsp", `${conf.command} started for ${language}`);
  } catch (e) {
    servers.set(language, "failed");
    log("lsp", `${language}: ${e}`, "warn");
  }
  bus.emit("lsp", null);
}

const running = (lang: string) => servers.get(lang) === "running";
const req = (language: string, method: string, params: unknown) => invoke<any>("lsp_request", { language, method, params });
const docId = async (path: string) => ({ uri: await invoke<string>("uri_of", { path }) });

// ---------- completion ----------
const KIND: Record<number, string> = { 2: "method", 3: "function", 4: "function", 5: "property", 6: "variable", 7: "class", 8: "interface", 9: "namespace", 10: "property", 13: "enum", 14: "keyword", 15: "text", 21: "constant", 22: "class", 25: "type" };

function lspItem(it: any, doc: Text, wordFrom: number): Completion & { _from?: number } {
  const edit = it.textEdit;
  const text = edit?.newText ?? it.insertText ?? it.label;
  const snippet = it.insertTextFormat === 2;
  const doc_ = typeof it.documentation === "string" ? it.documentation : it.documentation?.value;
  const base: Completion = { label: it.label, detail: it.detail, info: doc_ || undefined, type: KIND[it.kind] ?? "text", boost: it.preselect ? 5 : 0 };
  const range: LspRange | undefined = edit?.range ?? edit?.replace;
  const from = range ? lspToPos(doc, range.start) : wordFrom;
  if (snippet) return { ...snippetCompletion(toTemplate(text), base), _from: from };
  return { ...base, apply: text, _from: from };
}

export function completionSource(path: () => string, language: () => string) {
  return async (ctx: CompletionContext): Promise<CompletionResult | null> => {
    const word = ctx.matchBefore(/[\w$-]*$/);
    const prevChar = ctx.state.sliceDoc(ctx.pos - 1, ctx.pos);
    const trigger = /[.:<"'/@]/.test(prevChar) ? prevChar : undefined;
    if (!ctx.explicit && (!word || word.from === word.to) && !trigger) return null;
    const lang = language(), p = path(), from = word ? word.from : ctx.pos;
    const position = posToLsp(ctx.state.doc, ctx.pos);
    const options: Completion[] = [];
    const jobs: Promise<void>[] = [];
    if (running(lang)) jobs.push((async () => {
      try {
        const r = await req(lang, "textDocument/completion", { textDocument: await docId(p), position, context: trigger ? { triggerKind: 2, triggerCharacter: trigger } : { triggerKind: 1 } });
        const items = Array.isArray(r) ? r : r?.items ?? [];
        for (const it of items.slice(0, 400)) {
          const c = lspItem(it, ctx.state.doc, from);
          // codemirror wants one `from` per result; items with other ranges are rare enough to drop
          if (c._from === from) { delete c._from; options.push(c); }
        }
      } catch {}
    })());
    if (hostProviders.completion) jobs.push((async () => {
      try {
        const items: any[] = await hostRequest("provider/completion", { path: p, position, triggerCharacter: trigger });
        for (const it of items) {
          const base: Completion = { label: it.label, detail: it.detail, info: it.documentation || undefined, type: KIND[(it.kind ?? 0) + 1] ?? "text" };
          options.push(it.snippet != null ? snippetCompletion(toTemplate(it.snippet, p), base) : { ...base, apply: it.text ?? it.label });
        }
      } catch {}
    })());
    jobs.push(snippetsFor(lang, p).then(s => { if (word && word.from !== word.to) options.push(...s); }));
    await Promise.all(jobs);
    if (!options.length || ctx.aborted) return null;
    return { from, options, validFor: /^[\w$-]*$/ };
  };
}

// ---------- hover ----------
function mdToHtml(md: string) {
  const parts = md.split(/```(\w*)\n([\s\S]*?)```/g);
  let html = "";
  for (let i = 0; i < parts.length; i++) {
    if (i % 3 === 0) html += esc(parts[i]).replace(/`([^`]+)`/g, "<b>$1</b>").replace(/\n{2,}/g, "<br><br>").replace(/^---$/gm, "<hr>");
    else if (i % 3 === 2) html += `<pre>${esc(parts[i].replace(/\n$/, ""))}</pre>`;
  }
  return html;
}

export function hover(path: () => string, language: () => string) {
  return hoverTooltip(async (view, pos) => {
    const lang = language(), p = path();
    const position = posToLsp(view.state.doc, pos);
    const texts: string[] = [];
    if (running(lang)) {
      try {
        const r = await req(lang, "textDocument/hover", { textDocument: await docId(p), position });
        const c = r?.contents;
        const one = (x: any) => (typeof x === "string" ? x : x?.language ? "```" + x.language + "\n" + x.value + "\n```" : x?.value ?? "");
        const t = Array.isArray(c) ? c.map(one).join("\n\n") : one(c);
        if (t.trim()) texts.push(t);
      } catch {}
    }
    if (hostProviders.hover) {
      try { const t = await hostRequest("provider/hover", { path: p, position }); if (t) texts.push(t); } catch {}
    }
    if (!texts.length) return null;
    return {
      pos, above: true,
      create() { const dom = document.createElement("div"); dom.className = "cm-tooltip-hover"; dom.innerHTML = mdToHtml(texts.join("\n\n---\n\n")); return { dom }; },
    };
  }, { hoverTime: 450 });
}

// ---------- diagnostics ----------
type Diag = { range: LspRange; message: string; severity?: number; source?: string };
/** path -> owner -> list */
export const diagnostics = new Map<string, Map<string, Diag[]>>();
const SEV: Record<number, Diagnostic["severity"]> = { 1: "error", 2: "warning", 3: "info", 4: "hint" };

export function setDiags(path: string, owner: string, list: Diag[]) {
  if (!diagnostics.has(path)) diagnostics.set(path, new Map());
  diagnostics.get(path)!.set(owner, list);
  bus.emit("diagnostics", path);
}
export function diagnosticsFor(path: string, st: EditorState): Diagnostic[] {
  const all = [...(diagnostics.get(path)?.values() ?? [])].flat();
  return all.map(d => {
    const from = lspToPos(st.doc, d.range.start), to = Math.max(from, lspToPos(st.doc, d.range.end));
    return { from, to, message: d.message, severity: SEV[d.severity ?? 1] ?? "error", source: d.source };
  });
}
export function pushDiagnostics(view: EditorView, path: string) {
  view.dispatch(setDiagnostics(view.state, diagnosticsFor(path, view.state)));
}

listen<any>("lsp://diagnostics", p => {
  // extension host severities are 0-based (vscode.DiagnosticSeverity), lsp's are 1-based
  setDiags(p.path, `lsp:${p.language}`, p.diagnostics ?? []);
});
listen<{ language: string; line: string }>("lsp://log", p => log("lsp", `[${p.language}] ${p.line}`, "dim"));
listen<string>("lsp://exit", lang => { servers.set(lang, "failed"); log("lsp", `${lang} server exited`, "warn"); bus.emit("lsp", null); });

// ---------- definition, formatting ----------
export async function definition(path: string, language: string, st: EditorState, pos: number): Promise<{ path: string; range: LspRange } | null> {
  const position = posToLsp(st.doc, pos);
  if (running(language)) {
    try {
      const r = await req(language, "textDocument/definition", { textDocument: await docId(path), position });
      const loc = Array.isArray(r) ? r[0] : r;
      if (loc) {
        const uri: string = loc.uri ?? loc.targetUri;
        const range: LspRange = loc.range ?? loc.targetSelectionRange ?? loc.targetRange;
        let p = decodeURIComponent(uri.replace(/^file:\/\//, ""));
        if (/^\/[a-zA-Z]:/.test(p)) p = p[1].toUpperCase() + p.slice(2);
        return { path: p, range };
      }
    } catch {}
  }
  if (hostProviders.definition) {
    try { return await hostRequest("provider/definition", { path, position }); } catch {}
  }
  return null;
}

export async function formatEdits(path: string, language: string): Promise<{ range: LspRange; text: string }[] | null> {
  const options = { tabSize: settings.get("editor.tabSize", 4), insertSpaces: true };
  if (running(language)) {
    try {
      const r = await req(language, "textDocument/formatting", { textDocument: await docId(path), options });
      if (r?.length) return r.map((e: any) => ({ range: e.range, text: e.newText }));
    } catch {}
  }
  if (hostProviders.formatting) {
    try { return await hostRequest("provider/format", { path, options }); } catch {}
  }
  return null;
}
