// output channels (bottom panel): one per extension channel, plus "glyph", "lsp", "extension host"
import { bus, esc } from "../core";

type Line = { text: string; cls?: string };
export const channels = new Map<string, Line[]>();
export let shownChannel = "glyph";

const MAX = 4000;
export function append(channel: string, text: string, cls?: string) {
  if (!channels.has(channel)) { channels.set(channel, []); bus.emit("output:channels"); }
  const list = channels.get(channel)!;
  list.push({ text, cls });
  if (list.length > MAX) list.splice(0, list.length - MAX);
  if (channel === shownChannel) bus.emit("output:append", { text, cls });
}
export function log(channel: string, line: string, cls?: string) {
  const ts = new Date().toTimeString().slice(0, 8);
  append(channel, `[${ts}] ${line}\n`, cls);
}
export function clear(channel: string) { channels.set(channel, []); if (channel === shownChannel) bus.emit("output:render"); }
export function show(channel: string) {
  if (!channels.has(channel)) channels.set(channel, []);
  shownChannel = channel;
  bus.emit("output:channels");
  bus.emit("output:render");
  bus.emit("panel:show", "output");
}
export function render(el: HTMLElement) {
  el.innerHTML = (channels.get(shownChannel) ?? []).map(l => (l.cls ? `<span class="${l.cls}">${esc(l.text)}</span>` : esc(l.text))).join("");
  el.scrollTop = el.scrollHeight;
}
