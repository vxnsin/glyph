//! search across the files of the workspace (the search view, ctrl+shift+f).

use regex::{Captures, Regex, RegexBuilder};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;

/// folders that are never searched. the tree hides the same ones plus build output.
const SKIP: &[&str] = &[".git", "node_modules", "target", "dist", "build", ".next", ".svelte-kit", "__pycache__", ".venv"];
const MAX_FILE: u64 = 2 * 1024 * 1024;

#[derive(Deserialize)]
pub struct Query {
    pub root: String,
    pub text: String,
    #[serde(default)]
    pub regex: bool,
    #[serde(default)]
    pub case: bool,
    #[serde(default)]
    pub word: bool,
    /// comma separated globs like "*.ts, src/**"; empty means everything
    #[serde(default)]
    pub include: String,
    #[serde(default)]
    pub exclude: String,
    #[serde(default)]
    pub limit: Option<usize>,
    /// unsaved text of open documents, by path relative to root: searched instead of the file on disk
    #[serde(default)]
    pub overrides: std::collections::HashMap<String, String>,
}

#[derive(Serialize)]
pub struct Hit {
    /// path relative to root, with forward slashes
    pub path: String,
    /// 1-based line
    pub line: usize,
    /// utf-16 offsets of the match inside `text`
    pub from: usize,
    pub to: usize,
    /// the line, cut to a window around the match
    pub text: String,
    /// utf-16 column of the match in the full line, for jumping there
    pub col: usize,
}

#[derive(Serialize)]
pub struct Result {
    pub hits: Vec<Hit>,
    pub files: usize,
    pub truncated: bool,
}

fn utf16_len(s: &str) -> usize {
    s.encode_utf16().count()
}

/// tiny glob: `*` within a segment, `**` across segments, `?` one char. a pattern without a slash
/// matches the file name anywhere, like in vs code.
fn glob_re(pat: &str) -> Option<regex::Regex> {
    let pat = pat.trim().trim_start_matches("./");
    if pat.is_empty() {
        return None;
    }
    let anywhere = !pat.contains('/');
    let mut re = String::from(if anywhere { "(^|/)" } else { "^" });
    let mut chars = pat.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '*' if chars.peek() == Some(&'*') => {
                chars.next();
                if chars.peek() == Some(&'/') {
                    chars.next();
                    re.push_str("(.*/)?");
                } else {
                    re.push_str(".*");
                }
            }
            '*' => re.push_str("[^/]*"),
            '?' => re.push_str("[^/]"),
            c => re.push_str(&regex::escape(&c.to_string())),
        }
    }
    // a folder pattern ("src") also matches everything below it
    re.push_str("(/.*)?$");
    RegexBuilder::new(&re).case_insensitive(true).build().ok()
}

fn globs(list: &str) -> Vec<regex::Regex> {
    list.split(',').filter_map(glob_re).collect()
}

fn build(q: &Query) -> std::result::Result<Regex, String> {
    let mut pat = if q.regex { q.text.clone() } else { regex::escape(&q.text) };
    if q.word {
        pat = format!(r"\b(?:{pat})\b");
    }
    RegexBuilder::new(&pat)
        .case_insensitive(!q.case)
        .multi_line(true)
        .size_limit(1 << 22)
        .build()
        .map_err(|e| e.to_string())
}

