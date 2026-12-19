// draws the app icon: a red pixel "g" with a block cursor on black, 1024x1024 png.
// run: node scripts/make-icon.mjs && npx tauri icon src-tauri/icons/source.png
import { deflateSync } from "node:zlib";
import { writeFileSync } from "node:fs";

const G = [
  "..........",
  "..........",
  "..######..",
  ".##....##.",
  ".##....##.",
  ".##....##.",
  "..#######.",
  ".......##.",
  ".##....##.",
  "..######..",
  "..........",
];
const S = 1024, cell = 72, ox = Math.round((S - G[0].length * cell) / 2) - 40, oy = Math.round((S - G.length * cell) / 2);
const px = Buffer.alloc(S * S * 4);
const set = (x, y, [r, g, b]) => { const i = (y * S + x) * 4; px[i] = r; px[i + 1] = g; px[i + 2] = b; px[i + 3] = 255; };
for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) set(x, y, [0, 0, 0]);
const block = (cx, cy, w, h, c) => { for (let y = cy; y < cy + h; y++) for (let x = cx; x < cx + w; x++) set(x, y, c); };
G.forEach((row, r) => [...row].forEach((ch, c) => { if (ch === "#") block(ox + c * cell + 4, oy + r * cell + 4, cell - 8, cell - 8, [255, 42, 42]); }));
// cursor block to the right of the glyph
block(ox + 10 * cell + 8, oy + 7 * cell + 4, cell - 8, cell * 2 - 8, [232, 232, 232]);
// thin corner brackets like the site's boxes
const k = 40, t = 10, m = 40;
block(m, m, k * 3, t, [255, 42, 42]); block(m, m, t, k * 3, [255, 42, 42]);
block(S - m - k * 3, S - m - t, k * 3, t, [255, 42, 42]); block(S - m - t, S - m - k * 3, t, k * 3, [255, 42, 42]);

const raw = Buffer.alloc((S * 4 + 1) * S);
for (let y = 0; y < S; y++) { raw[y * (S * 4 + 1)] = 0; px.copy(raw, y * (S * 4 + 1) + 1, y * S * 4, (y + 1) * S * 4); }
const crcT = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = b => { let c = 0xffffffff; for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type, data) => { const l = Buffer.alloc(4); l.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };
const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(S, 0); ihdr.writeUInt32BE(S, 4); ihdr[8] = 8; ihdr[9] = 6;
const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
writeFileSync(process.argv[2] ?? "src-tauri/icons/source.png", png);
