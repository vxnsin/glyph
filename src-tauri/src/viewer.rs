//! backing for the file viewers: probing files, archives and version info of executables.

use serde::Serialize;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

#[derive(Serialize)]
pub struct Probe {
    size: u64,
    modified: Option<u64>,
    binary: bool,
    magic: Option<&'static str>,
}

fn magic(b: &[u8]) -> Option<&'static str> {
    let at = |o: usize, m: &[u8]| b.len() >= o + m.len() && &b[o..o + m.len()] == m;
    Some(match () {
        _ if at(0, b"\x89PNG") => "png",
        _ if at(0, b"\xff\xd8\xff") => "jpg",
        _ if at(0, b"GIF8") => "gif",
        _ if at(0, b"RIFF") && at(8, b"WEBP") => "webp",
        _ if at(0, b"RIFF") && at(8, b"WAVE") => "wav",
        _ if at(0, b"BM") && at(6, b"\0\0\0\0") => "bmp",
        _ if at(0, b"%PDF") => "pdf",
        _ if at(0, b"PK\x03\x04") || at(0, b"PK\x05\x06") => "zip",
        _ if at(0, b"\x1f\x8b") => "gz",
        _ if at(257, b"ustar") => "tar",
        _ if at(0, b"MZ") => "exe",
        _ if at(0, b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1") => "msi",
        _ if at(0, b"OggS") => "ogg",
        _ if at(0, b"fLaC") => "flac",
        _ if at(0, b"ID3") || at(0, b"\xff\xfb") => "mp3",
        _ if at(4, b"ftypM4A") => "m4a",
        _ if at(4, b"ftypqt") => "mov",
        _ if at(4, b"ftyp") => "mp4",
        _ if at(0, b"\x1a\x45\xdf\xa3") => "webm",
        _ => return None,
    })
}

fn mtime(m: &std::fs::Metadata) -> Option<u64> {
    m.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok().map(|d| d.as_secs())
}

/// size, date and a look at the first bytes: binary or text, and the format if the header gives it away
#[tauri::command]
pub async fn file_probe(path: String) -> Result<Probe, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut f = File::open(&path).map_err(|e| format!("{path}: {e}"))?;
        let meta = f.metadata().map_err(|e| e.to_string())?;
        let mut head = vec![0u8; 8192];
        let n = read_full(&mut f, &mut head).map_err(|e| e.to_string())?;
        head.truncate(n);
        let binary = head.contains(&0) || match std::str::from_utf8(&head) {
            Ok(_) => false,
            // a multi-byte character cut off at the end of the sample is still text
            Err(e) => e.error_len().is_some(),
        };
        Ok(Probe { size: meta.len(), modified: mtime(&meta), binary, magic: magic(&head) })
    })
    .await
    .map_err(|e| e.to_string())?
}

fn read_full(f: &mut impl Read, buf: &mut [u8]) -> std::io::Result<usize> {
    let mut n = 0;
    while n < buf.len() {
        match f.read(&mut buf[n..])? {
            0 => break,
            k => n += k,
        }
    }
    Ok(n)
}

/// lets the webview load this one file through the asset protocol (images, audio, video)
#[tauri::command]
pub fn asset_allow(app: AppHandle, path: String) -> Result<(), String> {
    app.asset_protocol_scope().allow_file(&path).map_err(|e| e.to_string())
}

// ---------- archives ----------

#[derive(Serialize)]
pub struct ArcEntry {
    name: String,
    size: u64,
    /// zip stores local time without a zone, so it is passed on as written
    date: String,
    /// tar stores unix time, which the ui shows in local time
    mtime: Option<u64>,
    dir: bool,
}

const MAX_ENTRIES: usize = 100_000;

enum Kind {
    Zip,
    Tar,
    TarGz,
}

fn open(path: &str) -> Result<File, String> {
    File::open(path).map_err(|e| format!("{path}: {e}"))
}

fn kind_of(path: &str) -> Result<Kind, String> {
    let mut head = [0u8; 512];
    let n = read_full(&mut open(path)?, &mut head).map_err(|e| e.to_string())?;
    match magic(&head[..n]) {
        Some("zip") => Ok(Kind::Zip),
        Some("tar") => Ok(Kind::Tar),
        Some("gz") => Ok(Kind::TarGz),
        _ => Err("not a zip or tar archive".into()),
    }
}

