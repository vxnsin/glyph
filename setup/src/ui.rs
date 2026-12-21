use std::cell::RefCell;
use std::ffi::c_void;
use std::path::PathBuf;
use std::ptr::{null, null_mut};
use std::sync::{Arc, Mutex};

use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, POINT, RECT, WPARAM};
use windows_sys::Win32::Graphics::Dwm::DwmSetWindowAttribute;
use windows_sys::Win32::Graphics::Gdi::*;
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::UI::HiDpi::{GetDpiForSystem, GetDpiForWindow};
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
    GetKeyState, TrackMouseEvent, TME_LEAVE, TRACKMOUSEEVENT, VK_ESCAPE, VK_RETURN, VK_SHIFT, VK_SPACE, VK_TAB,
};
use windows_sys::Win32::UI::WindowsAndMessaging::*;

use crate::install::{self, Ev, Opts, VERSION};
use crate::win::{self, wide};

const W: i32 = 640;
const H: i32 = 420;
const STRIP: i32 = 34;
const WM_WORK: u32 = WM_APP + 1;
const WM_PICK: u32 = WM_APP + 2;
const WM_MOUSELEAVE: u32 = 0x02A3;
const T_BLINK: usize = 1;
const T_CLOSE: usize = 2;
const WEBVIEW_URL: &str = "https://go.microsoft.com/fwlink/p/?LinkId=2124703";

const fn rgb(c: u32) -> u32 {
    ((c >> 16) & 0xff) | (c & 0xff00) | ((c & 0xff) << 16)
}
const BG: u32 = rgb(0x000000);
const FG: u32 = rgb(0xe8e8e8);
const STRONG: u32 = rgb(0xffffff);
const MUTED: u32 = rgb(0x8a8a8a);
const FAINT: u32 = rgb(0x5a5a5a);
const LINE: u32 = rgb(0x1e1e1e);
const BORDER: u32 = rgb(0x2e2e2e);
const RED: u32 = rgb(0xff2a2a);
const EMPTY: u32 = rgb(0x1a1a1a);

#[derive(Clone, Copy, PartialEq)]
pub enum Mode {
    Install,
    Uninstall,
}

pub struct Config {
    pub mode: Mode,
    pub passive: bool,
    pub update: bool,
    pub restart: bool,
    pub dir: PathBuf,
    pub args: Vec<String>,
    pub opts: Opts,
}

#[derive(Clone, Copy, PartialEq)]
enum Screen {
    Welcome,
    Running,
    Done,
    Failed,
    Blocked,
}

#[derive(Clone, Copy, PartialEq)]
enum Hit {
    Close,
    Primary,
    Secondary,
    Change,
    Opt(u8),
    Link,
}

#[derive(Default)]
struct Shared {
    frac: f32,
    file: String,
    log: Vec<String>,
    done: Option<Result<(), String>>,
}

struct Fonts {
    small: HFONT,
    body: HFONT,
    bold: HFONT,
    title: HFONT,
}

struct Ui {
    hwnd: HWND,
    cfg: Config,
    screen: Screen,
    error: String,
    hits: Vec<(RECT, Hit)>,
    hot: Option<Hit>,
    focus: Option<Hit>,
    blink: bool,
    dpi: u32,
    fonts: Fonts,
    shared: Arc<Mutex<Shared>>,
    launch: bool,
    wipe: bool,
    webview_missing: bool,
    tracking: bool,
    code: i32,
}

thread_local! {
    static UI: RefCell<Option<Ui>> = const { RefCell::new(None) };
}

fn with<R>(f: impl FnOnce(&mut Ui) -> R) -> Option<R> {
    UI.with(|u| u.try_borrow_mut().ok().and_then(|mut u| u.as_mut().map(f)))
}

fn load_fonts() {
    let fonts: [&[u8]; 2] = [include_bytes!("../assets/jetbrains-mono-400.ttf"), include_bytes!("../assets/jetbrains-mono-700.ttf")];
    for ttf in fonts {
        let mut n = 0u32;
        unsafe { AddFontMemResourceEx(ttf.as_ptr() as *const c_void, ttf.len() as u32, null(), &mut n) };
    }
}

fn make_fonts(dpi: u32) -> Fonts {
    let face = wide("JetBrains Mono");
    let f = |px: f32, weight: i32| unsafe {
        CreateFontW(-((px * dpi as f32 / 96.0).round() as i32), 0, 0, 0, weight, 0, 0, 0, DEFAULT_CHARSET as u32,
            OUT_TT_PRECIS as u32, CLIP_DEFAULT_PRECIS as u32, CLEARTYPE_QUALITY as u32, FIXED_PITCH as u32, face.as_ptr())
    };
    Fonts { small: f(11.0, 400), body: f(12.5, 400), bold: f(12.5, 700), title: f(15.0, 700) }
}

