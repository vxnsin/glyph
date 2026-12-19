// copied from mosaic (ui/src/core/background.ts)
/* animated ascii plasma with an interactive cursor:
   - plasma of characters (layer A, grey)
   - cursor: characters bend away like a lens and get brighter; the core glows red (layer B)
   - movement throws off character particles that scatter and burn out
   - hovering links/buttons: the element's edge sparkles red and sprays particles
   - click: a shockwave ring runs outwards
   works full-screen (fixed) or inside any positioned box. returns a stop function. */
import { glyphs } from "./tokens";
import { glitch, GL, measureCell, reducedMotion, rnd } from "./text";

export type BackgroundOptions = {
  /** font size of the character grid in px (default 14) */
  fontSize?: number;
  /** frame interval in ms (default 40 ≈ 25 fps) */
  frameMs?: number;
  /** cursor lens (default true) */
  lens?: boolean;
  /** particles on move (default true) */
  particles?: boolean;
  /** sparkle around hovered links/buttons (default true) */
  hover?: boolean;
  /** shockwave on click (default true) */
  click?: boolean;
  /** what counts as hoverable */
  hoverSelector?: string;
  /** plasma speed multiplier (default 1) */
  speed?: number;
  /** characters from dark to bright */
  ramp?: string;
  /** pause while this returns true (e.g. during a page wipe) */
  paused?: () => boolean;
};

type Particle = { x: number; y: number; vx: number; vy: number; life: number; max: number };
type Ring = { x: number; y: number; t0: number };
type Hover = { el: Element; x0: number; y0: number; x1: number; y1: number; t0: number; out: number | null };

