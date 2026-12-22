// toasts, the right-click menu and small dialogs, all in the mosaic look.
import { esc } from "../core";

// ---------- toast ----------
let toastBox: HTMLElement | null = null;
export function toast(text: string, tone: "info" | "ok" | "err" | "warn" = "info", ms = 2600) {
  if (!toastBox) {
    toastBox = document.createElement("div");
    toastBox.className = "mo-toasts mo-toasts--bottom-right";
    toastBox.style.bottom = "36px";
    document.body.append(toastBox);
  }
  const el = document.createElement("div");
  const cls = tone === "warn" ? "err" : tone;
  el.className = `mo-toast mo-toast--${cls}`;
  el.innerHTML = `<span class="mo-toast__ic">${tone === "ok" ? "✓" : tone === "err" ? "✗" : tone === "warn" ? "!" : "›"}</span><span>${esc(text)}</span>`;
  toastBox.append(el);
  while (toastBox.children.length > 4) toastBox.firstElementChild?.remove();
  setTimeout(() => { el.classList.add("mo-toast--out"); setTimeout(() => el.remove(), 280); }, ms);
}

// ---------- context menu ----------
export type MenuItem = { label: string; hint?: string; run?: () => unknown; disabled?: boolean; /** the menu stays open and is drawn again */ keep?: boolean } | { sep: true } | { head: string };
let menuEl: HTMLElement | null = null;
export function closeMenu() { menuEl?.remove(); menuEl = null; }
export function openMenu(x: number, y: number, source: MenuItem[] | (() => MenuItem[])) {
  closeMenu();
  const el = document.createElement("div");
  el.className = "mo-ctx";
  el.setAttribute("role", "menu");
  let buttons: HTMLButtonElement[] = [];
  const fill = () => {
    let i = 0;
    buttons = [];
    el.textContent = "";
    for (const it of typeof source === "function" ? source() : source) {
      if ("sep" in it) { el.insertAdjacentHTML("beforeend", `<div class="mo-ctx__sep"></div>`); continue; }
      if ("head" in it) { el.insertAdjacentHTML("beforeend", `<div class="mo-ctx__hd">${esc(it.head)}</div>`); continue; }
      const b = document.createElement("button");
      b.className = "mo-ctx__it";
      b.style.setProperty("--i", String(i++));
      b.disabled = !!it.disabled;
      b.innerHTML = `<span><span class="mo-ctx__ar">› </span>${esc(it.label)}</span>${it.hint ? `<span class="mo-ctx__hint">${esc(it.hint)}</span>` : ""}`;
      b.onclick = async () => {
        if (!it.keep) { closeMenu(); return it.run?.(); }
        const at = buttons.indexOf(b), top = el.scrollTop;
        await it.run?.();
        if (menuEl !== el) return;
        el.classList.add("mo-ctx--still");
        fill();
        el.scrollTop = top;
        buttons[at]?.classList.add("mo-ctx__it--on");
      };
      b.onmouseenter = () => { buttons.forEach(x => x.classList.remove("mo-ctx__it--on")); b.classList.add("mo-ctx__it--on"); };
      buttons.push(b);
      el.append(b);
    }
  };
  fill();
  document.body.append(el);
  const r = el.getBoundingClientRect();
  el.style.left = Math.min(x, innerWidth - r.width - 6) + "px";
  el.style.top = Math.min(y, innerHeight - r.height - 6) + "px";
  menuEl = el;
  let sel = -1;
  const key = (e: KeyboardEvent) => {
    if (menuEl !== el) return document.removeEventListener("keydown", key, true);
    if (e.key === "Escape") { closeMenu(); e.preventDefault(); }
    else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const enabled = buttons.filter(b => !b.disabled);
      sel = (sel + (e.key === "ArrowDown" ? 1 : -1) + enabled.length) % enabled.length;
      enabled.forEach((b, j) => b.classList.toggle("mo-ctx__it--on", j === sel));
      enabled[sel]?.scrollIntoView({ block: "nearest" });
    } else if (e.key === "Enter" && sel >= 0) { e.preventDefault(); buttons.filter(b => !b.disabled)[sel]?.click(); }
    else return;
    e.stopPropagation();
  };
  document.addEventListener("keydown", key, true);
}
addEventListener("mousedown", e => { if (menuEl && !menuEl.contains(e.target as Node)) closeMenu(); }, true);
addEventListener("blur", closeMenu);

// ---------- dialogs ----------
function dialog(build: (box: HTMLElement, done: (v: any) => void) => void): Promise<any> {
  return new Promise(resolve => {
    const back = document.createElement("div");
    back.className = "dlg-back";
    const box = document.createElement("div");
    box.className = "dlg mo-box";
    back.append(box);
    const done = (v: any) => { back.remove(); document.removeEventListener("keydown", onKey, true); resolve(v); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); done(null); } };
    document.addEventListener("keydown", onKey, true);
    back.onmousedown = e => { if (e.target === back) done(null); };
    build(box, done);
    document.body.append(back);
    (box.querySelector("input,button") as HTMLElement | null)?.focus();
  });
}

/** message with buttons; resolves to the index of the clicked button or null */
export function ask(message: string, items: string[]): Promise<number | null> {
  return dialog((box, done) => {
    box.innerHTML = `<div class="dlg__msg">${esc(message)}</div><div class="dlg__btns"></div>`;
    const btns = box.querySelector(".dlg__btns")!;
    items.forEach((label, i) => {
      const b = document.createElement("button");
      b.className = "mo-btn" + (i === 0 ? " mo-btn--primary" : "");
      b.textContent = label;
      b.onclick = () => done(i);
      btns.append(b);
    });
  });
}

export function prompt(o: { prompt?: string; placeHolder?: string; value?: string; password?: boolean; caretEnd?: boolean }): Promise<string | null> {
  return dialog((box, done) => {
    box.innerHTML = `${o.prompt ? `<div class="dlg__msg">${esc(o.prompt)}</div>` : ""}<input class="mo-input" spellcheck="false">`;
    const inp = box.querySelector("input")!;
    inp.type = o.password ? "password" : "text";
    inp.placeholder = o.placeHolder ?? "";
    inp.value = o.value ?? "";
    inp.onkeydown = e => { if (e.key === "Enter") { e.preventDefault(); done(inp.value); } };
    setTimeout(() => (o.caretEnd ? inp.setSelectionRange(inp.value.length, inp.value.length) : inp.select()));
  });
}
