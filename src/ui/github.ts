// the github side view: sign-in, then the repo of the open folder with its overview, pull requests,
// issues and workflow runs. details open as editor tabs (see src/github).
import { bus, command, esc, run, settings, state } from "../core";
import { inTauri } from "../ipc";
import { palette } from "./palette";
import { toast } from "./overlays";
import { ago, currentBranch, currentRepo, deviceFlow, gh, git, refreshUser, rp, runState, signOut, useCli, type Repo } from "../github/api";
import { commitGraph, fileHistory, showCommit } from "../github/pages";
import { avatar, checkoutPr, newPr, openPr, prState } from "../github/pr";
import { commitLink, labelChip, newIssue, openIssue } from "../github/issues";
import { openRun } from "../github/actions";

type Tab = "overview" | "pulls" | "issues" | "actions";
let host: HTMLElement;
let tab: Tab = "overview";
let repo: Repo | null = null, branch = "";
let device: { code: string; url: string } | null = null, deviceCancelled = false;
let error = "";
let data: Partial<Record<Tab, { key: string; html: string; at: number }>> = {};
const filters = { pulls: "open", pullsMine: false, issues: "open", issuesMine: "", actionsBranch: false };
let query = "";
let pollTimer = 0;

export function mountGithub(el: HTMLElement) {
  host = el;
  host.addEventListener("click", e => void onClick(e));
  host.addEventListener("input", e => {
    const t = e.target as HTMLInputElement;
    if (t.dataset.q === "issues") { query = t.value; applyQuery(); }
  });
  render();
}

const visible = () => !!host?.offsetParent;

export async function refreshGithub(force = false) {
  if (!host) return;
  if (!gh.checked) { render(); await refreshUser(); }
  repo = await currentRepo(force);
  branch = repo ? await currentBranch() : "";
  if (force) data = {};
  render();
  if (gh.user && repo) void loadTab(tab, force);
}

bus.on("gh:auth", () => { data = {}; if (host) void refreshGithub(); });
bus.on("gh:refresh", () => { data = {}; if (visible()) void refreshGithub(); });
bus.on("root", () => { data = {}; repo = null; if (visible()) void refreshGithub(); });

// ---------- rendering ----------
function render() {
  if (!host) return;
  if (!inTauri) { host.innerHTML = `<div class="tree__empty">github needs the desktop app</div>`; return; }
  if (!gh.checked) { host.innerHTML = `<div class="tree__empty">checking sign-in…</div>`; return; }
  if (!gh.user) { host.innerHTML = signInHtml(); return; }
  const u = gh.user;
  const head = `<div class="gh__me">${u.avatar ? avatar({ avatar_url: u.avatar }) : ""}<b>${esc(u.login)}</b>${u.source === "gh" ? `<span class="mo-chip mo-chip--dim" title="uses the token of the gh cli">gh cli</span>` : ""}
    <button class="mo-btn mo-btn--sm mo-btn--ghost" data-g="refresh" title="refresh" style="margin-left:auto">↻</button><button class="mo-btn mo-btn--sm mo-btn--ghost" data-g="signout" title="sign out">⏻</button></div>`;
  if (!state.root) { host.innerHTML = `<div class="gh">${head}<div class="ext__d">open a folder that has a github remote.</div></div>`; return; }
  if (!repo) { host.innerHTML = `<div class="gh">${head}<div class="ext__d">no github remote in this folder.</div><div class="gh__acts"><button class="mo-btn mo-btn--sm" data-g="graph">commit graph</button></div></div>`; return; }
  const d = data[tab];
  host.innerHTML = `<div class="gh">${head}
    <button class="git__gh" data-g="web" title="${esc(repo.web)}"><span class="mo-a">⌂</span> ${esc(repo.full)}</button>
    <div class="exts__tabs">${(["overview", "pulls", "issues", "actions"] as Tab[]).map(t => `<button class="${t === tab ? "on" : ""}" data-tab="${t}">${t}</button>`).join("")}</div>
    ${filterBar()}
    <div class="gh__list">${error ? `<div class="ghp__err">${esc(error)}</div>` : d ? d.html : `<div class="ext__d">loading…</div>`}</div></div>`;
  if (tab === "issues") applyQuery();
}

