// one workflow run as an editor tab: jobs and steps, the log of a job, re-run and cancel
import { esc } from "../core";
import { toast } from "../ui/overlays";
import { ago, currentRepo, gh, rp, runState } from "./api";
import { failed, loading, openPage } from "./pages";

const dur = (a?: string, b?: string) => {
  if (!a || !b) return "";
  const s = Math.max(0, Math.round((new Date(b).getTime() - new Date(a).getTime()) / 1000));
  return s >= 60 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${s}s`;
};

// actions logs: an iso timestamp per line, ansi colors and ##[group] / ##[error] markers
function renderLog(text: string) {
  let first = true;
  return text.split("\n").map(raw => {
    const l = raw.replace(/^\uFEFF?\d{4}-\d\d-\d\dT[\d:.]+Z ?/, "").replace(/\x1b\[[0-9;]*m/g, "");
    if (l.startsWith("##[group]")) return `<div class="log__grp">▸ ${esc(l.slice(9))}</div>`;
    if (l.startsWith("##[endgroup]")) return "";
    const err = l.startsWith("##[error]");
    const mark = err && first ? " data-first" : "";
    if (err) first = false;
    return `<div class="${err ? "log__err" : l.startsWith("##[warning]") ? "log__warn" : ""}"${mark}>${esc(l.replace(/^(##)?\[command\]/, "$ ").replace(/^##\[(error|warning|notice|debug)\]/, "$1: ")) || " "}</div>`;
  }).join("");
}

export async function openRun(id: number) {
  const repo = await currentRepo();
  if (!repo) return toast("this folder has no github remote", "warn");
  openPage({
    key: "run:" + id, name: "run " + id, fresh: true, render: async el => {
      loading(el, "loading the run");
      let run: any, jobs: any[] = [];
      const load = async () => {
        [run, jobs] = await Promise.all([gh.get(rp(repo, `/actions/runs/${id}`)), gh.get(rp(repo, `/actions/runs/${id}/jobs?per_page=100`)).then(r => r.jobs ?? [])]);
      };
      try { await load(); } catch (e) { return failed(el, e); }
      const render = () => {
        const s = runState(run);
        const busy = run.status !== "completed";
        const anyFailed = jobs.some(j => ["failure", "timed_out", "cancelled"].includes(j.conclusion));
        el.innerHTML = `<div class="ghp">
          <div class="ghp__hd"><div class="ghp__title"><span class="run ${s.cls}">${s.icon}</span> ${esc(run.display_title || run.name)}</div>
            <div class="ghp__meta">${esc(run.name)} #${run.run_number}${run.run_attempt > 1 ? ` (attempt ${run.run_attempt})` : ""} · ${esc(s.label)} · on <span class="mo-chip">${esc(run.head_branch)}</span> by ${esc(run.event)} · <a href="#" data-commit="${esc(run.head_sha)}">${esc(run.head_sha.slice(0, 7))}</a> · started ${ago(run.run_started_at || run.created_at)}${busy ? "" : ` · took ${dur(run.run_started_at, run.updated_at)}`}</div>
            <div class="ghp__acts">${busy ? `<button class="mo-btn mo-btn--sm" data-act="cancel">cancel</button>` : `<button class="mo-btn mo-btn--sm" data-act="rerun">re-run all jobs</button>${anyFailed ? `<button class="mo-btn mo-btn--sm" data-act="rerun-failed">re-run failed jobs</button>` : ""}`}<button class="mo-btn mo-btn--sm" data-act="refresh">↻ refresh</button><button class="mo-btn mo-btn--sm" data-url="${esc(run.html_url)}">open on github ↗</button></div></div>
          ${jobs.map(j => { const js = runState(j); return `<div class="jobbox${js.cls === "run--bad" ? " jobbox--bad" : ""}" data-job="${j.id}">
            <div class="job"><span class="run ${js.cls}">${js.icon}</span><b>${esc(j.name)}</b><span class="mo-d">${esc(js.label)}${j.completed_at ? " · " + dur(j.started_at, j.completed_at) : ""}</span>
              <button class="mo-btn mo-btn--sm mo-btn--ghost" data-act="log">log</button>${busy ? "" : `<button class="mo-btn mo-btn--sm mo-btn--ghost" data-act="rerun-job">re-run</button>`}</div>
            <div class="steps">${(j.steps ?? []).map((st: any) => { const ss = runState(st); return `<div class="step"><span class="run ${ss.cls}">${ss.icon}</span>${esc(st.name)}<span class="mo-d">${st.completed_at ? dur(st.started_at, st.completed_at) : ""}</span></div>`; }).join("")}</div>
            <div class="log"></div></div>`; }).join("") || `<div class="mo-d">no jobs yet.</div>`}
        </div>`;
        // the first failed job's log is what you came for
        el.querySelector<HTMLElement>(".jobbox--bad [data-act=log]")?.click();
      };
      el.onclick = async e => {
        const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-act]");
        if (!btn) return;
        const act = btn.dataset.act!;
        const job = btn.closest<HTMLElement>("[data-job]")?.dataset.job;
        if (act === "log" && job) {
          const box = btn.closest<HTMLElement>(".jobbox")!.querySelector<HTMLElement>(".log")!;
          if (box.innerHTML) { box.innerHTML = ""; return; }
          box.innerHTML = `<div class="mo-d">loading the log…</div>`;
          try {
            box.innerHTML = renderLog(await gh.text(rp(repo, `/actions/jobs/${job}/logs`)));
            const err = box.querySelector<HTMLElement>("[data-first]");
            box.scrollTop = err ? Math.max(0, err.offsetTop - 120) : box.scrollHeight;
          } catch (err) { box.innerHTML = `<div class="ghp__err">${esc(String(err))}</div>`; }
          return;
        }
        btn.disabled = true;
        try {
          if (act === "rerun") await gh.send("POST", rp(repo, `/actions/runs/${id}/rerun`));
          if (act === "rerun-failed") await gh.send("POST", rp(repo, `/actions/runs/${id}/rerun-failed-jobs`));
          if (act === "rerun-job" && job) await gh.send("POST", rp(repo, `/actions/jobs/${job}/rerun`));
          if (act === "cancel") await gh.send("POST", rp(repo, `/actions/runs/${id}/cancel`));
          if (act !== "refresh") toast(act === "cancel" ? "cancelling" : "re-run queued", "ok");
          loading(el, "loading the run");
          await load();
          render();
        } catch (err) { toast(String(err), "err", 6000); btn.disabled = false; }
      };
      render();
    },
  });
}
