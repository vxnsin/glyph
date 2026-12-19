// smoke test for the extension host without the editor: plays the editor's side of the
// protocol, opens a document, runs extension commands and checks the edits that come back.
// usage: node scripts/host-smoke.mjs <unpacked-extension-dir>...
//   (each dir is the `extension/` folder of a vsix)
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const dirs = process.argv.slice(2);
if (!dirs.length) { console.error("give me at least one unpacked extension folder"); process.exit(2); }

const host = spawn(process.execPath, [path.join(root, "exthost/dist/host.js")], { stdio: ["pipe", "pipe", "pipe"] });
host.stderr.on("data", d => process.stderr.write("  [host stderr] " + d));

let seq = 0, buf = "";
const waiting = new Map();
const docText = new Map();
const send = m => host.stdin.write(JSON.stringify(m) + "\n");
const req = (method, params) => new Promise((ok, fail) => { const id = ++seq; waiting.set(id, { ok, fail }); send({ id, method, params }); });

// what the editor ui would answer
const ui = {
  "editor/applyEdits"({ path: p, edits }) {
    let lines = docText.get(p).split("\n");
    const off = pos => lines.slice(0, pos.line).reduce((n, l) => n + l.length + 1, 0) + pos.character;
    let text = docText.get(p);
    const sorted = [...edits].sort((a, b) => off(b.range.start) - off(a.range.start));
    for (const e of sorted) text = text.slice(0, off(e.range.start)) + e.text + text.slice(off(e.range.end));
    const changes = [{ from: 0, to: docText.get(p).length, insert: text }];
    docText.set(p, text);
    send({ method: "doc/change", params: { path: p, version: Date.now() % 100000, changes } });
    return true;
  },
  "window/showQuickPick"({ items }) { return items.findIndex(i => /snake/i.test(i.label)); },
  "window/showMessage"({ message }) { console.log("  message:", message); return null; },
  "commands/listUi"() { return []; },
};

host.stdout.on("data", d => {
  buf += d;
  let i;
  while ((i = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1);
    const m = JSON.parse(line);
    if (m.id !== undefined && !m.method) { const w = waiting.get(m.id); waiting.delete(m.id); m.error ? w.fail(new Error(m.error)) : w.ok(m.result); continue; }
    if (m.id !== undefined) { const h = ui[m.method]; send({ id: m.id, result: h ? h(m.params) : null }); continue; }
    if (m.method === "log") console.log(`  [${m.params.level}] ${m.params.text}`);
  }
});

const extensions = dirs.map(d => {
  const manifest = JSON.parse(readFileSync(path.join(d, "package.json"), "utf8"));
  return { id: `${manifest.publisher}.${manifest.name}`.toLowerCase(), path: d.replace(/\\/g, "/"), manifest };
});
let failures = 0;
const check = (name, got, want) => {
  const ok = got === want;
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : `\n     got:  ${JSON.stringify(got)}\n     want: ${JSON.stringify(want)}`}`);
};

const file = "C:/tmp/smoke.txt";
const open = (text, sel) => {
  docText.set(file, text);
  send({ method: "doc/open", params: { path: file, languageId: "plaintext", version: 1, text } });
  send({ method: "editor/active", params: { path: file, selections: [sel] } });
};
// select every text line, but not the empty line after the final newline
const whole = text => { const l = text.split("\n"); const last = l.length - 2; return { anchor: { line: 0, character: 0 }, active: { line: last, character: l[last].length } }; };

console.log(await req("host/init", { extensions, workspaceFolders: ["C:/tmp"], settings: {} }));
const ids = extensions.map(e => e.id);

if (ids.includes("tyriar.sort-lines")) {
  open("pear\napple\nfig\n", whole("pear\napple\nfig\n"));
  await req("commands/execute", { command: "sortLines.sortLines" });
  check("sort-lines: sortLines.sortLines", docText.get(file), "apple\nfig\npear\n");
  open("b\na\nb\nc\n", whole("b\na\nb\nc\n"));
  await req("commands/execute", { command: "sortLines.sortLinesUnique" });
  check("sort-lines: sortLinesUnique", docText.get(file), "a\nb\nc\n");
  open("aaa\nb\ncc\n", whole("aaa\nb\ncc\n"));
  await req("commands/execute", { command: "sortLines.sortLinesLineLength" });
  check("sort-lines: sortLinesLineLength", docText.get(file), "b\ncc\naaa\n");
}
if (ids.includes("wmaurer.change-case")) {
  open("helloWorld fooBar", { anchor: { line: 0, character: 0 }, active: { line: 0, character: 10 } });
  await req("commands/execute", { command: "extension.changeCase.snake" });
  check("change-case: snake on selection", docText.get(file), "hello_world fooBar");
  open("some_value", { anchor: { line: 0, character: 0 }, active: { line: 0, character: 10 } });
  await req("commands/execute", { command: "extension.changeCase.pascal" });
  check("change-case: pascal", docText.get(file), "SomeValue");
  open("my thing", { anchor: { line: 0, character: 0 }, active: { line: 0, character: 8 } });
  await req("commands/execute", { command: "extension.changeCase.constant" });
  check("change-case: constant", docText.get(file), "MY_THING");
}
const status = await req("host/status", {});
console.log("status:", JSON.stringify(status));
host.kill();
process.exit(failures ? 1 : 0);