fn drop_fonts(f: &Fonts) {
    for h in [f.small, f.body, f.bold, f.title] {
        unsafe { DeleteObject(h) };
    }
}

struct Paint {
    dc: HDC,
    s: f32,
}

impl Paint {
    fn px(&self, v: i32) -> i32 {
        (v as f32 * self.s).round() as i32
    }
    fn rect(&self, x: i32, y: i32, w: i32, h: i32) -> RECT {
        RECT { left: self.px(x), top: self.px(y), right: self.px(x + w), bottom: self.px(y + h) }
    }
    fn fill_dev(&self, r: RECT, c: u32) {
        unsafe {
            let b = CreateSolidBrush(c);
            FillRect(self.dc, &r, b);
            DeleteObject(b);
        }
    }
    fn fill(&self, x: i32, y: i32, w: i32, h: i32, c: u32) {
        self.fill_dev(self.rect(x, y, w, h), c);
    }
    fn frame(&self, r: RECT, c: u32) {
        let t = self.px(1).max(1);
        self.fill_dev(RECT { bottom: r.top + t, ..r }, c);
        self.fill_dev(RECT { top: r.bottom - t, ..r }, c);
        self.fill_dev(RECT { right: r.left + t, ..r }, c);
        self.fill_dev(RECT { left: r.right - t, ..r }, c);
    }
    fn text_in(&self, r: RECT, s: &str, font: HFONT, color: u32, flags: u32) {
        // DT_PATH_ELLIPSIS never returns on an empty string
        if s.is_empty() {
            return;
        }
        let w: Vec<u16> = s.encode_utf16().collect();
        let mut r = r;
        unsafe {
            SelectObject(self.dc, font);
            SetTextColor(self.dc, color);
            DrawTextW(self.dc, w.as_ptr(), w.len() as i32, &mut r, flags | DT_SINGLELINE | DT_NOPREFIX | DT_VCENTER);
        }
    }
    // y is the top of a 20px text row
    fn text(&self, x: i32, y: i32, w: i32, s: &str, font: HFONT, color: u32, flags: u32) {
        self.text_in(self.rect(x, y, w, 20), s, font, color, flags);
    }
    // logical width
    fn measure(&self, s: &str, font: HFONT) -> i32 {
        let w: Vec<u16> = s.encode_utf16().collect();
        let mut r = RECT { left: 0, top: 0, right: 0, bottom: 0 };
        unsafe {
            SelectObject(self.dc, font);
            DrawTextW(self.dc, w.as_ptr(), w.len() as i32, &mut r, DT_CALCRECT | DT_SINGLELINE | DT_NOPREFIX);
        }
        (r.right as f32 / self.s).ceil() as i32
    }
}

const LETTERS: [(char, [&str; 9]); 6] = [
    ('>', ["...", "...", "#..", ".#.", "..#", ".#.", "#..", "...", "..."]),
    ('g', [".....", ".....", ".####", "#...#", "#...#", "#...#", ".####", "....#", "####."]),
    ('l', ["##.", ".#.", ".#.", ".#.", ".#.", ".#.", "###", "...", "..."]),
    ('y', [".....", ".....", "#...#", "#...#", "#...#", "#...#", ".####", "....#", "####."]),
    ('p', [".....", ".....", "####.", "#...#", "#...#", "#...#", "####.", "#....", "#...."]),
    ('h', ["#....", "#....", "####.", "#...#", "#...#", "#...#", "#...#", ".....", "....."]),
];

fn lerp(a: u32, b: u32, t: f32) -> u32 {
    let ch = |c: u32, sh: u32| ((c >> sh) & 0xff) as f32;
    let m = |sh: u32| ((ch(a, sh) + (ch(b, sh) - ch(a, sh)) * t).round() as u32) << sh;
    m(0) | m(8) | m(16)
}

