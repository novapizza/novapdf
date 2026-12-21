//! The PDF worker process.
//!
//! Untrusted PDF bytes are only ever parsed here, never in the app process. The worker:
//!   * loads PDFium, then drops privileges (Windows: Low integrity level, process
//!     mitigation policies; the host also places it in a Job Object with a memory cap),
//!   * has no file-system or network duties: documents arrive as bytes over stdin and
//!     results leave as bytes over stdout,
//!   * is killed and restarted by the host if it crashes, hangs or exceeds its limits.

pub mod annots;
pub mod compress;
pub mod content;
#[cfg(feature = "docx")]
pub mod docx;
pub mod edit;
pub mod encrypt;
pub mod extract;
pub mod fonts;
pub mod image;
pub mod inline;
pub mod math;
pub mod forms;
pub mod outline;
pub mod pdf;
pub mod subset;

use std::collections::HashMap;
use std::io::{self, BufReader, BufWriter};
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::PathBuf;

use crate::protocol::{
    DocId, LayoutResult, PageInfo, Request, Response, read_frame, write_frame,
};
use crate::shared::Backing;
use fonts::Fonts;
use pdf::{Doc, Lib};

pub const WORKER_FLAG: &str = "--pdf-worker";
const MAX_OPEN_DOCS: usize = 256;

pub fn main() -> ! {
    let mut lib_dir: Option<PathBuf> = None;
    let mut args = std::env::args().skip(1);
    while let Some(a) = args.next() {
        if a == "--pdfium" {
            lib_dir = args.next().map(PathBuf::from);
        }
    }

    let lib = match Lib::load(lib_dir.as_deref()) {
        Ok(l) => l,
        Err(e) => {
            eprintln!("[pdf-worker] {e}");
            std::process::exit(2);
        }
    };

    // Everything after this point may handle hostile input.
    crate::sandbox::harden_worker();

    let code = serve(&lib);
    std::process::exit(code);
}

fn serve(lib: &Lib) -> i32 {
    let mut input = BufReader::with_capacity(1 << 16, io::stdin().lock());
    let mut output = BufWriter::with_capacity(1 << 16, io::stdout().lock());
    let mut docs: HashMap<DocId, Doc> = HashMap::new();
    let mut fonts = Fonts::new();
    let mut images = image::Store::default();

    loop {
        let (header, payload) = match read_frame(&mut input) {
            Ok(f) => f,
            Err(_) => return 0, // host closed the pipe
        };
        let (response, out) = match serde_json::from_slice::<Request>(&header) {
            Ok(req) => {
                let result = catch_unwind(AssertUnwindSafe(|| {
                    handle(lib, &mut docs, &mut fonts, &mut images, req, payload)
                }));
                match result {
                    Ok(Ok((value, bytes))) => (Response::Ok { result: value }, bytes),
                    Ok(Err(message)) => (Response::Err { message }, Vec::new()),
                    Err(_) => (
                        Response::Err { message: "Something broke while reading this file".into() },
                        Vec::new(),
                    ),
                }
            }
            Err(e) => (Response::Err { message: format!("Bad request: {e}") }, Vec::new()),
        };
        let header = serde_json::to_vec(&response).unwrap_or_else(|_| b"{\"status\":\"err\",\"message\":\"encode\"}".to_vec());
        if write_frame(&mut output, &header, &out).is_err() {
            return 1;
        }
    }
}

type Reply = Result<(serde_json::Value, Vec<u8>), String>;

fn open<'l>(
    lib: &'l Lib,
    docs: &mut HashMap<DocId, Doc<'l>>,
    doc_id: DocId,
    bytes: Backing,
    password: Option<&str>,
    turns: bool,
) -> Reply {
    if docs.len() >= MAX_OPEN_DOCS && !docs.contains_key(&doc_id) {
        return Err("Too many open documents".into());
    }
    if let Some(p) = password {
        crate::protocol::validate_password(p)?;
    }
    let doc = Doc::load_from(lib, bytes, password)?;
    let count = doc.page_count();
    if count <= 0 {
        return Err("This PDF has no pages.".into());
    }
    let pages: Vec<PageInfo> = (0..count).map(|i| page_info(&doc, i, turns)).collect();
    docs.insert(doc_id, doc);
    json(pages)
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

fn handle<'l>(
    lib: &'l Lib,
    docs: &mut HashMap<DocId, Doc<'l>>,
    fonts: &mut Fonts,
    images: &mut image::Store,
    req: Request,
    payload: Vec<u8>,
) -> Reply {
    let pictures = images.pick(&req.image_ids())?;
    match req {
        Request::LoadImage { id } => {
            images.load(id, payload)?;
            json(())
        }
        Request::Open { doc_id, password, turns } => {
            open(lib, docs, doc_id, Backing::Owned(payload), password.as_deref(), turns)
        }
        Request::OpenShared { doc_id, handle, len, password, turns } => {
            #[cfg(windows)]
            {
                // SAFETY: the host duplicated this section handle into our process for
                // this request; `View::open` closes it.
                let view = unsafe { crate::shared::win::View::open(handle, len) }?;
                open(lib, docs, doc_id, Backing::Mapped(view), password.as_deref(), turns)
            }
            #[cfg(not(windows))]
            {
                let _ = (doc_id, handle, len, password, turns);
                Err("Shared documents are not supported on this platform".into())
            }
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

#[cfg(feature = "docx")]
fn convert_docx(docx: &[u8]) -> Reply {
    let (converted, pdf) = docx::convert(docx)?;
    let (value, _) = json(converted)?;
    Ok((value, pdf))
}

#[cfg(not(feature = "docx"))]
fn convert_docx(_: &[u8]) -> Reply {
    Err(crate::protocol::DOCX_UNSUPPORTED.into())
}
