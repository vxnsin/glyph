// draws the app icon as svg: a pixel "g" in a red gradient with a block cursor, scanlines and the
// corner brackets of vensin.dev's boxes, on a dark rounded tile.
// run: node scripts/make-icon.mjs && npx tauri icon src-tauri/icons/source.svg
import { writeFileSync } from "node:fs";

const G = [
  ".#######.",
  "##.....##",
  "##.....##",
  "##.....##",
  "##....###",
  ".#####.##",
  ".......##",
  "##.....##",
  ".#######.",
];
const S = 1024, cell = 58, gap = 6;
const cols = G[0].length + 1 + 2; // glyph, a gap, a two-cell cursor
const ox = Math.round((S - cols * cell) / 2), oy = Math.round((S - G.length * cell) / 2) + 6;

const rects = [];
G.forEach((row, r) => [...row].forEach((ch, c) => {
  if (ch === "#") rects.push(`<rect x="${ox + c * cell + gap / 2}" y="${oy + r * cell + gap / 2}" width="${cell - gap}" height="${cell - gap}" rx="6"/>`);
}));
const cursor = `<rect x="${ox + (G[0].length + 1) * cell + gap / 2}" y="${oy + 1 * cell + gap / 2}" width="${cell * 2 - gap}" height="${cell * 5 - gap}" rx="6"/>`;

const k = 118, t = 16, m = 128; // bracket length, thickness, inset
const lines = [];
for (let y = 0; y < S; y += 8) lines.push(`<rect x="0" y="${y}" width="${S}" height="3"/>`);

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${S}" height="${S}" viewBox="0 0 ${S} ${S}">
  <defs>
    <linearGradient id="tile" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#161616"/><stop offset="1" stop-color="#050505"/></linearGradient>
    <linearGradient id="red" x1="0" y1="0" x2="0.4" y2="1"><stop offset="0" stop-color="#ff5a4a"/><stop offset="0.55" stop-color="#ff2a2a"/><stop offset="1" stop-color="#b80f1a"/></linearGradient>
    <linearGradient id="cur" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="#cfcfcf"/></linearGradient>
    <filter id="glow" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="26"/></filter>
    <clipPath id="clip"><rect x="40" y="40" width="${S - 80}" height="${S - 80}" rx="210"/></clipPath>
  </defs>
  <rect x="40" y="40" width="${S - 80}" height="${S - 80}" rx="210" fill="url(#tile)"/>
  <g clip-path="url(#clip)">
    <g fill="#ff2a2a" opacity="0.55" filter="url(#glow)">${rects.join("")}</g>
    <g fill="url(#red)">${rects.join("")}</g>
    <g fill="url(#cur)">${cursor}</g>
    <g fill="#000" opacity="0.22">${lines.join("")}</g>
  </g>
  <g fill="#ff2a2a">
    <rect x="${m}" y="${m}" width="${k}" height="${t}" rx="3"/><rect x="${m}" y="${m}" width="${t}" height="${k}" rx="3"/>
    <rect x="${S - m - k}" y="${S - m - t}" width="${k}" height="${t}" rx="3"/><rect x="${S - m - t}" y="${S - m - k}" width="${t}" height="${k}" rx="3"/>
  </g>
  <rect x="40.5" y="40.5" width="${S - 81}" height="${S - 81}" rx="210" fill="none" stroke="#2c2c2c" stroke-width="3"/>
</svg>
`;
writeFileSync(process.argv[2] ?? "src-tauri/icons/source.svg", svg);
console.log("wrote", process.argv[2] ?? "src-tauri/icons/source.svg");
