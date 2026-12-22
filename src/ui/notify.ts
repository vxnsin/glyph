// notifications in the bottom right corner: a title, a line of text, buttons, an optional
// "don't remind me" checkbox and a close cross. resolves with the button (or null when closed).
import { esc } from "../core";

export type NotifyAction = { label: string; primary?: boolean };
let stack: HTMLElement | null = null;

export function notify(o: { title: string; body?: string; actions: NotifyAction[]; checkbox?: string; tone?: "info" | "warn" | "err"; timeout?: number }): Promise<{ action: number | null; checked: boolean }> {
  if (!stack) { stack = document.createElement("div"); stack.className = "nt-stack"; document.body.append(stack); }
  const el = document.createElement("div");
  el.className = `nt nt--${o.tone ?? "info"}`;
  el.setAttribute("role", "dialog");
  el.innerHTML = `<div class="nt__hd"><span class="nt__dot">■</span><b>${esc(o.title)}</b><button class="nt__x" aria-label="close" title="close">×</button></div>
    ${o.body ? `<div class="nt__b">${esc(o.body)}</div>` : ""}
    <div class="nt__ft">
      ${o.checkbox ? `<label class="nt__cb"><input type="checkbox"> ${esc(o.checkbox)}</label>` : "<span></span>"}
      <div class="nt__acts">${o.actions.map((a, i) => `<button class="mo-btn mo-btn--sm ${a.primary ? "mo-btn--primary" : "mo-btn--ghost"}" data-i="${i}">${esc(a.label)}</button>`).join("")}</div>
    </div>`;
  stack.append(el);
  return new Promise(resolve => {
    let timer = 0;
    const done = (action: number | null) => {
      clearTimeout(timer);
      const checked = !!el.querySelector<HTMLInputElement>(".nt__cb input")?.checked;
      el.classList.add("nt--out");
      setTimeout(() => el.remove(), 280);
      resolve({ action, checked });
    };
    el.addEventListener("click", e => {
      const t = e.target as HTMLElement;
      if (t.closest(".nt__x")) return done(null);
      const b = t.closest<HTMLElement>("[data-i]");
      if (b) done(Number(b.dataset.i));
    });
    if (o.timeout) {
      const arm = () => (timer = window.setTimeout(() => done(null), o.timeout));
      el.addEventListener("mouseenter", () => clearTimeout(timer));
      el.addEventListener("mouseleave", arm);
      arm();
    }
  });
}