// the pixel "› glyph" with block cursor from docs/wordmark.svg
fn wordmark(p: &Paint, top: i32, cell: i32, cursor: bool) {
    let text = ['>', ' ', 'g', 'l', 'y', 'p', 'h'];
    let width = |c: char| if c == ' ' { 1 } else { LETTERS.iter().find(|l| l.0 == c).unwrap().1[0].len() as i32 };
    let cols: i32 = text.iter().map(|&c| width(c) + 1).sum::<i32>() + 3;
    let cd = p.px(cell).max(2);
    let gap = (cd / 7).max(1);
    let ox = p.px(W) / 2 - cols * cd / 2;
    let oy = p.px(top);
    let (mut word, mut prompt) = (Vec::new(), Vec::new());
    let mut col = 0;
    for c in text {
        if let Some((_, rows)) = LETTERS.iter().find(|l| l.0 == c) {
            for (r, row) in rows.iter().enumerate() {
                for (i, v) in row.bytes().enumerate() {
                    if v == b'#' {
                        let at = (col + i as i32, r as i32);
                        if c == '>' { prompt.push(at) } else { word.push(at) }
                    }
                }
            }
        }
        col += width(c) + 1;
    }
    let at = |c: i32, r: i32| RECT {
        left: ox + c * cd + gap / 2,
        top: oy + r * cd + gap / 2,
        right: ox + (c + 1) * cd - (gap + 1) / 2,
        bottom: oy + (r + 1) * cd - (gap + 1) / 2,
    };
    // cheap glow: two dim, grown copies under the letters
    for (grow, color) in [(cd, rgb(0x0c0202)), (cd / 2, rgb(0x1a0404))] {
        for &(c, r) in &word {
            let a = at(c, r);
            p.fill_dev(RECT { left: a.left - grow, top: a.top - grow, right: a.right + grow, bottom: a.bottom + grow }, color);
        }
    }
    for &(c, r) in &prompt {
        p.fill_dev(at(c, r), FAINT);
    }
    // scanlines: every third device row of a pixel a bit darker
    let step = p.px(3).max(3);
    let lit = |r: RECT, color: u32| {
        p.fill_dev(r, color);
        let dim = lerp(color, BG, 0.3);
        let mut y = r.top + 1;
        while y < r.bottom {
            p.fill_dev(RECT { top: y, bottom: y + 1, ..r }, dim);
            y += step;
        }
    };
    for &(c, r) in &word {
        let t = r as f32 / 8.0;
        let color = if t < 0.55 { lerp(rgb(0xff5a4a), RED, t / 0.55) } else { lerp(RED, rgb(0xb80f1a), (t - 0.55) / 0.45) };
        lit(at(c, r), color);
    }
    if cursor {
        let (a, b) = (at(col, 2), at(col + 1, 6));
        lit(RECT { left: a.left, top: a.top, right: b.right, bottom: b.bottom }, rgb(0xeeeeee));
    }
}

impl Ui {
    fn paint(&mut self, dc: HDC) {
        let p = Paint { dc, s: self.dpi as f32 / 96.0 };
        self.hits.clear();
        unsafe { SetBkMode(dc, TRANSPARENT as i32) };
        p.fill(0, 0, W, H, BG);
        p.frame(p.rect(0, 0, W, H), BORDER);

        let f = &self.fonts;
        let what = match (self.cfg.mode, self.cfg.update) {
            (Mode::Uninstall, _) => "uninstall",
            (_, true) => "update",
            _ => "setup",
        };
        let gw = p.measure("glyph", f.bold);
        p.text_in(p.rect(20, 0, 100, STRIP), "glyph", f.bold, RED, DT_LEFT);
        p.text_in(p.rect(20 + gw + 8, 0, 300, STRIP), &format!("{what} · {VERSION}"), f.small, FAINT, DT_LEFT);
        if self.screen != Screen::Running {
            let r = p.rect(W - STRIP - 4, 0, STRIP, STRIP);
            let c = if self.hot == Some(Hit::Close) { RED } else { MUTED };
            p.text_in(r, "×", f.title, c, DT_CENTER);
            self.hits.push((r, Hit::Close));
        }
        p.fill(1, STRIP, W - 2, 1, LINE);

        let (k, t, m) = (16, 2, 10);
        for (x, y, sx, sy) in [(m, STRIP + m, 1, 1), (W - m, STRIP + m, -1, 1), (m, H - m, 1, -1), (W - m, H - m, -1, -1)] {
            p.fill(if sx > 0 { x } else { x - k }, if sy > 0 { y } else { y - t }, k, t, RED);
            p.fill(if sx > 0 { x } else { x - t }, if sy > 0 { y } else { y - k }, t, k, RED);
        }

        wordmark(&p, 60, 8, self.blink || self.screen == Screen::Running);

        match self.screen {
            Screen::Welcome => self.paint_welcome(&p),
            Screen::Running => self.paint_running(&p),
            Screen::Done => self.paint_done(&p),
            Screen::Failed => {
                let e = self.error.clone();
                self.paint_message(&p, "something went wrong", &e, true)
            }
            Screen::Blocked => {
                let msg = if self.cfg.mode == Mode::Install {
                    "close glyph so setup can replace its files, then retry."
                } else {
                    "close glyph so its files can be removed, then retry."
                };
                self.paint_message(&p, "glyph is still running", msg, false)
            }
        }
    }

