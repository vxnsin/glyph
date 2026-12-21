// a pull request as an editor tab: conversation, files with inline review comments, commits and checks.
// plus checking one out and opening a new one from the current branch.
import { bus, esc, run } from "../core";
import { ask, toast } from "../ui/overlays";
import { ago, currentBranch, currentRepo, gh, git, linkRefs, markdown, rp, runState, type Repo } from "./api";
import { parsePatch, renderDiff, type Anchor } from "./diff";
import { failed, fileBlock, loading, openPage } from "./pages";

export async function all<T = any>(path: string, max = 10): Promise<T[]> {
  const out: T[] = [];
  for (let page = 1; page <= max; page++) {
    const r = await gh.page<T[]>(`${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`);
    out.push(...r.items);
    if (!r.next) break;
  }
  return out;
}

export const avatar = (u: any) => (u?.avatar_url ? `<img class="gh-av" src="${esc(u.avatar_url)}${u.avatar_url.includes("?") ? "&" : "?"}s=40" alt="">` : "");
export const prState = (p: any): [string, string] => (p.merged_at ? ["merged", "mo-chip--accent"] : p.state === "closed" ? ["closed", "mo-chip--dim"] : p.draft ? ["draft", "mo-chip--dim"] : ["open", "mo-chip--ok"]);
const REVIEW: Record<string, string> = { APPROVED: "approved", CHANGES_REQUESTED: "requested changes", COMMENTED: "reviewed", DISMISSED: "review dismissed" };

export function card(user: any, when: string, body: string, extra = "") {
  return `<div class="ghc"><div class="ghc__hd">${avatar(user)}<b>${esc(user?.login ?? "ghost")}</b> <span class="mo-d">${ago(when)}</span>${extra}</div><div class="ghc__md md">${markdown(body)}</div></div>`;
}

