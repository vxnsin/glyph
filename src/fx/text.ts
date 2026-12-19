// copied from mosaic (ui/src/core/text.ts)
/* framework-agnostic text helpers + text effects (no react). everything here is safe to import on the server;
   functions that touch the dom only run when called. */
import { glyphs } from "./tokens";

export const GL = glyphs.glitch;
export const rnd = (s: string) => s[(Math.random() * s.length) | 0];
export const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
/** escape text for use inside html strings (terminal output lines are html) */
export const esc = (s: unknown) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
/** html → plain text */
export const strip = (h: string) => h.replace(/<[^>]*>/g, "").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&[a-z]+;/g, " ");
export const trunc = (s: unknown, n: number) => { const t = String(s ?? ""); return t.length > n ? t.slice(0, n - 1) + "…" : t; };
/** pad an html string to w visible characters */
export const padTo = (h: string, w: number) => h + " ".repeat(Math.max(0, w - strip(h).length));
/** deterministic 0..1 noise for a cell */
export const hash = (x: number, y: number) => { const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453; return s - Math.floor(s); };
export const reducedMotion = () => typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/** a shared "glitch energy" the ascii background listens to: effects bump it, the background jitters, it decays */
export const glitch = { level: 0, bump(g: number) { this.level = Math.max(this.level, g); } };

export type SlideOptions = {
  /** frames per line (≈16 ms each) */
  dur?: number;
  /** frames between lines */
  stagger?: number;
  /** html to show when done (same line count as lines). default: escaped lines */
  rich?: string[] | null;
  /** how much to bump the background glitch */
  g?: number;
  width?: number;
  order?: "down" | "up" | "center" | "random";
  dir?: "left" | "right" | "zip";
  /** random extra delay per line, in frames */
  jitter?: number;
};

/** lines glide in/out with a red glitch edge. renders into el.innerHTML; resolves when done. */
export function slide(el: HTMLElement, lines: string[], mode: "in" | "out", opt: SlideOptions = {}) {
  const { dur = 18, stagger = 1.2, rich = null, g = 0.9, jitter = 7 } = opt;
  const done = () => { el.innerHTML = mode === "in" ? (rich || lines.map(esc)).join("\n") : ""; };
  if (reducedMotion()) { done(); return Promise.resolve(); }
  const W = opt.width || Math.max(1, ...lines.map(l => l.length));
  const n = lines.length, pos = (i: number) => opt.order === "up" ? n - 1 - i : opt.order === "center" ? Math.abs(i - (n - 1) / 2) * 2 : opt.order === "random" ? Math.random() * n : i;
  const delays = lines.map((_, i) => pos(i) * stagger + Math.random() * jitter);
  const right = (i: number) => opt.dir === "right" || (opt.dir === "zip" && i % 2 === 1);
  const end = Math.max(0, ...delays) + dur;
  const gl = (k: number) => { let h = ""; for (let q = 0; q < k; q++) h += rnd(GL); return h; };
  glitch.bump(g);
  return new Promise<void>(res => {
    let f = 0;
    const step = () => {
      if (!el.isConnected) return res();
      el.innerHTML = lines.map((l, i) => {
        let p = (f - delays[i]) / dur; p = p < 0 ? 0 : p > 1 ? 1 : p;
        const R = right(i);
        if (mode === "out") {
          if (p === 0) return esc(l);
          if (p === 1 || !l.trim()) return "";
          const off = Math.floor(p * p * (l.length + 4));
          if (!R) { const s = l.slice(off), k = Math.min(3, s.length); return "<span class=mo-a>" + esc(gl(k)) + "</span>" + esc(s.slice(k)); }
          const vis = l.slice(0, Math.max(0, W - off)), k = Math.min(3, vis.length);
          return " ".repeat(off) + esc(vis.slice(0, vis.length - k)) + "<span class=mo-a>" + esc(gl(k)) + "</span>";
        }
        if (p === 0 || !l.trim()) return "";
        if (p === 1) return esc(l);
        const off = Math.floor(Math.pow(1 - p, 3) * (W + 4));
        if (!R) {
          const vis = l.slice(0, Math.max(0, W - off)), head = gl(Math.min(2, vis.length));
          return " ".repeat(Math.max(0, off - 2)) + "<span class=mo-a>" + (off > 1 ? rnd(GL) + rnd(GL) : "") + esc(head) + "</span>" + esc(vis.slice(head.length));
        }
        const vis = l.slice(Math.min(l.length, off)), k = Math.min(2, vis.length);
        return esc(vis.slice(0, vis.length - k)) + "<span class=mo-a>" + esc(gl(k)) + (off > 1 ? rnd(GL) + rnd(GL) : "") + "</span>";
      }).join("\n");
      if (++f > end) { done(); res(); }
      else setTimeout(step, 16);
    };
    step();
  });
}