    fn button(&mut self, p: &Paint, right: i32, label: &str, hit: Hit, primary: bool) -> i32 {
        let f = &self.fonts;
        let w = p.measure(label, f.bold) + 40;
        let r = p.rect(right - w, H - 60, w, 30);
        let hot = self.hot == Some(hit);
        if primary {
            p.fill_dev(r, if hot { rgb(0xff4a3a) } else { RED });
            p.text_in(r, label, f.bold, BG, DT_CENTER);
        } else {
            p.frame(r, if hot { RED } else { BORDER });
            p.text_in(r, label, f.body, if hot { STRONG } else { MUTED }, DT_CENTER);
        }
        if self.focus == Some(hit) {
            let o = p.px(3);
            p.frame(RECT { left: r.left - o, top: r.top - o, right: r.right + o, bottom: r.bottom + o }, rgb(0x8a1414));
        }
        self.hits.push((r, hit));
        right - w - 10
    }

    fn footer(&self, p: &Paint, s: &str) {
        p.fill(24, H - 80, W - 48, 1, LINE);
        p.text_in(p.rect(40, H - 60, 340, 30), s, self.fonts.small, FAINT, DT_LEFT | DT_END_ELLIPSIS);
    }

    fn check(&mut self, p: &Paint, y: i32, id: u8, on: bool, label: &str) {
        let f = &self.fonts;
        let hot = self.hot == Some(Hit::Opt(id));
        let bw = p.measure("[ ]", f.body);
        p.text(60, y, bw + 4, "[ ]", f.body, if hot { STRONG } else { MUTED }, DT_LEFT);
        if on {
            p.text(60, y, bw, "x", f.bold, RED, DT_CENTER);
        }
        let lw = p.measure(label, f.body);
        p.text(60 + bw + 10, y, W - 140, label, f.body, if hot { STRONG } else { FG }, DT_LEFT);
        if self.focus == Some(Hit::Opt(id)) {
            p.text(44, y, 14, "›", f.bold, RED, DT_LEFT);
        }
        self.hits.push((p.rect(56, y, bw + lw + 18, 20), Hit::Opt(id)));
    }

    fn row(&self, p: &Paint, y: i32, label: &str, value: &str) {
        p.text(60, y, 100, label, self.fonts.small, FAINT, DT_LEFT);
        p.text(160, y, W - 160 - 150, value, self.fonts.body, FG, DT_LEFT | DT_PATH_ELLIPSIS);
    }

    fn paint_welcome(&mut self, p: &Paint) {
        let dir = self.cfg.dir.display().to_string();
        if self.cfg.mode == Mode::Install {
            let f = &self.fonts;
            p.text(0, 144, W, "every glyph counts.", f.title, STRONG, DT_CENTER);
            p.text(0, 166, W, "a code editor that runs vs code extensions", f.small, MUTED, DT_CENTER);
            self.row(p, 206, "install to", &dir);
            let f = &self.fonts;
            let hot = self.hot == Some(Hit::Change);
            let cw = p.measure("change", f.small) + 18;
            let r = p.rect(W - 60 - cw, 206, cw, 20);
            p.frame(r, if hot || self.focus == Some(Hit::Change) { RED } else { BORDER });
            p.text_in(r, "change", f.small, if hot { STRONG } else { MUTED }, DT_CENTER);
            self.hits.push((r, Hit::Change));
            let o = self.cfg.opts;
            self.check(p, 240, 0, o.desktop, "desktop shortcut");
            self.check(p, 264, 1, o.explorer, "\"open with glyph\" in the explorer menu");
            self.check(p, 288, 2, o.assoc, "open source files with glyph (.rs .ts .md …)");
            let note = match install::installed_version() {
                Some(v) if v != VERSION => format!("replaces glyph {v} · per user, no admin"),
                Some(_) => "reinstall · per user, no admin".into(),
                None => "per user, no admin rights needed".into(),
            };
            self.footer(p, &note);
            let x = self.button(p, W - 40, "install", Hit::Primary, true);
            self.button(p, x, "cancel", Hit::Secondary, false);
        } else {
            let f = &self.fonts;
            let v = install::installed_version().unwrap_or_else(|| VERSION.into());
            p.text(0, 144, W, &format!("remove glyph {v}"), f.title, STRONG, DT_CENTER);
            p.text(0, 166, W, "the editor, its shortcuts and explorer entries", f.small, MUTED, DT_CENTER);
            self.row(p, 212, "installed in", &dir);
            let wipe = self.wipe;
            self.check(p, 250, 4, wipe, "also delete settings, extensions and caches");
            let bw = p.measure("[ ] ", self.fonts.body);
            p.text(60 + bw + 6, 272, W - 160, "~/.glyph and the web view data", self.fonts.small, FAINT, DT_LEFT);
            self.footer(p, "nothing outside these folders is touched");
            let x = self.button(p, W - 40, "uninstall", Hit::Primary, true);
            self.button(p, x, "cancel", Hit::Secondary, false);
        }
    }

