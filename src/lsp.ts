// language features in the editor: completion, hover, diagnostics, go to definition, format.
// sources are the rust lsp client (servers from settings) and providers that extensions
// registered in the extension host. both answer in lsp-ish shapes.
import { type CompletionContext, type CompletionResult, type Completion, snippetCompletion } from "@codemirror/autocomplete";
import { hoverTooltip, type EditorView } from "@codemirror/view";
import { setDiagnostics, type Diagnostic } from "@codemirror/lint";
import type { EditorState, Text } from "@codemirror/state";
import { invoke, listen } from "./ipc";
import { bus, esc, run, settings, state } from "./core";
import { hostRequest, hostProviders } from "./exthost";
import { snippetsFor, toTemplate } from "./snippets";
import { log } from "./ui/output";
import { setLspStatus } from "./ui/pages";
import { toast } from "./ui/overlays";

// servers glyph knows how to start without any setup. "npm" ones can be installed from the
// settings page into ~/.glyph/servers; the others come with their toolchain (rustup, go, llvm).
// settings "lsp.servers" overrides or extends this per language.
type ServerConf = { command: string; args?: string[]; npm?: string[]; via?: string };
export const CATALOG: Record<string, ServerConf> = {
  typescript: { command: "typescript-language-server", args: ["--stdio"], npm: ["typescript", "typescript-language-server"] },
  javascript: { command: "typescript-language-server", args: ["--stdio"], npm: ["typescript", "typescript-language-server"] },
  typescriptreact: { command: "typescript-language-server", args: ["--stdio"], npm: ["typescript", "typescript-language-server"] },
  javascriptreact: { command: "typescript-language-server", args: ["--stdio"], npm: ["typescript", "typescript-language-server"] },
  html: { command: "vscode-html-language-server", args: ["--stdio"], npm: ["vscode-langservers-extracted"] },
  css: { command: "vscode-css-language-server", args: ["--stdio"], npm: ["vscode-langservers-extracted"] },
  scss: { command: "vscode-css-language-server", args: ["--stdio"], npm: ["vscode-langservers-extracted"] },
  less: { command: "vscode-css-language-server", args: ["--stdio"], npm: ["vscode-langservers-extracted"] },
  json: { command: "vscode-json-language-server", args: ["--stdio"], npm: ["vscode-langservers-extracted"] },
  jsonc: { command: "vscode-json-language-server", args: ["--stdio"], npm: ["vscode-langservers-extracted"] },
  python: { command: "pyright-langserver", args: ["--stdio"], npm: ["pyright"] },
  yaml: { command: "yaml-language-server", args: ["--stdio"], npm: ["yaml-language-server"] },
  shellscript: { command: "bash-language-server", args: ["start"], npm: ["bash-language-server"] },
  rust: { command: "rust-analyzer", via: "rustup component add rust-analyzer" },
  go: { command: "gopls", via: "go install golang.org/x/tools/gopls@latest" },
  c: { command: "clangd", via: "llvm / winget install LLVM.LLVM" },
  cpp: { command: "clangd", via: "llvm / winget install LLVM.LLVM" },
};
export const serverConf = (language: string): ServerConf | undefined =>
  settings.get<Record<string, ServerConf>>("lsp.servers", {})[language] ?? CATALOG[language];

const nagged = new Set<string>();
/** one row per distinct server, for the settings page */
export async function lspStatus() {
  const rows = new Map<string, { langs: string[]; cmd: string; install?: string; via?: string }>();
  const langs = new Set([...Object.keys(CATALOG), ...Object.keys(settings.get<Record<string, ServerConf>>("lsp.servers", {}))]);
  for (const l of langs) {
    const c = serverConf(l);
    if (!c?.command) continue;
    const r = rows.get(c.command);
    if (r) r.langs.push(l);
    else rows.set(c.command, { langs: [l], cmd: [c.command, ...(c.args ?? [])].join(" "), install: c.npm?.join(" "), via: c.via });
  }
  const list = [...rows.values()];
  const [found, dir] = await invoke<[boolean[], string]>("lsp_which", { commands: list.map(r => r.cmd.split(" ")[0]) }).catch(() => [list.map(() => false), ""] as [boolean[], string]);
  serversDir = dir;
  return list.map((r, i) => ({ lang: r.langs[0], label: r.langs.slice(0, 2).join(", ") + (r.langs.length > 2 ? " …" : ""), cmd: r.cmd, install: r.install, via: r.via, found: found[i] }));
}
let serversDir = "";
bus.on("lsp:status", async () => { setLspStatus(await lspStatus()); bus.emit("lsp:status:done"); });
bus.on("lsp:install", async (lang: string) => {
  const c = serverConf(lang);
  if (!c?.npm) return;
  if (!serversDir) await lspStatus();
  await run("glyph.terminal.run", `npm install --prefix "${serversDir}" --no-fund --no-audit ${c.npm.join(" ")}`);
  toast("installing in the terminal. open a file of that language again when npm is done", "info", 6000);
  for (const [l, st] of servers) if (st === "failed" && serverConf(l)?.command === c.command) servers.delete(l);
});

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
  const conf = serverConf(language);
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
    if (!nagged.has(conf.command)) {
      nagged.add(conf.command);
      toast(conf.npm ? `no ${language} language server yet. settings → language servers → install` : `${conf.command} not found${conf.via ? ` (${conf.via})` : ""}`, "warn", 6000);
    }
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
    if (ctx.aborted) return null;
    if (word && word.to - word.from >= 2 && settings.get("editor.wordBasedSuggestions", true)) {
      const have = new Set(options.map(o => o.label));
      const cur = ctx.state.sliceDoc(word.from, word.to);
      for (const w of wordsIn(ctx.state)) if (w !== cur && !have.has(w)) options.push({ label: w, type: "text", boost: -20 });
    }
    if (!options.length) return null;
    return { from, options, validFor: /^[\w$-]*$/ };
  };
}

// words of the open file for "suggest words" (cached per document state)
const wordCache = new WeakMap<Text, string[]>();
function wordsIn(st: EditorState): string[] {
  const doc = st.doc;
  let w = wordCache.get(doc);
  if (w) return w;
  const set = new Set<string>();
  const text = doc.length > 400_000 ? doc.sliceString(0, 400_000) : doc.toString();
  for (const m of text.matchAll(/[A-Za-z_$][\w$]{2,}/g)) { set.add(m[0]); if (set.size > 5000) break; }
  w = [...set];
  wordCache.set(doc, w);
  return w;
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
