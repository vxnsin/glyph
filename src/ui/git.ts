// source control view: branch, changed files, recent commits, github link.
// reads go through a small whitelist of git subcommands in the core; push and pull run in
// the terminal so you see what happens (and git can ask for credentials there).
import { openUrl } from "@tauri-apps/plugin-opener";
import { invoke, inTauri } from "../ipc";
import { bus, esc, run, state } from "../core";
import { prompt, toast } from "./overlays";
import { iconFor } from "../icons";
import { commitLink } from "../github/issues";
import { linkRefs } from "../github/api";

let host: HTMLElement;
type Change = { code: string; path: string };
let info: { branch: string; ahead: number; behind: number; changes: Change[]; commits: { hash: string; subject: string; when: string; author: string }[]; remote: string } | null = null;
let error = "";

const git = (args: string[]) => invoke<string>("git", { root: state.root, args });

export function mountGit(el: HTMLElement) {
  host = el;
  host.addEventListener("click", onClick);
  bus.on("dirty", () => { if (host.offsetParent) void refreshGit(); });
  render();
}

/** https://github.com/owner/repo for ssh or https remotes, or "" */
function webUrl(remote: string) {
  const m = remote.trim().match(/^(?:git@([^:]+):|https?:\/\/(?:[^@/]+@)?([^/]+)\/)(.+?)(?:\.git)?$/);
  return m ? `https://${m[1] ?? m[2]}/${m[3]}` : "";
}

