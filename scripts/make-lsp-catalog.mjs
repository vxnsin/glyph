// builds src/lsp-catalog.json: every language server in the mason registry (Apache-2.0,
// github.com/mason-org/mason-registry), with start commands and file types from nvim-lspconfig
// (Apache-2.0, github.com/neovim/nvim-lspconfig). install steps are resolved per platform: "win" (x64),
// "mac" (apple silicon) and "macx" (intel), the latter two only where they differ.
// run: node scripts/make-lsp-catalog.mjs
//
// step format, read by lsp_install in src-tauri/src/lsp.rs: each step is an argv. "@/" at the start
// of an argument means ~/.glyph/servers/. leading "env:K=V" items set variables. "sys:curl" and
// "sys:tar" are the tools in System32 on windows (git's tar can't read zip), plain curl/tar elsewhere.
// "mkdir" and "chmod" (make executable) run inside glyph.
import { mkdtempSync, readFileSync, readdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

const tmp = mkdtempSync(join(tmpdir(), "glyph-lsp-"));
const tar = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe");
async function unzip(url, name) {
  const file = join(tmp, name);
  writeFileSync(file, Buffer.from(await (await fetch(url)).arrayBuffer()));
  execFileSync(tar, ["-xf", file, "-C", tmp]);
}
await unzip("https://github.com/mason-org/mason-registry/releases/latest/download/registry.json.zip", "registry.zip");
await unzip("https://codeload.github.com/neovim/nvim-lspconfig/zip/refs/heads/master", "lspconfig.zip");
const registry = JSON.parse(readFileSync(join(tmp, "registry.json"), "utf8"));
const lcDir = join(tmp, readdirSync(tmp).find(d => d.startsWith("nvim-lspconfig")), "lsp");

const luaList = (src, key) => {
  const m = src.match(new RegExp(`^\\s*${key}\\s*=\\s*\\{([^{}]*)\\}`, "m"));
  if (!m) return null;
  const items = [...m[1].matchAll(/'([^']*)'|"([^"]*)"/g)].map(x => x[1] ?? x[2]);
  return m[1].replace(/'[^']*'|"[^"]*"|[\s,]|--[^\n]*/g, "") || !items.length ? null : items;
};
const lspconfig = name => {
  try {
    const src = readFileSync(join(lcDir, `${name}.lua`), "utf8");
    let cmd = luaList(src, "cmd");
    // cmd = function(...) local cmd = 'x' ... vim.lsp.rpc.start({ cmd, '--stdio' }, ...) end
    const fn = !cmd && src.match(/local cmd = '([^']+)'[\s\S]*?rpc\.start\(\{\s*cmd\s*((?:,\s*'[^']*'\s*)*)\}/);
    if (fn) cmd = [fn[1], ...[...fn[2].matchAll(/'([^']*)'/g)].map(x => x[1])];
    // cmd = function(...) return vim.lsp.rpc.start({ 'x', '--y' }, ...) end, or local cmd = { 'x', '--y' }
    const list = !cmd && src.match(/(?:rpc\.start\(\s*|local cmd = )\{\s*((?:'[^']*'\s*,?\s*)+)\}/);
    if (list) cmd = [...list[1].matchAll(/'([^']*)'/g)].map(x => x[1]);
    return { cmd, filetypes: luaList(src, "filetypes") };
  } catch { return {}; }
};

// arguments nvim-lspconfig doesn't give in a form this script can read
const ARGS = {
  "language-server-bitbake": ["--stdio"], "lean-language-server": ["--stdio"], nxls: ["--stdio"], "m68k-lsp-server": ["--stdio"],
  tsc: ["--lsp", "--stdio"],
  "angular-language-server": ["--stdio", "--tsProbeLocations", "@/node_modules", "--ngProbeLocations", "@/node_modules"],
};
// all npm servers share one folder, and typescript 7 has no tsserver.js: it gets its own folder, everyone else typescript 6
const EXTRA = { sqlls: ["vscode-languageserver-protocol@3.16.0"] };
// servers that don't talk over stdio, so glyph can't run them. gradle wants the named pipe of its vs code extension
const NO_STDIO = new Set(["gradle-language-server"]);

// vim file types that differ from vs code language ids
const FT = {
  sh: "shellscript", bash: "shellscript", zsh: "shellscript", cs: "csharp", "javascript.jsx": "javascriptreact",
  "typescript.tsx": "typescriptreact", objc: "objective-c", objcpp: "objective-cpp", make: "makefile", tex: "latex",
  plaintex: "tex", "markdown.mdx": "mdx", "yaml.docker-compose": "dockercompose", ps1: "powershell", dosbatch: "bat",
  "yaml.ansible": "ansible", "yaml.openapi": "yaml", "json.openapi": "json", text: "plaintext",
  gomod: "go.mod", gowork: "go.work", eruby: "erb", htmldjango: "django-html", "html.handlebars": "handlebars",
  "jinja.html": "jinja-html",
};

function render(tpl, ctx) {
  if (typeof tpl !== "string") return null;
  let ok = true;
  const out = tpl.replace(/\{\{\s*([\w.]+)\s*((?:\|\s*\w+\s*(?:"[^"]*")?\s*)*)\}\}/g, (_, path, filters) => {
    let v = path.split(".").reduce((o, k) => o?.[k], ctx);
    if (typeof v !== "string") { ok = false; return ""; }
    for (const [, f, arg] of filters.matchAll(/\|\s*(\w+)\s*(?:"([^"]*)")?/g)) {
      if (f === "strip_prefix") v = v.startsWith(arg) ? v.slice(arg.length) : v;
      else if (f === "strip_suffix") v = v.endsWith(arg) ? v.slice(0, -arg.length) : v;
      else ok = false;
    }
    return v;
  });
  return ok && !out.includes("{{") ? out : null;
}

// mason targets per platform glyph builds for, most specific first
const TARGETS = {
  win: { os: "win", names: ["win_x64", "win"], scripts: "Scripts", python: "python", exe: ".exe" },
  mac: { os: "darwin", names: ["darwin_arm64", "darwin", "unix"], scripts: "bin", python: "python3", exe: "" },
  macx: { os: "darwin", names: ["darwin_x64", "darwin", "unix"], scripts: "bin", python: "python3", exe: "" },
};
const pickFor = (list, t) => {
  const all = [].concat(list ?? []);
  const hit = a => [].concat(a.target ?? []);
  for (const n of t.names) { const a = all.find(a => hit(a).includes(n)); if (a) return a; }
  return all.length === 1 && !all[0].target ? all[0] : null;
};
const ARCHIVE = /\.(zip|vsix|tar|tar\.gz|tgz|tar\.xz|txz|tar\.bz2)$/i;

function parsePurl(id) {
  const m = id.match(/^pkg:(\w+)\/([^@?#]+)@([^?#]+)(?:\?([^#]*))?(?:#(.*))?$/);
  if (!m) return null;
  const q = Object.fromEntries(new URLSearchParams(m[4] ?? ""));
  return { type: m[1], name: decodeURIComponent(m[2]), version: decodeURIComponent(m[3]), q, sub: m[5] };
}

/** files to fetch into dir, then extracted where archives say so */
function downloads(dir, files) {
  const steps = [["mkdir", dir]];
  for (const [file, url] of files) {
    const [name, dest] = file.split(":");
    steps.push(["sys:curl", "-fsSL", "-o", `${dir}/${name}`, url]);
    if (ARCHIVE.test(name)) {
      const to = dest ? `${dir}/${dest.replace(/\/$/, "")}` : dir;
      if (dest) steps.push(["mkdir", to]);
      steps.push(["sys:tar", "-xf", `${dir}/${name}`, "-C", to]);
    } else if (/\.gz$/i.test(name)) return null; // single gzipped binaries: one server (millet), not worth a decompressor
    else if (!/\.(exe|jar|js)$/i.test(name)) steps.push(["chmod", `${dir}/${name}`]);
  }
  return steps;
}

/** how one package installs and starts on one platform: { cmd, check, steps? } or null */
function forTarget(p, purl, t, lc) {
  const { type, name, version, q } = purl;
  const id = p.name;
  const ctx = { version, source: {} };
  let steps = null, base = "";
  const sp = p.source.supported_platforms;
  const ok = !sp || sp.some(x => x.startsWith(t.os) || (t.os === "darwin" && x === "unix"));
  const extra = [...(p.source.extra_packages ?? []), ...(EXTRA[id] ?? [])].map(x => (/^typescript(@|$)/.test(x) ? "typescript@6" : x));

  if (ok) {
    if (id === "tsc") steps = [["npm", "install", "--prefix", "@/tsc", "--no-fund", "--no-audit", `${name}@${version}`]];
    else if (type === "npm") steps = [["npm", "install", "--prefix", "@/", "--no-fund", "--no-audit", `${name}@${version}`, ...extra]];
    else if (type === "pypi") {
      base = `@/pypi/${id}`;
      const pkg = q.extra ? `${name}[${q.extra}]` : name;
      steps = [[t.python, "-m", "venv", base], [`${base}/${t.scripts}/python${t.exe}`, "-m", "pip", "install", "--disable-pip-version-check", `${pkg}==${version}`, ...extra]];
    } else if (type === "cargo") {
      const src = q.repository_url ? ["--git", q.repository_url, "--rev", version] : ["--version", version];
      steps = [["cargo", "install", "--root", "@/cargo", "--locked", ...(q.features ? ["--features", q.features] : []), name, ...src]];
    } else if (type === "golang") steps = [["env:GOBIN=@/go", "go", "install", `${name}${purl.sub ? "/" + purl.sub : ""}@${version}`]];
    else if (type === "nuget") steps = [["dotnet", "tool", "install", "--tool-path", "@/dotnet", name, "--version", version]];
    else if (type === "gem") steps = [["gem", "install", name, "-v", version, ...extra]];
    else if (type === "github" && p.source.asset) {
      const a = pickFor(p.source.asset, t);
      if (a) {
        ctx.source.asset = { ...a, file: typeof a.file === "string" ? render(a.file, { version }) ?? a.file : a.file };
        const files = [].concat(a.file).map(f => render(f, ctx));
        if (files.every(Boolean)) {
          base = `@/github/${id}`;
          steps = downloads(base, files.map(f => [f, `https://github.com/${name}/releases/download/${version}/${f.split(":")[0]}`]));
          if (typeof a.bin === "string") ctx.source.asset = { ...ctx.source.asset, bin: render(a.bin, ctx) };
          else if (a.bin && typeof a.bin === "object") ctx.source.asset = { ...ctx.source.asset, bin: Object.fromEntries(Object.entries(a.bin).map(([k, v]) => [k, render(v, ctx)])) };
        }
      }
    } else if (type === "generic" && p.source.download) {
      const d = pickFor(p.source.download, t);
      if (d?.files) {
        ctx.source.download = d;
        const files = Object.entries(d.files).map(([f, u]) => [render(f, ctx), render(u, ctx)]);
        if (files.every(([f, u]) => f && u)) { base = `@/generic/${id}`; steps = downloads(base, files); }
      }
    } else if (type === "openvsx" && p.source.download) {
      const file = render(p.source.download.file, ctx);
      const [ns, ext] = name.split("/");
      if (file) { base = `@/openvsx/${id}`; steps = downloads(base, [[file, `https://open-vsx.org/api/${ns}/${ext}/${version}/file/${file}`]]); }
    }
  }

  // the binary a mason "bin" entry points at, as [exe, ...args] and a path to test for
  const binOf = spec => {
    const v = render(spec, ctx) ?? spec;
    const [, kind, rest] = v.match(/^([\w-]+):(.*)$/) ?? [null, "path", v];
    const local = r => `${base}/${r.replace(/^\.\//, "")}`;
    switch (kind) {
      case "npm": case "gem": return { exe: [rest], check: rest };
      case "pypi": return base ? { exe: [`${base}/${t.scripts}/${rest}`], check: `${base}/${t.scripts}/${rest}` } : null;
      case "cargo": return { exe: [`@/cargo/bin/${rest}`], check: `@/cargo/bin/${rest}` };
      case "golang": return { exe: [`@/go/${rest}`], check: `@/go/${rest}` };
      case "nuget": return { exe: [`@/dotnet/${rest}`], check: `@/dotnet/${rest}` };
      case "exec": case "path": return base ? { exe: [local(rest)], check: local(rest) } : null;
      case "node": return base ? { exe: ["node", local(rest)], check: local(rest) } : null;
      case "java-jar": return base ? { exe: ["java", "-jar", local(rest)], check: local(rest) } : null;
      case "python": return base ? { exe: [t.python, local(rest)], check: local(rest) } : null;
      case "dotnet": return base ? { exe: ["dotnet", local(rest)], check: local(rest) } : null;
      case "php": case "ruby": return base ? { exe: [kind, local(rest)], check: local(rest) } : null;
      default: return null;
    }
  };
  const bins = Object.entries(p.bin ?? {});
  const main = (lc.cmd && bins.find(([k]) => k === lc.cmd[0])) ?? bins[0];
  const bin = id === "tsc" ? { exe: ["@/tsc/node_modules/.bin/tsc"], check: "@/tsc/node_modules/.bin/tsc" } : main && binOf(main[1]);
  if (!bin || NO_STDIO.has(id)) steps = null;
  // lspconfig's arguments only count when they belong to this binary, not to a launcher like "java -jar"
  const mine = lc.cmd && (bins.some(([k]) => k === lc.cmd[0]) || !["java", "cs", "scarb", "node", "v", "snyk", "erg"].includes(lc.cmd[0]));
  const cmd = bin ? [...bin.exe, ...(ARGS[id] ?? (mine ? lc.cmd.slice(1) : []))] : lc.cmd ?? (main ? [main[0]] : null);
  if (!cmd || cmd.some(c => c.includes("{{"))) return null;
  return { cmd, check: bin?.check ?? cmd[0], ...(steps ? { steps } : {}) };
}

const out = [];
const count = { win: 0, mac: 0, macx: 0 };
for (const p of registry.filter(p => p.categories.includes("LSP"))) {
  const purl = parsePurl(p.source.id);
  if (!purl) continue;
  const lc = p.neovim?.lspconfig ? lspconfig(p.neovim.lspconfig) : {};
  const per = Object.fromEntries(Object.entries(TARGETS).map(([k, t]) => [k, forTarget(p, purl, t, lc)]));
  if (!per.win && !per.mac) continue;
  for (const k of Object.keys(count)) if (per[k]?.steps) count[k]++;
  // mac only where it differs from windows, intel mac only where it differs from apple silicon
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const ids = [...new Set((lc.filetypes ?? p.languages.map(l => l.toLowerCase())).map(f => FT[f] ?? f))];
  const desc = p.description.replace(/\s+/g, " ").trim();
  out.push({
    id: p.name, desc: desc.length > 160 ? desc.slice(0, 157).replace(/\s\S*$/, "") + "…" : desc, home: p.homepage,
    langs: p.languages, ids, kind: purl.type, version: purl.version,
    win: per.win ?? { cmd: per.mac.cmd, check: per.mac.check },
    ...(per.mac && !same(per.mac, per.win) ? { mac: per.mac } : {}),
    ...(per.macx && !same(per.macx, per.mac ?? per.win) ? { macx: per.macx } : {}),
  });
}
out.sort((a, b) => a.id.localeCompare(b.id));
writeFileSync(new URL("../src/lsp-catalog.json", import.meta.url), JSON.stringify(out) + "\n");
rmSync(tmp, { recursive: true, force: true });
console.log(`${out.length} servers. installable: windows ${count.win}, macos arm64 ${count.mac}, macos x64 ${count.macx}`);
