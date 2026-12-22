// syntax highlighting with the same engine vscode uses: vscode-textmate + oniguruma (wasm).
// grammars come from extensions. tokens become codemirror mark decorations with one css
// class per theme colour, so a theme switch only swaps a stylesheet.
import { Registry, parseRawGrammar, INITIAL, type IGrammar, type StateStack, type IRawTheme } from "vscode-textmate";
import { loadWASM, createOnigScanner, createOnigString } from "vscode-oniguruma";
import wasmUrl from "vscode-oniguruma/release/onig.wasm?url";
import { ViewPlugin, Decoration, type DecorationSet, type EditorView, type ViewUpdate } from "@codemirror/view";
import { RangeSetBuilder, StateEffect, type Extension } from "@codemirror/state";
import { contrib } from "./contrib";
import { esc } from "./core";
import { invoke } from "./ipc";

const onig = (async () => {
  const bin = await fetch(wasmUrl).then(r => r.arrayBuffer());
  await loadWASM(bin);
  return { createOnigScanner: (s: string[]) => createOnigScanner(s), createOnigString: (s: string) => createOnigString(s) };
})();

let registry = makeRegistry();
function makeRegistry() {
  return new Registry({
    onigLib: onig,
    async loadGrammar(scopeName) {
      const g = contrib.grammars.find(x => x.scopeName === scopeName);
      if (!g) return null;
      try {
        const text = await invoke<string>("read_text", { path: g.path });
        return parseRawGrammar(text, g.path);
      } catch (e) {
        console.warn("grammar failed", scopeName, e);
        return null;
      }
    },
    getInjections(scopeName) {
      return contrib.grammars.filter(g => g.injectTo?.includes(scopeName)).map(g => g.scopeName);
    },
  });
}

let currentTheme: IRawTheme = { settings: [] };
const grammarCache = new Map<string, Promise<IGrammar | null>>();

/** call after extensions change: drops loaded grammars */
export function resetGrammars() {
  registry = makeRegistry();
  registry.setTheme(currentTheme);
  grammarCache.clear();
}

export function grammarFor(languageId: string): Promise<IGrammar | null> {
  if (grammarCache.has(languageId)) return grammarCache.get(languageId)!;
  const g = contrib.grammars.find(x => x.language === languageId);
  const p = g
    ? (async () => {
        const ids = [...contrib.languages.keys()];
        const embedded: Record<string, number> = {};
        for (const [scope, lang] of Object.entries(g.embeddedLanguages ?? {})) embedded[scope] = ids.indexOf(lang) + 1;
        return registry.loadGrammarWithConfiguration(g.scopeName, ids.indexOf(languageId) + 1, { embeddedLanguages: embedded });
      })().catch(e => { console.warn(e); return null; })
    : Promise.resolve(null);
  grammarCache.set(languageId, p);
  return p;
}

// ---------- theme colours -> css ----------
let styleEl: HTMLStyleElement | null = null;
export function setTokenTheme(theme: IRawTheme) {
  currentTheme = theme;
  registry.setTheme(theme);
  const map = registry.getColorMap();
  const css = map.map((c, i) => (c ? `.tm-f${i}{color:${c}}` : "")).join("\n") + "\n.tm-i{font-style:italic}.tm-b{font-weight:700}.tm-u{text-decoration:underline}.tm-s{text-decoration:line-through}";
  if (!styleEl) { styleEl = document.createElement("style"); styleEl.id = "tm-colors"; document.head.append(styleEl); }
  styleEl.textContent = css;
}
export const tokenCss = () => styleEl?.textContent ?? "";

// ---------- codemirror plugin ----------
export const refreshHighlight = StateEffect.define<null>();
const markCache = new Map<string, Decoration>();
const markFor = (cls: string) => {
  let d = markCache.get(cls);
  if (!d) { d = Decoration.mark({ class: cls }); markCache.set(cls, d); }
  return d;
};

const LINE_LIMIT = 3000; // longer lines are left plain, like vscode's maxTokenizationLineLength

