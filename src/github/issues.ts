// an issue as an editor tab (comments, close or reopen, link it in the next commit) and the form for a new one
import { bus, esc } from "../core";
import { toast } from "../ui/overlays";
import { ago, currentRepo, gh, linkRefs, rp } from "./api";
import { failed, loading, openPage } from "./pages";
import { all, avatar, card, openPr } from "./pr";

/** text the next commit message starts with, set from an issue page ("fixes #12: ") */
export const commitLink = { text: "" };

export const labelChip = (l: any) => `<span class="mo-chip gh-label" style="--lc:#${esc(l.color || "888888")}">${esc(l.name)}</span>`;

export async function openIssue(num: number) {
  const repo = await currentRepo();
  if (!repo) return toast("this folder has no github remote", "warn");
  openPage({
    key: "issue:" + num, name: "#" + num, fresh: true, render: async el => {
      loading(el, `loading #${num}`);
      let issue: any, comments: any[] = [];
      const load = async () => { [issue, comments] = await Promise.all([gh.get(rp(repo, `/issues/${num}`)), all(rp(repo, `/issues/${num}/comments`))]); };
      try { await load(); } catch (e) { return failed(el, e); }
      if (issue.pull_request) { bus.emit("page:close", "issue:" + num); return openPr(num); }
      const render = () => {
        const open = issue.state === "open";
        el.innerHTML = `<div class="ghp">
          <div class="ghp__hd"><div class="ghp__title">${linkRefs(issue.title)} <span class="mo-d">#${num}</span></div>
            <div class="ghp__meta"><span class="mo-chip ${open ? "mo-chip--ok" : "mo-chip--dim"}">${open ? "open" : issue.state_reason === "not_planned" ? "closed · not planned" : "closed"}</span> ${avatar(issue.user)}<b>${esc(issue.user?.login)}</b> opened this ${ago(issue.created_at)} · ${issue.comments} comment${issue.comments === 1 ? "" : "s"}
              ${issue.labels.map(labelChip).join(" ")}${issue.assignees?.length ? ` · assigned to ${issue.assignees.map((a: any) => esc(a.login)).join(", ")}` : ""}${issue.milestone ? ` · <span class="mo-chip">${esc(issue.milestone.title)}</span>` : ""}</div>
            <div class="ghp__acts"><button class="mo-btn mo-btn--sm" data-act="link" title="the next commit message starts with 'fixes #${num}'">link in next commit</button><button class="mo-btn mo-btn--sm" data-act="refresh">↻ refresh</button><button class="mo-btn mo-btn--sm" data-url="${esc(issue.html_url)}">open on github ↗</button></div></div>
          ${card(issue.user, issue.created_at, issue.body)}${comments.map(c => card(c.user, c.created_at, c.body)).join("")}
          <div class="ghform"><textarea class="mo-input" data-f="comment" rows="4" placeholder="leave a comment (markdown)"></textarea>
          <div class="ghform__acts"><button class="mo-btn mo-btn--sm mo-btn--primary" data-act="comment">comment</button><span class="ghform__sp"></span>
          ${open ? `<button class="mo-btn mo-btn--sm" data-act="completed">close as completed</button><button class="mo-btn mo-btn--sm" data-act="not_planned">close as not planned</button>` : `<button class="mo-btn mo-btn--sm" data-act="reopen">reopen</button>`}</div></div></div>`;
      };
      render();
      el.onclick = async e => {
        const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-act]");
        if (!btn) return;
        const act = btn.dataset.act!;
        if (act === "link") { commitLink.text = `fixes #${num}: `; return toast(`the next commit message starts with "fixes #${num}"`, "ok"); }
        btn.disabled = true;
        try {
          const body = el.querySelector<HTMLTextAreaElement>("[data-f=comment]")!.value.trim();
          if (act === "comment" && !body) return;
          if (body && act !== "refresh") await gh.send("POST", rp(repo, `/issues/${num}/comments`), { body });
          if (act === "completed" || act === "not_planned") await gh.send("PATCH", rp(repo, `/issues/${num}`), { state: "closed", state_reason: act });
          if (act === "reopen") await gh.send("PATCH", rp(repo, `/issues/${num}`), { state: "open" });
          await load();
          render();
          if (act !== "refresh" && act !== "comment") bus.emit("gh:refresh");
        } catch (err) { toast(String(err), "err", 6000); }
        finally { btn.disabled = false; }
      };
    },
  });
}

export function newIssue() {
  openPage({
    key: "issue:new", name: "new issue", fresh: true, render: async el => {
      const repo = await currentRepo();
      if (!repo) return failed(el, "this folder has no github remote");
      loading(el);
      let labels: any[] = [];
      try { labels = await all(rp(repo, "/labels"), 3); } catch {}
      const picked = new Set<string>();
      el.innerHTML = `<div class="ghp">
        <div class="ghp__hd"><div class="ghp__title">new issue · ${esc(repo.full)}</div></div>
        <div class="ghform"><input class="mo-input" data-f="title" placeholder="title">
        <textarea class="mo-input" data-f="body" rows="10" placeholder="description (markdown)"></textarea>
        ${labels.length ? `<div class="ghform__labels">${labels.map(l => `<button class="mo-chip gh-label gh-label--pick" style="--lc:#${esc(l.color)}" data-label="${esc(l.name)}">${esc(l.name)}</button>`).join("")}</div>` : ""}
        <label class="ghform__chk"><input type="checkbox" data-f="me"> assign to me</label>
        <div class="ghform__acts"><button class="mo-btn mo-btn--primary" data-act="create">create issue</button></div></div></div>`;
      el.querySelector<HTMLInputElement>("[data-f=title]")!.focus();
      el.onclick = async e => {
        const t = e.target as HTMLElement;
        const lb = t.closest<HTMLElement>("[data-label]");
        if (lb) { const n = lb.dataset.label!; if (!picked.delete(n)) picked.add(n); lb.classList.toggle("gh-label--on", picked.has(n)); return; }
        const btn = t.closest<HTMLButtonElement>("[data-act=create]");
        if (!btn) return;
        const v = (f: string) => el.querySelector<HTMLInputElement>(`[data-f=${f}]`)!;
        if (!v("title").value.trim()) return toast("give it a title", "warn");
        btn.disabled = true;
        try {
          const me = v("me").checked ? (gh.user?.login ?? (await gh.get("/user")).login) : null;
          const issue = await gh.send("POST", rp(repo, "/issues"), { title: v("title").value.trim(), body: v("body").value, labels: [...picked], ...(me ? { assignees: [me] } : {}) });
          bus.emit("page:close", "issue:new");
          bus.emit("gh:refresh");
          void openIssue(issue.number);
        } catch (err) { toast(String(err), "err", 7000); btn.disabled = false; }
      };
    },
  });
}