fn tar_reader(path: &str, gz: bool) -> Result<Box<dyn Read>, String> {
    let f = std::io::BufReader::new(open(path)?);
    Ok(if gz { Box::new(flate2::read::GzDecoder::new(f)) } else { Box::new(f) })
}

#[tauri::command]
pub async fn archive_list(path: String) -> Result<Vec<ArcEntry>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let gz = match kind_of(&path)? {
            Kind::Zip => return zip_list(&path),
            k => matches!(k, Kind::TarGz),
        };
        let mut out = Vec::new();
        tar_each(tar_reader(&path, gz)?, |e, _| {
            if matches!(e.flag, 0 | b'0' | b'5' | b'7') {
                let dir = e.dir();
                out.push(ArcEntry { name: e.name.clone(), size: if dir { 0 } else { e.size }, date: String::new(), mtime: Some(e.mtime).filter(|&t| t > 0), dir });
            }
            Ok(out.len() < MAX_ENTRIES)
        })?;
        Ok(out)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// one entry's bytes, at most `limit`. one extra byte at the end is 1 when the entry was cut off.
#[tauri::command]
pub async fn archive_read(path: String, entry: String, limit: u64) -> Result<tauri::ipc::Response, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let (mut bytes, total) = match kind_of(&path)? {
            Kind::Zip => {
                let mut z = zip::ZipArchive::new(open(&path)?).map_err(|e| e.to_string())?;
                let f = z.by_name(&entry).map_err(|e| format!("{entry}: {e}"))?;
                let total = f.size();
                let mut out = Vec::new();
                f.take(limit).read_to_end(&mut out).map_err(|e| e.to_string())?;
                (out, total)
            }
            k => {
                let mut hit = None;
                tar_each(tar_reader(&path, matches!(k, Kind::TarGz))?, |e, data| {
                    if e.name != entry {
                        return Ok(true);
                    }
                    let mut v = Vec::new();
                    data.take(limit).read_to_end(&mut v).map_err(|e| e.to_string())?;
                    hit = Some((v, e.size));
                    Ok(false)
                })?;
                hit.ok_or("entry not found")?
            }
        };
        bytes.push(u8::from(total > bytes.len() as u64));
        Ok(tauri::ipc::Response::new(bytes))
    })
    .await
    .map_err(|e| e.to_string())?
}

fn zip_list(path: &str) -> Result<Vec<ArcEntry>, String> {
    let mut z = zip::ZipArchive::new(open(path)?).map_err(|e| e.to_string())?;
    let mut out = Vec::with_capacity(z.len().min(MAX_ENTRIES));
    for i in 0..z.len().min(MAX_ENTRIES) {
        let Ok(f) = z.by_index_raw(i) else { continue };
        let date = f
            .last_modified()
            .map(|d| format!("{:04}-{:02}-{:02} {:02}:{:02}", d.year(), d.month(), d.day(), d.hour(), d.minute()))
            .unwrap_or_default();
        out.push(ArcEntry { name: f.name().to_string(), size: f.size(), date, mtime: None, dir: f.is_dir() });
    }
    Ok(out)
}

fn octal(b: &[u8]) -> u64 {
    // gnu base-256 for sizes over 8 GiB
    if b.first().is_some_and(|c| c & 0x80 != 0) {
        return b[1..].iter().fold(0u64, |n, &c| n << 8 | u64::from(c));
    }
    let s = std::str::from_utf8(b).unwrap_or("").trim_matches(|c: char| c == '\0' || c == ' ');
    u64::from_str_radix(s, 8).unwrap_or(0)
}

fn cstr(b: &[u8]) -> String {
    let end = b.iter().position(|&c| c == 0).unwrap_or(b.len());
    String::from_utf8_lossy(&b[..end]).into_owned()
}

struct TarEntry {
    name: String,
    size: u64,
    mtime: u64,
    flag: u8,
}

impl TarEntry {
    fn dir(&self) -> bool {
        self.flag == b'5' || self.name.ends_with('/')
    }
}