    fn paint_running(&mut self, p: &Paint) {
        let f = &self.fonts;
        let sh = self.shared.lock().unwrap();
        let what = match (self.cfg.mode, self.cfg.update) {
            (Mode::Uninstall, _) => "removing glyph".to_string(),
            (_, true) => format!("updating glyph to {VERSION}"),
            _ => format!("installing glyph {VERSION}"),
        };
        p.text(60, 146, W - 120, &what, f.title, STRONG, DT_LEFT);

        let n = 40;
        let pct = (sh.frac * 100.0).round() as i32;
        let pw = p.measure("100%", f.bold) + 12;
        let (x0, y0) = (p.px(60), p.px(180));
        let bw = p.px(W - 120 - pw);
        let (bh, cw, gap) = (p.px(14), bw / n, p.px(2).max(1));
        let lit = (sh.frac * n as f32).round() as i32;
        for i in 0..n {
            let r = RECT { left: x0 + i * cw, top: y0, right: x0 + (i + 1) * cw - gap, bottom: y0 + bh };
            p.fill_dev(r, if i < lit { lerp(rgb(0xff5a4a), rgb(0xd41a22), i as f32 / n as f32) } else { EMPTY });
        }
        let pr = RECT { left: x0 + bw, top: y0 - p.px(3), right: p.px(W - 60), bottom: y0 + bh + p.px(3) };
        p.text_in(pr, &format!("{pct}%"), f.bold, RED, DT_RIGHT);
        p.text(60, 200, W - 120, &sh.file.replace('/', "\\"), f.small, FAINT, DT_LEFT | DT_PATH_ELLIPSIS);

        let tail: Vec<&String> = sh.log.iter().rev().take(4).collect();
        for (i, line) in tail.iter().rev().enumerate() {
            let last = i == tail.len() - 1;
            let y = 232 + i as i32 * 21;
            p.text(60, y, 14, "›", f.body, if last { RED } else { FAINT }, DT_LEFT);
            p.text(78, y, W - 140, line, f.body, if last { FG } else { FAINT }, DT_LEFT | DT_END_ELLIPSIS);
            if last && self.blink {
                let lw = p.measure(line, f.body);
                p.fill(78 + lw + 6, y + 4, 7, 13, FG);
            }
        }
        drop(sh);
        self.footer(p, if self.cfg.passive { "glyph starts again when this is done" } else { "this takes a few seconds" });
    }

    fn paint_done(&mut self, p: &Paint) {
        let dir = self.cfg.dir.display().to_string();
        let f = &self.fonts;
        p.fill(60, 151, 9, 9, RED);
        if self.cfg.mode == Mode::Uninstall {
            p.text(78, 146, W - 140, "glyph is removed", f.title, STRONG, DT_LEFT);
            p.text(78, 168, W - 140, "thanks for trying it.", f.small, MUTED, DT_LEFT);
            self.row(p, 206, "removed from", &dir);
            if self.wipe {
                self.row(p, 228, "also deleted", "settings, extensions, caches");
            }
            self.footer(p, "you can close this window");
            self.button(p, W - 40, "close", Hit::Primary, true);
            return;
        }
        p.text(78, 146, W - 140, &format!("glyph {VERSION} is installed"), f.title, STRONG, DT_LEFT);
        p.text(78, 168, W - 140, "it's in the start menu now", f.small, MUTED, DT_LEFT);
        self.row(p, 200, "location", &dir);
        let o = self.cfg.opts;
        let mut lnk = vec!["start menu"];
        if o.desktop {
            lnk.push("desktop");
        }
        self.row(p, 222, "shortcuts", &lnk.join(", "));
        let mut reg = Vec::new();
        if o.explorer {
            reg.push("explorer menu");
        }
        if o.assoc {
            reg.push("file types");
        }
        let reg = if reg.is_empty() { "nothing".to_string() } else { reg.join(", ") };
        self.row(p, 244, "registered", &reg);
        let launch = self.launch;
        self.check(p, 278, 3, launch, "start glyph now");
        if self.webview_missing {
            let f = &self.fonts;
            p.text(60, 304, W - 240, "! the microsoft webview2 runtime is missing", f.small, RED, DT_LEFT);
            let hot = self.hot == Some(Hit::Link);
            let r = p.rect(W - 160, 304, 100, 20);
            p.frame(r, if hot { RED } else { BORDER });
            p.text_in(r, "get it", f.small, if hot { STRONG } else { MUTED }, DT_CENTER);
            self.hits.push((r, Hit::Link));
        }
        self.footer(p, "uninstall from windows settings › apps");
        self.button(p, W - 40, "finish", Hit::Primary, true);
    }

