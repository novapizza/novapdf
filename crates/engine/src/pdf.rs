//! Thin RAII layer over the raw PDFium C API.
//!
//! Every handle is closed in `Drop`, and handles borrow their parent (`Page` borrows
//! `Doc`, `Doc` borrows `Lib`) so a page can never outlive its document.

use std::cell::OnceCell;
use std::ffi::{c_int, c_uint, c_ulong, c_void};
use std::marker::PhantomData;
use std::path::Path;
use std::ptr;

use pdfium_render::prelude::{
    FPDF_DOCUMENT, FPDF_DWORD, FPDF_FILEWRITE, FPDF_FONT, FPDF_FORMFILLINFO, FPDF_FORMHANDLE, FPDF_PAGE,
    FPDF_PAGEOBJECT, FPDF_TEXTPAGE, FPDF_WCHAR, FS_MATRIX, FS_RECTF, FS_SIZEF, Pdfium, PdfiumLibraryBindings,
};

use crate::geometry::Matrix;
use crate::Backing;

// Constants from the PDFium headers (not re-exported by pdfium-render).
pub const FPDF_ANNOT: c_int = 0x01;
pub const FPDF_REVERSE_BYTE_ORDER: c_int = 0x10;
pub const FPDF_BITMAP_BGRX: c_int = 3;
pub const FPDF_BITMAP_BGRA: c_int = 4;
pub const FPDF_NO_INCREMENTAL: FPDF_DWORD = 2;
pub const FPDF_PAGEOBJ_TEXT: c_int = 1;
pub const FPDF_PAGEOBJ_PATH: c_int = 2;
pub const FPDF_PAGEOBJ_IMAGE: c_int = 3;
pub const FPDF_OBJECT_NAME: c_int = 4;
pub const FPDF_FONT_TRUETYPE: c_int = 2;
pub const FPDF_TEXTRENDERMODE_INVISIBLE: c_int = 3;
pub const FPDF_ANNOT_LINK: c_int = 2;
pub const FPDF_ANNOT_FILEATTACHMENT: c_int = 17;
pub const FPDF_ANNOT_SOUND: c_int = 18;
pub const FPDF_ANNOT_MOVIE: c_int = 19;
pub const FPDF_ANNOT_SCREEN: c_int = 21;
pub const FPDF_ANNOT_WIDGET: c_int = 20;
pub const FPDF_ANNOT_WATERMARK: c_int = 24;
pub const FPDF_ANNOT_THREED: c_int = 25;
pub const FPDF_ANNOT_RICHMEDIA: c_int = 26;
pub const PDFACTION_GOTO: c_ulong = 1;
pub const PDFACTION_URI: c_ulong = 3;

/// Largest string we will read back from PDFium, in bytes.
const MAX_STRING_BYTES: usize = 4 * 1024 * 1024;
/// Largest PDF we will serialise.
const MAX_OUTPUT_BYTES: usize = 1500 * 1024 * 1024;

pub struct Lib {
    b: Box<dyn PdfiumLibraryBindings>,
}

impl Lib {
    #[cfg(not(target_arch = "wasm32"))]
    pub fn load(dir: Option<&Path>) -> Result<Self, String> {
        let bundled = dir
            .map(Pdfium::pdfium_platform_library_name_at_path)
            .filter(|p| p.exists());
        let b = match bundled {
            Some(path) => Pdfium::bind_to_library(&path)
                .map_err(|e| format!("Could not load PDFium from {}: {e:?}", path.display()))?,
            None => Pdfium::bind_to_system_library()
                .map_err(|e| format!("PDFium library not found: {e:?}"))?,
        };
        unsafe { b.FPDF_InitLibrary() };
        Ok(Self { b })
    }

    /// In a browser, PDFium is a WASM module of its own that JavaScript loaded and
    /// handed to pdfium-render (`initialize_pdfium_render`) before this runs.
    #[cfg(target_arch = "wasm32")]
    pub fn load(_dir: Option<&Path>) -> Result<Self, String> {
        let b = Pdfium::bind_to_system_library().map_err(|e| format!("PDFium is not loaded: {e:?}"))?;
        unsafe { b.FPDF_InitLibrary() };
        Ok(Self { b })
    }

