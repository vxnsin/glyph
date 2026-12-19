// snippets contributed by extensions (contributes.snippets), offered as completions.
import { parse as parseJsonc } from "jsonc-parser";
import { snippetCompletion, type Completion } from "@codemirror/autocomplete";
import { contrib } from "./contrib";
import { invoke } from "./ipc";
import { basename, dirname } from "./core";

const cache = new Map<string, Promise<Completion[]>>();
export function clearSnippetCache() { cache.clear(); }

/** vscode snippet body -> codemirror template. variables are filled in, choices take the first option */
export function toTemplate(body: string, path = ""): string {
  const name = basename(path);
  const vars: Record<string, string> = {
    TM_FILENAME: name, TM_FILENAME_BASE: name.replace(/\.[^.]*$/, ""), TM_DIRECTORY: dirname(path), TM_FILEPATH: path,
    CURRENT_YEAR: String(new Date().getFullYear()), CURRENT_MONTH: String(new Date().getMonth() + 1).padStart(2, "0"),
    CURRENT_DATE: String(new Date().getDate()).padStart(2, "0"), TM_SELECTED_TEXT: "", TM_CURRENT_LINE: "", CLIPBOARD: "",
    LINE_COMMENT: "//", BLOCK_COMMENT_START: "/*", BLOCK_COMMENT_END: "*/", UUID: crypto.randomUUID?.() ?? "",
  };
  let out = body
    .replace(/\$\{(\d+)\|([^|}]*)(?:,[^|}]*)*\|\}/g, (_m, n, first) => `\${${n}:${first}}`)
    .replace(/\$\{([A-Z_]+)(?::([^}]*))?\}/g, (_m, v, def) => vars[v] ?? def ?? "")
    .replace(/\$([A-Z_]+)\b/g, (m, v) => (v in vars ? vars[v] : m))
    .replace(/\$(\d+)/g, (_m, n) => `\${${n}}`);
  // codemirror has no "final cursor" field; $0 becomes the last field
  out = out.replace(/\$\{0\}/g, "${99}").replace(/\$\{0:/g, "${99:");
  return out;
}

export function snippetsFor(language: string, path: string): Promise<Completion[]> {
  const key = language + "|" + path;
  if (cache.has(key)) return cache.get(key)!;
  const p = (async () => {
    const out: Completion[] = [];
    for (const s of contrib.snippets.filter(x => x.language === language || x.language === "*")) {
      try {
        const j = parseJsonc(await invoke<string>("read_text", { path: s.path })) ?? {};
        for (const [label, def] of Object.entries<any>(j)) {
          if (!def?.prefix || def.body == null) continue;
          const body = Array.isArray(def.body) ? def.body.join("\n") : String(def.body);
          for (const prefix of Array.isArray(def.prefix) ? def.prefix : [def.prefix]) {
            out.push(snippetCompletion(toTemplate(body, path), { label: prefix, detail: label, info: def.description ?? body, type: "text", boost: -1 }));
          }
        }
      } catch (e) { console.warn("snippets", s.path, e); }
    }
    return out;
  })();
  cache.set(key, p);
  return p;
}
