// file icon themes in vscode's format (contributes.iconThemes), e.g. Material Icon Theme.
// svgs are read once through the core and cached as data urls. until an icon has loaded,
// or with the "glyph" theme, files get a one-character glyph instead.
import { parse as parseJsonc } from "jsonc-parser";
import { contrib } from "./contrib";
import { invoke } from "./ipc";
import { bus, esc, settings } from "./core";

type Theme = {
  base: string;
  defs: Record<string, { iconPath?: string }>;
  file?: string; folder?: string; folderExpanded?: string; rootFolder?: string; rootFolderExpanded?: string;
  fileExtensions: Record<string, string>; fileNames: Record<string, string>; folderNames: Record<string, string>; folderNamesExpanded: Record<string, string>; languageIds: Record<string, string>;
};
let theme: Theme | null = null;
const urls = new Map<string, string>();
const loading = new Set<string>();
let redraw = 0;

const GLYPHS: Record<string, string> = { rs: "◆", ts: "▲", tsx: "▲", js: "▲", jsx: "▲", json: "{", md: "¶", css: "#", html: "<", py: "λ", go: "◇", toml: "≡", yaml: "≡", yml: "≡", lock: "■", sh: "$", ps1: "$" };
const glyph = (name: string, dir: boolean, open: boolean) => `<span class="ic ic--g${dir ? " ic--dir" : ""}">${dir ? (open ? "▾" : "▸") : GLYPHS[name.split(".").pop()!.toLowerCase()] ?? "·"}</span>`;

export async function loadIconTheme() {
  const want = settings.get<string>("workbench.iconTheme", "material-icon-theme");
  const t = contrib.iconThemes.find(x => x.id === want || x.label === want);
  theme = null;
  urls.clear();
  if (t) {
    try {
      const j = parseJsonc(await invoke<string>("read_text", { path: t.path })) ?? {};
      theme = {
        base: t.path.replace(/\/[^/]*$/, ""), defs: j.iconDefinitions ?? {},
        file: j.file, folder: j.folder, folderExpanded: j.folderExpanded, rootFolder: j.rootFolder, rootFolderExpanded: j.rootFolderExpanded,
        fileExtensions: lower(j.fileExtensions), fileNames: lower(j.fileNames), folderNames: lower(j.folderNames), folderNamesExpanded: lower(j.folderNamesExpanded), languageIds: j.languageIds ?? {},
      };
    } catch (e) { console.warn("icon theme", e); }
  }
  bus.emit("icons");
}
const lower = (o: Record<string, string> = {}) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k.toLowerCase(), v]));

function resolve(base: string, rel: string) {
  const out: string[] = [];
  for (const p of (base + "/" + rel).split("/")) { if (p === "..") out.pop(); else if (p !== "." && p !== "") out.push(p); }
  return (base.startsWith("/") ? "/" : "") + out.join("/");
}

function idFor(name: string, dir: boolean, open: boolean, root: boolean): string | undefined {
  if (!theme) return;
  const n = name.toLowerCase();
  if (dir) {
    if (root) return open ? theme.rootFolderExpanded ?? theme.folderExpanded : theme.rootFolder ?? theme.folder;
    return (open ? theme.folderNamesExpanded[n] : theme.folderNames[n]) ?? (open ? theme.folderExpanded : theme.folder);
  }
  if (theme.fileNames[n]) return theme.fileNames[n];
  // longest extension first: "d.ts" before "ts"
  for (let i = n.indexOf("."); i >= 0; i = n.indexOf(".", i + 1)) {
    const id = theme.fileExtensions[n.slice(i + 1)];
    if (id) return id;
  }
  const lang = languageOf(n);
  if (lang && theme.languageIds[lang]) return theme.languageIds[lang];
  return theme.file;
}

function languageOf(name: string) {
  for (const l of contrib.languages.values()) {
    if (l.filenames.some(f => f.toLowerCase() === name)) return l.id;
    if (l.extensions.some(x => name.endsWith(x.toLowerCase()))) return l.id;
  }
}

function load(id: string) {
  if (!theme || loading.has(id)) return;
  const p = theme.defs[id]?.iconPath;
  if (!p) return;
  loading.add(id);
  const path = resolve(theme.base, p);
  invoke<string>("read_text", { path }).then(svg => {
    urls.set(id, "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg));
    cancelAnimationFrame(redraw);
    redraw = requestAnimationFrame(() => bus.emit("icons"));
  }).catch(() => {}).finally(() => loading.delete(id));
}

/** html for a file or folder icon */
export function iconFor(name: string, dir: boolean, open = false, root = false): string {
  const id = idFor(name, dir, open, root);
  if (id) {
    const u = urls.get(id);
    if (u) return `<img class="ic" src="${esc(u)}" alt="">`;
    load(id);
  }
  return glyph(name, dir, open);
}

export const hasIconTheme = () => !!theme;