    #[inline]
    pub fn b(&self) -> &dyn PdfiumLibraryBindings {
        self.b.as_ref()
    }

    fn last_error(&self) -> String {
        match unsafe { self.b.FPDF_GetLastError() } {
            2 => "The file couldn't be read.".into(),
            3 => "This file is not a valid PDF or is damaged.".into(),
            4 => crate::protocol::NEEDS_PASSWORD.into(),
            5 => "This PDF uses a kind of protection NovaQuire can't open.".into(),
            6 => "A page could not be loaded.".into(),
            _ => "NovaQuire couldn't read this file.".into(),
        }
    }
}

impl Drop for Lib {
    fn drop(&mut self) {
        unsafe { self.b.FPDF_DestroyLibrary() };
    }
}

pub struct Doc<'l> {
    pub lib: &'l Lib,
    pub h: FPDF_DOCUMENT,
    /// PDFium reads lazily from this buffer, so it must live as long as the document.
    /// Declared after `h` is irrelevant: `Drop::drop` closes the document first.
    _bytes: Option<Backing>,
    /// The password the file opened with, to open a second copy of it (`reload`).
    password: Option<String>,
    /// PDFium's form environment, set up on first use; `None` inside when the
    /// document has no form.
    form: OnceCell<Option<FormEnv>>,
}

/// PDFium's form environment for one document. PDFium keeps the pointer to the
/// callback table, so the table lives here, boxed, until the environment is closed.
struct FormEnv {
    h: FPDF_FORMHANDLE,
    _info: Box<FPDF_FORMFILLINFO>,
}

/// Form fields to draw over a page render: PDFium's page render leaves them out.
pub struct Widgets {
    pub form: FPDF_FORMHANDLE,
    /// The page holding the fields. It may belong to another copy of the document
    /// than the page being rendered, as long as both show the same page.
    pub page: FPDF_PAGE,
    /// Extra quarter turns for this page, so it lines up with the render.
    pub rotate: i32,
}

impl<'l> Doc<'l> {
    pub fn load(lib: &'l Lib, bytes: Vec<u8>) -> Result<Self, String> {
        Self::load_from(lib, Backing::Owned(bytes), None)
    }

    /// Loads from owned bytes or a read-only shared-memory view. Moving the backing
    /// into `Self` does not move the bytes themselves, so PDFium's pointer stays valid.
    /// A protected file needs its `password`; without it, or with the wrong one, the
    /// error is `protocol::NEEDS_PASSWORD`.
    pub fn load_from(lib: &'l Lib, bytes: Backing, password: Option<&str>) -> Result<Self, String> {
        let h = unsafe { lib.b().FPDF_LoadMemDocument64(bytes.bytes(), password) };
        if h.is_null() {
            return Err(lib.last_error());
        }
        Ok(Self { lib, h, _bytes: Some(bytes), password: password.map(str::to_string), form: OnceCell::new() })
    }

    /// The file's bytes; `None` for a document made in the app.
    pub fn bytes(&self) -> Option<&[u8]> {
        self._bytes.as_ref().map(Backing::bytes)
    }

    pub fn password(&self) -> Option<&str> {
        self.password.as_deref()
    }

