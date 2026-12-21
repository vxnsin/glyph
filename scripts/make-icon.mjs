// draws the app icon as svg: a black pixel "g" and block cursor on a red rounded tile. the art sits
// on a 16x16 grid so 16, 32, 48, 64 and 256 px stay sharp in the taskbar.
// run: node scripts/make-icon.mjs && npx tauri icon src-tauri/icons/source.svg
import { writeFileSync } from "node:fs";

const ART = [
  "....#####.......",
  "...##...##.###..",
  "...##...##.###..",
  "...##...##.###..",
  "....######.###..",
  "........##......",
  "...######.......",
];
const S = 1024, u = S / 16, top = 4;

const px = [];
ART.forEach((row, r) => [...row].forEach((ch, c) => {
  if (ch === "#") px.push(`<rect x="${c * u}" y="${(r + top) * u}" width="${u}" height="${u}"/>`);
}));

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${S}" height="${S}" viewBox="0 0 ${S} ${S}">
  <defs>
    <linearGradient id="tile" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ff4b3e"/><stop offset="1" stop-color="#d4141f"/></linearGradient>
  </defs>
  <rect x="${u / 2}" y="${u / 2}" width="${S - u}" height="${S - u}" rx="${3.6 * u}" fill="url(#tile)"/>
  <g fill="#0b0b0b" shape-rendering="crispEdges">${px.join("")}</g>
</svg>
`;
writeFileSync(process.argv[2] ?? "src-tauri/icons/source.svg", svg);
console.log("wrote", process.argv[2] ?? "src-tauri/icons/source.svg");
