// what installed extensions contribute (package.json "contributes"), indexed for the ui:
// languages, grammars, themes, snippets, commands, keybindings, menus.
import { parse as parseJsonc } from "jsonc-parser";
import { invoke } from "./ipc";

export type Installed = { id: string; path: string; builtin: boolean; manifest: any };
export type Language = { id: string; extensions: string[]; filenames: string[]; aliases: string[]; firstLine?: string; configuration?: string; ext: string };
export type Grammar = { language?: string; scopeName: string; path: string; injectTo?: string[]; embeddedLanguages?: Record<string, string>; ext: string };
export type Theme = { id: string; label: string; uiTheme: string; path: string; ext: string };
export type IconTheme = { id: string; label: string; path: string; ext: string };
export type Snippets = { language: string; path: string; ext: string };
export type ContribCommand = { command: string; title: string; category?: string; ext: string; enablement?: string };
export type Keybinding = { command: string; key: string; when?: string; args?: any; ext: string };
export type MenuEntry = { command: string; when?: string; group?: string; ext: string };

export const contrib = {
  exts: [] as Installed[],
  languages: new Map<string, Language>(),
  grammars: [] as Grammar[],
  themes: [] as Theme[],
  iconThemes: [] as IconTheme[],
  snippets: [] as Snippets[],
  commands: [] as ContribCommand[],
  keybindings: [] as Keybinding[],
  menus: new Map<string, MenuEntry[]>(),
};

const join = (base: string, rel: string) => {
  const parts = (base + "/" + rel.replace(/^\.\//, "")).replace(/\\/g, "/").split("/");
  const out: string[] = [];
  for (const p of parts) { if (p === "..") out.pop(); else if (p !== "." && p !== "") out.push(p); }
  return (base.startsWith("/") ? "/" : "") + out.join("/");
};

/** reads the extension's package.nls.json so titles like "%command.title%" become text */
async function nls(e: Installed): Promise<Record<string, string>> {
  try {
    const t = await invoke<string>("read_text", { path: e.path + "/package.nls.json" });
    const j = parseJsonc(t) ?? {};
    for (const k in j) if (typeof j[k] === "object") j[k] = j[k].message;
    return j;
  } catch { return {}; }
}
const loc = (s: any, table: Record<string, string>) => (typeof s === "string" ? s.replace(/^%(.+)%$/, (m, k) => table[k] ?? m) : s?.value ?? String(s ?? ""));

export async function loadContributions() {
  const exts = await invoke<Installed[]>("ext_list");
  contrib.exts = exts;
  contrib.languages.clear();
  contrib.grammars = []; contrib.themes = []; contrib.iconThemes = []; contrib.snippets = []; contrib.commands = []; contrib.keybindings = [];
  contrib.menus.clear();
  const isWin = navigator.userAgent.includes("Windows"), isMac = navigator.userAgent.includes("Mac");
  for (const e of exts) {
    const c = e.manifest.contributes ?? {};
    const table = JSON.stringify(c).includes("%") ? await nls(e) : {};
    for (const l of c.languages ?? []) {
      const prev = contrib.languages.get(l.id);
      contrib.languages.set(l.id, {
        id: l.id,
        extensions: [...(prev?.extensions ?? []), ...(l.extensions ?? [])],
        filenames: [...(prev?.filenames ?? []), ...(l.filenames ?? [])],
        aliases: l.aliases ?? prev?.aliases ?? [],
        firstLine: l.firstLine ?? prev?.firstLine,
        configuration: l.configuration ? join(e.path, l.configuration) : prev?.configuration,
        ext: e.id,
      });
    }
    for (const g of c.grammars ?? []) if (g.path && g.scopeName) contrib.grammars.push({ language: g.language, scopeName: g.scopeName, path: join(e.path, g.path), injectTo: g.injectTo, embeddedLanguages: g.embeddedLanguages, ext: e.id });
    for (const t of c.themes ?? []) contrib.themes.push({ id: t.id ?? loc(t.label, table), label: loc(t.label, table), uiTheme: t.uiTheme ?? "vs-dark", path: join(e.path, t.path), ext: e.id });
    for (const t of c.iconThemes ?? []) contrib.iconThemes.push({ id: t.id, label: loc(t.label, table), path: join(e.path, t.path), ext: e.id });
    for (const s of c.snippets ?? []) if (s.path) contrib.snippets.push({ language: s.language ?? "*", path: join(e.path, s.path), ext: e.id });
    for (const cmd of c.commands ?? []) contrib.commands.push({ command: cmd.command, title: loc(cmd.title, table), category: cmd.category ? loc(cmd.category, table) : undefined, ext: e.id, enablement: cmd.enablement });
    for (const k of c.keybindings ?? []) {
      const key = (isWin && k.win) || (isMac && k.mac) || (!isWin && !isMac && k.linux) || k.key;
      if (key && k.command) contrib.keybindings.push({ command: k.command, key, when: k.when, args: k.args, ext: e.id });
    }
    for (const [where, list] of Object.entries<any[]>(c.menus ?? {})) {
      if (!contrib.menus.has(where)) contrib.menus.set(where, []);
      for (const m of list) if (m.command) contrib.menus.get(where)!.push({ command: m.command, when: m.when, group: m.group, ext: e.id });
    }
  }
}

const FALLBACK: Record<string, string> = { ".txt": "plaintext", ".json": "json", ".md": "markdown" };

/** language id for a path, using contributed extensions/filenames (longest suffix wins) */
export function languageFor(path: string, firstLine = ""): string {
  const base = path.split("/").pop()!.toLowerCase();
  let best = "", bestLen = 0;
  for (const l of contrib.languages.values()) {
    if (l.filenames.some(f => f.toLowerCase() === base)) return l.id;
    for (const x of l.extensions) {
      const xl = x.toLowerCase();
      if (base.endsWith(xl) && xl.length > bestLen) { best = l.id; bestLen = xl.length; }
    }
  }
  if (best) return best;
  for (const l of contrib.languages.values()) {
    if (l.firstLine && firstLine) { try { if (new RegExp(l.firstLine).test(firstLine)) return l.id; } catch {} }
  }
  const dot = base.lastIndexOf(".");
  return (dot >= 0 && FALLBACK[base.slice(dot)]) || "plaintext";
}

export function languageName(id: string) {
  return contrib.languages.get(id)?.aliases[0] ?? id;
}

const langConfCache = new Map<string, any>();
/** language-configuration.json: comments, brackets, auto-closing pairs */
export async function languageConfig(id: string): Promise<any> {
  if (langConfCache.has(id)) return langConfCache.get(id);
  const p = contrib.languages.get(id)?.configuration;
  let conf = null;
  if (p) { try { conf = parseJsonc(await invoke<string>("read_text", { path: p })); } catch {} }
  langConfCache.set(id, conf);
  return conf;
}
export function clearLanguageConfigCache() { langConfCache.clear(); }