function signInHtml() {
  if (device) return `<div class="gh gh--signin"><div class="exts__hd">sign in to github</div>
    <div class="ext__d">enter this code on github (it is already in your clipboard):</div><div class="gh__code">${esc(device.code)}</div>
    <button class="mo-btn mo-btn--primary" data-g="device-open">copy code and open github</button>
    <div class="ext__d">waiting for you to approve glyph… <button class="mo-btn mo-btn--sm mo-btn--ghost" data-g="device-cancel">cancel</button></div></div>`;
  return `<div class="gh gh--signin"><div class="exts__hd">github</div>
    <div class="ext__d">sign in to see pull requests, issues and workflow runs of this repo, and to review and comment without leaving glyph.</div>
    <button class="mo-btn mo-btn--primary" data-g="signin">sign in with github</button>
    <button class="mo-btn" data-g="cli">use my gh cli login</button>
    <div class="ext__d">the token is kept in the ${navigator.userAgent.includes("Mac") ? "macos keychain" : "windows credential manager"}, never in settings.json.</div>
    ${error ? `<div class="ghp__err">${esc(error)}</div>` : ""}</div>`;
}

function filterBar() {
  const chip = (on: boolean, attr: string, label: string) => `<button class="mo-chip${on ? " mo-chip--accent" : " mo-chip--dim"}" ${attr}>${label}</button>`;
  const states = (k: "pulls" | "issues") => ["open", "closed", "all"].map(s => chip(filters[k] === s, `data-f="${k}" data-v="${s}"`, s)).join("");
  if (tab === "pulls") return `<div class="gh__filters">${states("pulls")}${chip(filters.pullsMine, `data-f="pullsMine"`, "mine")}<button class="mo-btn mo-btn--sm" data-g="new-pr" style="margin-left:auto">+ new</button></div>`;
  if (tab === "issues") return `<div class="gh__filters">${states("issues")}${chip(filters.issuesMine === "assignee", `data-f="issuesMine" data-v="assignee"`, "assigned")}${chip(filters.issuesMine === "creator", `data-f="issuesMine" data-v="creator"`, "created")}<button class="mo-btn mo-btn--sm" data-g="new-issue" style="margin-left:auto">+ new</button></div>
    <input class="mo-input gh__q" data-q="issues" placeholder="filter by text, #number or label" value="${esc(query)}" spellcheck="false">`;
  if (tab === "actions") return `<div class="gh__filters">${chip(!filters.actionsBranch, `data-f="actionsBranch" data-v="0"`, "all branches")}${chip(filters.actionsBranch, `data-f="actionsBranch" data-v="1"`, esc(branch || "this branch"))}</div>`;
  return "";
}

function applyQuery() {
  const q = query.trim().toLowerCase();
  host.querySelectorAll<HTMLElement>(".gh__it[data-search]").forEach(it => { it.style.display = !q || it.dataset.search!.includes(q) ? "" : "none"; });
}

// ---------- loading the tabs ----------
const tabKey = () => `${repo?.full}|${branch}|${JSON.stringify(filters)}`;

async function loadTab(t: Tab, force = false) {
  if (!repo) return;
  const key = tabKey();
  if (!force && data[t]?.key === key && Date.now() - data[t]!.at < 60_000) return;
  error = "";
  try {
    const html = t === "overview" ? await overview(repo) : t === "pulls" ? await pulls(repo) : t === "issues" ? await issues(repo) : await actions(repo);
    data[t] = { key, html, at: Date.now() };
  } catch (e) { error = String(e); }
  if (tab === t) render();
}

