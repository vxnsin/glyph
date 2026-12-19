// json lines over stdio. stdout belongs to the protocol, so console output from extensions
// is moved to stderr before any extension code runs.

type Handler = (params: any) => any | Promise<any>;

const out = process.stdout.write.bind(process.stdout);
const toErr = (...a: unknown[]) => {
  process.stderr.write(a.map(x => (typeof x === "string" ? x : safeJson(x))).join(" ") + "\n");
};
console.log = console.info = console.debug = console.warn = console.error = console.trace = toErr;
(process.stdout as any).write = (chunk: any, ...rest: any[]) => process.stderr.write(chunk, ...rest);

function safeJson(x: unknown) {
  try { return JSON.stringify(x); } catch { return String(x); }
}

export function send(msg: unknown) {
  out(JSON.stringify(msg) + "\n");
}

const handlers = new Map<string, Handler>();
const notifyHandlers = new Map<string, Handler>();
const waiting = new Map<string, { ok: (v: any) => void; fail: (e: any) => void }>();
let seq = 0;

/** handle a request from the editor (it expects a reply) */
export function onRequest(method: string, h: Handler) { handlers.set(method, h); }
/** handle a notification from the editor (no reply) */
export function onNotify(method: string, h: Handler) { notifyHandlers.set(method, h); }

/** ask the editor ui for something and wait for the answer */
export function request<T = any>(method: string, params: unknown): Promise<T> {
  const id = "h" + ++seq;
  send({ id, method, params });
  return new Promise((ok, fail) => waiting.set(id, { ok, fail }));
}

export function notify(method: string, params: unknown) { send({ method, params }); }

export function log(level: "info" | "warn" | "error", text: string) { notify("log", { level, text }); }

let buf = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (d: string) => {
  buf += d;
  let i: number;
  while ((i = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (line) dispatch(line);
  }
});
process.stdin.on("end", () => process.exit(0));

async function dispatch(line: string) {
  let msg: any;
  try { msg = JSON.parse(line); } catch { return; }
  // answer to one of our requests
  if (msg.id !== undefined && !msg.method) {
    const w = waiting.get(String(msg.id));
    if (!w) return;
    waiting.delete(String(msg.id));
    msg.error !== undefined ? w.fail(new Error(String(msg.error))) : w.ok(msg.result);
    return;
  }
  if (msg.id === undefined) {
    const h = notifyHandlers.get(msg.method);
    if (h) try { await h(msg.params); } catch (e: any) { log("error", `${msg.method}: ${e?.stack ?? e}`); }
    return;
  }
  const h = handlers.get(msg.method);
  if (!h) return send({ id: msg.id, error: `unknown method ${msg.method}` });
  try {
    const result = await h(msg.params);
    send({ id: msg.id, result: result === undefined ? null : result });
  } catch (e: any) {
    send({ id: msg.id, error: e?.message ?? String(e) });
  }
}