pub fn run(q: Query) -> std::result::Result<Result, String> {
    if q.text.is_empty() {
        return Ok(Result { hits: vec![], files: 0, truncated: false });
    }
    let re = build(&q)?;
    let include = globs(&q.include);
    let exclude = globs(&q.exclude);
    let limit = q.limit.unwrap_or(5000);

    let root = PathBuf::from(&q.root);
    let mut stack = vec![root.clone()];
    let mut hits = Vec::new();
    let mut files = 0;
    while let Some(dir) = stack.pop() {
        let Ok(rd) = std::fs::read_dir(&dir) else { continue };
        let mut entries: Vec<_> = rd.flatten().collect();
        entries.sort_by_key(|e| e.file_name());
        // push dirs in reverse so they pop in name order
        let mut dirs = Vec::new();
        for e in entries {
            let name = e.file_name().to_string_lossy().to_string();
            let Ok(ft) = e.file_type() else { continue };
            let path = e.path();
            let rel = path.strip_prefix(&root).map(|r| r.to_string_lossy().replace('\\', "/")).unwrap_or_default();
            if ft.is_dir() {
                if !SKIP.contains(&name.as_str()) && !exclude.iter().any(|g| g.is_match(&rel)) {
                    dirs.push(path);
                }
                continue;
            }
            if !include.is_empty() && !include.iter().any(|g| g.is_match(&rel)) {
                continue;
            }
            if exclude.iter().any(|g| g.is_match(&rel)) {
                continue;
            }
            let text: std::borrow::Cow<str> = if let Some(t) = q.overrides.get(&rel) {
                t.as_str().into()
            } else {
                if e.metadata().map(|m| m.len() > MAX_FILE).unwrap_or(true) {
                    continue;
                }
                let Ok(bytes) = std::fs::read(&path) else { continue };
                if bytes[..bytes.len().min(8000)].contains(&0) {
                    continue; // binary
                }
                String::from_utf8_lossy(&bytes).into_owned().into()
            };
            let mut found = false;
            for (i, line) in text.lines().enumerate() {
                for m in re.find_iter(line) {
                    if m.start() == m.end() {
                        continue;
                    }
                    found = true;
                    // window of ~60 chars before the match, ~140 after
                    let start = line[..m.start()].char_indices().rev().nth(59).map(|(i, _)| i).unwrap_or(0);
                    let end = line[m.end()..].char_indices().nth(140).map(|(i, _)| m.end() + i).unwrap_or(line.len());
                    let lead = &line[start..m.start()];
                    let lead_trim = lead.trim_start();
                    let shown = format!("{}{}", lead_trim, &line[m.start()..end]);
                    let from = utf16_len(lead_trim);
                    hits.push(Hit {
                        path: rel.clone(),
                        line: i + 1,
                        from,
                        to: from + utf16_len(m.as_str()),
                        text: shown,
                        col: utf16_len(&line[..m.start()]),
                    });
                    if hits.len() >= limit {
                        return Ok(Result { hits, files: files + 1, truncated: true });
                    }
                }
            }
            if found {
                files += 1;
            }
        }
        stack.extend(dirs.into_iter().rev());
    }
    Ok(Result { hits, files, truncated: false })
}

// ---------- replace ----------

/// one replacement inside a line: 0-based line, utf-16 columns, the text that goes in
#[derive(Serialize, Debug, PartialEq)]
pub struct Edit {
    pub line: usize,
    pub from: usize,
    pub to: usize,
    pub text: String,
}

/// the replacement for one match: `$1` and `${name}` expand in regex mode, everything is literal otherwise
fn expand(caps: &Captures, rep: &str, regex: bool) -> String {
    if !regex {
        return rep.to_string();
    }
    let mut out = String::new();
    caps.expand(rep, &mut out);
    out
}

/// edits for a whole text, matched line by line like the search does, so a replace never touches
/// more than the results showed
pub fn edits_for(re: &Regex, text: &str, rep: &str, regex: bool) -> Vec<Edit> {
    let mut out = Vec::new();
    for (i, chunk) in text.split_inclusive('\n').enumerate() {
        let line = chunk.strip_suffix('\n').unwrap_or(chunk);
        let line = line.strip_suffix('\r').unwrap_or(line);
        for caps in re.captures_iter(line) {
            let m = caps.get(0).unwrap();
            if m.start() == m.end() {
                continue;
            }
            let from = utf16_len(&line[..m.start()]);
            out.push(Edit { line: i, from, to: from + utf16_len(m.as_str()), text: expand(&caps, rep, regex) });
        }
    }
    out
}

/// replaced text and the number of replacements
fn replace_text(re: &Regex, text: &str, rep: &str, regex: bool) -> (String, usize) {
    let mut out = String::with_capacity(text.len());
    let mut n = 0;
    for chunk in text.split_inclusive('\n') {
        let body = chunk.strip_suffix('\n').unwrap_or(chunk);
        let body = body.strip_suffix('\r').unwrap_or(body);
        let ending = &chunk[body.len()..];
        let mut last = 0;
        for caps in re.captures_iter(body) {
            let m = caps.get(0).unwrap();
            if m.start() == m.end() {
                continue;
            }
            out.push_str(&body[last..m.start()]);
            out.push_str(&expand(&caps, rep, regex));
            last = m.end();
            n += 1;
        }
        out.push_str(&body[last..]);
        out.push_str(ending);
    }
    (out, n)
}