/// streams through a tar and hands each entry with its data to `visit`, which returns false to stop
fn tar_each(mut r: impl Read, mut visit: impl FnMut(&TarEntry, &mut dyn Read) -> Result<bool, String>) -> Result<(), String> {
    let mut long_name: Option<String> = None;
    let mut hdr = [0u8; 512];
    let sink = &mut std::io::sink();
    loop {
        if read_full(&mut r, &mut hdr).map_err(|e| e.to_string())? < 512 || hdr.iter().all(|&c| c == 0) {
            return Ok(());
        }
        let sum: u64 = hdr.iter().enumerate().map(|(i, &c)| if (148..156).contains(&i) { 32 } else { u64::from(c) }).sum();
        if sum != octal(&hdr[148..156]) {
            return Err("not a tar archive".into());
        }
        let size = octal(&hdr[124..136]);
        let pad = size.div_ceil(512) * 512 - size;
        let flag = hdr[156];
        if flag == b'L' || flag == b'x' {
            let mut data = Vec::new();
            (&mut r).take(size).read_to_end(&mut data).map_err(|e| e.to_string())?;
            std::io::copy(&mut (&mut r).take(pad), sink).map_err(|e| e.to_string())?;
            long_name = if flag == b'L' {
                Some(cstr(&data))
            } else {
                String::from_utf8_lossy(&data).lines().find_map(|l| l.split_once(" path=").map(|(_, p)| p.to_string()))
            };
            continue;
        }
        let mut name = cstr(&hdr[0..100]);
        if &hdr[257..262] == b"ustar" {
            let prefix = cstr(&hdr[345..500]);
            if !prefix.is_empty() {
                name = format!("{prefix}/{name}");
            }
        }
        if let Some(n) = long_name.take() {
            name = n;
        }
        let e = TarEntry { name, size, mtime: octal(&hdr[136..148]), flag };
        let mut data = (&mut r).take(size);
        if !visit(&e, &mut data)? {
            return Ok(());
        }
        std::io::copy(&mut data, sink).map_err(|e| e.to_string())?;
        std::io::copy(&mut (&mut r).take(pad), sink).map_err(|e| e.to_string())?;
    }
}

// ---------- extracting ----------

/// entry name with forward slashes and without a leading ./ or /
fn clean(name: &str) -> String {
    let n = name.replace('\\', "/");
    let mut s = n.as_str();
    loop {
        let t = s.trim_start_matches('/').trim_start_matches("./");
        if t == s {
            return s.to_string();
        }
        s = t;
    }
}

/// where an entry lands under `dest`; None for names that would leave it (zip slip) or carry a drive
fn target(dest: &Path, rel: &str) -> Option<PathBuf> {
    let mut out = dest.to_path_buf();
    let mut any = false;
    for part in rel.split('/') {
        match part {
            "" | "." => {}
            ".." => return None,
            p if p.contains(':') || p.contains('\0') => return None,
            p => {
                out.push(p);
                any = true;
            }
        }
    }
    any.then_some(out)
}

#[derive(Serialize, Clone)]
struct Progress {
    id: u32,
    files: u64,
    bytes: u64,
}

#[derive(Serialize, Default)]
pub struct Extracted {
    files: u64,
    /// already there, left alone
    existing: Vec<String>,
    /// names that point outside the target folder, and links
    refused: Vec<String>,
}

static CANCELLED: parking_lot::Mutex<Vec<u32>> = parking_lot::Mutex::new(Vec::new());

struct Job<'a> {
    app: &'a AppHandle,
    id: u32,
    dest: PathBuf,
    only: Option<String>,
    strip: String,
    done: Extracted,
    bytes: u64,
    last: Instant,
}

