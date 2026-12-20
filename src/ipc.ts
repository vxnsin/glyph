// thin wrapper around tauri's invoke/listen. in a plain browser (npm run dev without tauri)
// it falls back to a small in-memory demo workspace, so the ui can be worked on and
// screenshotted without the rust side. the demo has no terminal and no extension host.
import { invoke as tauriInvoke } from "@tauri-apps/api/core";
import { listen as tauriListen, type UnlistenFn } from "@tauri-apps/api/event";

export const inTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export function invoke<T = any>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  return inTauri ? tauriInvoke<T>(cmd, args) : (mock(cmd, args ?? {}) as Promise<T>);
}

export function listen<T = any>(event: string, cb: (payload: T) => void): Promise<UnlistenFn> {
  if (inTauri) return tauriListen<T>(event, e => cb(e.payload));
  return Promise.resolve(() => {});
}

// ---------- browser demo ----------

const demo: Record<string, string> = {
  "/demo/README.md": "# demo\n\nthis is the browser preview of glyph. run `npm start` for the real editor.\n",
  "/demo/src/main.rs": 'use std::collections::HashMap;\n\n/// counts words in a line\nfn count(line: &str) -> HashMap<&str, usize> {\n    let mut m = HashMap::new();\n    for w in line.split_whitespace() {\n        *m.entry(w).or_insert(0) += 1;\n    }\n    m\n}\n\nfn main() {\n    let c = count("the quick brown fox jumps over the lazy dog");\n    println!("{:?}", c.get("the"));\n}\n',
  "/demo/src/app.ts": 'type Mode = "files" | "commands";\n\nexport function open(mode: Mode, query = ""): string[] {\n  const hits = query ? [`${mode}:${query}`] : [];\n  return hits.length ? hits : ["nothing"];\n}\n',
  "/demo/package.json": '{\n  "name": "demo",\n  "version": "1.0.0"\n}\n',
};
const docs = new Map<string, string>();
// built-in extensions, served by vite from /extensions during development
const builtinManifests = import.meta.glob("/extensions/*/package.json", { eager: true, import: "default" }) as Record<string, any>;

async function mock(cmd: string, a: any): Promise<unknown> {
  switch (cmd) {
    case "home_dir": return "/demo";
    case "list_dir": {
      const base = a.path.replace(/\/$/, "") + "/";
      const names = new Map<string, boolean>();
      for (const p of Object.keys(demo)) if (p.startsWith(base)) {
        const rest = p.slice(base.length), i = rest.indexOf("/");
        names.set(i < 0 ? rest : rest.slice(0, i), i >= 0);
      }
      return [...names].sort((x, y) => Number(y[1]) - Number(x[1]) || x[0].localeCompare(y[0])).map(([name, dir]) => ({ name, dir, path: base + name }));
    }
    case "replace_edits": {
      const q = a.query, out: any[] = [];
      (a.text as string).split("\n").forEach((line, n) => { for (let at = line.indexOf(q.text); q.text && at >= 0; at = line.indexOf(q.text, at + q.text.length)) out.push({ line: n, from: at, to: at + q.text.length, text: a.replacement }); });
      return out;
    }
    case "replace_in_files": {
      let count = 0;
      for (const p of a.paths) { const k = a.query.root + "/" + p, t = demo[k]; if (typeof t !== "string") continue; const parts = t.split(a.query.text); count += parts.length - 1; demo[k] = parts.join(a.replacement); }
      return { files: a.paths.length, count, failed: [] };
    }
    case "search": {
      // browser preview: plain substring search over the demo files
      const q = a.query, hits: any[] = [];
      const needle = q.case ? q.text : q.text.toLowerCase();
      for (const [p, t0] of Object.entries(demo)) {
        const t = q.overrides?.[p.slice(q.root.length + 1)] ?? t0;
        if (!p.startsWith(q.root + "/") || typeof t !== "string") continue;
        (t as string).split("\n").forEach((line, i) => {
          const hay = q.case ? line : line.toLowerCase();
          for (let at = hay.indexOf(needle); needle && at >= 0; at = hay.indexOf(needle, at + needle.length))
            hits.push({ path: p.slice(q.root.length + 1), line: i + 1, from: at, to: at + needle.length, text: line, col: at });
        });
      }
      return { hits, files: new Set(hits.map(h => h.path)).size, truncated: false };
    }
    case "list_files": return Object.keys(demo).filter(p => p.startsWith(a.root)).map(p => p.slice(a.root.length + 1));
    case "read_text":
      if (a.path in demo) return demo[a.path];
      if (a.path.startsWith("/extensions/")) { const r = await fetch(a.path); if (r.ok) return r.text(); }
      throw new Error("not found: " + a.path);
    case "doc_open": docs.set(a.path, demo[a.path] ?? ""); return docs.get(a.path);
    case "doc_change": {
      let t = docs.get(a.path) ?? "";
      for (const c of a.changes) t = t.slice(0, c.from) + c.insert + t.slice(c.to);
      docs.set(a.path, t); return 1;
    }
    case "doc_save": demo[a.path] = docs.get(a.path) ?? ""; return null;
    case "doc_text": return docs.get(a.path) ?? null;
    case "settings_read": return ["~/.glyph/settings.json", localStorage.getItem("glyph.settings") ?? ""];
    case "settings_write": localStorage.setItem("glyph.settings", a.text); return null;
    case "ext_list": return Object.entries(builtinManifests).map(([file, manifest]) => ({ id: `${manifest.publisher}.${manifest.name}`.toLowerCase(), path: file.replace(/\/package\.json$/, ""), builtin: true, manifest }));
    case "ext_dir": return "~/.glyph/extensions";
    case "path_exists": return a.path in demo;
    case "lsp_running": return [];
    case "launch_args": return [];
    case "shell_integration_state": return false;
    case "is_dir": return a.path === "/demo" || Object.keys(demo).some(k => k.startsWith(a.path + "/"));
    case "lsp_which": return [(a.commands as string[]).map(() => false), "~/.glyph/servers"];
    case "uri_of": return "file://" + a.path;
    case "doc_close": case "doc_rename": case "write_text": return null;
    default: throw new Error(`${cmd} needs the desktop app (browser preview)`);
  }
}