async function overview(r: Repo) {
  const [info, branches, releases, runs, mine, status] = await Promise.all([
    gh.get(rp(r)),
    gh.page<any[]>(rp(r, "/branches?per_page=100")),
    gh.get<any[]>(rp(r, "/releases?per_page=5")).catch(() => [] as any[]),
    branch ? gh.get(rp(r, `/actions/runs?branch=${encodeURIComponent(branch)}&per_page=20`)).catch(() => null) : null,
    branch ? gh.get<any[]>(rp(r, `/pulls?head=${encodeURIComponent(r.owner + ":" + branch)}&state=open`)).catch(() => [] as any[]) : [],
    git(["status", "--porcelain=v1", "-b"]).catch(() => ""),
  ]);
  const ab = /\[(?:ahead (\d+))?(?:, )?(?:behind (\d+))?\]/.exec(status.split("\n")[0] ?? "");
  // newest run of each workflow on this branch
  const latest = new Map<number, any>();
  for (const x of runs?.workflow_runs ?? []) if (!latest.has(x.workflow_id)) latest.set(x.workflow_id, x);
  const ci = [...latest.values()];
  const all = runState(ci.some(x => x.status !== "completed") ? { status: "in_progress" } : { status: "completed", conclusion: ci.find(x => ["failure", "timed_out"].includes(x.conclusion))?.conclusion ?? (ci.length ? "success" : null) });
  const stat = (n: number, label: string) => `<div class="gh__stat"><b>${(n ?? 0).toLocaleString()}</b><span>${label}</span></div>`;
  return `${info.description ? `<div class="ext__d gh__desc">${esc(info.description)}</div>` : ""}
    <div class="gh__stats">${stat(info.stargazers_count, "stars")}${stat(info.forks_count, "forks")}${stat(info.open_issues_count, "open")}${stat(info.subscribers_count ?? info.watchers_count, "watching")}</div>
    <div class="gh__tags">${info.private ? `<span class="mo-chip mo-chip--warn">private</span>` : `<span class="mo-chip mo-chip--dim">public</span>`}${info.language ? `<span class="mo-chip mo-chip--dim">${esc(info.language)}</span>` : ""}${info.license?.spdx_id && info.license.spdx_id !== "NOASSERTION" ? `<span class="mo-chip mo-chip--dim">${esc(info.license.spdx_id)}</span>` : ""}${(info.topics ?? []).slice(0, 6).map((x: string) => `<span class="mo-chip mo-chip--dim">${esc(x)}</span>`).join("")}</div>
    <div class="exts__hd">this branch</div>
    <div class="gh__br"><span class="run ${all.cls}" title="ci: ${esc(all.label)}">${all.icon}</span><b>${esc(branch)}</b>${ab?.[1] ? ` <span class="mo-chip mo-chip--accent">↑${ab[1]}</span>` : ""}${ab?.[2] ? ` <span class="mo-chip mo-chip--warn">↓${ab[2]}</span>` : ""}</div>
    ${ci.map(x => { const s = runState(x); return `<div class="gh__it gh__it--sm" data-run="${x.id}"><span class="run ${s.cls}">${s.icon}</span><span class="gh__t">${esc(x.name)}</span><span class="mo-d">${ago(x.updated_at)}</span></div>`; }).join("") || `<div class="ext__d">no workflow runs on this branch.</div>`}
    ${mine.length ? mine.map(p => `<div class="gh__it gh__it--sm" data-pr="${p.number}"><span class="mo-a">#${p.number}</span><span class="gh__t">${esc(p.title)}</span></div>`).join("") : branch && branch !== info.default_branch ? `<div class="gh__acts"><button class="mo-btn mo-btn--sm" data-g="new-pr">+ pull request from ${esc(branch)}</button></div>` : ""}
    <div class="gh__acts"><button class="mo-btn mo-btn--sm" data-g="graph">commit graph</button><button class="mo-btn mo-btn--sm" data-g="history" ${state.active ? "" : "disabled"}>file history</button></div>
    <div class="exts__hd">branches · ${branches.items.length}${branches.next ? "+" : ""}</div>
    ${branches.items.slice(0, 12).map((b: any) => `<div class="gh__it gh__it--sm" data-url="${esc(`${r.web}/tree/${encodeURIComponent(b.name)}`)}"><span class="mo-a">⎇</span><span class="gh__t">${esc(b.name)}</span>${b.name === info.default_branch ? `<span class="mo-chip mo-chip--dim">default</span>` : ""}${b.protected ? `<span class="mo-chip mo-chip--dim">protected</span>` : ""}</div>`).join("")}
    ${branches.items.length > 12 ? `<div class="ext__d">and ${branches.items.length - 12}${branches.next ? "+" : ""} more</div>` : ""}
    <div class="exts__hd">releases</div>
    ${releases.map(x => `<div class="gh__it gh__it--sm" data-url="${esc(x.html_url)}"><span class="mo-a">◆</span><span class="gh__t">${esc(x.name || x.tag_name)}</span>${x.prerelease ? `<span class="mo-chip mo-chip--warn">pre</span>` : ""}<span class="mo-d">${ago(x.published_at ?? x.created_at)}</span></div>`).join("") || `<div class="ext__d">no releases yet.</div>`}`;
}

async function pulls(r: Repo) {
  const list = await gh.get<any[]>(rp(r, `/pulls?state=${filters.pulls}&per_page=50&sort=updated&direction=desc`));
  const me = gh.user?.login;
  const shown = filters.pullsMine ? list.filter(p => p.user?.login === me || p.requested_reviewers?.some((x: any) => x.login === me) || p.assignees?.some((x: any) => x.login === me)) : list;
  return shown.map(p => {
    const [st, cls] = prState(p);
    const review = p.requested_reviewers?.some((x: any) => x.login === me);
    return `<div class="gh__it" data-pr="${p.number}"><div class="gh__row"><span class="mo-a">#${p.number}</span><span class="gh__t">${esc(p.title)}</span></div>
      <div class="gh__sub">${avatar(p.user)}${esc(p.user?.login)} · ${esc(p.head.ref)} → ${esc(p.base.ref)} · ${ago(p.updated_at)} <span class="mo-chip ${cls}">${st}</span>${review ? ` <span class="mo-chip mo-chip--warn">review requested</span>` : ""}${p.head.ref === branch ? ` <span class="mo-chip mo-chip--accent">this branch</span>` : ""}</div></div>`;
  }).join("") || `<div class="ext__d">no pull requests here.</div>`;
}

async function issues(r: Repo) {
  const who = filters.issuesMine && gh.user ? `&${filters.issuesMine}=${encodeURIComponent(gh.user.login)}` : "";
  const list = (await gh.get<any[]>(rp(r, `/issues?state=${filters.issues}&per_page=100&sort=updated${who}`))).filter(i => !i.pull_request);
  return list.map(i => `<div class="gh__it" data-issue="${i.number}" data-search="${esc(`#${i.number} ${i.title} ${i.labels.map((l: any) => l.name).join(" ")}`.toLowerCase())}"><div class="gh__row"><span class="${i.state === "open" ? "run run--ok" : "mo-d"}">${i.state === "open" ? "○" : "●"}</span><span class="mo-a">#${i.number}</span><span class="gh__t">${esc(i.title)}</span></div>
    <div class="gh__sub">${esc(i.user?.login)} · ${ago(i.updated_at)}${i.comments ? ` · ${i.comments} comment${i.comments === 1 ? "" : "s"}` : ""} ${i.labels.slice(0, 4).map(labelChip).join(" ")}</div></div>`).join("") || `<div class="ext__d">no issues here.</div>`;
}

async function actions(r: Repo) {
  const q = filters.actionsBranch && branch ? `&branch=${encodeURIComponent(branch)}` : "";
  const runs: any[] = (await gh.get(rp(r, `/actions/runs?per_page=30${q}`))).workflow_runs ?? [];
  clearTimeout(pollTimer);
  // keep running ones fresh while the view is open
  if (runs.some(x => x.status !== "completed")) pollTimer = window.setTimeout(() => { if (visible() && tab === "actions") void loadTab("actions", true); }, 15_000);
  return runs.map(x => { const s = runState(x); return `<div class="gh__it" data-run="${x.id}"><div class="gh__row"><span class="run ${s.cls}">${s.icon}</span><span class="gh__t">${esc(x.display_title || x.name)}</span></div>
    <div class="gh__sub">${esc(x.name)} #${x.run_number} · ${esc(x.head_branch)} · ${esc(x.event)} · ${ago(x.created_at)}</div></div>`; }).join("") || `<div class="ext__d">no workflow runs.</div>`;
}