impl Job<'_> {
    /// None when the entry is not part of the selection, Some(None) when it is but may not be written
    fn pick(&mut self, name: &str) -> Option<Option<PathBuf>> {
        let n = clean(name);
        let wanted = match &self.only {
            None => true,
            Some(o) if o.ends_with('/') => n.starts_with(o.as_str()),
            Some(o) => n == *o,
        };
        if !wanted {
            return None;
        }
        let t = n.strip_prefix(self.strip.as_str()).and_then(|rel| target(&self.dest, rel));
        if t.is_none() && !n.trim_end_matches('/').is_empty() {
            self.refuse(name);
        }
        Some(t)
    }

    fn refuse(&mut self, name: &str) {
        if self.done.refused.len() < 50 {
            self.done.refused.push(name.to_string());
        }
    }

    fn write(&mut self, to: &Path, dir: bool, mut data: impl Read) -> Result<(), String> {
        if dir {
            return std::fs::create_dir_all(to).map_err(|e| format!("{}: {e}", to.display()));
        }
        if let Some(p) = to.parent() {
            std::fs::create_dir_all(p).map_err(|e| format!("{}: {e}", p.display()))?;
        }
        let mut f = match std::fs::OpenOptions::new().write(true).create_new(true).open(to) {
            Ok(f) => f,
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
                if self.done.existing.len() < 50 {
                    self.done.existing.push(to.to_string_lossy().replace('\\', "/"));
                }
                return Ok(());
            }
            Err(e) => return Err(format!("{}: {e}", to.display())),
        };
        let mut buf = vec![0u8; 256 * 1024];
        loop {
            let n = data.read(&mut buf).map_err(|e| e.to_string())?;
            if n == 0 {
                break;
            }
            f.write_all(&buf[..n]).map_err(|e| format!("{}: {e}", to.display()))?;
            self.bytes += n as u64;
            self.tick()?;
        }
        self.done.files += 1;
        self.tick()
    }

    fn tick(&mut self) -> Result<(), String> {
        if CANCELLED.lock().contains(&self.id) {
            return Err("cancelled".into());
        }
        if self.last.elapsed() >= Duration::from_millis(100) {
            self.last = Instant::now();
            let _ = self.app.emit("glyph://extract", Progress { id: self.id, files: self.done.files, bytes: self.bytes });
        }
        Ok(())
    }
}

/// unpacks the archive, or only `only` (an entry, or a folder ending in /), into `dest`.
/// a picked entry lands directly in `dest`, without the folders above it.
#[tauri::command]
pub async fn archive_extract(app: AppHandle, id: u32, path: String, dest: String, only: Option<String>) -> Result<Extracted, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let only = only.map(|o| clean(&o));
        let strip = only.as_deref().and_then(|o| o.trim_end_matches('/').rsplit_once('/')).map(|(p, _)| format!("{p}/")).unwrap_or_default();
        let mut job = Job { app: &app, id, dest: PathBuf::from(&dest), only, strip, done: Extracted::default(), bytes: 0, last: Instant::now() };
        std::fs::create_dir_all(&job.dest).map_err(|e| format!("{dest}: {e}"))?;
        let r = match kind_of(&path)? {
            Kind::Zip => {
                let mut z = zip::ZipArchive::new(open(&path)?).map_err(|e| e.to_string())?;
                (0..z.len()).try_for_each(|i| {
                    let f = z.by_index(i).map_err(|e| e.to_string())?;
                    let name = f.name().to_string();
                    let Some(to) = job.pick(&name) else { return Ok(()) };
                    if f.unix_mode().is_some_and(|m| m & 0o170000 == 0o120000) {
                        job.refuse(&name);
                        return Ok(());
                    }
                    match to {
                        Some(to) => {
                            let dir = f.is_dir();
                            job.write(&to, dir, f)
                        }
                        None => Ok(()),
                    }
                })
            }
            k => tar_each(tar_reader(&path, matches!(k, Kind::TarGz))?, |e, data| {
                let Some(to) = job.pick(&e.name) else { return Ok(true) };
                match (to, e.flag) {
                    (Some(to), 0 | b'0' | b'5' | b'7') => job.write(&to, e.dir(), data)?,
                    (_, b'1' | b'2') => job.refuse(&e.name),
                    _ => {}
                }
                Ok(true)
            }),
        };
        let _ = app.emit("glyph://extract", Progress { id, files: job.done.files, bytes: job.bytes });
        CANCELLED.lock().retain(|&c| c != id);
        r.map(|_| job.done)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn archive_cancel(id: u32) {
    CANCELLED.lock().push(id);
}

// ---------- executables ----------

#[derive(Serialize, Default)]
pub struct ExeInfo {
    machine: Option<String>,
    file_version: Option<String>,
    product_version: Option<String>,
    strings: Vec<(String, String)>,
}

#[tauri::command]
pub async fn exe_info(path: String) -> Result<ExeInfo, String> {
    tauri::async_runtime::spawn_blocking(move || Ok(pe_info(Path::new(&path)).unwrap_or_default()))
        .await
        .map_err(|e| e.to_string())?
}

