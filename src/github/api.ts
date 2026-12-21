// github api, sign-in state and the repo of the open folder. the token never reaches this side:
// every request goes through the rust core (gh_api / gh_graphql).
import { Marked } from "marked";
import { invoke, inTauri } from "../ipc";
import { bus, esc, settings, state } from "../core";

export type User = { login: string; name?: string; avatar: string; url: string; source: "keychain" | "gh" };
export type Repo = { owner: string; name: string; full: string; web: string };

export const gh = {
  user: null as User | null,
  checked: false,
  async get<T = any>(path: string): Promise<T> {
    return (await invoke<any>("gh_api", { method: "GET", path })).data;
  },
  async page<T = any>(path: string): Promise<{ items: T; next: boolean }> {
    const r = await invoke<any>("gh_api", { method: "GET", path });
    return { items: r.data, next: /rel="next"/.test(r.link ?? "") };
  },
  async send<T = any>(method: string, path: string, body?: unknown): Promise<T> {
    return (await invoke<any>("gh_api", { method, path, body: body ?? null })).data;
  },
  async text(path: string, accept?: string): Promise<string> {
    const d = (await invoke<any>("gh_api", { method: "GET", path, accept: accept ?? null })).data;
    return typeof d === "string" ? d : JSON.stringify(d, null, 2);
  },
  graphql<T = any>(query: string, variables: Record<string, unknown> = {}): Promise<T> {
    return invoke<T>("gh_graphql", { query, variables });
  },
};

export async function refreshUser() {
  if (!inTauri) { gh.checked = true; return null; }
  // after an explicit sign-out an existing gh cli login is not picked up again by itself
  const allowCli = localStorage.getItem("glyph.github.signedOut") !== "1";
  try { gh.user = await invoke<User | null>("gh_status", { allowCli }); } catch { gh.user = null; }
  gh.checked = true;
  bus.emit("gh:auth", gh.user);
  return gh.user;
}

export async function signOut() {
  await invoke("gh_sign_out");
  localStorage.setItem("glyph.github.signedOut", "1");
  gh.user = null;
  bus.emit("gh:auth", null);
}

export async function useCli() {
  await invoke("gh_use_cli");
  localStorage.removeItem("glyph.github.signedOut");
  return refreshUser();
}

/** starts the device flow and polls until the user approved it in the browser or it was cancelled */
export async function deviceFlow(onCode: (code: string, url: string) => void, cancelled: () => boolean) {
  const d = await invoke<{ code: string; url: string; interval: number; expires: number }>("gh_device_start", { clientId: settings.get<string>("github.clientId", "") || null });
  onCode(d.code, d.url);
  let wait = Math.max(5, d.interval ?? 5) * 1000;
  const end = Date.now() + (d.expires ?? 900) * 1000;
  while (Date.now() < end) {
    await new Promise(r => setTimeout(r, wait));
    if (cancelled()) return null;
    const r = await invoke<string>("gh_device_poll");
    if (r === "ok") { localStorage.removeItem("glyph.github.signedOut"); return refreshUser(); }
    if (r === "slow_down") wait += 5000;
  }
  throw new Error("the code expired, try again");
}

// ---------- the repo of the open folder ----------
let repo: Repo | null = null, repoRoot = "";
export const git = (args: string[], root = state.root) => invoke<string>("git", { root, args });

export function parseRemote(url: string): Repo | null {
  const m = url.trim().match(/^(?:git@github\.com:|ssh:\/\/git@github\.com\/|https?:\/\/(?:[^@/]+@)?github\.com\/)([^/]+)\/(.+?)(?:\.git)?\/?$/);
  return m ? { owner: m[1], name: m[2], full: `${m[1]}/${m[2]}`, web: `https://github.com/${m[1]}/${m[2]}` } : null;
}

export async function currentRepo(force = false): Promise<Repo | null> {
  if (!state.root) return null;
  if (!force && repoRoot === state.root) return repo;
  repoRoot = state.root;
  repo = null;
  try {
    const remotes = (await git(["remote", "-v"])).split("\n").map(l => l.split(/\s+/)).filter(p => p.length >= 2);
    const pick = remotes.find(r => r[0] === "origin" && parseRemote(r[1])) ?? remotes.find(r => parseRemote(r[1]));
    repo = pick ? parseRemote(pick[1]) : null;
  } catch { repo = null; }
  return repo;
}
bus.on("root", () => { repoRoot = ""; });

export async function currentBranch() {
  try { return (await git(["rev-parse", "--abbrev-ref", "HEAD"])).trim(); } catch { return ""; }
}

export const rp = (r: Repo, path = "") => `/repos/${r.owner}/${r.name}${path}`;

// ---------- small render helpers shared by the views ----------
export function ago(when: string | number | Date) {
  const t = typeof when === "number" ? when : new Date(when).getTime();
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 60) return "just now";
  const units: [number, string][] = [[60, "minute"], [3600, "hour"], [86400, "day"], [604800, "week"], [2629800, "month"], [31557600, "year"]];
  let i = 0;
  while (i < units.length - 1 && s >= units[i + 1][0]) i++;
  const n = Math.floor(s / units[i][0]);
  return `${n} ${units[i][1]}${n === 1 ? "" : "s"} ago`;
}

export function runState(r: { status?: string; conclusion?: string | null }) {
  if (r.status && r.status !== "completed") return { icon: "◌", cls: "run--busy", label: r.status.replace(/_/g, " ") };
  switch (r.conclusion) {
    case "success": return { icon: "✓", cls: "run--ok", label: "success" };
    case "failure": case "timed_out": case "startup_failure": return { icon: "✗", cls: "run--bad", label: r.conclusion.replace(/_/g, " ") };
    case "cancelled": return { icon: "⊘", cls: "run--dim", label: "cancelled" };
    case "skipped": case "neutral": return { icon: "–", cls: "run--dim", label: r.conclusion };
    default: return { icon: "·", cls: "run--dim", label: r.conclusion ?? "unknown" };
  }
}

const md = new Marked({
  gfm: true,
  breaks: true,
  renderer: {
    // bodies come from other people: raw html is shown as text, links only to the web or to glyph itself
    html(t) { return esc(t.text); },
    link(t) {
      const inner = this.parser.parseInline(t.tokens);
      const m = /^glyph:issue\/(\d+)$/.exec(t.href);
      if (m) return `<a href="#" data-issue="${m[1]}">${inner}</a>`;
      return /^https?:\/\//i.test(t.href) ? `<a href="#" data-url="${esc(t.href)}" title="${esc(t.href)}">${inner}</a>` : inner;
    },
    image(t) { return /^https:\/\//i.test(t.href) ? `<img src="${esc(t.href)}" alt="${esc(t.text)}" loading="lazy">` : esc(t.text); },
  },
});

/** markdown from github into safe html; #123 becomes a link that opens the issue or pull request in glyph */
export function markdown(src: string | null | undefined) {
  if (!src?.trim()) return `<p class="mo-d">no description.</p>`;
  const linked = src.replace(/(^|[\s(])#(\d+)\b/g, "$1[#$2](glyph:issue/$2)");
  return md.parse(linked, { async: false }) as string;
}

/** a commit subject with #123 turned into links, as html */
export function linkRefs(text: string) {
  return esc(text).replace(/(^|[\s(])#(\d+)\b/g, `$1<a href="#" data-issue="$2">#$2</a>`);
}
