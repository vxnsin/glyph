use std::env;

fn main() {
    println!("cargo:rerun-if-changed=glyph-setup.rc");
    println!("cargo:rerun-if-changed=glyph-setup.manifest");
    println!("cargo:rerun-if-changed=../src-tauri/icons/icon.ico");
    println!("cargo:rerun-if-env-changed=GLYPH_VERSION");
    println!("cargo:rerun-if-env-changed=GLYPH_ASSOC");
    // mingw links its own default manifest (asInvoker), a second one breaks the .rsrc merge;
    // dpi awareness is set at runtime for that case
    let msvc = env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("msvc");
    let macros: &[&str] = if msvc { &["GLYPH_MANIFEST"] } else { &[] };
    embed_resource::compile("glyph-setup.rc", macros).manifest_optional().unwrap();
}