fn u16_at(b: &[u8], o: usize) -> Option<u16> {
    b.get(o..o + 2).map(|s| u16::from_le_bytes([s[0], s[1]]))
}
fn u32_at(b: &[u8], o: usize) -> Option<u32> {
    b.get(o..o + 4).map(|s| u32::from_le_bytes([s[0], s[1], s[2], s[3]]))
}

/// reads the PE header and the RT_VERSION resource. plain parsing, so it works on every OS.
fn pe_info(path: &Path) -> Option<ExeInfo> {
    let mut f = File::open(path).ok()?;
    let mut head = vec![0u8; 4096];
    let n = read_full(&mut f, &mut head).ok()?;
    head.truncate(n);
    if !head.starts_with(b"MZ") {
        return None;
    }
    let pe = u32_at(&head, 0x3c)? as usize;
    if pe > 1 << 20 {
        return None;
    }
    if pe + 1024 > head.len() {
        head.resize(pe + 4096, 0);
        f.seek(SeekFrom::Start(0)).ok()?;
        let n = read_full(&mut f, &mut head).ok()?;
        head.truncate(n);
    }
    if head.get(pe..pe + 4)? != b"PE\0\0" {
        return None;
    }
    let mut info = ExeInfo {
        machine: Some(match u16_at(&head, pe + 4)? {
            0x14c => "x86".into(),
            0x8664 => "x64".into(),
            0xaa64 => "arm64".into(),
            0x1c4 => "arm".into(),
            m => format!("0x{m:04x}"),
        }),
        ..Default::default()
    };
    let sections = u16_at(&head, pe + 6)? as usize;
    let opt = pe + 24;
    let dirs = match u16_at(&head, opt)? {
        0x10b => opt + 96,
        0x20b => opt + 112,
        _ => return Some(info),
    };
    let (rva, size) = (u32_at(&head, dirs + 16)?, u32_at(&head, dirs + 20)?);
    if rva == 0 || size == 0 || size > 64 << 20 {
        return Some(info);
    }
    let table = opt + u16_at(&head, pe + 20)? as usize;
    let mut file_off = None;
    for i in 0..sections {
        let s = table + i * 40;
        let (vsize, va, raw) = (u32_at(&head, s + 8)?, u32_at(&head, s + 12)?, u32_at(&head, s + 20)?);
        let span = vsize.max(u32_at(&head, s + 16)?);
        if rva >= va && rva - va < span {
            file_off = Some(u64::from(raw) + u64::from(rva - va));
            break;
        }
    }
    let mut rsrc = vec![0u8; size as usize];
    f.seek(SeekFrom::Start(file_off?)).ok()?;
    let n = read_full(&mut f, &mut rsrc).ok()?;
    rsrc.truncate(n);

    // resource tree: type (16 = version) -> name -> language -> data entry
    let entry_for = |dir: usize, id: Option<u32>| -> Option<u32> {
        let count = u16_at(&rsrc, dir + 12)? as usize + u16_at(&rsrc, dir + 14)? as usize;
        (0..count).map(|i| dir + 16 + i * 8).find_map(|e| {
            let name = u32_at(&rsrc, e)?;
            if id.is_none() || id == Some(name) { u32_at(&rsrc, e + 4) } else { None }
        })
    };
    let sub = |o: u32| (o & 0x8000_0000 != 0).then_some((o & 0x7fff_ffff) as usize);
    let names = sub(entry_for(0, Some(16))?)?;
    let langs = sub(entry_for(names, None)?)?;
    let data = entry_for(langs, None)? as usize;
    let (data_rva, data_len) = (u32_at(&rsrc, data)?, u32_at(&rsrc, data + 4)? as usize);
    let start = data_rva.checked_sub(rva)? as usize;
    let vi = rsrc.get(start..start.checked_add(data_len)?)?;
    version_block(vi, 0, &mut info, 0);
    Some(info)
}