/** a: grey layer, b: red layer (two <pre> stacked in the same box) */
export function startBackground(a: HTMLElement, b: HTMLElement, o: BackgroundOptions = {}): () => void {
  const fs = o.fontSize ?? 14, FRAME = o.frameMs ?? 40, RAMP = o.ramp ?? glyphs.ramp, SPARK = glyphs.spark, SPEED = o.speed ?? 1;
  const HOVER_SEL = o.hoverSelector ?? "a,button,[role=button],input,select,textarea,summary";
  const host = a.parentElement ?? document.body;
  let dead = false, raf = 0, last = 0, cols = 0, rows = 0, cw = fs * 0.6, ch = fs;
  let mx = -999, my = -999, px = -999, py = -999, lastMoveAt = 0;
  let box = { left: 0, top: 0, width: innerWidth, height: innerHeight };
  const reduced = reducedMotion();
  const parts: Particle[] = [], rings: Ring[] = [];
  let hover: Hover | null = null;
  const fading: Hover[] = [];
  const fixed = () => getComputedStyle(a).position === "fixed";

  const rect = () => {
    if (fixed()) box = { left: 0, top: 0, width: innerWidth, height: innerHeight };
    else { const r = a.getBoundingClientRect(); box = { left: r.left, top: r.top, width: r.width, height: r.height }; }
  };
  const size = () => {
    ({ cw, ch } = measureCell(fs, fs, getComputedStyle(a).fontFamily));
    rect();
    cols = Math.ceil(box.width / cw) + 1; rows = Math.ceil(box.height / ch) + 1;
  };
  const inside = (x: number, y: number) => x >= -2 && y >= -2 && x <= cols + 2 && y <= rows + 2;
  const spawn = (x: number, y: number, n: number, speed: number, dirX = 0, dirY = 0) => {
    if (reduced || o.particles === false) return;
    for (let i = 0; i < n && parts.length < 450; i++) {
      const ang = Math.random() * Math.PI * 2, v = speed * (0.4 + Math.random() * 0.9), max = 0.5 + Math.random() * 0.9;
      parts.push({ x, y, vx: Math.cos(ang) * v + dirX, vy: Math.sin(ang) * v * 0.55 + dirY, life: max, max });
    }
  };
  const rectCells = (el: Element) => {
    const r = el.getBoundingClientRect();
    return { x0: Math.floor((r.left - box.left) / cw) - 1, y0: Math.floor((r.top - box.top) / ch) - 1, x1: Math.ceil((r.right - box.left) / cw), y1: Math.ceil((r.bottom - box.top) / ch) };
  };
  const burst = (h: { x0: number; y0: number; x1: number; y1: number }) => {
    const w = h.x1 - h.x0, ht = h.y1 - h.y0, per = 2 * (w + ht), n = Math.min(40, 10 + per / 3);
    for (let i = 0; i < n; i++) {
      let t = Math.random() * per, x: number, y: number, nx = 0, ny = 0;
      if (t < w) { x = h.x0 + t; y = h.y0; ny = -1; } else if ((t -= w) < ht) { x = h.x1; y = h.y0 + t; nx = 1; }
      else if ((t -= ht) < w) { x = h.x1 - t; y = h.y1; ny = 1; } else { t -= w; x = h.x0; y = h.y1 - t; nx = -1; }
      spawn(x, y, 1, 4, nx * 9, ny * 5);
    }
  };

  const onMove = (e: PointerEvent) => {
    if (!fixed()) rect();
    const x = (e.clientX - box.left) / cw, y = (e.clientY - box.top) / ch;
    if (!inside(x, y)) { mx = my = px = py = -999; return; }
    mx = x; my = y;
    if (px > -900) {
      const d = Math.hypot(mx - px, (my - py) * 2);
      if (d > 0.4) spawn(mx, my, Math.min(5, Math.round(d * 0.5)), 3 + Math.min(d, 12) * 0.6, -(mx - px) * 2, -(my - py) * 2);
    }
    px = mx; py = my; lastMoveAt = performance.now();
  };
  const onOver = (e: PointerEvent) => {
    if (o.hover === false) return;
    let el = (e.target as Element | null)?.closest?.(HOVER_SEL) ?? null;
    if (el && !fixed() && !host.contains(el) && !(host.parentElement?.contains(el))) el = null;
    if (el === hover?.el) return;
    if (hover) { hover.out = performance.now(); fading.push(hover); hover = null; }
    if (!el) return;
    if (!fixed()) rect();
    hover = { el, ...rectCells(el), t0: performance.now(), out: null };
    burst(hover);
  };
  const onDown = (e: PointerEvent) => {
    if (o.click === false) return;
    if (!fixed()) rect();
    const x = (e.clientX - box.left) / cw, y = (e.clientY - box.top) / ch;
    if (!inside(x, y)) return;
    rings.push({ x, y, t0: performance.now() });
    spawn(x, y, 22, 11);
  };
  const onLeave = () => { mx = my = px = py = -999; };
  const onScroll = () => { if (!fixed()) rect(); if (hover) Object.assign(hover, rectCells(hover.el)); };

  const draw = (now: number) => {
    if (dead) return;
    raf = requestAnimationFrame(draw);
    glitch.level *= 0.93;
    if (now - last < FRAME || document.hidden || o.paused?.()) return;
    const dt = Math.min(0.1, (now - last) / 1000); last = now;
    const T = (now / 1000) * (reduced ? 0.15 : SPEED), asp = ch / cw, sy = fixed() ? (scrollY / ch) * 0.3 : 0;
    const idle = Math.min(1, Math.max(0, (now - lastMoveAt - 1500) / 2500)), R = o.lens === false ? 0 : 11 * (1 - idle * 0.45);
    const g = glitch.level;
    const A: string[][] = [], B: string[][] = [];
    for (let y = 0; y < rows; y++) {
      const sh = g > 0.05 && Math.random() < g * 0.35 ? (Math.random() * g * 30) | 0 : 0;
      const ra: string[] = new Array(cols), rb: string[] = new Array(cols).fill(" ");
      for (let x = 0; x < cols; x++) {
        let X = x + sh, Y = y + sy, boost = 0, core = false;
        const dx = x - mx, dy = (y - my) * asp, d = Math.hypot(dx, dy);
        if (d < R) {
          const k = 1 - d / R, push = k * k * 5;
          if (d > 0.01) { X -= (dx / d) * push; Y -= ((dy / d) * push) / asp; }
          boost = Math.round(k * 4);
          core = d < R * 0.32 + Math.sin(T * 6 + d) * 0.6;
        }
        let v = Math.sin(X * 0.06 + T * 0.5) + Math.sin(Y * 0.14 - T * 0.35) + Math.sin((X + Y * 2) * 0.035 + T * 0.25) + Math.sin(Math.hypot(X - cols / 2, (Y - rows / 2 - sy) * asp) * 0.09 - T * 1.1);
        v = (v + 4) / 8;
        const i = Math.min(RAMP.length - 1, Math.floor(Math.pow(v, 2.4) * RAMP.length * 1.35) + boost);
        if (core && i > 0) { ra[x] = " "; rb[x] = RAMP[i]; }
        else if (!reduced && Math.random() < 0.0003 + g * 0.006) { ra[x] = " "; rb[x] = rnd(GL); }
        else ra[x] = RAMP[i];
      }
      A.push(ra); B.push(rb);
    }
    const put = (x: number, y: number, c: string) => {
      const ix = Math.round(x), iy = Math.round(y);
      if (iy < 0 || iy >= rows || ix < 0 || ix >= cols) return;
      A[iy][ix] = " "; B[iy][ix] = c;
    };
    for (let k = rings.length - 1; k >= 0; k--) {
      const r0 = rings[k], age = (now - r0.t0) / 1000, r = age * 38;
      if (age > 0.75) { rings.splice(k, 1); continue; }
      const steps = Math.max(12, Math.round(r * 5));
      for (let s = 0; s < steps; s++) {
        const ang = (s / steps) * Math.PI * 2;
        if (Math.random() < age * 1.1) continue;
        put(r0.x + Math.cos(ang) * r, r0.y + (Math.sin(ang) * r) / asp, age < 0.3 ? "▓" : age < 0.5 ? "▒" : "░");
      }
    }
    const edge = (h: Hover, strength: number) => {
      for (let x = h.x0; x <= h.x1; x++) for (const y of [h.y0, h.y1]) if (Math.random() < strength) put(x, y, SPARK[(Math.random() * SPARK.length) | 0]);
      for (let y = h.y0 + 1; y < h.y1; y++) for (const x of [h.x0, h.x1]) if (Math.random() < strength) put(x, y, SPARK[(Math.random() * SPARK.length) | 0]);
    };
    if (hover) {
      if (!hover.el.isConnected) hover = null;
      else { const age = (now - hover.t0) / 1000; edge(hover, 0.22 + Math.max(0, 0.6 - age) * 1.2); }
    }
    for (let k = fading.length - 1; k >= 0; k--) {
      const f = fading[k], age = (now - (f.out ?? now)) / 1000;
      if (age > 0.4) { fading.splice(k, 1); continue; }
      edge(f, 0.22 * (1 - age / 0.4));
    }
    for (let k = parts.length - 1; k >= 0; k--) {
      const p = parts[k];
      p.life -= dt;
      if (p.life <= 0) { parts.splice(k, 1); continue; }
      p.x += p.vx * dt; p.y += p.vy * dt;
      p.vx *= 0.94; p.vy = p.vy * 0.94 + 2.2 * dt;
      put(p.x, p.y, SPARK[Math.min(SPARK.length - 1, Math.floor((p.life / p.max) * SPARK.length))]);
    }
    a.textContent = A.map(r => r.join("")).join("\n");
    b.textContent = B.map(r => r.join("")).join("\n");
  };

  const opts: AddEventListenerOptions = { passive: true };
  const ro = new ResizeObserver(() => { if (!dead) size(); });
  void document.fonts.ready.then(() => {
    if (dead) return;
    size();
    ro.observe(a);
    raf = requestAnimationFrame(draw);
  });
  addEventListener("resize", size);
  addEventListener("pointermove", onMove, opts);
  addEventListener("pointerover", onOver, opts);
  addEventListener("pointerdown", onDown, opts);
  document.addEventListener("pointerleave", onLeave);
  addEventListener("scroll", onScroll, { passive: true, capture: true });
  return () => {
    dead = true;
    cancelAnimationFrame(raf);
    ro.disconnect();
    removeEventListener("resize", size);
    removeEventListener("pointermove", onMove);
    removeEventListener("pointerover", onOver);
    removeEventListener("pointerdown", onDown);
    document.removeEventListener("pointerleave", onLeave);
    removeEventListener("scroll", onScroll, { capture: true });
  };
}
