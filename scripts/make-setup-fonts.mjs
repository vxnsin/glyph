// unpacks the fontsource jetbrains mono woff files (latin, 400 + 700) to plain ttf for the
// setup window, which draws with gdi and can't read woff. run: node scripts/make-setup-fonts.mjs
import { readFileSync, writeFileSync, copyFileSync } from "node:fs";
import { inflateSync } from "node:zlib";

const src = new URL("../node_modules/@fontsource/jetbrains-mono/", import.meta.url);
const out = new URL("../setup/assets/", import.meta.url);

function woffToTtf(woff) {
  const n = woff.readUInt16BE(12);
  const tables = [];
  for (let i = 0; i < n; i++) {
    const o = 44 + i * 20;
    const [tag, off, comp, orig, sum] = [woff.readUInt32BE(o), woff.readUInt32BE(o + 4), woff.readUInt32BE(o + 8), woff.readUInt32BE(o + 12), woff.readUInt32BE(o + 16)];
    const raw = woff.subarray(off, off + comp);
    tables.push({ tag, sum, data: comp < orig ? inflateSync(raw) : raw });
  }
  const pow = 2 ** Math.floor(Math.log2(n));
  const head = Buffer.alloc(12 + n * 16);
  head.writeUInt32BE(woff.readUInt32BE(4), 0);
  head.writeUInt16BE(n, 4);
  head.writeUInt16BE(pow * 16, 6);
  head.writeUInt16BE(Math.log2(pow), 8);
  head.writeUInt16BE(n * 16 - pow * 16, 10);
  const parts = [head];
  let off = head.length;
  tables.forEach((t, i) => {
    const o = 12 + i * 16;
    head.writeUInt32BE(t.tag, o);
    head.writeUInt32BE(t.sum, o + 4);
    head.writeUInt32BE(off, o + 8);
    head.writeUInt32BE(t.data.length, o + 12);
    const pad = (4 - (t.data.length % 4)) % 4;
    parts.push(t.data, Buffer.alloc(pad));
    off += t.data.length + pad;
  });
  return Buffer.concat(parts);
}

for (const w of [400, 700]) {
  const ttf = woffToTtf(readFileSync(new URL(`files/jetbrains-mono-latin-${w}-normal.woff`, src)));
  writeFileSync(new URL(`jetbrains-mono-${w}.ttf`, out), ttf);
  console.log(`wrote setup/assets/jetbrains-mono-${w}.ttf (${ttf.length} bytes)`);
}
copyFileSync(new URL("LICENSE", src), new URL("OFL.txt", out));
