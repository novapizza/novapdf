//! Developer tool: renders and extracts a PDF (or a Word file) given in NOVAPDF_INSPECT.
//!   NOVAPDF_INSPECT=path/to/file.pdf cargo test -p novapdf-engine --test inspect -- --ignored --nocapture
//! Writes src-tauri/target/inspect-<n>.png and prints the paragraphs and equations found on each page.

use std::path::PathBuf;

use novapdf_engine::protocol::ImageFormat;
use novapdf_engine::edit;
use novapdf_engine::extract;
use novapdf_engine::fonts::Fonts;
use novapdf_engine::pdf::{Doc, Lib};

#[test]
#[ignore]
fn inspect() {
    let Some(path) = std::env::var_os("NOVAPDF_INSPECT") else {
        eprintln!("set NOVAPDF_INSPECT");
        return;
    };
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let lib = Lib::load(Some(&root.join("../../src-tauri/pdfium"))).unwrap();
    let mut fonts = Fonts::new();
    let mut bytes = std::fs::read(&path).unwrap();
    // A Word file is converted as Import Word file does.
    #[cfg(feature = "docx")]
    if bytes.starts_with(b"PK") {
        bytes = novapdf_engine::docx::convert(&bytes).unwrap().1;
    }
    let doc = Doc::load(&lib, bytes).unwrap();
    for i in 0..doc.page_count() {
        let (w, h) = doc.page_size(i).unwrap();
        println!("--- page {} ({w:.0} x {h:.0} pt)", i + 1);
        let text = extract::extract_page(&doc, i, &mut fonts).unwrap();
        for p in &text.paragraphs {
            println!("  [{} {:.1}pt] {}", p.font.family, p.size, p.text);
        }
        for e in &text.equations {
            println!("  {{equation{} {:.1}pt}} {}", if e.rebuilt { ", rebuilt" } else { "" }, e.size, e.latex);
        }
        for l in &text.loose {
            println!("  (loose{}) {}", if l.watermark_mark { ", watermark" } else { "" }, l.text);
        }
        let png = edit::render(&lib, &doc, i, 800, ImageFormat::Png, 0, None, None, &mut fonts, &Default::default()).unwrap();
        std::fs::write(root.join(format!("../../src-tauri/target/inspect-{}.png", i + 1)), png).unwrap();
    }
}