/// one node of VS_VERSIONINFO: length, value length, type, key, value, children
fn version_block(b: &[u8], at: usize, info: &mut ExeInfo, depth: u8) -> Option<usize> {
    let len = u16_at(b, at)? as usize;
    let vlen = u16_at(b, at + 2)? as usize;
    let text = u16_at(b, at + 4)? == 1;
    let end = (at + len).min(b.len());
    let mut p = at + 6;
    let mut key = Vec::new();
    while let Some(c) = u16_at(b, p) {
        p += 2;
        if c == 0 {
            break;
        }
        key.push(c);
    }
    let key = String::from_utf16_lossy(&key);
    let align = |x: usize| (x + 3) & !3;
    let val = align(p);
    let vbytes = if text { vlen * 2 } else { vlen };
    if key == "VS_VERSION_INFO" && u32_at(b, val) == Some(0xfeef_04bd) {
        let ver = |ms: u32, ls: u32| format!("{}.{}.{}.{}", ms >> 16, ms & 0xffff, ls >> 16, ls & 0xffff);
        info.file_version = Some(ver(u32_at(b, val + 8)?, u32_at(b, val + 12)?));
        info.product_version = Some(ver(u32_at(b, val + 16)?, u32_at(b, val + 20)?));
    } else if depth == 3 && text && vlen > 0 && !info.strings.iter().any(|(k, _)| *k == key) {
        let words: Vec<u16> = (0..vlen).filter_map(|i| u16_at(b, val + i * 2)).take_while(|&c| c != 0).collect();
        let v = String::from_utf16_lossy(&words);
        if !v.trim().is_empty() {
            info.strings.push((key.clone(), v));
        }
    }
    if key == "VarFileInfo" || depth >= 3 {
        return Some(end);
    }
    let mut c = align(val + vbytes);
    while c + 6 < end {
        let next = version_block(b, c, info, depth + 1)?;
        if next <= c {
            break;
        }
        c = align(next);
    }
    Some(end)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sniffing() {
        assert_eq!(magic(b"\x89PNG\r\n\x1a\n"), Some("png"));
        assert_eq!(magic(b"RIFF\0\0\0\0WEBPVP8 "), Some("webp"));
        assert_eq!(magic(b"hello"), None);
    }

    #[test]
    fn tar_listing() {
        let mut t = Vec::new();
        for (name, body) in [("a/b.txt", &b"hi there"[..]), ("c.txt", &b"x"[..])] {
            let mut h = [0u8; 512];
            h[..name.len()].copy_from_slice(name.as_bytes());
            h[124..135].copy_from_slice(format!("{:011o}", body.len()).as_bytes());
            h[136..147].copy_from_slice(format!("{:011o}", 1_700_000_000u64).as_bytes());
            h[156] = b'0';
            h[257..262].copy_from_slice(b"ustar");
            let sum: u32 = h.iter().map(|&c| u32::from(c)).sum::<u32>() + 8 * 32;
            h[148..155].copy_from_slice(format!("{sum:06o}\0").as_bytes());
            t.extend_from_slice(&h);
            t.extend_from_slice(body);
            t.resize(t.len().div_ceil(512) * 512, 0);
        }
        t.extend_from_slice(&[0u8; 1024]);
        let mut seen = Vec::new();
        tar_each(&t[..], |e, data| {
            let mut body = String::new();
            data.read_to_string(&mut body).unwrap();
            seen.push((e.name.clone(), e.size, e.mtime, body));
            Ok(true)
        })
        .unwrap();
        assert_eq!(seen[0], ("a/b.txt".into(), 8, 1_700_000_000, "hi there".into()));
        assert_eq!(seen[1].0, "c.txt");
        assert_eq!(seen[1].3, "x");
        // stopping early leaves the rest unread
        let mut n = 0;
        tar_each(&t[..], |_, _| {
            n += 1;
            Ok(false)
        })
        .unwrap();
        assert_eq!(n, 1);
    }

    #[test]
    fn zip_slip() {
        let d = Path::new("/out");
        assert_eq!(target(d, "a/b.txt"), Some(d.join("a").join("b.txt")));
        assert_eq!(target(d, "../evil"), None);
        assert_eq!(target(d, "a/../../evil"), None);
        assert_eq!(target(d, "C:/Windows/evil"), None);
        assert_eq!(target(d, "./"), None);
        assert_eq!(clean("./src\\main.rs"), "src/main.rs");
        assert_eq!(clean("/abs/x"), "abs/x");
        assert_eq!(clean("././a"), "a");
    }

    #[test]
    fn own_exe_has_a_header() {
        // the test binary itself is a PE file on windows
        if cfg!(windows) {
            let info = pe_info(&std::env::current_exe().unwrap()).unwrap();
            assert_eq!(info.machine.as_deref(), Some("x64"));
        }
    }
}