export async function refreshGit() {
  if (!host) return;
  if (!state.root) { info = null; error = "open a folder first"; return render(); }
  if (!inTauri) { info = null; error = "git needs the desktop app"; return render(); }
  try {
    const st = await git(["status", "--porcelain=v1", "-b", "-uall"]);
    const lines = st.split("\n").filter(Boolean);
    const head = lines.shift() ?? "";
    const bm = head.match(/^## (?:No commits yet on )?([^.\s]+)(?:\.\.\.\S+)?(?: \[(?:ahead (\d+))?(?:, )?(?:behind (\d+))?\])?/);
    const changes = lines.map(l => ({ code: l.slice(0, 2), path: l.slice(3).replace(/^"|"$/g, "").replace(/.* -> /, "") }));
    let commits: any[] = [];
    try {
      const log = await git(["log", "-15", "--pretty=format:%H\x1f%s\x1f%cr\x1f%an"]);
      commits = log.split("\n").filter(Boolean).map(l => { const [hash, subject, when, author] = l.split("\x1f"); return { hash, subject, when, author }; });
    } catch {}
    let remote = "";
    try { remote = webUrl(await git(["remote", "get-url", "origin"])); } catch {}
    info = { branch: bm?.[1] ?? "?", ahead: Number(bm?.[2] ?? 0), behind: Number(bm?.[3] ?? 0), changes, commits, remote };
    error = "";
  } catch (e) {
    info = null;
    error = String(e).includes("not a git repository") ? "not a git repository" : String(e);
  }
  const n = info?.changes.length ?? 0;
  const badge = document.querySelector<HTMLElement>(".act__n[data-n=git]");
  if (badge) badge.textContent = n ? String(n > 99 ? "99+" : n) : "";
  render();
}

const label = (c: string) => (c === "??" ? "U" : c.includes("M") ? "M" : c.includes("A") ? "A" : c.includes("D") ? "D" : c.includes("R") ? "R" : c.trim() || "·");

function render() {
  if (!host) return;
  if (!info) {
    host.innerHTML = `<div class="tree__empty">${esc(error || "loading…")}${error === "not a git repository" ? `<br><button class="mo-btn mo-btn--sm" data-g="init" style="margin-top:10px">git init</button>` : ""}</div>`;
    return;
  }
  const staged = info.changes.filter(c => c.code[0] !== " " && c.code[0] !== "?");
  host.innerHTML = `<div class="git">
    <div class="git__br"><span class="mo-a">⎇</span> <b>${esc(info.branch)}</b>${info.ahead ? ` <span class="mo-chip mo-chip--accent">↑${info.ahead}</span>` : ""}${info.behind ? ` <span class="mo-chip mo-chip--warn">↓${info.behind}</span>` : ""}
      <button class="mo-btn mo-btn--sm mo-btn--ghost" data-g="graph" title="commit graph" style="margin-left:auto">graph</button><button class="mo-btn mo-btn--sm mo-btn--ghost" data-g="refresh" title="refresh">↻</button></div>
    <div class="git__acts">
      <button class="mo-btn mo-btn--sm mo-btn--primary" data-g="commit" ${info.changes.length ? "" : "disabled"}>commit${staged.length ? ` (${staged.length} staged)` : " all"}</button>
      <button class="mo-btn mo-btn--sm" data-g="pull">pull</button>
      <button class="mo-btn mo-btn--sm" data-g="push">push</button>
    </div>
    ${info.remote ? `<button class="git__gh" data-g="web" title="${esc(info.remote)}"><svg viewBox="0 0 16 16" width="13" height="13"><path fill="currentColor" d="M8 0a8 8 0 0 0-2.5 15.6c.4 0 .5-.2.5-.4v-1.5c-2.2.5-2.7-1-2.7-1-.4-.9-.9-1.2-.9-1.2-.7-.5.1-.5.1-.5.8.1 1.2.8 1.2.8.7 1.3 1.9.9 2.4.7 0-.5.3-.9.5-1.1-1.8-.2-3.6-.9-3.6-4 0-.9.3-1.6.8-2.1-.1-.2-.4-1 .1-2.1 0 0 .7-.2 2.2.8a7.5 7.5 0 0 1 4 0c1.5-1 2.2-.8 2.2-.8.4 1.1.2 1.9.1 2.1.5.6.8 1.3.8 2.1 0 3.1-1.9 3.8-3.6 4 .3.3.6.8.6 1.5v2.2c0 .2.1.5.6.4A8 8 0 0 0 8 0z"/></svg>${esc(info.remote.replace(/^https:\/\//, ""))}</button>` : ""}
    <div class="exts__hd">changes · ${info.changes.length}</div>
    ${info.changes.map(c => `<div class="git__ch" data-path="${esc(c.path)}" title="${esc(c.code)} ${esc(c.path)}"><span class="git__ic">${iconFor(c.path.split("/").pop()!, false)}</span><span class="git__p">${esc(c.path.split("/").pop()!)} <span class="mo-d">${esc(c.path.includes("/") ? c.path.slice(0, c.path.lastIndexOf("/")) : "")}</span></span><span class="git__s git__s--${label(c.code)}">${label(c.code)}</span><button class="git__x" data-stage="${esc(c.path)}" title="${c.code[0] !== " " && c.code[0] !== "?" ? "unstage" : "stage"}">${c.code[0] !== " " && c.code[0] !== "?" ? "−" : "+"}</button></div>`).join("") || `<div class="ext__d">working tree clean</div>`}
    <div class="exts__hd">commits</div>
    ${info.commits.map(c => `<div class="git__cm" data-commit="${esc(c.hash)}" title="${esc(c.author)}"><span class="mo-a">${esc(c.hash.slice(0, 7))}</span> ${linkRefs(c.subject)} <span class="mo-d">${esc(c.when)}</span></div>`).join("") || `<div class="ext__d">no commits yet</div>`}
  </div>`;
}

async function onClick(e: MouseEvent) {
  const t = e.target as HTMLElement;
  const stage = t.closest<HTMLElement>("[data-stage]");
  if (stage) {
    const p = stage.dataset.stage!;
    const ch = info?.changes.find(c => c.path === p);
    const isStaged = ch && ch.code[0] !== " " && ch.code[0] !== "?";
    try { await git(isStaged ? ["restore", "--staged", "--", p] : ["add", "--", p]); } catch (err) { toast(String(err), "err"); }
    return refreshGit();
  }
  const ref = t.closest<HTMLElement>("[data-issue]");
  if (ref) { e.preventDefault(); return run("glyph.github.openIssue", Number(ref.dataset.issue)); }
  const cm = t.closest<HTMLElement>("[data-commit]");
  if (cm) return run("glyph.git.showCommit", cm.dataset.commit);
  const ch = t.closest<HTMLElement>(".git__ch");
  if (ch) return run("glyph.openFile", state.root + "/" + ch.dataset.path);
  const b = t.closest<HTMLElement>("[data-g]");
  if (!b) return;
  const act = b.dataset.g;
  try {
    if (act === "refresh") return refreshGit();
    if (act === "graph") return run("glyph.git.graph");
    if (act === "init") { await git(["init"]); return refreshGit(); }
    if (act === "web" && info?.remote) return inTauri ? openUrl(info.remote) : window.open(info.remote);
    if (act === "commit") {
      const msg = await prompt({ prompt: "commit message", placeHolder: "what changed · #12 links an issue", value: commitLink.text, caretEnd: true });
      if (!msg?.trim()) return;
      await run("workbench.action.files.saveAll");
      const staged = info?.changes.some(c => c.code[0] !== " " && c.code[0] !== "?");
      if (!staged) await git(["add", "-A"]);
      await git(["commit", "-m", msg.trim()]);
      commitLink.text = "";
      toast("committed", "ok");
      bus.emit("git:refresh");
      return refreshGit();
    }
    if (act === "push" || act === "pull") {
      await run("glyph.terminal.run", `git ${act}`);
      setTimeout(() => void refreshGit(), 4000);
    }
  } catch (err) { toast(String(err), "err", 5000); }
}

// other views (search › replace) changed files
bus.on("git:refresh", () => { if (state.root) void refreshGit(); });