    /// A second, separate copy of this document, read from the same bytes. Changes
    /// to it (filled form fields) never reach this one. It borrows this document,
    /// whose bytes it reads.
    pub fn reload(&self) -> Result<Doc<'_>, String> {
        let bytes = self.bytes().ok_or("This document has no file to read again")?;
        let h = unsafe { self.lib.b().FPDF_LoadMemDocument64(bytes, self.password()) };
        if h.is_null() {
            return Err(self.lib.last_error());
        }
        Ok(Doc { lib: self.lib, h, _bytes: None, password: None, form: OnceCell::new() })
    }

    /// PDFium's form environment for this document, or `None` when it has no form.
    /// The build has no JavaScript engine and the callback table is empty, so scripts
    /// and actions in the file have nothing to run on.
    pub fn form(&self) -> Option<FPDF_FORMHANDLE> {
        self.form
            .get_or_init(|| {
                let b = self.lib.b();
                if unsafe { b.FPDF_GetFormType(self.h) } == 0 {
                    return None;
                }
                // SAFETY: every field is an optional callback, a pointer or an integer,
                // for which all-zero is valid; PDFium checks each callback before use.
                let mut info: Box<FPDF_FORMFILLINFO> = Box::new(unsafe { std::mem::zeroed() });
                info.version = 2;
                let h = unsafe { b.FPDFDOC_InitFormFillEnvironment(self.h, &mut *info) };
                (!h.is_null()).then_some(FormEnv { h, _info: info })
            })
            .as_ref()
            .map(|e| e.h)
    }

    pub fn new_empty(lib: &'l Lib) -> Result<Self, String> {
        let h = unsafe { lib.b().FPDF_CreateNewDocument() };
        if h.is_null() {
            return Err("Could not create a PDF document".into());
        }
        Ok(Self { lib, h, _bytes: None, password: None, form: OnceCell::new() })
    }

    /// Appends a blank page (used by tests and future "insert page" support).
    pub fn new_page(&self, width: f32, height: f32) -> Result<Page<'_>, String> {
        let at = self.page_count();
        let h = unsafe { self.lib.b().FPDFPage_New(self.h, at, width as f64, height as f64) };
        if h.is_null() {
            return Err("Could not create a page".into());
        }
        Ok(Page { lib: self.lib, h, frame: OnceCell::new(), _doc: PhantomData })
    }

    pub fn page_count(&self) -> i32 {
        unsafe { self.lib.b().FPDF_GetPageCount(self.h) }
    }

    pub fn page_size(&self, index: i32) -> Option<(f32, f32)> {
        let mut s = FS_SIZEF { width: 0.0, height: 0.0 };
        let ok = unsafe { self.lib.b().FPDF_GetPageSizeByIndexF(self.h, index, &mut s) };
        (ok != 0).then_some((s.width, s.height))
    }

    pub fn page(&self, index: i32) -> Result<Page<'_>, String> {
        if index < 0 || index >= self.page_count() {
            return Err(format!("Page {} does not exist", index + 1));
        }
        let h = unsafe { self.lib.b().FPDF_LoadPage(self.h, index) };
        if h.is_null() {
            return Err(format!("Page {} could not be loaded", index + 1));
        }
        Ok(Page { lib: self.lib, h, frame: OnceCell::new(), _doc: PhantomData })
    }

    /// Appends pages from `src` (in the given order) to the end of this document.
    pub fn import_pages(&self, src: &Doc, indices: &[i32]) -> Result<(), String> {
        let count = src.page_count();
        if indices.iter().any(|&i| i < 0 || i >= count) {
            return Err("Page index out of range".into());
        }
        let at = self.page_count();
        let ok = unsafe {
            self.lib.b().FPDF_ImportPagesByIndex(
                self.h,
                src.h,
                indices.as_ptr(),
                indices.len() as c_ulong,
                at,
            )
        };
        if ok == 0 {
            return Err("Could not copy pages".into());
        }
        Ok(())
    }

    #[cfg(not(target_arch = "wasm32"))]
    pub fn save(&self) -> Result<Vec<u8>, String> {
        #[repr(C)]
        struct Writer {
            base: FPDF_FILEWRITE,
            out: Vec<u8>,
            overflow: bool,
        }

        unsafe extern "C" fn write_block(
            this: *mut FPDF_FILEWRITE,
            data: *const c_void,
            size: c_ulong,
        ) -> c_int {
            // SAFETY: `this` points at `Writer::base`, the first field of a #[repr(C)] Writer.
            let w = unsafe { &mut *(this as *mut Writer) };
            let size = size as usize;
            if size == 0 {
                return 1;
            }
            if data.is_null() || w.out.len() + size > MAX_OUTPUT_BYTES {
                w.overflow = true;
                return 0;
            }
            let slice = unsafe { std::slice::from_raw_parts(data as *const u8, size) };
            w.out.extend_from_slice(slice);
            1
        }

        let mut writer = Writer {
            base: FPDF_FILEWRITE { version: 1, WriteBlock: Some(write_block) },
            out: Vec::new(),
            overflow: false,
        };
        let ok = unsafe {
            self.lib
                .b()
                .FPDF_SaveAsCopy(self.h, &mut writer.base, FPDF_NO_INCREMENTAL)
        };
        if writer.overflow {
            return Err("The output PDF is too large".into());
        }
        if ok == 0 {
            return Err("PDFium could not write the document".into());
        }
        Ok(writer.out)
    }

    /// In a browser, pdfium-render routes PDFium's write callback to its own
    /// `write_block_from_callback`, which reads the struct it is given as
    /// `{ version, write_block, writer: &mut dyn Write }`. This passes that layout.
    #[cfg(target_arch = "wasm32")]
    pub fn save(&self) -> Result<Vec<u8>, String> {
        trait Sink: std::io::Write {}
        impl<W: std::io::Write> Sink for W {}

        #[repr(C)]
        struct Ext<'a> {
            version: c_int,
            write_block: Option<unsafe extern "C" fn(*mut FPDF_FILEWRITE, *const c_void, c_ulong) -> c_int>,
            writer: &'a mut dyn Sink,
        }

        struct Capped {
            out: Vec<u8>,
            overflow: bool,
        }
        impl std::io::Write for Capped {
            fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
                if self.out.len() + buf.len() > MAX_OUTPUT_BYTES {
                    self.overflow = true;
                    return Err(std::io::Error::other("too large"));
                }
                self.out.extend_from_slice(buf);
                Ok(buf.len())
            }
            fn flush(&mut self) -> std::io::Result<()> {
                Ok(())
            }
        }

        // Never called: pdfium-render puts its own callback in PDFium's table.
        unsafe extern "C" fn unused(_: *mut FPDF_FILEWRITE, _: *const c_void, _: c_ulong) -> c_int {
            0
        }

        let mut sink = Capped { out: Vec::new(), overflow: false };
        let ok = {
            let mut ext = Ext { version: 1, write_block: Some(unused), writer: &mut sink };
            unsafe { self.lib.b().FPDF_SaveAsCopy(self.h, &mut ext as *mut Ext as *mut FPDF_FILEWRITE, FPDF_NO_INCREMENTAL) }
        };
        if sink.overflow {
            return Err("The output PDF is too large".into());
        }
        if ok == 0 {
            return Err("PDFium could not write the document".into());
        }
        Ok(sink.out)
    }
}