// ---------- clicks ----------
async function onClick(e: MouseEvent) {
  const t = e.target as HTMLElement;
  const tb = t.closest<HTMLElement>("[data-tab]");
  if (tb) { tab = tb.dataset.tab as Tab; error = ""; render(); return loadTab(tab); }
  const f = t.closest<HTMLElement>("[data-f]");
  if (f) {
    const k = f.dataset.f!;
    if (k === "pullsMine") filters.pullsMine = !filters.pullsMine;
    else if (k === "actionsBranch") filters.actionsBranch = f.dataset.v === "1";
    else if (k === "issuesMine") filters.issuesMine = filters.issuesMine === f.dataset.v ? "" : f.dataset.v!;
    else if (k === "pulls" || k === "issues") filters[k] = f.dataset.v!;
    render();
    return loadTab(tab);
  }
  const g = t.closest<HTMLElement>("[data-g]")?.dataset.g;
  const item = !g && t.closest<HTMLElement>("[data-pr],[data-issue],[data-run],[data-url]");
  if (item) {
    if (item.dataset.pr) return openPr(Number(item.dataset.pr));
    if (item.dataset.issue) return openIssue(Number(item.dataset.issue));
    if (item.dataset.run) return openRun(Number(item.dataset.run));
    if (item.dataset.url) return run("glyph.openExternal", item.dataset.url);
  }
  if (!g) return;
  try {
    if (g === "refresh") return refreshGithub(true);
    if (g === "signout") return signOut();
    if (g === "cli") { error = ""; const u = await useCli(); if (u) toast(`signed in as ${u.login}`, "ok"); return; }
    if (g === "signin") return signIn();
    if (g === "device-open" && device) { await navigator.clipboard.writeText(device.code).catch(() => {}); return run("glyph.openExternal", device.url); }
    if (g === "device-cancel") { deviceCancelled = true; device = null; return render(); }
    if (g === "web" && repo) return run("glyph.openExternal", repo.web);
    if (g === "new-pr") return newPr();
    if (g === "new-issue") return newIssue();
    if (g === "graph") return commitGraph();
    if (g === "history") return fileHistory();
  } catch (err) { error = String(err); render(); }
}

