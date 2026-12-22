//! The Word import's parsing code, built on its own for fuzzing. The app crate cannot
//! be: it and pdfium-render also build as DLLs (cdylib), which do not link under
//! libFuzzer's instrumentation. So the app's own files are compiled here by path, with
//! the dependencies they use; nothing is copied.
#![allow(dead_code)]

#[path = "../../../crates/engine/src/protocol.rs"]
pub mod protocol;

#[path = "../../../crates/engine/src/docx.rs"]
pub mod docx;
