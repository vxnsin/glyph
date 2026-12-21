// glyph's own setup: one exe that installs (or, as uninstall.exe, removes) glyph for the current
// user. takes the nsis flags tauri-plugin-updater passes: /S silent, /P passive, /R restart,
// /UPDATE, /ARGS <args for glyph>, plus /D=<dir>.
#![windows_subsystem = "windows"]

mod install;
mod pak;
mod ui;
mod win;

use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::Command;

use ui::{Config, Mode};

const DETACHED: u32 = 0x0000_0008;
const NO_WINDOW: u32 = 0x0800_0000;

pub fn launch(dir: &Path, args: &[String]) {
    let _ = Command::new(dir.join("glyph.exe")).args(args).current_dir(dir).creation_flags(DETACHED).spawn();
}

fn main() {
    unsafe { windows_sys::Win32::UI::HiDpi::SetProcessDpiAwarenessContext(-4isize as _) };
    win::com_init();
    let me = std::env::current_exe().unwrap_or_default();
    let mut args = std::env::args().skip(1);
    let (mut silent, mut passive, mut restart, mut update) = (false, false, false, false);
    let mut uninstall = me.file_stem().is_some_and(|s| s.eq_ignore_ascii_case("uninstall"));
    let (mut dir, mut from_temp, mut rest) = (None, false, Vec::new());
    while let Some(a) = args.next() {
        match a.to_ascii_uppercase().as_str() {
            "/S" => silent = true,
            "/P" => passive = true,
            "/R" => restart = true,
            "/UPDATE" => update = true,
            "/ARGS" => rest.extend(args.by_ref()),
            "--UNINSTALL" => uninstall = true,
            "--DIR" => {
                dir = args.next().map(PathBuf::from);
                from_temp = true;
            }
            u if u.starts_with("/D=") => dir = Some(PathBuf::from(&a[3..])),
            _ => {}
        }
    }

    if uninstall && !from_temp {
        // uninstall.exe can't delete itself or its folder, so a temp copy does the work
        let dir = me.parent().map(Path::to_path_buf).unwrap_or_else(install::default_dir);
        let tmp = std::env::temp_dir().join(format!("glyph-uninstall-{}.exe", std::process::id()));
        if std::fs::copy(&me, &tmp).is_ok() {
            let mut c = Command::new(&tmp);
            c.arg("--uninstall").arg("--dir").arg(&dir);
            if silent {
                c.arg("/S");
            }
            if c.spawn().is_ok() {
                return;
            }
        }
    }

    let dir = dir.unwrap_or_else(install::default_dir);
    let mode = if uninstall { Mode::Uninstall } else { Mode::Install };
    let code = if silent {
        let r = match mode {
            Mode::Install => install::install(&dir, install::Opts::saved(), update, &|_| {}),
            Mode::Uninstall => install::uninstall(&dir, false, &|_| {}),
        };
        if r.is_ok() && restart && mode == Mode::Install {
            launch(&dir, &rest);
        }
        r.is_err() as i32
    } else {
        ui::run(Config { mode, passive, update, restart, dir, args: rest, opts: install::Opts::saved() })
    };

    if from_temp {
        // raw: cmd doesn't understand the \" escaping Command would add
        let del = format!("/c ping 127.0.0.1 -n 3 >nul & del /f /q \"{}\"", me.display());
        let _ = Command::new("cmd").raw_arg(del).creation_flags(NO_WINDOW).spawn();
    }
    std::process::exit(code);
}