impl Drop for Doc<'_> {
    fn drop(&mut self) {
        if let Some(Some(env)) = self.form.take() {
            unsafe { self.lib.b().FPDFDOC_ExitFormFillEnvironment(env.h) };
        }
        unsafe { self.lib.b().FPDF_CloseDocument(self.h) };
    }
}

pub struct Page<'d> {
    pub lib: &'d Lib,
    pub h: FPDF_PAGE,
    /// `frame_turn`, worked out once per loaded page.
    frame: OnceCell<i32>,
    _doc: PhantomData<&'d ()>,
}

/// Text objects `frame_turn` looks at, at most: enough to tell how a page's text runs.
const FRAME_SAMPLE: i32 = 2_000;

/// Whether a text object's matrix in display space runs left to right with glyph tops
/// up (a slant allowed, as in italics). The extractor's rule for upright text.
pub(crate) fn upright(dm: &Matrix) -> bool {
    dm.a > 0.0 && dm.b.abs() <= 0.02 * dm.a.abs() && dm.d < 0.0 && dm.c.abs() <= 0.35 * dm.d.abs()
}

/// The turn (quarter turns, 0–3) in which the most text objects read upright (`votes`,
/// per turn); a tie keeps `file`, the page's own /Rotate (also when there is no text).
pub(crate) fn pick_frame(votes: [u32; 4], file: i32) -> i32 {
    (0..4).max_by_key(|&k| (votes[k as usize], k == file)).unwrap_or(file)
}

