// unified diffs as a table with old and new line numbers. used for commits, file history and pull requests,
// where review comments sit under the line they belong to.
import { esc } from "../core";

export type DLine = { kind: " " | "+" | "-" | "@"; text: string; old?: number; new?: number };
export type DFile = { path: string; from?: string; status: string; patch: string; add: number; del: number };

export function parsePatch(patch: string): DLine[] {
  const out: DLine[] = [];
  let o = 0, n = 0;
  for (const l of patch.split("\n")) {
    const h = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(l);
    if (h) { o = +h[1]; n = +h[2]; out.push({ kind: "@", text: l }); continue; }
    const k = l[0];
    if (k === "+") out.push({ kind: "+", text: l.slice(1), new: n++ });
    else if (k === "-") out.push({ kind: "-", text: l.slice(1), old: o++ });
    else if (k === " ") out.push({ kind: " ", text: l.slice(1), old: o++, new: n++ });
  }
  return out;
}

/** splits `git show` / `git diff` output into files */
export function splitGitDiff(text: string): DFile[] {
  const files: DFile[] = [];
  for (const part of text.split(/^diff --git /m).slice(1)) {
    const head = part.slice(0, part.indexOf("\n"));
    const m = /^a\/(.+?) b\/(.+)$/.exec(head);
    const at = part.indexOf("\n@@");
    const patch = at >= 0 ? part.slice(at + 1) : "";
    const status = /\nnew file mode/.test(part) ? "added" : /\ndeleted file mode/.test(part) ? "removed" : /\nrename from/.test(part) ? "renamed" : /\nBinary files/.test(part) ? "binary" : "modified";
    let add = 0, del = 0;
    for (const l of patch.split("\n")) { if (l[0] === "+") add++; else if (l[0] === "-") del++; }
    files.push({ path: m?.[2] ?? head, from: m && m[1] !== m[2] ? m[1] : undefined, status, patch, add, del });
  }
  return files;
}

export type Anchor = { side: "LEFT" | "RIGHT"; line: number };
export const anchorOf = (l: DLine): Anchor | null => (l.kind === "-" ? { side: "LEFT", line: l.old! } : l.kind === "@" ? null : { side: "RIGHT", line: l.new! });

/** html of one file's diff. `extra(anchor)` may return rows that go below a line (comment threads) */
export function renderDiff(lines: DLine[], opts: { extra?: (a: Anchor) => string; commentable?: boolean } = {}) {
  if (!lines.length) return `<div class="dv__none mo-d">no textual changes (binary or only a rename).</div>`;
  return `<table class="dv"><colgroup><col class="dv__c"><col class="dv__c"><col></colgroup><tbody>${lines.map(l => {
    if (l.kind === "@") return `<tr class="dv__hunk"><td colspan="3">${esc(l.text)}</td></tr>`;
    const a = anchorOf(l)!;
    const cls = l.kind === "+" ? "dv--add" : l.kind === "-" ? "dv--del" : "";
    const plus = opts.commentable ? `<button class="dv__plus" title="comment on this line">+</button>` : "";
    return `<tr class="${cls}" data-side="${a.side}" data-line="${a.line}"><td class="dv__n">${l.old ?? ""}</td><td class="dv__n">${l.new ?? ""}${plus}</td><td class="dv__t"><span class="dv__k">${l.kind}</span>${esc(l.text)}</td></tr>${opts.extra?.(a) ?? ""}`;
  }).join("")}</tbody></table>`;
}

export const statusMark = (s: string) => ({ added: "A", removed: "D", renamed: "R", modified: "M", changed: "M", copied: "C", binary: "B" } as Record<string, string>)[s] ?? "M";
