// handing files to the rest of the system: default app, file manager, native drag out of the window
import { openPath, revealItemInDir } from "@tauri-apps/plugin-opener";
import { invoke, inTauri } from "../ipc";
import type { MenuItem } from "./overlays";
import { toast } from "./overlays";

const WEB = /\.(html?|xhtml|svg)$/i;
const MAC = navigator.userAgent.includes("Mac");

const fail = (e: unknown) => toast(String(e), "err");
export const openExternal = (path: string) => (inTauri ? openPath(path).catch(fail) : window.open(path, "_blank"));
export const reveal = (path: string) => inTauri && revealItemInDir(path).catch(fail);

/** context menu entries for a file or folder on disk */
export function externalItems(path: string, dir: boolean): MenuItem[] {
  return [
    ...(!dir && WEB.test(path) ? [{ label: "open in browser", run: () => openExternal(path) }] : []),
    ...(!dir && !WEB.test(path) ? [{ label: "open with system app", run: () => openExternal(path) }] : []),
    { label: MAC ? "reveal in finder" : "reveal in explorer", run: () => reveal(path) },
  ];
}

/** press and move on a matching element: the file leaves glyph as a real os drag (browser, discord, explorer…) */
export function dragOut(root: HTMLElement, selector: string, pathOf: (el: HTMLElement) => string | undefined) {
  if (!inTauri) return;
  root.addEventListener("pointerdown", e => {
    if (e.button !== 0) return;
    const el = (e.target as HTMLElement).closest<HTMLElement>(selector);
    const path = el && pathOf(el);
    if (!path || (e.target as HTMLElement).closest("input")) return;
    const x = e.clientX, y = e.clientY;
    const move = (m: PointerEvent) => {
      if (Math.hypot(m.clientX - x, m.clientY - y) < 8) return;
      stop();
      void invoke("drag_out", { paths: [path] }).catch(() => {});
    };
    const stop = () => { removeEventListener("pointermove", move); removeEventListener("pointerup", stop); };
    addEventListener("pointermove", move);
    addEventListener("pointerup", stop);
  });
}