impl<'d> Page<'d> {
    pub fn b(&self) -> &dyn PdfiumLibraryBindings {
        self.lib.b()
    }

    pub fn size(&self) -> (f32, f32) {
        unsafe {
            (
                self.b().FPDF_GetPageWidthF(self.h),
                self.b().FPDF_GetPageHeightF(self.h),
            )
        }
    }

    /// Page rotation in quarter turns (0–3).
    pub fn rotation(&self) -> i32 {
        unsafe { self.b().FPDFPage_GetRotation(self.h) }.rem_euclid(4)
    }

    pub fn set_rotation(&self, quarter_turns: i32) {
        unsafe { self.b().FPDFPage_SetRotation(self.h, quarter_turns.rem_euclid(4)) };
    }

    /// The turn of the page's display space, in quarter turns: the one in which its
    /// text reads upright. A page without /Rotate is shown as it is (0). A page with
    /// one either has its content drawn turned to read upright as shown (landscape
    /// exports: the frame is its /Rotate, as before), or has upright content that the
    /// /Rotate turns, as NovaQuire saves a page turned in Organize (the frame is 0, and
    /// the UI turns the page, as it turns a page rotated in the app). Decided from the
    /// page's own text objects, so every worker agrees.
    pub fn frame_turn(&self) -> i32 {
        *self.frame.get_or_init(|| {
            let file = self.rotation();
            if file == 0 {
                return 0;
            }
            let (l, b, rt, t) = self.visible_box();
            let frames = [0, 1, 2, 3].map(|k| Matrix::page_to_display(l, b, rt, t, k));
            let lib = self.b();
            let mut votes = [0u32; 4];
            for i in 0..self.object_count().min(FRAME_SAMPLE) {
                let obj = self.object(i);
                if obj.is_null() || unsafe { lib.FPDFPageObj_GetType(obj) } != FPDF_PAGEOBJ_TEXT {
                    continue;
                }
                let Some(m) = obj_matrix(lib, obj) else { continue };
                for (k, frame) in frames.iter().enumerate() {
                    if upright(&m.then(frame)) {
                        votes[k] += 1;
                    }
                }
            }
            pick_frame(votes, file)
        })
    }

    /// Matrix from page space (PDF points, y up) to display space: points, origin at
    /// the top-left of the page turned by `frame_turn`, y down. Text, comments and
    /// edits are all in this space. The rest of the page's /Rotate is the UI's to apply
    /// (it starts the page at that rotation; see `page_info` in `worker/mod.rs`).
    pub fn display_matrix(&self) -> Matrix {
        let (l, b, rt, t) = self.visible_box();
        Matrix::page_to_display(l, b, rt, t, self.frame_turn())
    }

    /// Size of the page in display space, in points (width, height).
    pub fn display_size(&self) -> (f32, f32) {
        let (l, b, rt, t) = self.visible_box();
        if self.frame_turn() % 2 == 1 { (t - b, rt - l) } else { (rt - l, t - b) }
    }

    /// Matrix from page space to the page as shown, its /Rotate applied: for drawing
    /// what must look upright to the reader whatever the page's turn (the watermark).
    pub fn shown_matrix(&self) -> Matrix {
        let (l, b, rt, t) = self.visible_box();
        Matrix::page_to_display(l, b, rt, t, self.rotation())
    }

    /// The visible box (left, bottom, right, top) in page space.
    fn visible_box(&self) -> (f32, f32, f32, f32) {
        let mut r = FS_RECTF { left: 0.0, top: 0.0, right: 0.0, bottom: 0.0 };
        let ok = unsafe { self.b().FPDF_GetPageBoundingBox(self.h, &mut r) };
        if ok != 0 {
            (r.left.min(r.right), r.bottom.min(r.top), r.left.max(r.right), r.bottom.max(r.top))
        } else {
            let (w, h) = self.size();
            (0.0, 0.0, w, h)
        }
    }

