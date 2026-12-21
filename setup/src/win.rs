use std::ffi::{c_void, OsStr};
use std::os::windows::ffi::OsStrExt;
use std::path::{Path, PathBuf};
use std::ptr::{null, null_mut};

use windows_sys::core::GUID;
use windows_sys::Win32::Foundation::{ERROR_SUCCESS, S_OK};
use windows_sys::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoTaskMemFree, CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED,
};
use windows_sys::Win32::System::Registry::{
    RegCloseKey, RegCreateKeyExW, RegDeleteKeyW, RegDeleteTreeW, RegDeleteValueW, RegGetValueW, RegOpenKeyExW,
    RegSetValueExW, HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, KEY_READ, KEY_WRITE, REG_DWORD,
    REG_OPTION_NON_VOLATILE, REG_SZ, RRF_RT_REG_DWORD, RRF_RT_REG_SZ,
};
use windows_sys::Win32::UI::Shell::{
    SHBrowseForFolderW, SHChangeNotify, SHGetPathFromIDListW, BIF_NEWDIALOGSTYLE, BIF_RETURNONLYFSDIRS,
    BROWSEINFOW, SHCNE_ASSOCCHANGED, SHCNF_IDLIST,
};

pub fn wide(s: impl AsRef<OsStr>) -> Vec<u16> {
    s.as_ref().encode_wide().chain(Some(0)).collect()
}

fn from_wide(buf: &[u16]) -> String {
    let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
    String::from_utf16_lossy(&buf[..end])
}

pub struct Key(HKEY);

impl Drop for Key {
    fn drop(&mut self) {
        unsafe { RegCloseKey(self.0) };
    }
}

impl Key {
    pub fn create(path: &str) -> Result<Key, String> {
        let mut h: HKEY = null_mut();
        let r = unsafe {
            RegCreateKeyExW(HKEY_CURRENT_USER, wide(path).as_ptr(), 0, null(), REG_OPTION_NON_VOLATILE,
                KEY_READ | KEY_WRITE, null(), &mut h, null_mut())
        };
        if r != ERROR_SUCCESS {
            return Err(format!("registry: can't open HKCU\\{path} ({r})"));
        }
        Ok(Key(h))
    }

    pub fn open(root: HKEY, path: &str) -> Option<Key> {
        let mut h: HKEY = null_mut();
        let r = unsafe { RegOpenKeyExW(root, wide(path).as_ptr(), 0, KEY_READ | KEY_WRITE, &mut h) };
        if r == ERROR_SUCCESS {
            return Some(Key(h));
        }
        let r = unsafe { RegOpenKeyExW(root, wide(path).as_ptr(), 0, KEY_READ, &mut h) };
        (r == ERROR_SUCCESS).then_some(Key(h))
    }

    pub fn set(&self, name: &str, value: &str) -> Result<(), String> {
        let v = wide(value);
        let r = unsafe {
            RegSetValueExW(self.0, wide(name).as_ptr(), 0, REG_SZ, v.as_ptr() as *const u8, (v.len() * 2) as u32)
        };
        if r == ERROR_SUCCESS { Ok(()) } else { Err(format!("registry: can't write {name} ({r})")) }
    }

    pub fn set_dword(&self, name: &str, value: u32) -> Result<(), String> {
        let r = unsafe {
            RegSetValueExW(self.0, wide(name).as_ptr(), 0, REG_DWORD, &value as *const u32 as *const u8, 4)
        };
        if r == ERROR_SUCCESS { Ok(()) } else { Err(format!("registry: can't write {name} ({r})")) }
    }

    pub fn get(&self, name: &str) -> Option<String> {
        let mut buf = vec![0u16; 2048];
        let mut len = (buf.len() * 2) as u32;
        let r = unsafe {
            RegGetValueW(self.0, null(), wide(name).as_ptr(), RRF_RT_REG_SZ, null_mut(),
                buf.as_mut_ptr() as *mut c_void, &mut len)
        };
        (r == ERROR_SUCCESS).then(|| from_wide(&buf))
    }

    pub fn get_dword(&self, name: &str) -> Option<u32> {
        let mut v = 0u32;
        let mut len = 4u32;
        let r = unsafe {
            RegGetValueW(self.0, null(), wide(name).as_ptr(), RRF_RT_REG_DWORD, null_mut(),
                &mut v as *mut u32 as *mut c_void, &mut len)
        };
        (r == ERROR_SUCCESS).then_some(v)
    }

    pub fn delete_value(&self, name: &str) {
        unsafe { RegDeleteValueW(self.0, wide(name).as_ptr()) };
    }
}

pub fn hkcu(path: &str) -> Option<Key> {
    Key::open(HKEY_CURRENT_USER, path)
}

pub fn delete_tree(path: &str) {
    unsafe { RegDeleteTreeW(HKEY_CURRENT_USER, wide(path).as_ptr()) };
    unsafe { RegDeleteKeyW(HKEY_CURRENT_USER, wide(path).as_ptr()) };
}

