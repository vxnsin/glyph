// draws "› glyph" in the pixel style of the app icon, with a block cursor, scanlines and corner
// brackets on black: docs/wordmark.svg for the readme and docs/social-preview.svg for github.
// run: node scripts/make-wordmark.mjs, then render the preview to png at 1280x640
// (msedge --headless --screenshot=docs/social-preview.png --window-size=1280,640 docs/social-preview.svg)
import { readFileSync, writeFileSync } from "node:fs";

const LETTERS = {
  "›": ["...", "...", "#..", ".#.", "..#", ".#.", "#..", "...", "..."],
  g: [".....", ".....", ".####", "#...#", "#...#", "#...#", ".####", "....#", "####."],
  l: ["##.", ".#.", ".#.", ".#.", ".#.", ".#.", "###", "...", "..."],
  y: [".....", ".....", "#...#", "#...#", "#...#", "#...#", ".####", "....#", "####."],
  p: [".....", ".....", "####.", "#...#", "#...#", "#...#", "####.", "#....", "#...."],
  h: ["#....", "#....", "####.", "#...#", "#...#", "#...#", "#...#", ".....", "....."],
};
const TEXT = ["›", " ", "g", "l", "y", "p", "h"];
const ROWS = 9, CURSOR_COLS = 3;
const widthOf = (ch) => (ch === " " ? 1 : LETTERS[ch][0].length);
const COLS = TEXT.reduce((n, ch) => n + widthOf(ch) + 1, 0) + CURSOR_COLS;

function wordmark(cx, top, cell, animate) {
  const gap = Math.max(2, Math.round(cell / 7));
  const ox = Math.round(cx - (COLS * cell) / 2);
  const px = (c, r) => `<rect x="${ox + c * cell + gap / 2}" y="${top + r * cell + gap / 2}" width="${cell - gap}" height="${cell - gap}" rx="${gap}"/>`;
  const prompt = [], word = [];
  let col = 0;
  for (const ch of TEXT) {
    if (ch !== " ") LETTERS[ch].forEach((row, r) => [...row].forEach((v, c) => {
      if (v === "#") (ch === "›" ? prompt : word).push(px(col + c, r));
    }));
    col += widthOf(ch) + 1;
  }
  const cursor = `<rect x="${ox + col * cell + gap / 2}" y="${top + 2 * cell + gap / 2}" width="${cell * 2 - gap}" height="${cell * 5 - gap}" rx="${gap}"/>`;
  const blink = animate ? `<animate attributeName="opacity" values="1;1;0;0" keyTimes="0;0.5;0.5;1" dur="1.1s" repeatCount="indefinite"/>` : "";
  return `<g fill="url(#red)" opacity="0.45" filter="url(#glow)">${word.join("")}</g>
  <g fill="#5a5a5a">${prompt.join("")}</g>
  <g fill="url(#red)">${word.join("")}</g>
  <g fill="url(#cur)">${blink}${cursor}</g>`;
}

function frame(W, H, body, extraDefs = "") {
  const lines = [];
  for (let y = 0; y < H; y += 6) lines.push(`<rect x="0" y="${y}" width="${W}" height="2"/>`);
  const k = 44, t = 5, m = 28;
  const brackets = [[m, m, 1, 1], [W - m, m, -1, 1], [m, H - m, 1, -1], [W - m, H - m, -1, -1]]
    .map(([x, y, sx, sy]) =>
      `<rect x="${sx > 0 ? x : x - k}" y="${sy > 0 ? y : y - t}" width="${k}" height="${t}"/>` +
      `<rect x="${sx > 0 ? x : x - t}" y="${sy > 0 ? y : y - k}" width="${t}" height="${k}"/>`).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <defs>
    <linearGradient id="red" x1="0" y1="0" x2="0.15" y2="1"><stop offset="0" stop-color="#ff5a4a"/><stop offset="0.55" stop-color="#ff2a2a"/><stop offset="1" stop-color="#b80f1a"/></linearGradient>
    <linearGradient id="cur" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="#cfcfcf"/></linearGradient>
    <filter id="glow" x="-20%" y="-60%" width="140%" height="220%"><feGaussianBlur stdDeviation="18"/></filter>${extraDefs}
  </defs>
  <rect width="${W}" height="${H}" rx="${H > 400 ? 0 : 18}" fill="#000"/>
  ${body}
  <g fill="#000" opacity="0.28">${lines.join("")}</g>
  <g fill="#ff2a2a">${brackets}</g>
</svg>
`;
}

const out = (name, svg) => {
  writeFileSync(new URL(`../docs/${name}`, import.meta.url), svg);
  console.log(`wrote docs/${name}`);
};

out("wordmark.svg", frame(1280, 320, wordmark(640, 61, 22, true)));

// the font is embedded so the png render doesn't depend on installed fonts
const font = (w) => readFileSync(new URL(`../node_modules/@fontsource/jetbrains-mono/files/jetbrains-mono-latin-${w}-normal.woff2`, import.meta.url)).toString("base64");
const fontDefs = `
    <style>
      @font-face { font-family: jbm; font-weight: 400; src: url(data:font/woff2;base64,${font(400)}) format("woff2"); }
      @font-face { font-family: jbm; font-weight: 700; src: url(data:font/woff2;base64,${font(700)}) format("woff2"); }
      text { font-family: jbm, Consolas, monospace; }
    </style>`;
out("social-preview.svg", frame(1280, 640, `${wordmark(640, 150, 26, false)}
  <text x="640" y="470" text-anchor="middle" font-size="34" font-weight="700" fill="#f2f2f2">every glyph counts.</text>
  <text x="640" y="522" text-anchor="middle" font-size="22" fill="#8a8a8a">a code editor for windows that runs vs code extensions</text>
  <text x="640" y="562" text-anchor="middle" font-size="18" fill="#ff2a2a">rust · tauri · codemirror · open vsx</text>`, fontDefs));