    pub fn object_count(&self) -> i32 {
        unsafe { self.b().FPDFPage_CountObjects(self.h) }
    }

    pub fn object(&self, index: i32) -> FPDF_PAGEOBJECT {
        unsafe { self.b().FPDFPage_GetObject(self.h, index) }
    }

    pub fn text_page(&self) -> Result<TextPage<'_>, String> {
        let h = unsafe { self.b().FPDFText_LoadPage(self.h) };
        if h.is_null() {
            return Err("Could not read the page text".into());
        }
        Ok(TextPage { lib: self.lib, h, _page: PhantomData })
    }

    /// Renders to RGBA at the given pixel size. `rotate` is extra quarter turns.
    /// `widgets` are form fields drawn on top.
    #[cfg(not(target_arch = "wasm32"))]
    pub fn render_rgba(&self, width: i32, height: i32, rotate: i32, widgets: Option<&Widgets>) -> Result<Vec<u8>, String> {
        let stride = width.checked_mul(4).ok_or("Render size too large")?;
        let len = (stride as usize)
            .checked_mul(height as usize)
            .ok_or("Render size too large")?;
        let mut buf = vec![0u8; len];
        unsafe {
            let bmp = self.b().FPDFBitmap_CreateEx(
                width,
                height,
                FPDF_BITMAP_BGRA,
                buf.as_mut_ptr() as *mut c_void,
                stride,
            );
            if bmp.is_null() {
                return Err("Could not allocate a render bitmap".into());
            }
            self.b()
                .FPDFBitmap_FillRect(bmp, 0, 0, width, height, 0xFFFF_FFFFu32 as FPDF_DWORD);
            self.b().FPDF_RenderPageBitmap(
                bmp,
                self.h,
                0,
                0,
                width,
                height,
                rotate.rem_euclid(4),
                FPDF_ANNOT | FPDF_REVERSE_BYTE_ORDER,
            );
            if let Some(w) = widgets {
                // Without FPDF_ANNOT: only the fields, not the comments a second time.
                self.b().FPDF_FFLDraw(
                    w.form,
                    bmp,
                    w.page,
                    0,
                    0,
                    width,
                    height,
                    w.rotate.rem_euclid(4),
                    FPDF_REVERSE_BYTE_ORDER,
                );
            }
            self.b().FPDFBitmap_Destroy(bmp);
        }
        Ok(buf)
    }

    /// In a browser PDFium has a WASM heap of its own and can't write into ours, so
    /// it owns the bitmap and the pixels are copied out.
    #[cfg(target_arch = "wasm32")]
    pub fn render_rgba(&self, width: i32, height: i32, rotate: i32, widgets: Option<&Widgets>) -> Result<Vec<u8>, String> {
        let stride = width.checked_mul(4).ok_or("Render size too large")?;
        let len = (stride as usize)
            .checked_mul(height as usize)
            .ok_or("Render size too large")?;
        unsafe {
            let bmp = self.b().FPDFBitmap_Create(width, height, 1);
            if bmp.is_null() {
                return Err("Could not allocate a render bitmap".into());
            }
            self.b()
                .FPDFBitmap_FillRect(bmp, 0, 0, width, height, 0xFFFF_FFFFu32 as FPDF_DWORD);
            self.b().FPDF_RenderPageBitmap(bmp, self.h, 0, 0, width, height, rotate.rem_euclid(4), FPDF_ANNOT | FPDF_REVERSE_BYTE_ORDER);
            if let Some(w) = widgets {
                // Without FPDF_ANNOT: only the fields, not the comments a second time.
                self.b().FPDF_FFLDraw(w.form, bmp, w.page, 0, 0, width, height, w.rotate.rem_euclid(4), FPDF_REVERSE_BYTE_ORDER);
            }
            let got = self.b().FPDFBitmap_GetStride(bmp);
            let mut buf = self.b().FPDFBitmap_GetBuffer_as_vec(bmp);
            self.b().FPDFBitmap_Destroy(bmp);
            if got != stride || buf.len() < len {
                return Err("Unexpected render bitmap layout".into());
            }
            buf.truncate(len);
            Ok(buf)
        }
    }

    /// Makes PDFium write appearance streams (`/AP`) for annotations that have none,
    /// such as the ones the app creates. PDFium generates them while building the
    /// page's annotation list for rendering, so a 1×1 render is enough.
    pub fn generate_annot_appearances(&self) -> Result<(), String> {
        self.render_rgba(1, 1, 0, None).map(|_| ())
    }

    pub fn generate_content(&self) -> Result<(), String> {
        let ok = unsafe { self.b().FPDFPage_GenerateContent(self.h) };
        if ok == 0 {
            return Err("Could not write the page content".into());
        }
        Ok(())
    }
}