    fn paint_message(&mut self, p: &Paint, title: &str, msg: &str, failed: bool) {
        let f = &self.fonts;
        p.fill(60, 151, 9, 9, RED);
        p.text(78, 146, W - 140, title, f.title, STRONG, DT_LEFT);
        let mut r = p.rect(78, 178, W - 150, 110);
        let w: Vec<u16> = msg.encode_utf16().collect();
        unsafe {
            SelectObject(p.dc, f.body);
            SetTextColor(p.dc, if failed { MUTED } else { FG });
            DrawTextW(p.dc, w.as_ptr(), w.len() as i32, &mut r, DT_LEFT | DT_WORDBREAK | DT_NOPREFIX);
        }
        self.footer(p, if failed { "retrying is safe, files are swapped one by one" } else { "save your work in glyph first" });
        let x = self.button(p, W - 40, "retry", Hit::Primary, true);
        self.button(p, x, "cancel", Hit::Secondary, false);
    }

    fn focusables(&self) -> Vec<Hit> {
        self.hits.iter().map(|h| h.1).filter(|h| *h != Hit::Close).collect()
    }

    fn start(&mut self) {
        if !self.cfg.passive && install::is_running(&self.cfg.dir) {
            self.screen = Screen::Blocked;
            return;
        }
        self.screen = Screen::Running;
        self.focus = None;
        *self.shared.lock().unwrap() = Shared::default();
        let shared = self.shared.clone();
        let hwnd = self.hwnd as usize;
        let (mode, dir, opts, update, wipe) = (self.cfg.mode, self.cfg.dir.clone(), self.cfg.opts, self.cfg.update, self.wipe);
        std::thread::spawn(move || {
            win::com_init();
            let ev = |e: Ev| {
                let mut s = shared.lock().unwrap();
                match e {
                    Ev::Step(m) => s.log.push(m.to_string()),
                    Ev::File(f, name) => {
                        let moved = (f - s.frac).abs() > 0.004 || name.is_empty();
                        s.frac = f;
                        s.file = name.to_string();
                        if !moved {
                            return;
                        }
                    }
                }
                drop(s);
                unsafe { PostMessageW(hwnd as HWND, WM_WORK, 0, 0) };
            };
            let r = match mode {
                Mode::Install => install::install(&dir, opts, update, &ev),
                Mode::Uninstall => install::uninstall(&dir, wipe, &ev),
            };
            shared.lock().unwrap().done = Some(r);
            unsafe { PostMessageW(hwnd as HWND, WM_WORK, 0, 0) };
        });
    }

    fn activate(&mut self, hit: Hit) {
        match (self.screen, hit) {
            (Screen::Running, _) => {}
            (_, Hit::Close) | (Screen::Welcome | Screen::Failed | Screen::Blocked, Hit::Secondary) => return self.close(1),
            (Screen::Welcome | Screen::Blocked | Screen::Failed, Hit::Primary) => self.start(),
            (Screen::Done, Hit::Primary) => {
                if self.cfg.mode == Mode::Install && self.launch {
                    crate::launch(&self.cfg.dir, &[]);
                }
                return self.close(0);
            }
            // the folder dialog runs its own message loop, so it opens outside this borrow
            (_, Hit::Change) => unsafe {
                PostMessageW(self.hwnd, WM_PICK, 0, 0);
            },
            (_, Hit::Opt(0)) => self.cfg.opts.desktop ^= true,
            (_, Hit::Opt(1)) => self.cfg.opts.explorer ^= true,
            (_, Hit::Opt(2)) => self.cfg.opts.assoc ^= true,
            (_, Hit::Opt(3)) => self.launch ^= true,
            (_, Hit::Opt(4)) => self.wipe ^= true,
            (_, Hit::Link) => win::open_url(WEBVIEW_URL),
            _ => {}
        }
        self.redraw();
    }

    fn work_update(&mut self) {
        let done = self.shared.lock().unwrap().done.take();
        match done {
            Some(Ok(())) => {
                self.screen = Screen::Done;
                self.webview_missing = self.cfg.mode == Mode::Install && !win::webview2_installed();
                if self.cfg.passive {
                    unsafe { SetTimer(self.hwnd, T_CLOSE, 700, None) };
                }
            }
            Some(Err(e)) => {
                self.error = e;
                self.screen = Screen::Failed;
            }
            None => {}
        }
        self.redraw();
    }

