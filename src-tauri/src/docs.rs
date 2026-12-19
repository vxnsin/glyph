//! open documents. the rope here is the source of truth for what gets saved and what the
//! language servers and the extension host see. the web view only renders and sends edits.

use parking_lot::Mutex;
use ropey::Rope;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

pub struct Doc {
    pub rope: Rope,
    pub version: i32,
    pub language: String,
    /// version that matches the file on disk
    pub saved_version: i32,
}

#[derive(Default)]
pub struct Docs {
    pub map: Mutex<HashMap<String, Doc>>,
}

/// one edit as codemirror reports it: utf-16 offsets into the old text
#[derive(Deserialize, Serialize, Clone, Debug)]
pub struct Change {
    pub from: usize,
    pub to: usize,
    pub insert: String,
}

/// the same edit in lsp terms (line / utf-16 column), computed before the rope changes
#[derive(Serialize, Clone, Debug)]
pub struct LspChange {
    pub start: (usize, usize),
    pub end: (usize, usize),
    pub text: String,
}

fn utf16_to_char(rope: &Rope, off: usize) -> usize {
    let off = off.min(rope.len_utf16_cu());
    rope.utf16_cu_to_char(off)
}

/// char index -> (line, utf-16 column)
pub fn char_to_lsp(rope: &Rope, ch: usize) -> (usize, usize) {
    let line = rope.char_to_line(ch);
    let line_start = rope.line_to_char(line);
    let col16 = rope.char_to_utf16_cu(ch) - rope.char_to_utf16_cu(line_start);
    (line, col16)
}

impl Docs {
    pub fn open(&self, path: &str, text: &str, language: &str) {
        self.map.lock().insert(
            path.to_string(),
            Doc { rope: Rope::from_str(text), version: 1, language: language.to_string(), saved_version: 1 },
        );
    }

    /// applies codemirror changes in order (each relative to the text after the previous one)
    /// and returns the matching lsp ranges plus the new version.
    pub fn apply(&self, path: &str, changes: &[Change]) -> Result<(i32, Vec<LspChange>), String> {
        let mut map = self.map.lock();
        let doc = map.get_mut(path).ok_or_else(|| format!("not open: {path}"))?;
        let mut lsp = Vec::with_capacity(changes.len());
        for c in changes {
            let from = utf16_to_char(&doc.rope, c.from);
            let to = utf16_to_char(&doc.rope, c.to).max(from);
            lsp.push(LspChange { start: char_to_lsp(&doc.rope, from), end: char_to_lsp(&doc.rope, to), text: c.insert.clone() });
            doc.rope.remove(from..to);
            doc.rope.insert(from, &c.insert);
        }
        doc.version += 1;
        Ok((doc.version, lsp))
    }

    pub fn text(&self, path: &str) -> Option<String> {
        self.map.lock().get(path).map(|d| d.rope.to_string())
    }

    pub fn close(&self, path: &str) -> Option<Doc> {
        self.map.lock().remove(path)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn applies_utf16_edits() {
        let docs = Docs::default();
        docs.open("a", "héllo 👋\nworld", "plaintext");
        // the emoji is two utf-16 units; insert after it
        let (v, lsp) = docs.apply("a", &[Change { from: 8, to: 8, insert: "!".into() }]).unwrap();
        assert_eq!(v, 2);
        assert_eq!(docs.text("a").unwrap(), "héllo 👋!\nworld");
        assert_eq!(lsp[0].start, (0, 8));
        let (_, lsp) = docs.apply("a", &[Change { from: 10, to: 15, insert: "there".into() }]).unwrap();
        assert_eq!(docs.text("a").unwrap(), "héllo 👋!\nthere");
        assert_eq!(lsp[0].start, (1, 0));
        assert_eq!(lsp[0].end, (1, 5));
    }
}