/** characters resolve from noise, left to right */
export function scramble(el: HTMLElement, txt: string, speed = 28, isDead: () => boolean = () => false) {
  if (reducedMotion()) { el.textContent = txt; return Promise.resolve(); }
  let f = 0;
  return new Promise<void>(res => {
    const id = setInterval(() => {
      if (isDead()) { clearInterval(id); return res(); }
      el.textContent = [...txt].map((c, i) => (i < f / 2 || c === " " ? c : rnd(GL))).join("");
      if (++f > txt.length * 2) { clearInterval(id); el.textContent = txt; res(); }
    }, speed);
  });
}

/** word wrap to w columns */
export function wrap(t: string, w: number) {
  const out: string[] = []; let l = "";
  for (const word of t.split(/\s+/)) { if (l && (l + " " + word).length > w) { out.push(l); l = word; } else l = l ? l + " " + word : word; }
  if (l) out.push(l);
  return out;
}

/* ---------- html-string bars (for terminal output, where lines are html) ---------- */
/** block bar: █████▌···· */
export function hbar(p: number, n: number, color = "var(--mo-accent)") {
  const f = Math.max(0, Math.min(1, p)) * n, full = Math.floor(f), half = f - full >= 0.5;
  return `<span style="color:${color}">${"█".repeat(full)}${half ? "▌" : ""}</span><span class=mo-d>${"·".repeat(Math.max(0, n - full - (half ? 1 : 0)))}</span>`;
}

/** measure the monospace cell (width/height in px) for a font size */
export function measureCell(fontSize = 14, lineHeight = fontSize, family = "var(--mo-mono)") {
  const s = document.createElement("span");
  s.textContent = "M".repeat(100);
  s.style.cssText = `position:absolute;visibility:hidden;font:${fontSize}px ${family};white-space:pre`;
  document.body.appendChild(s);
  const cw = s.getBoundingClientRect().width / 100;
  s.remove();
  return { cw: cw || fontSize * 0.6, ch: lineHeight };
}

/* ---------- theme colours for canvas effects ---------- */
let probe: CanvasRenderingContext2D | null = null;
/** resolve any css colour (incl. var()/color-mix results) to [r,g,b,a] 0..255 */
export function toRgb(color: string, fallback: [number, number, number, number] = [255, 42, 42, 255]): [number, number, number, number] {
  if (!color) return fallback;
  probe ??= Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d", { willReadFrequently: true });
  if (!probe) return fallback;
  probe.clearRect(0, 0, 1, 1);
  probe.fillStyle = "#000"; probe.fillStyle = color;
  probe.fillRect(0, 0, 1, 1);
  const d = probe.getImageData(0, 0, 1, 1).data;
  return [d[0], d[1], d[2], d[3]];
}
/** read a theme token (e.g. "--mo-accent") as seen from el, resolved to an rgb() string */
export function themeColor(el: Element, token: string, fallback: string) {
  const v = getComputedStyle(el).getPropertyValue(token).trim();
  if (!v) return fallback;
  // custom properties can hold unresolved color-mix(); let the browser resolve it through a real property
  const s = document.createElement("span");
  s.style.cssText = `position:absolute;visibility:hidden;color:var(${token})`;
  (el.parentElement ?? document.body).appendChild(s);
  const c = getComputedStyle(s).color;
  s.remove();
  return c || fallback;
}