pub fn webview2_installed() -> bool {
    const ID: &str = "{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}";
    let ok = |root, path: String| {
        Key::open(root, &path).and_then(|k| k.get("pv")).is_some_and(|v| !v.is_empty() && v != "0.0.0.0")
    };
    ok(HKEY_LOCAL_MACHINE, format!(r"SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{ID}"))
        || ok(HKEY_LOCAL_MACHINE, format!(r"SOFTWARE\Microsoft\EdgeUpdate\Clients\{ID}"))
        || ok(HKEY_CURRENT_USER, format!(r"Software\Microsoft\EdgeUpdate\Clients\{ID}"))
}

pub fn notify_assoc_changed() {
    unsafe { SHChangeNotify(SHCNE_ASSOCCHANGED as i32, SHCNF_IDLIST, null(), null()) };
}

pub fn com_init() {
    unsafe { CoInitializeEx(null(), COINIT_APARTMENTTHREADED as u32) };
}

pub fn pick_folder(owner: *mut c_void, title: &str) -> Option<PathBuf> {
    let title = wide(title);
    let mut name = vec![0u16; 260];
    let bi = BROWSEINFOW {
        hwndOwner: owner,
        pidlRoot: null_mut(),
        pszDisplayName: name.as_mut_ptr(),
        lpszTitle: title.as_ptr(),
        ulFlags: BIF_RETURNONLYFSDIRS | BIF_NEWDIALOGSTYLE,
        lpfn: None,
        lParam: 0,
        iImage: 0,
    };
    unsafe {
        let pidl = SHBrowseForFolderW(&bi);
        if pidl.is_null() {
            return None;
        }
        let mut buf = vec![0u16; 1024];
        let ok = SHGetPathFromIDListW(pidl, buf.as_mut_ptr()) != 0;
        CoTaskMemFree(pidl as *const c_void);
        ok.then(|| PathBuf::from(from_wide(&buf)))
    }
}

// IShellLinkW + IPersistFile through raw vtables, so the full `windows` crate isn't needed
const CLSID_SHELL_LINK: GUID = GUID::from_u128(0x00021401_0000_0000_c000_000000000046);
const IID_SHELL_LINK_W: GUID = GUID::from_u128(0x000214f9_0000_0000_c000_000000000046);
const IID_PERSIST_FILE: GUID = GUID::from_u128(0x0000010b_0000_0000_c000_000000000046);

type FnStr = unsafe extern "system" fn(*mut c_void, *const u16) -> i32;
type FnIcon = unsafe extern "system" fn(*mut c_void, *const u16, i32) -> i32;
type FnQi = unsafe extern "system" fn(*mut c_void, *const GUID, *mut *mut c_void) -> i32;
type FnRelease = unsafe extern "system" fn(*mut c_void) -> u32;
type FnSave = unsafe extern "system" fn(*mut c_void, *const u16, i32) -> i32;

unsafe fn slot(obj: *mut c_void, i: usize) -> *const c_void {
    *(*(obj as *const *const *const c_void)).add(i)
}

pub fn shortcut(lnk: &Path, target: &Path, desc: &str) -> Result<(), String> {
    unsafe {
        let mut link: *mut c_void = null_mut();
        if CoCreateInstance(&CLSID_SHELL_LINK, null_mut(), CLSCTX_INPROC_SERVER, &IID_SHELL_LINK_W, &mut link) != S_OK {
            return Err("can't create a shortcut".into());
        }
        let t = wide(target);
        let dir = wide(target.parent().unwrap_or(Path::new(".")));
        let d = wide(desc);
        std::mem::transmute::<_, FnStr>(slot(link, 20))(link, t.as_ptr());
        std::mem::transmute::<_, FnStr>(slot(link, 9))(link, dir.as_ptr());
        std::mem::transmute::<_, FnStr>(slot(link, 7))(link, d.as_ptr());
        std::mem::transmute::<_, FnIcon>(slot(link, 17))(link, t.as_ptr(), 0);
        let mut pf: *mut c_void = null_mut();
        let mut hr = std::mem::transmute::<_, FnQi>(slot(link, 0))(link, &IID_PERSIST_FILE, &mut pf);
        if hr == S_OK {
            let p = wide(lnk);
            hr = std::mem::transmute::<_, FnSave>(slot(pf, 6))(pf, p.as_ptr(), 1);
            std::mem::transmute::<_, FnRelease>(slot(pf, 2))(pf);
        }
        std::mem::transmute::<_, FnRelease>(slot(link, 2))(link);
        if hr == S_OK { Ok(()) } else { Err(format!("can't save {} ({hr:#x})", lnk.display())) }
    }
}

pub fn known_folder(id: &GUID) -> Option<PathBuf> {
    use windows_sys::Win32::UI::Shell::SHGetKnownFolderPath;
    unsafe {
        let mut p: *mut u16 = null_mut();
        let ok = SHGetKnownFolderPath(id, 0, null_mut(), &mut p) == S_OK;
        let out = ok.then(|| {
            let len = (0..).take_while(|&i| *p.add(i) != 0).count();
            PathBuf::from(String::from_utf16_lossy(std::slice::from_raw_parts(p, len)))
        });
        CoTaskMemFree(p as *const c_void);
        out
    }
}

pub fn open_url(url: &str) {
    use windows_sys::Win32::UI::Shell::ShellExecuteW;
    use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
    unsafe { ShellExecuteW(null_mut(), wide("open").as_ptr(), wide(url).as_ptr(), null(), null(), SW_SHOWNORMAL) };
}
