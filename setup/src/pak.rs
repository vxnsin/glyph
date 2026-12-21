// the payload is appended to the exe by scripts/build-setup.mjs: "GPAK", u32 count, then per file
// u16 path length, utf-8 path, u64 size, u64 deflated size, raw deflate data. the last 12 bytes of
// the exe are the payload length (u64) and "GEND".
use std::sync::OnceLock;

pub struct Entry {
    pub path: &'static str,
    pub size: u64,
    data: &'static [u8],
}

impl Entry {
    pub fn unpack(&self) -> Result<Vec<u8>, String> {
        let out = miniz_oxide::inflate::decompress_to_vec(self.data)
            .map_err(|e| format!("{}: corrupt payload ({e:?})", self.path))?;
        if out.len() as u64 != self.size {
            return Err(format!("{}: corrupt payload (size)", self.path));
        }
        Ok(out)
    }
}

static EXE: OnceLock<(&'static [u8], usize)> = OnceLock::new();

// (whole file, length of the exe without payload)
fn exe() -> (&'static [u8], usize) {
    *EXE.get_or_init(|| {
        let bytes: &'static [u8] = std::env::current_exe()
            .and_then(std::fs::read)
            .map(|b| &*Box::leak(b.into_boxed_slice()))
            .unwrap_or(&[]);
        let n = bytes.len();
        if n > 12 && &bytes[n - 4..] == b"GEND" {
            let len = u64::from_le_bytes(bytes[n - 12..n - 4].try_into().unwrap()) as usize;
            if len <= n - 12 {
                return (bytes, n - 12 - len);
            }
        }
        (bytes, n)
    })
}

// the setup without its payload, which is all uninstall.exe needs
pub fn stub() -> &'static [u8] {
    let (b, end) = exe();
    &b[..end]
}

pub fn entries() -> Result<Vec<Entry>, String> {
    let (all, end) = exe();
    let b = &all[end..all.len().saturating_sub(12).max(end)];
    if b.is_empty() {
        return Ok(Vec::new());
    }
    let bad = || "the setup payload is damaged, download setup again".to_string();
    if b.len() < 8 || &b[..4] != b"GPAK" {
        return Err(bad());
    }
    let n = u32::from_le_bytes(b[4..8].try_into().unwrap()) as usize;
    let mut at = 8;
    let mut take = |len: usize| -> Result<&'static [u8], String> {
        let s = b.get(at..at + len).ok_or_else(bad)?;
        at += len;
        Ok(s)
    };
    let mut out = Vec::with_capacity(n);
    for _ in 0..n {
        let plen = u16::from_le_bytes(take(2)?.try_into().unwrap()) as usize;
        let path = std::str::from_utf8(take(plen)?).map_err(|_| bad())?;
        let size = u64::from_le_bytes(take(8)?.try_into().unwrap());
        let comp = u64::from_le_bytes(take(8)?.try_into().unwrap()) as usize;
        let data = take(comp)?;
        if path.split('/').any(|p| p == ".." || p.is_empty()) || path.contains(':') || path.starts_with('/') {
            return Err(bad());
        }
        out.push(Entry { path, size, data });
    }
    Ok(out)
}
