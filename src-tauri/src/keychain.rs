//! one secret per name in the os keychain: windows credential manager or the macos login keychain.

const SERVICE: &str = "glyph";

#[cfg(windows)]
mod imp {
    use std::ffi::c_void;
    use std::ptr::null_mut;

    #[repr(C)]
    struct Credential {
        flags: u32,
        kind: u32,
        target_name: *mut u16,
        comment: *mut u16,
        last_written: [u32; 2],
        blob_size: u32,
        blob: *mut u8,
        persist: u32,
        attribute_count: u32,
        attributes: *mut c_void,
        target_alias: *mut u16,
        user_name: *mut u16,
    }

    #[link(name = "advapi32")]
    extern "system" {
        fn CredWriteW(cred: *const Credential, flags: u32) -> i32;
        fn CredReadW(target: *const u16, kind: u32, flags: u32, out: *mut *mut Credential) -> i32;
        fn CredDeleteW(target: *const u16, kind: u32, flags: u32) -> i32;
        fn CredFree(buf: *mut c_void);
    }

    const GENERIC: u32 = 1;
    const PERSIST_LOCAL_MACHINE: u32 = 2;

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(Some(0)).collect()
    }

    pub fn set(target: &str, user: &str, secret: &str) -> Result<(), String> {
        let mut t = wide(target);
        let mut u = wide(user);
        let mut blob = secret.as_bytes().to_vec();
        let c = Credential {
            flags: 0,
            kind: GENERIC,
            target_name: t.as_mut_ptr(),
            comment: null_mut(),
            last_written: [0; 2],
            blob_size: blob.len() as u32,
            blob: blob.as_mut_ptr(),
            persist: PERSIST_LOCAL_MACHINE,
            attribute_count: 0,
            attributes: null_mut(),
            target_alias: null_mut(),
            user_name: u.as_mut_ptr(),
        };
        if unsafe { CredWriteW(&c, 0) } == 0 {
            return Err(format!("credential manager: {}", std::io::Error::last_os_error()));
        }
        Ok(())
    }

    pub fn get(target: &str) -> Option<String> {
        let t = wide(target);
        let mut out: *mut Credential = null_mut();
        if unsafe { CredReadW(t.as_ptr(), GENERIC, 0, &mut out) } == 0 || out.is_null() {
            return None;
        }
        let s = unsafe {
            let c = &*out;
            let bytes = std::slice::from_raw_parts(c.blob, c.blob_size as usize);
            String::from_utf8(bytes.to_vec()).ok()
        };
        unsafe { CredFree(out as *mut c_void) };
        s
    }

    pub fn delete(target: &str) {
        let t = wide(target);
        unsafe { CredDeleteW(t.as_ptr(), GENERIC, 0) };
    }
}

#[cfg(target_os = "macos")]
mod imp {
    use std::ffi::c_void;
    use std::ptr::{null, null_mut};

    #[link(name = "Security", kind = "framework")]
    extern "C" {
        fn SecKeychainAddGenericPassword(
            kc: *const c_void,
            sl: u32,
            s: *const u8,
            al: u32,
            a: *const u8,
            pl: u32,
            p: *const c_void,
            item: *mut *const c_void,
        ) -> i32;
        fn SecKeychainFindGenericPassword(
            kc: *const c_void,
            sl: u32,
            s: *const u8,
            al: u32,
            a: *const u8,
            pl: *mut u32,
            p: *mut *mut c_void,
            item: *mut *const c_void,
        ) -> i32;
        fn SecKeychainItemModifyAttributesAndData(item: *const c_void, attrs: *const c_void, len: u32, data: *const c_void) -> i32;
        fn SecKeychainItemDelete(item: *const c_void) -> i32;
        fn SecKeychainItemFreeContent(attrs: *const c_void, data: *mut c_void) -> i32;
    }
    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFRelease(p: *const c_void);
    }

    // the keychain account is the target, the service is always "glyph"
    fn find(target: &str) -> Option<(*const c_void, Option<String>)> {
        let s = super::SERVICE.as_bytes();
        let a = target.as_bytes();
        let mut len = 0u32;
        let mut data: *mut c_void = null_mut();
        let mut item: *const c_void = null();
        let r = unsafe { SecKeychainFindGenericPassword(null(), s.len() as u32, s.as_ptr(), a.len() as u32, a.as_ptr(), &mut len, &mut data, &mut item) };
        if r != 0 {
            return None;
        }
        let secret = unsafe {
            let v = String::from_utf8(std::slice::from_raw_parts(data as *const u8, len as usize).to_vec()).ok();
            SecKeychainItemFreeContent(null(), data);
            v
        };
        Some((item, secret))
    }

    pub fn set(target: &str, _user: &str, secret: &str) -> Result<(), String> {
        let p = secret.as_bytes();
        if let Some((item, _)) = find(target) {
            let r = unsafe { SecKeychainItemModifyAttributesAndData(item, null(), p.len() as u32, p.as_ptr() as *const c_void) };
            unsafe { CFRelease(item) };
            return if r == 0 { Ok(()) } else { Err(format!("keychain error {r}")) };
        }
        let s = super::SERVICE.as_bytes();
        let a = target.as_bytes();
        let r = unsafe {
            SecKeychainAddGenericPassword(
                null(),
                s.len() as u32,
                s.as_ptr(),
                a.len() as u32,
                a.as_ptr(),
                p.len() as u32,
                p.as_ptr() as *const c_void,
                null_mut(),
            )
        };
        if r == 0 {
            Ok(())
        } else {
            Err(format!("keychain error {r}"))
        }
    }

    pub fn get(target: &str) -> Option<String> {
        let (item, secret) = find(target)?;
        unsafe { CFRelease(item) };
        secret
    }

    pub fn delete(target: &str) {
        if let Some((item, _)) = find(target) {
            unsafe {
                SecKeychainItemDelete(item);
                CFRelease(item);
            }
        }
    }
}

#[cfg(not(any(windows, target_os = "macos")))]
mod imp {
    pub fn set(_: &str, _: &str, _: &str) -> Result<(), String> {
        Err("no keychain support on this system".into())
    }
    pub fn get(_: &str) -> Option<String> {
        None
    }
    pub fn delete(_: &str) {}
}

fn target(name: &str) -> String {
    format!("{SERVICE}:{name}")
}

pub fn set(name: &str, user: &str, secret: &str) -> Result<(), String> {
    imp::set(&target(name), user, secret)
}

pub fn get(name: &str) -> Option<String> {
    imp::get(&target(name))
}

pub fn delete(name: &str) {
    imp::delete(&target(name))
}