impl Drop for Page<'_> {
    fn drop(&mut self) {
        unsafe { self.lib.b().FPDF_ClosePage(self.h) };
    }
}

pub struct TextPage<'p> {
    lib: &'p Lib,
    pub h: FPDF_TEXTPAGE,
    _page: PhantomData<&'p ()>,
}

impl Drop for TextPage<'_> {
    fn drop(&mut self) {
        unsafe { self.lib.b().FPDFText_ClosePage(self.h) };
    }
}

/// Fonts loaded into one output document. PDFium keeps its own reference once a
/// text object uses the font, so the handles are released when this cache drops.
pub struct FontCache<'l> {
    lib: &'l Lib,
    fonts: Vec<(String, FPDF_FONT)>,
}

impl<'l> FontCache<'l> {
    pub fn new(lib: &'l Lib) -> Self {
        Self { lib, fonts: Vec::new() }
    }

    pub fn get_or_load(
        &mut self,
        key: &str,
        load: impl FnOnce() -> FPDF_FONT,
    ) -> Result<FPDF_FONT, String> {
        if let Some((_, f)) = self.fonts.iter().find(|(k, _)| k == key) {
            return Ok(*f);
        }
        let f = load();
        if f.is_null() {
            return Err(format!("Could not load font {key}"));
        }
        self.fonts.push((key.to_string(), f));
        Ok(f)
    }
}

impl Drop for FontCache<'_> {
    fn drop(&mut self) {
        for (_, f) in self.fonts.drain(..) {
            unsafe { self.lib.b().FPDFFont_Close(f) };
        }
    }
}

// ---------- small helpers ----------

/// Reads a UTF-16 string from a PDFium "call twice" API that reports its size in bytes.
pub fn read_utf16(mut call: impl FnMut(*mut FPDF_WCHAR, c_ulong) -> c_ulong) -> String {
    let needed = call(ptr::null_mut(), 0) as usize;
    if needed <= 2 || needed > MAX_STRING_BYTES {
        return String::new();
    }
    let mut buf = vec![0u16; needed.div_ceil(2)];
    let got = call(buf.as_mut_ptr(), (buf.len() * 2) as c_ulong) as usize;
    let n = (got.min(needed) / 2).min(buf.len());
    let mut s = &buf[..n];
    while let [rest @ .., 0] = s {
        s = rest;
    }
    String::from_utf16_lossy(s)
}

/// Same as [`read_utf16`] for APIs with a separate out-length parameter.
pub fn read_utf16_out(
    mut call: impl FnMut(*mut FPDF_WCHAR, c_ulong, *mut c_ulong) -> bool,
) -> Option<String> {
    let mut needed: c_ulong = 0;
    if !call(ptr::null_mut(), 0, &mut needed) {
        return None;
    }
    let needed = needed as usize;
    if needed <= 2 || needed > MAX_STRING_BYTES {
        return Some(String::new());
    }
    let mut buf = vec![0u16; needed.div_ceil(2)];
    let mut out: c_ulong = 0;
    if !call(buf.as_mut_ptr(), (buf.len() * 2) as c_ulong, &mut out) {
        return None;
    }
    let n = ((out as usize).min(needed) / 2).min(buf.len());
    let mut s = &buf[..n];
    while let [rest @ .., 0] = s {
        s = rest;
    }
    Some(String::from_utf16_lossy(s))
}

