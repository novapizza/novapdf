//! NovaQuire's PDF engine: everything that reads, renders, edits and writes PDFs.
//!
//! Untrusted PDF bytes are parsed only here. The engine has no file-system, network or
//! process duties: requests come in as `protocol::Request` values with their bytes,
//! and replies go out as a `protocol::Response` with bytes. The desktop app runs it in
//! a sandboxed worker process (`src-tauri/src/worker/mod.rs`) that reads requests from
//! stdin and writes replies to stdout; the host may kill and restart that process at any
//! time, so the engine holds nothing that can't be rebuilt from the host's bytes.

pub mod annots;
pub mod compress;
pub mod content;
#[cfg(feature = "docx")]
pub mod docx;
pub mod edit;
pub mod encrypt;
pub mod extract;
pub mod fonts;
pub mod forms;
pub mod geometry;
pub mod image;
pub mod inline;
pub mod math;
pub mod outline;
pub mod pdf;
pub mod protocol;
pub mod subset;

use std::collections::HashMap;
use std::panic::{AssertUnwindSafe, catch_unwind};

use fonts::Fonts;
use pdf::{Doc, Lib};
use protocol::{DocId, LayoutResult, PageInfo, Request, Response};

const MAX_OPEN_DOCS: usize = 256;

/// A document's bytes. PDFium reads them lazily, so they live as long as the document.
pub enum Backing {
    Owned(Vec<u8>),
    /// Bytes kept by the caller elsewhere: on Windows, a read-only view of a shared
    /// memory section the host made (`src-tauri/src/shared.rs`).
    Borrowed(Box<dyn AsRef<[u8]>>),
}

impl Backing {
    pub fn bytes(&self) -> &[u8] {
        match self {
            Backing::Owned(v) => v,
            Backing::Borrowed(b) => (**b).as_ref(),
        }
    }
}

/// What a request gives back: a JSON value and bytes, or a message for the user.
pub type Reply = Result<(serde_json::Value, Vec<u8>), String>;

/// The engine's state: the open documents, fonts and the pictures the user picked.
pub struct Engine<'l> {
    lib: &'l Lib,
    docs: HashMap<DocId, Doc<'l>>,
    fonts: Fonts,
    images: image::Store,
}

impl<'l> Engine<'l> {
    pub fn new(lib: &'l Lib) -> Self {
        Self { lib, docs: HashMap::new(), fonts: Fonts::new(), images: image::Store::default() }
    }

    /// A font file new text may be written with, as if it were installed. The web
    /// version hands the engine the fonts it ships; a browser has none installed.
    pub fn add_font(&mut self, data: Vec<u8>) {
        self.fonts.add_font(data);
    }

    /// Handles one request. A panic while handling it becomes an error reply, so one
    /// hostile file can't take down the documents that are open.
    pub fn respond(&mut self, req: Request, payload: Vec<u8>) -> (Response, Vec<u8>) {
        self.run(|e| e.handle(req, payload))
    }

    /// Runs `f` on the engine as `respond` does: a panic becomes an error reply.
    pub fn run(&mut self, f: impl FnOnce(&mut Self) -> Reply) -> (Response, Vec<u8>) {
        match catch_unwind(AssertUnwindSafe(|| f(self))) {
            Ok(Ok((value, bytes))) => (Response::Ok { result: value }, bytes),
            Ok(Err(message)) => (Response::Err { message }, Vec::new()),
            Err(_) => (
                Response::Err { message: "Something broke while reading this file".into() },
                Vec::new(),
            ),
        }
    }

    /// Opens a document from its bytes. `Request::Open` comes here; a caller that keeps
    /// the bytes elsewhere (`Request::OpenShared`) calls it with `Backing::Borrowed`.
    pub fn open(&mut self, doc_id: DocId, bytes: Backing, password: Option<&str>, turns: bool) -> Reply {
        if self.docs.len() >= MAX_OPEN_DOCS && !self.docs.contains_key(&doc_id) {
            return Err("Too many open documents".into());
        }
        if let Some(p) = password {
            protocol::validate_password(p)?;
        }
        let doc = Doc::load_from(self.lib, bytes, password)?;
        let count = doc.page_count();
        if count <= 0 {
            return Err("This PDF has no pages.".into());
        }
        let pages: Vec<PageInfo> = (0..count).map(|i| page_info(&doc, i, turns)).collect();
        self.docs.insert(doc_id, doc);
        json(pages)
    }