function classOf(meta: number) {
  const fg = (meta >>> 15) & 0x1ff, fs = (meta >>> 11) & 0xf;
  if (fg <= 1 && !fs) return "";
  return `tm-f${fg}${fs & 1 ? " tm-i" : ""}${fs & 2 ? " tm-b" : ""}${fs & 4 ? " tm-u" : ""}${fs & 8 ? " tm-s" : ""}`;
}

/** a piece of code as html with the theme's colours, for code outside an editor */
export function highlightHtml(grammar: IGrammar, code: string): string {
  let stack: StateStack = INITIAL;
  return code.split("\n").map(line => {
    if (line.length > LINE_LIMIT) return esc(line);
    const r = grammar.tokenizeLine2(line, stack, 50), t = r.tokens;
    stack = r.ruleStack;
    let out = "";
    for (let i = 0; i < t.length; i += 2) {
      const text = esc(line.slice(t[i], i + 2 < t.length ? t[i + 2] : line.length)), cls = classOf(t[i + 1]);
      out += cls && text ? `<span class="${cls}">${text}</span>` : text;
    }
    return out;
  }).join("\n");
}

export function textmateHighlight(grammar: IGrammar): Extension {
  return ViewPlugin.fromClass(
    class {
      /** states[i] = rule stack at the start of line i+1 */
      states: StateStack[] = [INITIAL];
      decorations: DecorationSet;
      pending = 0;
      constructor(readonly view: EditorView) { this.decorations = this.build(); }
      update(u: ViewUpdate) {
        if (u.docChanged) {
          let first = Infinity;
          u.changes.iterChangedRanges(fromA => { first = Math.min(first, u.startState.doc.lineAt(fromA).number); });
          if (first !== Infinity) this.states.length = Math.max(1, Math.min(this.states.length, first));
        }
        if (u.docChanged || u.viewportChanged || u.transactions.some(t => t.effects.some(e => e.is(refreshHighlight)))) this.decorations = this.build();
      }
      destroy() { clearTimeout(this.pending); }
      /** advances the state cache to `line`; false if the time budget ran out */
      advance(line: number, budgetMs: number) {
        const doc = this.view.state.doc, t0 = performance.now();
        while (this.states.length < line) {
          const n = this.states.length;
          const text = doc.line(n).text;
          const prev = this.states[n - 1];
          this.states.push(text.length > LINE_LIMIT ? prev : grammar.tokenizeLine(text, prev, 50).ruleStack);
          if ((n & 63) === 0 && performance.now() - t0 > budgetMs) return false;
        }
        return true;
      }
      build(): DecorationSet {
        const view = this.view, doc = view.state.doc;
        const b = new RangeSetBuilder<Decoration>();
        for (const { from, to } of view.visibleRanges) {
          const first = doc.lineAt(from).number, last = doc.lineAt(to).number;
          if (!this.advance(first, 30)) {
            // far below the cached part of a large file: catch up in the background
            clearTimeout(this.pending);
            this.pending = window.setTimeout(() => view.dispatch({ effects: refreshHighlight.of(null) }), 0);
            continue;
          }
          for (let n = first; n <= last; n++) {
            const line = doc.line(n);
            const prev = this.states[n - 1];
            if (line.text.length > LINE_LIMIT) { if (this.states.length === n) this.states.push(prev); continue; }
            const r = grammar.tokenizeLine2(line.text, prev, 50);
            if (this.states.length === n) this.states.push(r.ruleStack);
            else this.states[n] = r.ruleStack;
            const t = r.tokens;
            for (let i = 0; i < t.length; i += 2) {
              const start = t[i], end = i + 2 < t.length ? t[i + 2] : line.text.length;
              if (end <= start) continue;
              const cls = classOf(t[i + 1]);
              if (cls) b.add(line.from + start, line.from + end, markFor(cls));
            }
          }
        }
        return b.finish();
      }
    },
    { decorations: v => v.decorations },
  );
}
