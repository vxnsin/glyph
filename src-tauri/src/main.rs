// no console window next to the editor in release builds
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    glyph_lib::run()
}