export function openPr(num: number) {
  let tab = "conversation";
  openPage({
    key: "pr:" + num, name: "#" + num, fresh: true, render: async el => {
      const repo = await currentRepo();
      if (!repo) return failed(el, "this folder has no github remote");
      loading(el, `loading pull request #${num}`);
      let pr: any, files: any[] = [], reviewComments: any[] = [], comments: any[] = [], reviews: any[] = [], commits: any[] = [], checks: any[] = [];
      const load = async () => {
        [pr, files, reviewComments, comments, reviews, commits] = await Promise.all([
          gh.get(rp(repo, `/pulls/${num}`)), all(rp(repo, `/pulls/${num}/files`), 30), all(rp(repo, `/pulls/${num}/comments`)),
          all(rp(repo, `/issues/${num}/comments`)), all(rp(repo, `/pulls/${num}/reviews`)), all(rp(repo, `/pulls/${num}/commits`), 3),
        ]);
        checks = (await gh.get(rp(repo, `/commits/${pr.head.sha}/check-runs?per_page=100`)).catch(() => null))?.check_runs ?? [];
      };
      try { await load(); } catch (e) { return failed(el, e); }

      const threadHtml = (root: any) => `<div class="thread">${[root, ...reviewComments.filter(c => c.in_reply_to_id === root.id)].map(c => card(c.user, c.created_at, c.body)).join("")}<div class="thread__acts"><button class="mo-btn mo-btn--sm mo-btn--ghost" data-reply="${root.id}">reply</button></div></div>`;
      const fileBody = (f: any) => {
        const roots = reviewComments.filter(c => c.path === f.filename && !c.in_reply_to_id);
        const extra = (a: Anchor) => roots.filter(c => c.line === a.line && (c.side ?? "RIGHT") === a.side).map(c => `<tr class="dv__th"><td colspan="3">${threadHtml(c)}</td></tr>`).join("");
        const outdated = roots.filter(c => c.line == null);
        return (outdated.length ? `<div class="dv__old"><div class="exts__hd">outdated comments</div>${outdated.map(c => `<div class="mo-d">was line ${c.original_line ?? "?"}</div>${threadHtml(c)}`).join("")}</div>` : "")
          + renderDiff(parsePatch(f.patch ?? ""), { extra, commentable: pr.state === "open" });
      };

      const tabs: Record<string, () => string> = {
        conversation: () => {
          const timeline = [
            ...comments.map(c => ({ at: c.created_at as string, html: card(c.user, c.created_at, c.body) })),
            ...reviews.filter(r => r.state !== "PENDING" && (r.body || r.state !== "COMMENTED")).map(r => ({ at: r.submitted_at as string, html: card(r.user, r.submitted_at, r.body || "", ` <span class="mo-chip ${r.state === "APPROVED" ? "mo-chip--ok" : r.state === "CHANGES_REQUESTED" ? "mo-chip--warn" : "mo-chip--dim"}">${REVIEW[r.state] ?? r.state.toLowerCase()}</span>`) })),
          ].sort((a, b) => a.at.localeCompare(b.at));
          return `${card(pr.user, pr.created_at, pr.body)}${timeline.map(t => t.html).join("")}
            ${pr.state === "open" ? `<div class="ghform"><textarea class="mo-input" data-f="comment" rows="4" placeholder="leave a comment (markdown)"></textarea>
            <div class="ghform__acts"><button class="mo-btn mo-btn--sm mo-btn--primary" data-act="comment">comment</button><span class="ghform__sp"></span>
            <button class="mo-btn mo-btn--sm" data-act="APPROVE">approve</button><button class="mo-btn mo-btn--sm" data-act="REQUEST_CHANGES">request changes</button></div></div>` : ""}`;
        },
        files: () => files.map((f, i) => fileBlock({ path: f.filename, from: f.previous_filename, status: f.status, patch: f.patch ?? "", add: f.additions, del: f.deletions }, i < 8 || files.length < 15, fileBody(f))).join("") || `<div class="mo-d">no changed files.</div>`,
        commits: () => commits.map(c => `<div class="hist__row" data-commit="${esc(c.sha)}"><span class="mo-a">${esc(c.sha.slice(0, 7))}</span><span class="hist__s">${linkRefs(c.commit.message.split("\n")[0])}</span><span class="mo-d">${esc(c.author?.login ?? c.commit.author?.name ?? "")} · ${ago(c.commit.author?.date)}</span></div>`).join(""),
        checks: () => checks.length ? checks.map(c => { const s = runState(c); return `<div class="job"><span class="run ${s.cls}">${s.icon}</span><b>${esc(c.name)}</b><span class="mo-d">${esc(s.label)}${c.completed_at ? " · " + ago(c.completed_at) : ""}</span>${c.html_url ? `<button class="mo-btn mo-btn--sm mo-btn--ghost" data-url="${esc(c.html_url)}">details ↗</button>` : ""}</div>`; }).join("") : `<div class="mo-d">no checks ran on the last commit.</div>`,
      };
      const counts: Record<string, number> = { conversation: comments.length + reviewComments.length, files: files.length, commits: commits.length, checks: checks.length };

      const render = () => {
        const [st, stc] = prState(pr);
        const ok = checks.filter(c => c.conclusion === "success").length, bad = checks.filter(c => ["failure", "timed_out"].includes(c.conclusion)).length;
        counts.conversation = comments.length + reviewComments.length;
        el.innerHTML = `<div class="ghp">
          <div class="ghp__hd"><div class="ghp__title">${linkRefs(pr.title)} <span class="mo-d">#${num}</span></div>
            <div class="ghp__meta"><span class="mo-chip ${stc}">${st}</span> ${avatar(pr.user)}<b>${esc(pr.user.login)}</b> wants to merge ${pr.commits} commit${pr.commits === 1 ? "" : "s"} into <span class="mo-chip">${esc(pr.base.ref)}</span> from <span class="mo-chip">${esc(pr.head.label)}</span> · <span class="dv-add">+${pr.additions}</span> <span class="dv-del">−${pr.deletions}</span>${checks.length ? ` · checks <span class="run run--ok">✓${ok}</span>${bad ? ` <span class="run run--bad">✗${bad}</span>` : ""}` : ""}</div>
            <div class="ghp__acts">${pr.state === "open" ? `<button class="mo-btn mo-btn--sm" data-act="checkout">check out</button>` : ""}<button class="mo-btn mo-btn--sm" data-act="refresh">↻ refresh</button><button class="mo-btn mo-btn--sm" data-url="${esc(pr.html_url)}">open on github ↗</button></div></div>
          <div class="exts__tabs ghp__tabs">${Object.keys(tabs).map(t => `<button class="${t === tab ? "on" : ""}" data-tab="${t}">${t} · ${counts[t]}</button>`).join("")}</div>
          <div class="ghp__body">${tabs[tab]()}</div></div>`;
      };
      render();

      el.onclick = async e => {
        const t = e.target as HTMLElement;
        const tb = t.closest<HTMLElement>("[data-tab]");
        if (tb) { tab = tb.dataset.tab!; return render(); }
        const plus = t.closest<HTMLElement>(".dv__plus");
        if (plus) {
          const tr = plus.closest("tr")!;
          if (tr.nextElementSibling?.classList.contains("dv__form")) return;
          tr.insertAdjacentHTML("afterend", `<tr class="dv__form"><td colspan="3"><div class="ghform"><textarea class="mo-input" rows="3" placeholder="comment on line ${tr.dataset.line}"></textarea><div class="ghform__acts"><button class="mo-btn mo-btn--sm mo-btn--primary" data-post>comment</button><button class="mo-btn mo-btn--sm mo-btn--ghost" data-cancel>cancel</button></div></div></td></tr>`);
          tr.nextElementSibling!.querySelector("textarea")!.focus();
          return;
        }
        if (t.closest("[data-cancel]")) { (t.closest(".dv__form") ?? t.closest(".ghform--reply"))?.remove(); return; }
        const reply = t.closest<HTMLElement>("[data-reply]");
        if (reply) {
          const box = reply.closest(".thread")!;
          if (box.querySelector(".ghform")) return;
          box.insertAdjacentHTML("beforeend", `<div class="ghform ghform--reply" data-to="${reply.dataset.reply}"><textarea class="mo-input" rows="3" placeholder="reply"></textarea><div class="ghform__acts"><button class="mo-btn mo-btn--sm mo-btn--primary" data-post>reply</button><button class="mo-btn mo-btn--sm mo-btn--ghost" data-cancel>cancel</button></div></div>`);
          box.querySelector("textarea")!.focus();
          return;
        }
        const post = t.closest<HTMLButtonElement>("[data-post]");
        const actBtn = t.closest<HTMLButtonElement>("[data-act]");
        const btn = post ?? actBtn;
        if (!btn) return;
        btn.disabled = true;
        try {
          if (post) {
            const form = post.closest<HTMLElement>(".ghform")!;
            const body = form.querySelector("textarea")!.value.trim();
            if (!body) return;
            if (form.dataset.to) await gh.send("POST", rp(repo, `/pulls/${num}/comments/${form.dataset.to}/replies`), { body });
            else {
              const tr = form.closest("tr")!.previousElementSibling as HTMLElement;
              const path = form.closest<HTMLElement>(".dvf")!.dataset.path!;
              await gh.send("POST", rp(repo, `/pulls/${num}/comments`), { body, commit_id: pr.head.sha, path, line: Number(tr.dataset.line), side: tr.dataset.side });
            }
            reviewComments = await all(rp(repo, `/pulls/${num}/comments`));
            const open = [...el.querySelectorAll<HTMLElement>(".dvf[open]")].map(d => d.dataset.path);
            const y = el.scrollTop;
            render();
            el.querySelectorAll<HTMLDetailsElement>(".dvf").forEach(d => { d.open = open.includes(d.dataset.path); });
            el.scrollTop = y;
            return;
          }
          const act = actBtn!.dataset.act;
          if (act === "refresh") { loading(el); await load(); return render(); }
          if (act === "checkout") { await checkoutPr(repo, pr); return; }
          const body = el.querySelector<HTMLTextAreaElement>("[data-f=comment]")?.value.trim() ?? "";
          if (act === "comment") {
            if (!body) return;
            await gh.send("POST", rp(repo, `/issues/${num}/comments`), { body });
          }
          if (act === "APPROVE" || act === "REQUEST_CHANGES") {
            if (act === "REQUEST_CHANGES" && !body) return toast("say what should change in the comment box first", "warn");
            await gh.send("POST", rp(repo, `/pulls/${num}/reviews`), { event: act, ...(body ? { body } : {}) });
            toast(act === "APPROVE" ? "approved" : "changes requested", "ok");
          }
          await load();
          render();
        } catch (err) { toast(String(err), "err", 6000); }
        finally { btn.disabled = false; }
      };
    },
  });
}