/// Reads a UTF-8/Latin-1 C string from a PDFium "call twice" API.
pub fn read_cstr(mut call: impl FnMut(*mut std::ffi::c_char, usize) -> usize) -> String {
    let needed = call(ptr::null_mut(), 0);
    if needed <= 1 || needed > MAX_STRING_BYTES {
        return String::new();
    }
    let mut buf = vec![0u8; needed];
    call(buf.as_mut_ptr() as *mut std::ffi::c_char, needed);
    while buf.last() == Some(&0) {
        buf.pop();
    }
    String::from_utf8_lossy(&buf).into_owned()
}

pub fn to_wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

pub(crate) fn obj_matrix(b: &dyn PdfiumLibraryBindings, obj: FPDF_PAGEOBJECT) -> Option<Matrix> {
    let mut m = FS_MATRIX { a: 0.0, b: 0.0, c: 0.0, d: 0.0, e: 0.0, f: 0.0 };
    let ok = unsafe { b.FPDFPageObj_GetMatrix(obj, &mut m) };
    (ok != 0).then(|| Matrix::from(m))
}

/// Makes room in this module's memory for a copy of `len` bytes, so that the copy
/// pdfium-render makes of a buffer it hands to PDFium does not grow the memory.
/// Its WASM binding of `FPDFText_LoadFont` (0.9.5) takes a view of the font in our
/// memory and then allocates the copy; if that allocation grows the memory, the view
/// is detached and the copy throws (a 6 MB CJK font does it). A freed block of the
/// size stays with the allocator, and the copy gets it.
#[cfg(target_arch = "wasm32")]
pub(crate) fn headroom(len: usize) {
    drop(std::hint::black_box(Vec::<u8>::with_capacity(len)));
}

/// A character's box on the page, as (left, right, bottom, top).
///
/// pdfium-render's WASM binding of `FPDFText_GetCharBox` (0.9.5 and 0.9.6) passes its
/// pointers as (left, top, right, bottom) where PDFium takes (left, right, bottom,
/// top), so in a browser the values arrive rotated: `top` holds right, `right` holds
/// bottom and `bottom` holds top. This puts them back.
pub(crate) fn char_box(b: &dyn PdfiumLibraryBindings, tp: FPDF_TEXTPAGE, index: c_int) -> (f64, f64, f64, f64) {
    let (mut l, mut r, mut bt, mut t) = (0f64, 0f64, 0f64, 0f64);
    unsafe { b.FPDFText_GetCharBox(tp, index, &mut l, &mut r, &mut bt, &mut t) };
    if cfg!(target_arch = "wasm32") { (l, t, r, bt) } else { (l, r, bt, t) }
}

pub(crate) fn obj_bounds(b: &dyn PdfiumLibraryBindings, obj: FPDF_PAGEOBJECT) -> Option<[f32; 4]> {
    let (mut l, mut bt, mut r, mut t) = (0f32, 0f32, 0f32, 0f32);
    let ok = unsafe { b.FPDFPageObj_GetBounds(obj, &mut l, &mut bt, &mut r, &mut t) };
    (ok != 0).then_some([l, bt, r, t])
}

pub(crate) fn obj_fill(b: &dyn PdfiumLibraryBindings, obj: FPDF_PAGEOBJECT) -> [u8; 4] {
    let (mut r, mut g, mut bl, mut a): (c_uint, c_uint, c_uint, c_uint) = (0, 0, 0, 255);
    unsafe { b.FPDFPageObj_GetFillColor(obj, &mut r, &mut g, &mut bl, &mut a) };
    [r.min(255) as u8, g.min(255) as u8, bl.min(255) as u8, a.min(255) as u8]
}

#[cfg(test)]
mod tests;
