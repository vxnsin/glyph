// editor side of the extension host protocol. the host asks the ui for things (show a
// message, apply edits, pick from a list); the ui asks the host to run commands and providers.
import { invoke, listen, inTauri } from "./ipc";
import { bus, command, commands, context, run, settings, state } from "./core";
import { contrib, loadContributions } from "./contrib";
import { toast, ask, prompt } from "./ui/overlays";
import { palette } from "./ui/palette";
import { append, clear as clearOut, log, show as showOut } from "./ui/output";

let seq = 0;
const waiting = new Map<number, { ok: (v: any) => void; fail: (e: any) => void }>();
let ready: Promise<void> | null = null;
export let hostState: "off" | "starting" | "running" | "failed" = "off";
export const hostProviders = { completion: false, hover: false, definition: false, formatting: false };

/** set by main.ts: functions the host needs from the editor */
export const editorBridge = {
  applyEdits: async (_path: string, _edits: { range: any; text: string }[], _snippet: boolean) => false,
  setSelections: (_path: string, _sels: any[]) => {},
  reveal: (_path: string, _range: any) => {},
  open: async (_path: string, _sel?: any) => {},
  setLanguage: (_path: string, _lang: string) => {},
  terminal: (_name: string, _cwd?: string) => {},
  terminalSend: (_name: string, _text: string) => {},
};

export const statusItems = new Map<string, any>();

function send(msg: unknown) {
  return invoke("exthost_send", { msg });
}

export function hostRequest<T = any>(method: string, params: unknown): Promise<T> {
  if (hostState !== "running") return Promise.reject(new Error("extension host is not running"));
  const id = ++seq;
  return new Promise((ok, fail) => {
    waiting.set(id, { ok, fail });
    send({ id, method, params }).catch(fail);
  });
}
export function hostNotify(method: string, params: unknown) {
  if (hostState === "running") send({ method, params }).catch(() => {});
}

/** user settings, flattened to dotted keys like vscode's configuration api expects */
function flatSettings() {
  const out: Record<string, any> = {};
  const walk = (o: any, prefix: string) => {
    for (const [k, v] of Object.entries(o ?? {})) {
      const key = prefix ? `${prefix}.${k}` : k;
      out[key] = v;
      if (v && typeof v === "object" && !Array.isArray(v) && !k.includes(".")) walk(v, key);
    }
  };
  walk(settings.values, "");
  return out;
}

const uiHandlers: Record<string, (p: any) => any> = {
  async "window/showMessage"(p: { type: string; message: string; items: string[] }) {
    log("extension host", `${p.type}: ${p.message}`, p.type === "error" ? "error" : p.type === "warn" ? "warn" : undefined);
    if (!p.items.length) { toast(p.message, p.type === "error" ? "err" : p.type === "warn" ? "warn" : "info", 4000); return null; }
    return ask(p.message, p.items);
  },
  async "window/showQuickPick"(p: { items: { label: string; description?: string; kind?: number }[]; placeHolder?: string }) {
    return palette({ mode: "pick", title: "pick", placeholder: p.placeHolder, items: p.items.map(i => ({ label: i.label, description: i.description, sep: i.kind === -1 })) });
  },
  "window/showInputBox": (p: any) => prompt(p),
  "editor/applyEdits": (p: { path: string; edits: any[]; snippet: boolean }) => editorBridge.applyEdits(p.path, p.edits, p.snippet),
  async "window/showTextDocument"(p: { path: string; selection?: any }) { await editorBridge.open(p.path, p.selection); return true; },
  async "commands/executeUi"(p: { id: string; args: any[] }) {
    const c = commands.get(p.id);
    if (!c) throw new Error(`command '${p.id}' not found`);
    const r = await c.run(...(p.args ?? []));
    return r ?? null;
  },
  "commands/listUi": () => [...commands.keys()],
  async "config/update"(p: { key: string; value: any }) { await settings.set(p.key, p.value); return true; },
  "env/clipboardRead": () => navigator.clipboard.readText().catch(() => ""),
  async "env/clipboardWrite"(p: { text: string }) { await navigator.clipboard.writeText(p.text); return true; },
  async "env/openExternal"(p: { url: string }) {
    // web and mail links open in the default browser; anything else (vscode://, file://) only gets copied
    if (/^(https?|mailto):/i.test(p.url)) { await run("glyph.openExternal", p.url); return true; }
    await navigator.clipboard.writeText(p.url).catch(() => {});
    toast(`link copied: ${p.url}`, "info", 4000);
    return true;
  },
  "languages/list": () => [...contrib.languages.keys()],
};