async function signIn() {
  error = "";
  deviceCancelled = false;
  try {
    const u = await deviceFlow((code, url) => {
      device = { code, url };
      render();
      void navigator.clipboard.writeText(code).catch(() => {});
      void run("glyph.openExternal", url);
    }, () => deviceCancelled);
    if (u) toast(`signed in as ${u.login}`, "ok");
  } catch (e) { error = String(e); }
  device = null;
  render();
}

// ---------- commands ----------
const c = (id: string, title: string, fn: (...a: any[]) => unknown, category = "github", hidden = false) => command({ id, title, category, run: fn, source: "glyph", hidden });
c("glyph.github.signIn", "sign in", () => { void run("glyph.github.show"); return signIn(); });
c("glyph.github.signOut", "sign out", () => signOut());
c("glyph.github.openPr", "open pull request", (n: number) => openPr(n), "github", true);
c("glyph.github.openIssue", "open issue", (n: number) => openIssue(n), "github", true);
c("glyph.github.openRun", "open workflow run", (n: number) => openRun(n), "github", true);
c("glyph.github.newPr", "create pull request from this branch", () => newPr());
c("glyph.github.newIssue", "new issue", () => newIssue());
c("glyph.git.showCommit", "show commit", (h: string) => showCommit(h), "git", true);
c("glyph.git.fileHistory", "file history", (p?: string) => fileHistory(typeof p === "string" ? p : undefined), "git");
c("glyph.git.graph", "commit graph", () => commitGraph(), "git");
c("glyph.git.toggleBlame", "toggle inline blame", () => settings.set("git.blame.inline", !settings.get("git.blame.inline", true)), "git");
c("glyph.github.checkoutPr", "check out a pull request…", async () => {
  const r = await currentRepo();
  if (!r || !gh.user) return toast(r ? "sign in to github first" : "this folder has no github remote", "warn");
  const list = await gh.get<any[]>(rp(r, "/pulls?state=open&per_page=50"));
  const i = await palette({ mode: "pick", title: "check out", items: list.map(p => ({ label: `#${p.number} ${p.title}`, description: `${p.user?.login} · ${p.head.ref}` })) });
  if (i != null) await checkoutPr(r, list[i]);
});
c("glyph.github.linkIssue", "link an issue in the next commit…", async () => {
  const r = await currentRepo();
  if (!r || !gh.user) return toast(r ? "sign in to github first" : "this folder has no github remote", "warn");
  const list = (await gh.get<any[]>(rp(r, "/issues?state=open&per_page=100"))).filter(x => !x.pull_request);
  const i = await palette({ mode: "pick", title: "link issue", items: list.map(x => ({ label: `#${x.number} ${x.title}`, description: x.labels.map((l: any) => l.name).join(", ") })) });
  if (i == null) return;
  commitLink.text = `fixes #${list[i].number}: `;
  toast(`the next commit message starts with "fixes #${list[i].number}"`, "ok");
});
