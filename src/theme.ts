// vscode colour themes. token colours go to the textmate registry; a handful of workbench
// colours become the mosaic base tokens, and every other shade of the ui derives from those.
import { parse as parseJsonc } from "jsonc-parser";
import { contrib, type Theme } from "./contrib";
import { invoke } from "./ipc";
import { setTokenTheme } from "./textmate";
import { bus } from "./core";

type Loaded = { colors: Record<string, string>; tokenColors: any[]; type: "dark" | "light" };

async function readTheme(path: string, depth = 0): Promise<Loaded> {
  const j = parseJsonc(await invoke<string>("read_text", { path })) ?? {};
  let base: Loaded = { colors: {}, tokenColors: [], type: "dark" };
  if (j.include && depth < 5) {
    const dir = path.replace(/\/[^/]*$/, "");
    try { base = await readTheme(dir + "/" + j.include.replace(/^\.\//, ""), depth + 1); } catch {}
  }
  let tokenColors = j.tokenColors ?? [];
  if (typeof tokenColors === "string") {
    // a path to a .tmTheme / json file; only json is supported here
    try {
      const t = parseJsonc(await invoke<string>("read_text", { path: path.replace(/\/[^/]*$/, "") + "/" + tokenColors }));
      tokenColors = t?.settings ?? t?.tokenColors ?? [];
    } catch { tokenColors = []; }
  }
  return {
    colors: { ...base.colors, ...(j.colors ?? {}) },
    tokenColors: [...base.tokenColors, ...tokenColors],
    type: j.type === "light" ? "light" : j.type === "dark" ? "dark" : base.type,
  };
}

/** "#rrggbbaa" -> "#rrggbb" (alpha on a background colour would let the desktop through) */
const opaque = (c?: string) => (c && /^#[0-9a-f]{8}$/i.test(c) ? c.slice(0, 7) : c);

/** black or white, whichever has more contrast on this colour */
export function readableOn(hex: string): string | null {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) return null;
  const [r, g, b] = [0, 2, 4].map(i => parseInt(m[1].slice(i, i + 2), 16) / 255).map(v => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.179 ? "#000" : "#fff";
}

export let activeTheme: { theme: Theme; loaded: Loaded } | null = null;

export async function applyTheme(label: string) {
  const theme = contrib.themes.find(t => t.label === label || t.id === label) ?? contrib.themes.find(t => t.label === "glyph crimson") ?? contrib.themes[0];
  if (!theme) return;
  let loaded: Loaded;
  try { loaded = await readTheme(theme.path); } catch (e) { console.warn("theme failed", e); return; }
  if (theme.uiTheme === "vs" || theme.uiTheme === "hc-light") loaded.type = "light";
  const c = loaded.colors;
  const light = loaded.type === "light";
  const bg = opaque(c["editor.background"]) ?? (light ? "#ffffff" : "#1e1e1e");
  const fg = opaque(c["editor.foreground"]) ?? (light ? "#333333" : "#d4d4d4");
  const accent = c["glyph.accent"] ?? c["focusBorder"] ?? c["editorCursor.foreground"] ?? c["button.background"] ?? "#ff2a2a";
  const root = document.documentElement.style;
  root.setProperty("--mo-bg", bg);
  root.setProperty("--mo-fg", fg);
  root.setProperty("--mo-strong", c["glyph.strong"] ?? `color-mix(in srgb, ${fg} 55%, ${light ? "#000" : "#fff"})`);
  root.setProperty("--mo-accent", opaque(accent)!);
  root.setProperty("--mo-on-accent", c["glyph.onAccent"] ?? readableOn(opaque(accent)!) ?? (light ? "#fff" : bg));
  // selection: the theme's own colour (vscode themes always define one), else a soft wash of the text colour
  const setOr = (v: string, val: string | undefined, fb: string) => root.setProperty(v, val ?? fb);
  setOr("--mo-sel", c["editor.selectionBackground"], `color-mix(in srgb, ${fg} 16%, transparent)`);
  setOr("--mo-sel-match", c["editor.selectionHighlightBackground"] ?? c["editor.findMatchHighlightBackground"], `color-mix(in srgb, ${fg} 9%, transparent)`);
  setOr("--mo-line-hl", c["editor.lineHighlightBackground"], `color-mix(in srgb, ${fg} 4%, transparent)`);
  if (c["editorError.foreground"]) root.setProperty("--mo-err", opaque(c["editorError.foreground"])!); else root.removeProperty("--mo-err");
  if (c["editorWarning.foreground"]) root.setProperty("--mo-warn", opaque(c["editorWarning.foreground"])!); else root.removeProperty("--mo-warn");
  document.documentElement.dataset.themeType = loaded.type;

  // textmate wants the default colours as the first, scope-less rule
  const settings = [{ settings: { foreground: fg, background: bg } }, ...loaded.tokenColors.filter((r: any) => r && r.settings)];
  setTokenTheme({ name: theme.label, settings });
  activeTheme = { theme, loaded };
  bus.emit("theme", activeTheme);
}

/** colours for xterm, read back from the computed css so derived tokens are resolved */
export function terminalTheme() {
  const cs = getComputedStyle(document.documentElement);
  const v = (n: string) => cs.getPropertyValue(n).trim();
  const c = activeTheme?.loaded.colors ?? {};
  const pick = (k: string, d: string) => opaque(c[k]) ?? d;
  return {
    background: "rgba(0,0,0,0)",
    foreground: v("--mo-fg"),
    cursor: v("--mo-accent"),
    cursorAccent: v("--mo-bg"),
    selectionBackground: /^(#|rgb)/.test(v("--mo-sel")) ? v("--mo-sel") : "rgba(128,128,128,0.3)",
    black: pick("terminal.ansiBlack", "#1a1a1a"), red: pick("terminal.ansiRed", "#ff2a2a"), green: pick("terminal.ansiGreen", "#3ddc84"),
    yellow: pick("terminal.ansiYellow", "#ffb347"), blue: pick("terminal.ansiBlue", "#6aa9ff"), magenta: pick("terminal.ansiMagenta", "#d77bff"),
    cyan: pick("terminal.ansiCyan", "#4cc9ff"), white: pick("terminal.ansiWhite", "#d0d0d0"),
    brightBlack: pick("terminal.ansiBrightBlack", "#555555"), brightRed: pick("terminal.ansiBrightRed", "#ff5c5c"), brightGreen: pick("terminal.ansiBrightGreen", "#6dffa8"),
    brightYellow: pick("terminal.ansiBrightYellow", "#ffd27a"), brightBlue: pick("terminal.ansiBrightBlue", "#9cc6ff"), brightMagenta: pick("terminal.ansiBrightMagenta", "#e8a8ff"),
    brightCyan: pick("terminal.ansiBrightCyan", "#8fe0ff"), brightWhite: pick("terminal.ansiBrightWhite", "#ffffff"),
  };
}
