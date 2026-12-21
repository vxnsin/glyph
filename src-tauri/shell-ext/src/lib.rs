//! IExplorerCommand behind the "Open with glyph" entry in the windows 11 explorer menu.
//! the sparse package from src/win11menu.rs registers this dll; glyph.exe sits next to it.
#![cfg(windows)]

use std::ffi::c_void;
use std::os::windows::ffi::OsStrExt;
use windows::core::{implement, w, Interface, Ref, Result, BOOL, GUID, HRESULT, PCWSTR, PWSTR};
use windows::Win32::Foundation::{CLASS_E_CLASSNOTAVAILABLE, CLASS_E_NOAGGREGATION, E_NOTIMPL, E_POINTER, HMODULE, S_FALSE};
use windows::Win32::System::Com::{IBindCtx, IClassFactory, IClassFactory_Impl};
use windows::Win32::System::LibraryLoader::GetModuleFileNameW;
use windows::Win32::UI::Shell::{
    IEnumExplorerCommand, IExplorerCommand, IExplorerCommand_Impl, IShellItemArray, SHStrDupW, ShellExecuteW, ECF_DEFAULT, ECS_ENABLED,
    SIGDN_FILESYSPATH,
};
use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

pub const CLSID: GUID = GUID::from_u128(0x5c1f1b7a_3e0d_4f1c_9a2b_67c1e0d4a9f3);

static mut MODULE: HMODULE = HMODULE(std::ptr::null_mut());

fn exe() -> Vec<u16> {
    let mut buf = [0u16; 1024];
    let n = unsafe { GetModuleFileNameW(Some(MODULE), &mut buf) } as usize;
    let dll = std::path::PathBuf::from(String::from_utf16_lossy(&buf[..n]));
    let exe = dll.with_file_name("glyph.exe");
    exe.as_os_str().encode_wide().chain([0]).collect()
}

fn quote(path: &str) -> String {
    // a trailing backslash would escape the closing quote ("C:\")
    let p = path.trim_end_matches('\\');
    format!("\"{p}{}\"", if p.ends_with(':') { "\\\\" } else { "" })
}

#[implement(IExplorerCommand)]
struct Command;

impl IExplorerCommand_Impl for Command_Impl {
    fn GetTitle(&self, _: Ref<IShellItemArray>) -> Result<PWSTR> {
        unsafe { SHStrDupW(w!("Open with glyph")) }
    }
    fn GetIcon(&self, _: Ref<IShellItemArray>) -> Result<PWSTR> {
        let e = exe();
        unsafe { SHStrDupW(PCWSTR(e.as_ptr())) }
    }
    fn GetToolTip(&self, _: Ref<IShellItemArray>) -> Result<PWSTR> {
        Err(E_NOTIMPL.into())
    }
    fn GetCanonicalName(&self) -> Result<GUID> {
        Ok(CLSID)
    }
    fn GetState(&self, _: Ref<IShellItemArray>, _: BOOL) -> Result<u32> {
        Ok(ECS_ENABLED.0 as u32)
    }
    fn Invoke(&self, items: Ref<IShellItemArray>, _: Ref<IBindCtx>) -> Result<()> {
        let items = items.ok()?;
        let mut args = Vec::new();
        unsafe {
            for i in 0..items.GetCount()? {
                let p = items.GetItemAt(i)?.GetDisplayName(SIGDN_FILESYSPATH)?;
                args.push(quote(&p.to_string().unwrap_or_default()));
                windows::Win32::System::Com::CoTaskMemFree(Some(p.0 as *const c_void));
            }
        }
        let params: Vec<u16> = args.join(" ").encode_utf16().chain([0]).collect();
        let e = exe();
        unsafe { ShellExecuteW(None, w!("open"), PCWSTR(e.as_ptr()), PCWSTR(params.as_ptr()), None, SW_SHOWNORMAL) };
        Ok(())
    }
    fn GetFlags(&self) -> Result<u32> {
        Ok(ECF_DEFAULT.0 as u32)
    }
    fn EnumSubCommands(&self) -> Result<IEnumExplorerCommand> {
        Err(E_NOTIMPL.into())
    }
}

#[implement(IClassFactory)]
struct Factory;

impl IClassFactory_Impl for Factory_Impl {
    fn CreateInstance(&self, outer: Ref<windows::core::IUnknown>, iid: *const GUID, out: *mut *mut c_void) -> Result<()> {
        if out.is_null() {
            return Err(E_POINTER.into());
        }
        unsafe { *out = std::ptr::null_mut() };
        if outer.is_some() {
            return Err(CLASS_E_NOAGGREGATION.into());
        }
        let cmd: IExplorerCommand = Command.into();
        unsafe { cmd.query(iid, out).ok() }
    }
    fn LockServer(&self, _: BOOL) -> Result<()> {
        Ok(())
    }
}

#[no_mangle]
extern "system" fn DllMain(module: HMODULE, reason: u32, _: *mut c_void) -> BOOL {
    if reason == 1 {
        unsafe { MODULE = module };
    }
    true.into()
}

#[no_mangle]
unsafe extern "system" fn DllGetClassObject(clsid: *const GUID, iid: *const GUID, out: *mut *mut c_void) -> HRESULT {
    if clsid.is_null() || out.is_null() {
        return E_POINTER;
    }
    *out = std::ptr::null_mut();
    if *clsid != CLSID {
        return CLASS_E_CLASSNOTAVAILABLE;
    }
    let f: IClassFactory = Factory.into();
    f.query(iid, out)
}

#[no_mangle]
extern "system" fn DllCanUnloadNow() -> HRESULT {
    S_FALSE
}