    fn handle(&mut self, req: Request, payload: Vec<u8>) -> Reply {
        let pictures = self.images.pick(&req.image_ids())?;
        let lib = self.lib;
        let docs = &mut self.docs;
        let fonts = &mut self.fonts;
        match req {
            Request::LoadImage { id } => {
                self.images.load(id, payload)?;
                json(())
            }
            Request::Open { doc_id, password, turns } => {
                self.open(doc_id, Backing::Owned(payload), password.as_deref(), turns)
            }
            Request::OpenShared { .. } => {
                // The bytes are in shared memory the caller maps (see `Engine::open`).
                Err("Shared documents are not supported on this platform".into())
            }
            Request::Close { doc_id } => {
                docs.remove(&doc_id);
                json(())
            }
            Request::Render { doc_id, page_index, width, format, rotation, edits, watermark } => {
                let doc = docs.get(&doc_id).ok_or("Document is not open")?;
                let bytes = edit::render(
                    lib,
                    doc,
                    page_index,
                    width,
                    format,
                    rotation,
                    edits.as_ref(),
                    watermark.as_ref(),
                    fonts,
                    &pictures,
                )?;
                Ok((serde_json::Value::Null, bytes))
            }
            Request::Extract { doc_id, page_index } => {
                let doc = docs.get(&doc_id).ok_or("Document is not open")?;
                json(extract::extract_page(doc, page_index, fonts)?)
            }
            Request::FindWatermarks { doc_id, text, first, count } => {
                let doc = docs.get(&doc_id).ok_or("Document is not open")?;
                json(extract::find_watermarks(doc, text.as_deref(), first, count)?)
            }
            Request::Annotations { doc_id, first, count } => {
                let doc = docs.get(&doc_id).ok_or("Document is not open")?;
                json(annots::list(doc, first, count)?)
            }
            Request::Fields { doc_id, first, count } => {
                let doc = docs.get(&doc_id).ok_or("Document is not open")?;
                json(forms::list(doc, first, count)?)
            }
            Request::TextChars { doc_id, page_index } => {
                let doc = docs.get(&doc_id).ok_or("Document is not open")?;
                json(annots::text_chars(doc, page_index)?)
            }
            Request::Outline { doc_id } => {
                let doc = docs.get(&doc_id).ok_or("Document is not open")?;
                json(outline::list(doc))
            }
            Request::Save { pages, watermark, sanitize, encrypt, compress } => {
                if let Some(e) = &encrypt {
                    e.validate()?;
                }
                let mut saved = edit::save(lib, docs, &pages, watermark.as_ref(), sanitize, fonts, &pictures)?;
                if let Some(level) = compress {
                    let (bytes, warning) = compress::compress_checked(lib, saved.bytes, level, pages.len());
                    saved.bytes = bytes;
                    saved.warnings.extend(warning);
                }
                let bytes = match &encrypt {
                    Some(e) => encrypt::encrypt(&saved.bytes, &e.password, &e.key)?,
                    None => saved.bytes,
                };
                Ok((serde_json::json!({ "warnings": saved.warnings }), bytes))
            }
            Request::Layout(args) => {
                args.validate()?;
                // A scratch document holds the fonts, so source documents stay untouched.
                // Text drawn in a font of the page is measured in a copy of that page.
                let scratch = Doc::new_empty(lib)?;
                let (lines, source_font) = match &args.source {
                    Some(src) => {
                        let doc = docs.get(&src.doc_id).ok_or("Document is not open")?;
                        scratch.import_pages(doc, &[src.page_index])?;
                        let page = scratch.page(0)?;
                        let (lines, used) = edit::Writer::new(&scratch, fonts).measure_from(
                            &page,
                            &src.font,
                            &args.text,
                            &args.font,
                            args.size,
                            args.width,
                            args.indent,
                            args.h_scale,
                            &args.math,
                        )?;
                        (lines, Some(used))
                    }
                    None => (edit::Writer::new(&scratch, fonts).measure_lines(
                        &args.text,
                        &args.font,
                        args.size,
                        args.width,
                        args.indent,
                        args.h_scale,
                        &args.math,
                    )?, None),
                };
                let line_widths = lines.iter().map(|l| l.width).collect();
                json(LayoutResult { line_starts: edit::line_starts_in_chars(&args.text, &lines), line_widths, source_font })
            }
            Request::ConvertDocx => convert_docx(&payload),
        }
    }
}

/// A page's size and, with `turns`, the rotation the UI starts it at: the part of its
/// /Rotate that its display space (`Page::frame_turn`) leaves out. PDFium gives the size
/// as shown; it is given back in display space. Reading the turn loads the page, so only
/// the open the UI sees asks for it.
fn page_info(doc: &Doc, i: i32, turns: bool) -> PageInfo {
    let (width, height) = doc.page_size(i).unwrap_or((612.0, 792.0));
    let quarter = if turns {
        doc.page(i).map(|p| (p.rotation() - p.frame_turn()).rem_euclid(4)).unwrap_or(0)
    } else {
        0
    };
    let (width, height) = if quarter % 2 == 1 { (height, width) } else { (width, height) };
    PageInfo { width, height, rotation: quarter * 90 }
}

fn json<T: serde::Serialize>(v: T) -> Reply {
    serde_json::to_value(v)
        .map(|v| (v, Vec::new()))
        .map_err(|e| e.to_string())
}

#[cfg(feature = "docx")]
fn convert_docx(docx: &[u8]) -> Reply {
    let (converted, pdf) = docx::convert(docx)?;
    let (value, _) = json(converted)?;
    Ok((value, pdf))
}

#[cfg(not(feature = "docx"))]
fn convert_docx(_: &[u8]) -> Reply {
    Err(protocol::DOCX_UNSUPPORTED.into())
}

#[cfg(test)]
mod tests;
