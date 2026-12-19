// what the palette needs from the rest of the app, in one place
import { invoke } from "../ipc";
export { commands, esc, prettyKey, state, when } from "../core";

let cache: { root: string; at: number; files: string[] } | null = null;
/** file list for "go to file", cached for a few seconds so reopening the palette is instant */
export async function invokeFiles(root: string): Promise<string[]> {
  if (cache && cache.root === root && Date.now() - cache.at < 5000) return cache.files;
  const files = await invoke<string[]>("list_files", { root, limit: 30000 });
  cache = { root, at: Date.now(), files };
  return files;
}
export function dropFileCache() { cache = null; }
