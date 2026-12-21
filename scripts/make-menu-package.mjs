// builds glyph-shell.msix, the sparse package behind "Open with glyph" in the windows 11 explorer menu,
// and a list of the files the setup has to carry (glyph_shell.dll, the msix, the certificate). needs the windows sdk (makeappx, signtool)
// and MENU_CERT_PFX (base64 of ~/.tauri/glyph-menu.pfx) plus MENU_CERT_PASSWORD.
// run: node scripts/make-menu-package.mjs, then node scripts/build-setup.mjs packs it into the setup
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const root = new URL("..", import.meta.url).pathname.replace(/^\/([A-Z]:)/i, "$1");
const tauri = join(root, "src-tauri");
const out = join(tauri, "target", "menu");
const stage = join(out, "stage");
const run = (exe, args, opts = {}) => execFileSync(exe, args, { stdio: "inherit", ...opts });

const { pfx, password } = { pfx: process.env.MENU_CERT_PFX, password: process.env.MENU_CERT_PASSWORD };
if (!pfx || !password) throw new Error("MENU_CERT_PFX and MENU_CERT_PASSWORD are needed to sign the package");

// newest sdk tools: C:\Program Files (x86)\Windows Kits\10\bin\<version>\x64
const kits = "C:\\Program Files (x86)\\Windows Kits\\10\\bin";
const sdk = readdirSync(kits).filter(d => /^10\./.test(d)).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).pop();
const tool = name => join(kits, sdk, "x64", name);

run("cargo", ["build", "--release", "-p", "glyph-shell", "--manifest-path", join(tauri, "Cargo.toml")]);

rmSync(out, { recursive: true, force: true });
mkdirSync(stage, { recursive: true });
const version = JSON.parse(readFileSync(join(tauri, "tauri.conf.json"), "utf8")).version.split(/[.-]/).slice(0, 3).join(".") + ".0";
writeFileSync(join(stage, "AppxManifest.xml"), readFileSync(join(tauri, "windows", "menu", "AppxManifest.xml"), "utf8").replace(`Version="$VERSION"`, `Version="${version}"`));
copyFileSync(join(tauri, "icons", "Square44x44Logo.png"), join(stage, "logo.png"));

const msix = join(out, "glyph-shell.msix");
run(tool("makeappx.exe"), ["pack", "/o", "/nv", "/d", stage, "/p", msix]);
const key = join(out, "menu.pfx");
writeFileSync(key, Buffer.from(pfx, "base64"));
try {
  run(tool("signtool.exe"), ["sign", "/fd", "SHA256", "/f", key, "/p", password, msix]);
} finally {
  rmSync(key, { force: true });
}

writeFileSync(join(out, "tauri.conf.json"), JSON.stringify({
  bundle: {
    resources: {
      "target/release/glyph_shell.dll": "glyph_shell.dll",
      "target/menu/glyph-shell.msix": "glyph-shell.msix",
      "windows/menu/glyph-menu.cer": "glyph-menu.cer",
    },
  },
}, null, 2) + "\n");
console.log(`signed ${msix} (version ${version})`);
