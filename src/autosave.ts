// files.autoSave like vs code: off, afterDelay, onFocusChange (switching files or leaving the window), onWindowChange
import { bus, settings, state } from "./core";
import { saveDoc } from "./editor";

export type AutoSave = "off" | "afterDelay" | "onFocusChange" | "onWindowChange";
export const autoSaveMode = () => settings.get<AutoSave>("files.autoSave", "off");

const timers = new Map<string, number>();
const saveIfDirty = (p: string) => { if (state.docs.get(p)?.dirty) void saveDoc(p); };
const saveAll = () => { for (const p of state.order) saveIfDirty(p); };

export function startAutoSave() {
  bus.on("edited", (path: string) => {
    if (autoSaveMode() !== "afterDelay") return;
    clearTimeout(timers.get(path));
    timers.set(path, window.setTimeout(() => { timers.delete(path); saveIfDirty(path); }, Math.max(100, settings.get("files.autoSaveDelay", 1000))));
  });
  let last = state.active;
  bus.on("active", () => {
    if (autoSaveMode() === "onFocusChange" && last && last !== state.active) saveIfDirty(last);
    last = state.active;
  });
  addEventListener("blur", () => { if (autoSaveMode() === "onFocusChange" || autoSaveMode() === "onWindowChange") saveAll(); });
}

/** palette and status bar: flips between off and after delay */
export async function toggleAutoSave() {
  await settings.set("files.autoSave", autoSaveMode() === "off" ? "afterDelay" : "off");
  if (autoSaveMode() === "afterDelay") saveAll();
  bus.emit("autosave");
}
