// downloads vscode's built-in language extensions (grammars, language configs, snippets) from
// open vsx into extensions/vscode.<name>. they are MIT licensed by microsoft, see LICENSE-vscode.txt.
// usage: node scripts/fetch-builtins.mjs php lua java …
import { mkdtempSync, rmSync, writeFileSync, cpSync, readdirSync, existsSync, copyFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

const VERSION = "1.95.3";
const root = new URL("..", import.meta.url).pathname.replace(/^\/(\w:)/, "$1");
for (const name of process.argv.slice(2)) {
  const dest = join(root, "extensions", `vscode.${name}`);
  if (existsSync(dest)) { console.log(`skip ${name} (already there)`); continue; }
  const meta = await (await fetch(`https://open-vsx.org/api/vscode/${name}/${VERSION}`)).json();
  if (!meta.files?.download) { console.log(`no ${name} on open vsx`); continue; }
  const tmp = mkdtempSync(join(tmpdir(), "glyph-builtin-"));
  const zip = join(tmp, "x.zip");
  writeFileSync(zip, Buffer.from(await (await fetch(meta.files.download)).arrayBuffer()));
  execFileSync("powershell", ["-NoProfile", "-Command", "Expand-Archive", "-LiteralPath", zip, "-DestinationPath", join(tmp, "out")]);
  cpSync(join(tmp, "out", "extension"), dest, { recursive: true });
  for (const f of readdirSync(dest)) if (/^package\.nls\..+\.json$/.test(f)) rmSync(join(dest, f));
  copyFileSync(join(root, "extensions", "vscode.rust", "LICENSE-vscode.txt"), join(dest, "LICENSE-vscode.txt"));
  rmSync(tmp, { recursive: true, force: true });
  console.log(`ok ${name}`);
}