    fn close(&mut self, code: i32) {
        self.code = code;
        unsafe { DestroyWindow(self.hwnd) };
    }

    fn redraw(&self) {
        unsafe { InvalidateRect(self.hwnd, null(), 0) };
    }

    fn hit_at(&self, x: i32, y: i32) -> Option<Hit> {
        self.hits.iter().find(|(r, _)| x >= r.left && x < r.right && y >= r.top && y < r.bottom).map(|h| h.1)
    }

    fn key(&mut self, key: u16) {
        if key == VK_TAB {
            let list = self.focusables();
            if list.is_empty() {
                return;
            }
            let back = unsafe { GetKeyState(VK_SHIFT as i32) } < 0;
            let n = list.len();
            let next = match (self.focus.and_then(|f| list.iter().position(|h| *h == f)), back) {
                (None, false) => 0,
                (None, true) => n - 1,
                (Some(i), false) => (i + 1) % n,
                (Some(i), true) => (i + n - 1) % n,
            };
            self.focus = Some(list[next]);
            self.redraw();
        } else if key == VK_RETURN {
            self.activate(self.focus.unwrap_or(Hit::Primary));
        } else if key == VK_SPACE {
            if let Some(h) = self.focus {
                self.activate(h);
            }
        } else if key == VK_ESCAPE {
            self.activate(if self.screen == Screen::Done { Hit::Primary } else { Hit::Secondary });
        }
    }
}

fn xy(l: LPARAM) -> (i32, i32) {
    ((l & 0xffff) as i16 as i32, ((l >> 16) & 0xffff) as i16 as i32)
}

unsafe extern "system" fn wndproc(hwnd: HWND, msg: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    match msg {
        WM_PAINT => {
            let mut ps: PAINTSTRUCT = std::mem::zeroed();
            let dc = BeginPaint(hwnd, &mut ps);
            let mut rc: RECT = std::mem::zeroed();
            GetClientRect(hwnd, &mut rc);
            let mem = CreateCompatibleDC(dc);
            let bmp = CreateCompatibleBitmap(dc, rc.right, rc.bottom);
            let old = SelectObject(mem, bmp);
            with(|u| u.paint(mem));
            BitBlt(dc, 0, 0, rc.right, rc.bottom, mem, 0, 0, SRCCOPY);
            SelectObject(mem, old);
            DeleteObject(bmp);
            DeleteDC(mem);
            EndPaint(hwnd, &ps);
            0
        }
        WM_ERASEBKGND => 1,
        WM_NCHITTEST => {
            let (x, y) = xy(lp);
            let mut pt = POINT { x, y };
            ScreenToClient(hwnd, &mut pt);
            let caption = with(|u| pt.y < (STRIP as f32 * u.dpi as f32 / 96.0) as i32 && u.hit_at(pt.x, pt.y).is_none());
            if caption.unwrap_or(false) { HTCAPTION as isize } else { HTCLIENT as isize }
        }
        WM_MOUSEMOVE => {
            let (x, y) = xy(lp);
            with(|u| {
                if !u.tracking {
                    let mut t = TRACKMOUSEEVENT { cbSize: size_of::<TRACKMOUSEEVENT>() as u32, dwFlags: TME_LEAVE, hwndTrack: hwnd, dwHoverTime: 0 };
                    TrackMouseEvent(&mut t);
                    u.tracking = true;
                }
                let h = u.hit_at(x, y);
                if h != u.hot {
                    u.hot = h;
                    u.redraw();
                }
            });
            0
        }
        WM_MOUSELEAVE => {
            with(|u| {
                u.tracking = false;
                u.hot = None;
                u.redraw();
            });
            0
        }
        WM_SETCURSOR => {
            if (lp & 0xffff) as u32 == HTCLIENT {
                let hand = with(|u| u.hot.is_some()).unwrap_or(false);
                SetCursor(LoadCursorW(null_mut(), if hand { IDC_HAND } else { IDC_ARROW }));
                return 1;
            }
            DefWindowProcW(hwnd, msg, wp, lp)
        }
        WM_LBUTTONUP => {
            let (x, y) = xy(lp);
            if let Some(h) = with(|u| u.hit_at(x, y)).flatten() {
                with(|u| u.activate(h));
            }
            0
        }
        WM_KEYDOWN => {
            with(|u| u.key(wp as u16));
            0
        }
        WM_TIMER => {
            if wp == T_CLOSE {
                KillTimer(hwnd, T_CLOSE);
                with(|u| {
                    if u.cfg.restart {
                        crate::launch(&u.cfg.dir, &u.cfg.args);
                    }
                    u.close(0);
                });
            } else {
                with(|u| {
                    u.blink = !u.blink;
                    u.redraw();
                });
            }
            0
        }
        WM_WORK => {
            with(|u| u.work_update());
            0
        }
        WM_PICK => {
            if let Some(mut d) = win::pick_folder(hwnd, "install glyph to") {
                if !d.file_name().is_some_and(|n| n.eq_ignore_ascii_case("glyph")) {
                    d.push("glyph");
                }
                with(|u| {
                    u.cfg.dir = d;
                    u.redraw();
                });
            }
            0
        }
        WM_DPICHANGED => {
            let r = &*(lp as *const RECT);
            with(|u| {
                u.dpi = (wp & 0xffff) as u32;
                drop_fonts(&u.fonts);
                u.fonts = make_fonts(u.dpi);
            });
            SetWindowPos(hwnd, null_mut(), r.left, r.top, r.right - r.left, r.bottom - r.top, SWP_NOZORDER | SWP_NOACTIVATE);
            0
        }
        WM_CLOSE => {
            with(|u| {
                if u.screen != Screen::Running {
                    u.close(1);
                }
            });
            0
        }
        WM_DESTROY => {
            PostQuitMessage(0);
            0
        }
        _ => DefWindowProcW(hwnd, msg, wp, lp),
    }
}