/** same-repo branches are tracked under their own name, forks land in pr/<number> */
export async function checkoutPr(repo: Repo, pr: any) {
  const dirty = (await git(["status", "--porcelain"]).catch(() => "")).trim();
  if (dirty && (await ask("you have uncommitted changes. git keeps them if they do not clash with the branch. check out anyway?", ["check out", "cancel"])) !== 0) return;
  const sameRepo = pr.head.repo?.full_name === repo.full;
  const local = sameRepo ? pr.head.ref : `pr/${pr.number}`;
  toast(`fetching ${local}…`);
  try {
    const exists = !!(await git(["branch", "--list", local])).trim();
    if (sameRepo) {
      await git(["fetch", "origin", `refs/heads/${pr.head.ref}:refs/remotes/origin/${pr.head.ref}`]);
      await git(exists ? ["switch", local] : ["switch", "--track", "-c", local, `origin/${pr.head.ref}`]);
    } else {
      await git(["fetch", "--update-head-ok", "origin", `+pull/${pr.number}/head:${local}`]);
      await git(["switch", local]);
    }
    toast(`on ${local}`, "ok");
    bus.emit("git:refresh");
    bus.emit("gh:refresh");
  } catch (e) { toast(String(e), "err", 8000); }
}

// ---------- a new pull request from the current branch ----------
export function newPr() {
  openPage({
    key: "pr:new", name: "new pull request", fresh: true, render: async el => {
      const repo = await currentRepo();
      if (!repo) return failed(el, "this folder has no github remote");
      loading(el);
      try {
        const [branch, info, upstream] = await Promise.all([currentBranch(), gh.get(rp(repo)), git(["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]).catch(() => "")]);
        const base = info.default_branch as string;
        if (branch === base) return failed(el, `you are on ${base}. switch to a feature branch first.`);
        const branches = (await gh.get<any[]>(rp(repo, "/branches?per_page=100"))).map(b => b.name as string).filter(b => b !== branch && b !== base);
        const subjects = (await git(["log", `origin/${base}..HEAD`, "--reverse", "--format=%s"]).catch(() => "")).split("\n").filter(Boolean);
        // a branch made from origin/main tracks origin/main; only its own remote branch counts as pushed
        const pushed = upstream.trim().endsWith("/" + branch);
        const ahead = pushed ? (await git(["rev-list", "--count", "@{u}..HEAD"]).catch(() => "0")).trim() : "0";
        el.innerHTML = `<div class="ghp">
          <div class="ghp__hd"><div class="ghp__title">new pull request</div><div class="ghp__meta">from <span class="mo-chip">${esc(branch)}</span> into
            <select class="mo-input ghsel" data-f="base">${[base, ...branches].map(b => `<option>${esc(b)}</option>`).join("")}</select> · ${subjects.length} commit${subjects.length === 1 ? "" : "s"}</div></div>
          ${!pushed ? `<div class="ghp__warn">${esc(branch)} is not on github yet. <button class="mo-btn mo-btn--sm" data-act="push">push it</button> <span class="mo-d">runs in the terminal; reopen this page afterwards</span></div>` : ahead !== "0" ? `<div class="ghp__warn">${ahead} local commit${ahead === "1" ? " is" : "s are"} not pushed yet. <button class="mo-btn mo-btn--sm" data-act="push">push</button></div>` : ""}
          <div class="ghform"><input class="mo-input" data-f="title" placeholder="title" value="${esc(subjects.length === 1 ? subjects[0] : branch.replace(/[-_/]+/g, " "))}">
          <textarea class="mo-input" data-f="body" rows="10" placeholder="description (markdown)">${esc(subjects.length > 1 ? subjects.map(s => "- " + s).join("\n") : "")}</textarea>
          <label class="ghform__chk"><input type="checkbox" data-f="draft"> open as draft</label>
          <div class="ghform__acts"><button class="mo-btn mo-btn--primary" data-act="create" ${pushed ? "" : "disabled"}>create pull request</button></div></div>
        </div>`;
        el.onclick = async e => {
          const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-act]");
          if (btn?.dataset.act === "push") { await run("glyph.terminal.run", `git push -u origin ${branch}`); return; }
          if (btn?.dataset.act !== "create") return;
          const v = (f: string) => el.querySelector<HTMLInputElement>(`[data-f=${f}]`)!;
          if (!v("title").value.trim()) return toast("give it a title", "warn");
          btn.disabled = true;
          try {
            const pr = await gh.send("POST", rp(repo, "/pulls"), { title: v("title").value.trim(), body: v("body").value, head: branch, base: v("base").value, draft: v("draft").checked });
            bus.emit("page:close", "pr:new");
            bus.emit("gh:refresh");
            openPr(pr.number);
          } catch (err) { toast(String(err), "err", 7000); btn.disabled = false; }
        };
      } catch (e) { failed(el, e); }
    },
  });
}
