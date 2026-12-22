// builds the windows installer: glyph without tauri's bundler, then setup/ with glyph.exe, its
// resources and the file associations from tauri.conf.json packed in.
// output: src-tauri/target/release/bundle/setup/glyph_<version>_x64-setup.exe
// with TAURI_SIGNING_PRIVATE_KEY set it also signs the setup and writes latest.json for the updater.
// run: node scripts/build-setup.mjs [--skip-app] [--notes <file>]
import { execSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateRawSync } from "node:zlib";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);
const flag = (f) => argv.includes(f);
const opt = (f) => (argv.includes(f) ? argv[argv.indexOf(f) + 1] : undefined);
const run = (cmd, env = {}) => execSync(cmd, { cwd: root, stdio: "inherit", env: { ...process.env, ...env } });

const conf = JSON.parse(readFileSync(join(root, "src-tauri/tauri.conf.json"), "utf8"));
const version = conf.version;
const tag = process.env.GITHUB_REF_TYPE === "tag" ? process.env.GITHUB_REF_NAME : undefined;
if (tag && tag !== `v${version}`) throw new Error(`tag ${tag} doesn't match version ${version} in tauri.conf.json`);

if (!flag("--skip-app")) run("npx tauri build --no-bundle");

const rel = join(root, "src-tauri/target/release");
const files = [["glyph.exe", join(rel, "glyph.exe")]];
// gnu builds load the webview2 loader at runtime, msvc builds link it in
if (existsSync(join(rel, "WebView2Loader.dll"))) files.push(["WebView2Loader.dll", join(rel, "WebView2Loader.dll")]);
const walk = (dir) => readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? walk(join(dir, n)) : [join(dir, n)]));
// scripts/make-menu-package.mjs leaves the signed windows 11 menu package and its resources here
const menu = join(root, "src-tauri/target/menu/tauri.conf.json");
const extra = existsSync(menu) ? JSON.parse(readFileSync(menu, "utf8")).bundle.resources : {};
for (const [src, dest] of Object.entries({ ...conf.bundle.resources, ...extra })) {
  const from = join(root, "src-tauri", src);
  if (statSync(from).isDirectory()) for (const f of walk(from)) files.push([join(dest, relative(from, f)).replaceAll("\\", "/"), f]);
  else files.push([dest, from]);
}

const head = Buffer.alloc(8);
head.write("GPAK", 0);
head.writeUInt32LE(files.length, 4);
const parts = [head];
let raw = 0;
for (const [name, path] of files) {
  const data = readFileSync(path);
  const comp = deflateRawSync(data, { level: 9 });
  const n = Buffer.from(name, "utf8");
  const meta = Buffer.alloc(2 + n.length + 16);
  meta.writeUInt16LE(n.length, 0);
  n.copy(meta, 2);
  meta.writeBigUInt64LE(BigInt(data.length), 2 + n.length);
  meta.writeBigUInt64LE(BigInt(comp.length), 10 + n.length);
  parts.push(meta, comp);
  raw += data.length;
}
mkdirSync(join(root, "setup/target"), { recursive: true });
const pak = join(root, "setup/target/payload.pak");
writeFileSync(pak, Buffer.concat(parts));
console.log(`payload: ${files.length} files, ${(raw / 1e6).toFixed(1)} MB -> ${(statSync(pak).size / 1e6).toFixed(1)} MB`);

const assoc = (conf.bundle.fileAssociations ?? []).map((a) => `${a.name}:${a.ext.join(",")}`).join(";");
run("cargo build --release --manifest-path setup/Cargo.toml", { GLYPH_VERSION: version, GLYPH_ASSOC: assoc });

const outDir = join(rel, "bundle/setup");
mkdirSync(outDir, { recursive: true });
const name = `glyph_${version}_x64-setup.exe`;
const exe = join(outDir, name);
// the payload goes after the exe, so uninstall.exe can be the stub alone
const payload = readFileSync(pak);
const tail = Buffer.alloc(12);
tail.writeBigUInt64LE(BigInt(payload.length), 0);
tail.write("GEND", 8);
writeFileSync(exe, Buffer.concat([readFileSync(join(root, "setup/target/release/glyph-setup.exe")), payload, tail]));
console.log(`wrote ${relative(root, exe)} (${(statSync(exe).size / 1e6).toFixed(1)} MB)`);

if (process.env.TAURI_SIGNING_PRIVATE_KEY) {
  // the updater runs with requireSignedVersion, only `tauri build` adds the version by itself
  run(`npx tauri signer sign --app-version ${version} "${exe}"`);
  const repo = process.env.GITHUB_REPOSITORY ?? "vxnsin/glyph";
  const notesFile = opt("--notes");
  const entry = {
    signature: readFileSync(`${exe}.sig`, "utf8").trim(),
    url: `https://github.com/${repo}/releases/download/v${version}/${name}`,
  };
  const latest = {
    version,
    notes: notesFile ? readFileSync(notesFile, "utf8").trim() : "",
    pub_date: new Date().toISOString(),
    // the setup is built without tauri's bundler, so the updater asks for the plain target
    platforms: { "windows-x86_64": entry, "windows-x86_64-nsis": entry },
  };
  writeFileSync(join(outDir, "latest.json"), JSON.stringify(latest, null, 2));
  console.log("signed, wrote latest.json");
}