pub fn run(cfg: Config) -> i32 {
    unsafe {
        load_fonts();
        let inst = GetModuleHandleW(null());
        let class = wide("glyph-setup");
        let icon = LoadIconW(inst, 1 as _);
        let wc = WNDCLASSEXW {
            cbSize: size_of::<WNDCLASSEXW>() as u32,
            style: CS_DROPSHADOW,
            lpfnWndProc: Some(wndproc),
            cbClsExtra: 0,
            cbWndExtra: 0,
            hInstance: inst,
            hIcon: icon,
            hCursor: LoadCursorW(null_mut(), IDC_ARROW),
            hbrBackground: null_mut(),
            lpszMenuName: null(),
            lpszClassName: class.as_ptr(),
            hIconSm: icon,
        };
        RegisterClassExW(&wc);

        let dpi = GetDpiForSystem().max(96);
        let s = dpi as f32 / 96.0;
        let (w, h) = ((W as f32 * s) as i32, (H as f32 * s) as i32);
        let mut area: RECT = std::mem::zeroed();
        SystemParametersInfoW(SPI_GETWORKAREA, 0, &mut area as *mut RECT as *mut c_void, 0);
        let x = area.left + (area.right - area.left - w) / 2;
        let y = area.top + (area.bottom - area.top - h) / 2;
        let title = wide(if cfg.mode == Mode::Uninstall { "glyph uninstall" } else { "glyph setup" });
        let hwnd = CreateWindowExW(WS_EX_APPWINDOW, class.as_ptr(), title.as_ptr(), WS_POPUP | WS_SYSMENU | WS_MINIMIZEBOX,
            x, y, w, h, null_mut(), null_mut(), inst, null());

        let round: u32 = 2; // DWMWCP_ROUND
        DwmSetWindowAttribute(hwnd, 33, &round as *const u32 as *const c_void, 4);
        let border: u32 = BORDER;
        DwmSetWindowAttribute(hwnd, 34, &border as *const u32 as *const c_void, 4);

        let real = GetDpiForWindow(hwnd).max(96);
        let passive = cfg.passive;
        UI.with(|u| {
            *u.borrow_mut() = Some(Ui {
                hwnd,
                cfg,
                screen: Screen::Welcome,
                error: String::new(),
                hits: Vec::new(),
                hot: None,
                focus: None,
                blink: true,
                dpi: real,
                fonts: make_fonts(real),
                shared: Arc::new(Mutex::new(Shared::default())),
                launch: true,
                wipe: false,
                webview_missing: false,
                tracking: false,
                code: 1,
            })
        });
        if real != dpi {
            let s = real as f32 / 96.0;
            SetWindowPos(hwnd, null_mut(), 0, 0, (W as f32 * s) as i32, (H as f32 * s) as i32, SWP_NOMOVE | SWP_NOZORDER);
        }
        if passive {
            with(|u| u.start());
        }
        SetTimer(hwnd, T_BLINK, 530, None);
        ShowWindow(hwnd, SW_SHOW);
        SetForegroundWindow(hwnd);

        let mut msg: MSG = std::mem::zeroed();
        while GetMessageW(&mut msg, null_mut(), 0, 0) > 0 {
            TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
        let code = UI.with(|u| u.borrow_mut().take()).map(|u| {
            drop_fonts(&u.fonts);
            u.code
        });
        code.unwrap_or(1)
    }
}