#[derive(Serialize)]
pub struct Replaced {
    pub files: usize,
    pub count: usize,
    pub failed: Vec<String>,
}

/// replaces in files on disk. `paths` are relative to the root (the files the results listed);
/// files open in the editor are left out by the ui and edited there instead.
#[tauri::command]
pub async fn replace_in_files(query: Query, replacement: String, paths: Vec<String>) -> std::result::Result<Replaced, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let re = build(&query)?;
        let root = PathBuf::from(&query.root);
        let mut done = Replaced { files: 0, count: 0, failed: vec![] };
        for rel in paths {
            let path = root.join(&rel);
            let Ok(text) = std::fs::read_to_string(&path) else {
                done.failed.push(rel);
                continue;
            };
            let (new, n) = replace_text(&re, &text, &replacement, query.regex);
            if n == 0 {
                continue;
            }
            if std::fs::write(&path, new).is_err() {
                done.failed.push(rel);
                continue;
            }
            done.files += 1;
            done.count += n;
        }
        Ok(done)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// edits for a document that is open in the editor (unsaved text included)
#[tauri::command]
pub fn replace_edits(query: Query, replacement: String, text: String) -> std::result::Result<Vec<Edit>, String> {
    let re = build(&query)?;
    Ok(edits_for(&re, &text, &replacement, query.regex))
}

#[tauri::command]
pub async fn search(query: Query) -> std::result::Result<Result, String> {
    tauri::async_runtime::spawn_blocking(move || run(query)).await.map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn globs_match_like_vscode() {
        let g = glob_re("*.ts").unwrap();
        assert!(g.is_match("src/a.ts") && g.is_match("a.ts") && !g.is_match("a.tsx"));
        let g = glob_re("src/**/*.rs").unwrap();
        assert!(g.is_match("src/a.rs") && g.is_match("src/x/y/a.rs") && !g.is_match("lib/a.rs"));
        let g = glob_re("docs").unwrap();
        assert!(g.is_match("docs/a.md") && g.is_match("x/docs/b.md") && !g.is_match("mydocs/a.md"));
    }

    fn q(text: &str, regex: bool) -> Query {
        Query { root: String::new(), text: text.into(), regex, case: true, word: false, include: String::new(), exclude: String::new(), limit: None, overrides: Default::default() }
    }

    #[test]
    fn replaces_line_by_line_keeping_endings() {
        let re = build(&q(r"(\w+)=(\d)", true)).unwrap();
        let (out, n) = replace_text(&re, "a=1 b=2\r\nc=3\nno\n", "$2:$1", true);
        assert_eq!((out.as_str(), n), ("1:a 2:b\r\n3:c\nno\n", 3));
        // literal mode does not expand $1
        let re = build(&q("x", false)).unwrap();
        assert_eq!(replace_text(&re, "axb", "$1", false).0, "a$1b");
        let e = edits_for(&build(&q("o", false)).unwrap(), "👋o\nfoo", "0", false);
        assert_eq!(e[0], Edit { line: 0, from: 2, to: 3, text: "0".into() });
        assert_eq!(e.len(), 3);
    }

    #[test]
    fn finds_words_with_utf16_offsets() {
        let dir = std::env::temp_dir().join("glyph-search-test");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("node_modules")).unwrap();
        std::fs::write(dir.join("a.txt"), "👋 foo bar\nfoobar foo\n").unwrap();
        std::fs::write(dir.join("node_modules/b.txt"), "foo").unwrap();
        let r = run(Query { root: dir.to_string_lossy().into(), text: "foo".into(), regex: false, case: false, word: true, include: String::new(), exclude: String::new(), limit: None, overrides: Default::default() }).unwrap();
        assert_eq!(r.hits.len(), 2);
        assert_eq!((r.hits[0].line, r.hits[0].col, r.hits[0].from, r.hits[0].to), (1, 3, 3, 6));
        assert_eq!((r.hits[1].line, r.hits[1].col), (2, 7));
        assert_eq!(r.files, 1);
    }
}