const notifyHandlers: Record<string, (p: any) => void> = {
  "host/ready": () => {},
  log: (p: { level: string; text: string }) => log("extension host", p.text, p.level === "error" ? "error" : p.level === "warn" ? "warn" : undefined),
  "statusbar/set": (p: any) => { statusItems.set(p.id, p); bus.emit("statusbar"); },
  "statusbar/remove": (p: any) => { statusItems.delete(p.id); bus.emit("statusbar"); },
  "output/append": (p: { channel: string; text: string }) => append(p.channel, p.text),
  "output/clear": (p: { channel: string }) => clearOut(p.channel),
  "output/show": (p: { channel: string }) => showOut(p.channel),
  "diagnostics/set": (p: { owner: string; path: string; diagnostics: any[] }) => {
    // host severities are vscode's 0-based enum, the editor stores lsp's 1-based ones
    import("./lsp").then(m => m.setDiags(p.path, `ext:${p.owner}`, p.diagnostics.map(d => ({ ...d, severity: (d.severity ?? 0) + 1 }))));
  },
  "context/set": (p: { key: string; value: unknown }) => context.set(p.key, p.value),
  "editor/setSelections": (p: any) => editorBridge.setSelections(p.path, p.selections),
  "editor/reveal": (p: any) => editorBridge.reveal(p.path, p.range),
  "editor/show": (p: any) => editorBridge.open(p.path),
  "editor/setLanguage": (p: any) => editorBridge.setLanguage(p.path, p.languageId),
  "terminal/create": (p: any) => editorBridge.terminal(p.name, p.cwd),
  "terminal/send": (p: any) => editorBridge.terminalSend(p.name, p.text),
  "providers/changed": () => { refreshProviders(); },
  "commands/registered": () => {},
  "ext/activated": (p: { id: string }) => bus.emit("ext:activated", p.id),
  "ext/failed": (p: { id: string; error: string }) => { toast(`${p.id} failed to start: ${p.error}`, "err", 5000); bus.emit("ext:activated", p.id); },
};

let providerTimer = 0;
function refreshProviders() {
  clearTimeout(providerTimer);
  providerTimer = window.setTimeout(async () => {
    try {
      const info = await hostRequest("providers/info", {});
      hostProviders.completion = info.completion.length > 0;
      hostProviders.hover = info.hover.length > 0;
      hostProviders.definition = info.definition.length > 0;
      hostProviders.formatting = info.formatting.length > 0;
    } catch {}
  }, 50);
}

listen<any>("exthost://msg", async m => {
  if (m.id !== undefined && !m.method) {
    const w = waiting.get(m.id);
    if (!w) return;
    waiting.delete(m.id);
    m.error !== undefined ? w.fail(new Error(m.error)) : w.ok(m.result);
    return;
  }
  if (m.id !== undefined) {
    const h = uiHandlers[m.method];
    try {
      const result = h ? await h(m.params) : null;
      send({ id: m.id, result: result === undefined ? null : result });
    } catch (e: any) {
      send({ id: m.id, error: e?.message ?? String(e) });
    }
    return;
  }
  notifyHandlers[m.method]?.(m.params);
});
listen<string>("exthost://log", line => append("extension host", line + "\n", "dim"));
const dropWaiting = (why: string) => { for (const w of waiting.values()) w.fail(new Error(why)); waiting.clear(); };
listen("exthost://exit", () => {
  if (hostState === "running") { hostState = "failed"; dropWaiting("extension host stopped"); toast("extension host stopped, see output › extension host", "err", 5000); bus.emit("exthost"); }
});

/** registers palette entries for contributed commands; they activate their extension on first use */
function registerContributedCommands() {
  for (const [id, c] of [...commands]) if (c.source && c.source !== "glyph") commands.delete(id);
  for (const c of contrib.commands) {
    const key = contrib.keybindings.find(k => k.command === c.command)?.key;
    command({
      id: c.command, title: c.title, category: c.category, source: c.ext, key: key?.toLowerCase(), when: c.enablement,
      run: (...args: any[]) => runExtCommand(c.command, args),
    });
  }
}

export async function runExtCommand(id: string, args: any[] = []) {
  if (hostState !== "running") { toast("extension host is not running", "err"); return; }
  try { return await hostRequest("commands/execute", { command: id, args }); }
  catch (e: any) { toast(`${id}: ${e.message ?? e}`, "err", 5000); log("extension host", `${id} failed: ${e.message ?? e}`, "error"); }
}

let starts = 0;
export async function startHost() {
  registerContributedCommands();
  if (!inTauri) { hostState = "off"; return; }
  if (ready) return ready;
  hostState = "starting";
  bus.emit("exthost");
  const mine = ++starts;
  ready = (async () => {
    try {
      await invoke("exthost_start");
      hostState = "running";
      const r = await hostRequest("host/init", {
        extensions: contrib.exts.map(e => ({ id: e.id, path: e.path, manifest: e.manifest })),
        workspaceFolders: state.root ? [state.root] : [],
        settings: flatSettings(),
      });
      log("extension host", `node ${r.node}, vscode api ${r.api}, ${contrib.exts.length} extensions`);
      refreshProviders();
      // documents opened before the host was up
      for (const d of state.docs.values()) {
        hostNotify("doc/open", { path: d.path, languageId: d.language, version: 1, text: d.state.doc.toString() });
      }
      if (state.active) hostNotify("editor/active", { path: state.active });
    } catch (e) {
      // replaced by a restart, or its exit was already reported
      if (mine !== starts) return;
      log("extension host", String(e), "error");
      if ((hostState as string) !== "failed") toast(String(e), "err", 6000);
      hostState = "failed";
    }
    bus.emit("exthost");
  })();
  return ready;
}

/** after installing or removing extensions: reload contributions and restart the host */
let restarting: Promise<void> = Promise.resolve();
export const restartHost = () => (restarting = restarting.catch(() => {}).then(doRestart));

async function doRestart() {
  await loadContributions();
  starts++;
  ready = null;
  dropWaiting("extension host restarted");
  for (const k of Object.keys(hostProviders) as (keyof typeof hostProviders)[]) hostProviders[k] = false;
  statusItems.clear();
  if (inTauri) { hostState = "off"; await invoke("exthost_restart").catch(() => {}); }
  await startHost();
  bus.emit("extensions");
}

bus.on("settings", () => hostNotify("config/changed", { settings: flatSettings() }));
