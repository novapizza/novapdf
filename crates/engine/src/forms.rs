//! Form fields (AcroForm): listing the ones in a file, filling them in, and keeping
//! them working in a save.
//!
//! PDFium does the form work: it draws the fields (`pdf::Widgets`), reads their values
//! and, when one is filled in, writes the value and redraws the field's appearance.
//! Values are filled into a second copy of the document (`Filled`), never the source.
//!
//! A save copies pages into a new document, and PDFium's page copy leaves the form
//! behind: the field list (`/AcroForm`) is in the catalog, and a field's parents
//! (which hold the name and value of a radio group, among others) are not copied.
//! `restore` puts both back with lopdf, on the bytes PDFium wrote: it reads the field
//! tree from the source file and rebuilds the part of it the saved pages use. XFA,
//! scripts (`/AA`) and every action but a plain GoTo or web/mail link are not carried
//! over (`safe_action`).

use std::collections::HashMap;
use std::ffi::c_int;

use lopdf::{Dictionary, Document, LoadOptions, Object, ObjectId};
use pdfium_render::prelude::{FPDF_FORMHANDLE, FS_RECTF};

use super::annots::{Annot, clean_text, cut};
use super::pdf::{Doc, FPDF_ANNOT_WIDGET, Page, Widgets, read_utf16, to_wide};
use crate::protocol::{
    DocId, FieldEdit, FieldInfo, FieldKind, MAX_ANNOT_PAGES, MAX_FIELD_NAME, MAX_FIELD_OPTIONS, MAX_FIELD_TEXT,
    MAX_FIELDS_PER_PAGE, PageFields, Rect,
};

// Field types and flags from the PDFium headers and the PDF specification.
const FORMFIELD_CHECKBOX: c_int = 2;
const FORMFIELD_RADIOBUTTON: c_int = 3;
const FORMFIELD_COMBOBOX: c_int = 4;
const FORMFIELD_LISTBOX: c_int = 5;
const FORMFIELD_TEXTFIELD: c_int = 6;
const FLAG_READ_ONLY: c_int = 1;
const FLAG_MULTILINE: c_int = 1 << 12;
const FLAG_PASSWORD: c_int = 1 << 13;
const FLAG_MULTI_SELECT: c_int = 1 << 21;
const ANNOT_FLAG_INVISIBLE: c_int = 1;
const ANNOT_FLAG_HIDDEN: c_int = 2;
const ANNOT_FLAG_NOVIEW: c_int = 32;

/// Text listed per request, in bytes, so a hostile file cannot make one response huge.
const MAX_REQUEST_TEXT_BYTES: usize = 8 * 1024 * 1024;
/// Largest source file whose field tree is read for a save. lopdf holds the whole
/// file in memory, next to PDFium's copy.
pub const MAX_RESTORE_SOURCE: usize = 128 * 1024 * 1024;
/// Most decoded data lopdf reads from one file.
const MAX_DECODED: usize = 256 * 1024 * 1024;
/// Most objects, and bytes of streams, copied from a source file for its form (the
/// fonts its fields are drawn with).
const MAX_COPIED_OBJECTS: usize = 5000;
const MAX_COPIED_BYTES: usize = 32 * 1024 * 1024;
/// Deepest field tree and object nesting followed.
const MAX_DEPTH: usize = 32;
/// Private key that marks a copied field with the page and index it came from, between
/// PDFium writing a save and `restore` reading it. It never stays in a saved file.
const TAG: &str = "NQSrc";

pub const RESTORE_FAILED: &str = "The form fields in the saved file can no longer be filled in.";

// ---------- a page and its fields ----------

/// A page opened with its document's form, if it has one, so its fields can be drawn,
/// read and filled in.
pub struct FormPage<'d> {
    pub page: Page<'d>,
    form: Option<FPDF_FORMHANDLE>,
}

impl<'d> FormPage<'d> {
    pub fn open(doc: &'d Doc, index: i32) -> Result<Self, String> {
        let page = doc.page(index)?;
        let form = doc.form();
        if let Some(f) = form {
            unsafe { page.b().FORM_OnAfterLoadPage(page.h, f) };
        }
        Ok(Self { page, form })
    }

    /// The page's fields, for drawing over a render turned `rotate` quarter turns.
    pub fn widgets(&self, rotate: i32) -> Option<Widgets> {
        self.form.map(|form| Widgets { form, page: self.page.h, rotate })
    }
}

impl Drop for FormPage<'_> {
    fn drop(&mut self) {
        // PDFium keeps a view of the page in the form; it must go before the page.
        if let Some(f) = self.form {
            unsafe { self.page.b().FORM_OnBeforeClosePage(self.page.h, f) };
        }
    }
}

fn kind_of(code: c_int) -> Option<FieldKind> {
    match code {
        FORMFIELD_TEXTFIELD => Some(FieldKind::Text),
        FORMFIELD_CHECKBOX => Some(FieldKind::Checkbox),
        FORMFIELD_RADIOBUTTON => Some(FieldKind::Radio),
        FORMFIELD_COMBOBOX => Some(FieldKind::Combo),
        FORMFIELD_LISTBOX => Some(FieldKind::List),
        _ => None,
    }
}

/// The kind of field `a` is a widget of, or `None` when it is not a field the app fills.
fn widget_kind(form: FPDF_FORMHANDLE, a: &Annot) -> Option<FieldKind> {
    let b = a.page.b();
    if unsafe { b.FPDFAnnot_GetSubtype(a.h) } != FPDF_ANNOT_WIDGET {
        return None;
    }
    kind_of(unsafe { b.FPDFAnnot_GetFormFieldType(form, a.h) })
}

fn field_value(form: FPDF_FORMHANDLE, a: &Annot) -> String {
    let b = a.page.b();
    read_utf16(|buf, len| unsafe { b.FPDFAnnot_GetFormFieldValue(form, a.h, buf, len) })
}

// ---------- listing ----------

/// Form fields on pages `first .. first + count`. Empty when the document has no
/// form. Stops early (returning fewer pages) once the text listed reaches the
/// per-request budget; the caller asks again from the next page.
pub fn list(doc: &Doc, first: i32, count: i32) -> Result<Vec<PageFields>, String> {
    let total = doc.page_count();
    if first < 0 || first >= total || count < 1 {
        return Err("Page range is invalid".into());
    }
    if doc.form().is_none() {
        return Ok(Vec::new());
    }
    let end = first.saturating_add(count.min(MAX_ANNOT_PAGES)).min(total);
    let mut out = Vec::new();
    let mut bytes = 0;
    for i in first..end {
        let page = list_page(doc, i);
        bytes += page.fields.iter().map(text_bytes).sum::<usize>();
        out.push(page);
        if bytes >= MAX_REQUEST_TEXT_BYTES {
            break;
        }
    }
    Ok(out)
}

fn text_bytes(f: &FieldInfo) -> usize {
    f.name.len() + f.value.len() + f.options.iter().map(String::len).sum::<usize>()
}

fn round2(v: f32) -> f32 {
    (v * 100.0).round() / 100.0
}

/// Fields on one page. A page that cannot be loaded lists none.
fn list_page(doc: &Doc, page_index: i32) -> PageFields {
    let mut out = PageFields { page_index, fields: Vec::new(), more: 0 };
    let Ok(fp) = FormPage::open(doc, page_index) else { return out };
    let Some(form) = fp.form else { return out };
    let page = &fp.page;
    let b = page.b();
    let display = page.display_matrix();
    let n = unsafe { b.FPDFPage_GetAnnotCount(page.h) }.clamp(0, 100_000);
    for i in 0..n {
        let Some(a) = Annot::get(page, i) else { continue };
        let Some(kind) = widget_kind(form, &a) else { continue };
        let annot_flags = unsafe { b.FPDFAnnot_GetFlags(a.h) };
        if annot_flags & (ANNOT_FLAG_HIDDEN | ANNOT_FLAG_NOVIEW | ANNOT_FLAG_INVISIBLE) != 0 {
            continue;
        }
        if out.fields.len() >= MAX_FIELDS_PER_PAGE {
            out.more += 1;
            continue;
        }
        let mut r = FS_RECTF { left: 0.0, top: 0.0, right: 0.0, bottom: 0.0 };
        unsafe { b.FPDFAnnot_GetRect(a.h, &mut r) };
        let (x0, y0, x1, y1) = display.apply_rect(r.left, r.bottom, r.right, r.top);
        let rect = Rect { x: round2(x0), y: round2(y0), width: round2(x1 - x0), height: round2(y1 - y0) };
        if ![rect.x, rect.y, rect.width, rect.height].iter().all(|v| v.is_finite() && v.abs() <= 20_000.0) {
            continue;
        }
        let flags = unsafe { b.FPDFAnnot_GetFormFieldFlags(form, a.h) };
        let mut read_only = flags & FLAG_READ_ONLY != 0;
        let (name, _) = cut(read_utf16(|buf, len| unsafe { b.FPDFAnnot_GetFormFieldName(form, a.h, buf, len) }), MAX_FIELD_NAME);

        let mut value = String::new();
        let mut options = Vec::new();
        let mut selected = None;
        match kind {
            FieldKind::Text => {
                // Text that was cut must not be written back.
                let (text, was_cut) = cut(field_value(form, &a), MAX_FIELD_TEXT);
                value = text;
                read_only |= was_cut;
            }
            FieldKind::Combo | FieldKind::List => {
                let count = unsafe { b.FPDFAnnot_GetOptionCount(form, a.h) }.max(0) as usize;
                // A list cut short, or one that takes several picks, is shown as it is.
                read_only |= count > MAX_FIELD_OPTIONS || flags & FLAG_MULTI_SELECT != 0;
                for k in 0..count.min(MAX_FIELD_OPTIONS) as c_int {
                    let label = read_utf16(|buf, len| unsafe { b.FPDFAnnot_GetOptionLabel(form, a.h, k, buf, len) });
                    options.push(cut(label, MAX_FIELD_NAME).0);
                    if selected.is_none() && unsafe { b.FPDFAnnot_IsOptionSelected(form, a.h, k) } != 0 {
                        selected = Some(k as u32);
                    }
                }
            }
            FieldKind::Checkbox | FieldKind::Radio => {}
        }
        let checked = matches!(kind, FieldKind::Checkbox | FieldKind::Radio)
            && unsafe { b.FPDFAnnot_IsChecked(form, a.h) } != 0;
        let mut font_size = 0.0;
        unsafe { b.FPDFAnnot_GetFontSize(form, a.h, &mut font_size) };
        let font_size = if font_size.is_finite() { font_size.clamp(0.0, 1000.0) } else { 0.0 };
        out.fields.push(FieldInfo {
            index: i as u32,
            kind,
            name,
            rect,
            value,
            checked,
            options,
            selected,
            read_only,
            multiline: flags & FLAG_MULTILINE != 0,
            password: flags & FLAG_PASSWORD != 0,
            max_len: number(&a, "MaxLen").filter(|v| (1.0..=1e6).contains(v)).map(|v| v as u32),
            font_size,
            align: number(&a, "Q").filter(|v| (0.0..=2.0).contains(v)).map_or(0, |v| v as u8),
        });
    }
    out
}

/// A number in the widget's own dictionary (not one it inherits).
fn number(a: &Annot, key: &str) -> Option<f32> {
    let mut v = 0.0;
    let ok = unsafe { a.page.b().FPDFAnnot_GetNumberValue(a.h, key, &mut v) } != 0;
    (ok && v.is_finite()).then_some(v)
}

// ---------- filling ----------

/// A field value after filling, for `restore`.
#[derive(Clone, Debug, PartialEq)]
pub struct Value {
    /// Index of the widget on its source page.
    pub index: u32,
    pub kind: FieldKind,
    /// The field's value as PDFium holds it, for text fields, dropdowns and lists.
    pub text: Option<String>,
}

/// A second copy of a document, in which form fields are filled in. The source
/// document stays as it is in the file.
pub struct Filled<'a> {
    doc: Doc<'a>,
}

impl<'a> Filled<'a> {
    pub fn new(src: &'a Doc) -> Result<Self, String> {
        let doc = src.reload()?;
        if doc.form().is_none() {
            return Err("This document has no form to fill in".into());
        }
        Ok(Self { doc })
    }

    pub fn doc(&self) -> &Doc<'a> {
        &self.doc
    }

    /// Fills in fields on one page. PDFium writes each value and redraws the field,
    /// as if it had been typed. Edits for an annotation that is not a fillable field,
    /// or for a read-only one, are skipped.
    pub fn apply(&self, page_index: i32, edits: &[FieldEdit]) -> Result<Vec<Value>, String> {
        let fp = FormPage::open(&self.doc, page_index)?;
        let form = fp.form.ok_or("This document has no form to fill in")?;
        let page = &fp.page;
        let b = page.b();
        let count = unsafe { b.FPDFPage_GetAnnotCount(page.h) }.max(0) as u32;
        let mut out = Vec::new();
        for e in edits {
            e.validate()?;
            if e.index >= count {
                continue;
            }
            let Some(a) = Annot::get(page, e.index as c_int) else { continue };
            let Some(kind) = widget_kind(form, &a) else { continue };
            if unsafe { b.FPDFAnnot_GetFormFieldFlags(form, a.h) } & FLAG_READ_ONLY != 0 {
                continue;
            }
            let focus = || -> Result<(), String> {
                if unsafe { b.FORM_SetFocusedAnnot(form, a.h) } == 0 {
                    return Err("A form field could not be filled in".into());
                }
                Ok(())
            };
            let checked = || unsafe { b.FPDFAnnot_IsChecked(form, a.h) } != 0;
            // A space toggles a check box and turns a radio button on.
            let press = || -> Result<(), String> {
                focus()?;
                unsafe { b.FORM_OnChar(form, page.h, ' ' as c_int, 0) };
                Ok(())
            };
            match (kind, e) {
                (FieldKind::Text, FieldEdit { text: Some(text), .. }) => {
                    focus()?;
                    // Form text breaks lines with a carriage return.
                    let wide = to_wide(&clean_text(text).replace('\n', "\r"));
                    unsafe {
                        b.FORM_SelectAllText(form, page.h);
                        b.FORM_ReplaceSelection(form, page.h, wide.as_ptr());
                    }
                }
                (FieldKind::Checkbox, FieldEdit { checked: Some(on), .. }) => {
                    if checked() != *on {
                        press()?;
                    }
                }
                (FieldKind::Radio, FieldEdit { checked: Some(true), .. }) => {
                    if !checked() {
                        press()?;
                    }
                }
                (FieldKind::Combo | FieldKind::List, FieldEdit { selected: Some(i), .. }) => {
                    let options = unsafe { b.FPDFAnnot_GetOptionCount(form, a.h) }.max(0) as u32;
                    if *i >= options {
                        return Err("A form field has no such option".into());
                    }
                    focus()?;
                    unsafe { b.FORM_SetIndexSelected(form, page.h, *i as c_int, 1) };
                }
                _ => return Err("A form value does not match its field".into()),
            }
            // Leaving the field is what saves the value and redraws it.
            unsafe { b.FORM_ForceToKillFocus(form) };
            let text = matches!(kind, FieldKind::Text | FieldKind::Combo | FieldKind::List).then(|| field_value(form, &a));
            out.push(Value { index: e.index, kind, text });
        }
        Ok(out)
    }
}

// ---------- keeping the form in a save ----------

/// A source document of a save, for reading its field tree.
pub struct Source<'a> {
    pub bytes: &'a [u8],
    pub password: Option<&'a str>,
}

/// What `restore` needs to put the form back into a save.
#[derive(Default)]
pub struct Plan<'a> {
    /// For each output page: the document and page it was copied from.
    pub pages: Vec<(DocId, i32)>,
    /// The documents with a form that pages were copied from.
    pub sources: HashMap<DocId, Source<'a>>,
    /// Values filled in, by output page.
    pub values: Vec<(usize, Value)>,
}

impl Plan<'_> {
    /// Nothing copied has a form: the save needs no work.
    pub fn is_empty(&self) -> bool {
        self.sources.is_empty()
    }
}

/// Marks every field widget on output page `k` with where it is, so `restore` can find
/// its source after other edits have moved or removed annotations. Must run right after
/// the page is copied, while its annotations are still in the source's order.
pub fn tag_widgets(page: &Page, k: usize) {
    let b = page.b();
    let n = unsafe { b.FPDFPage_GetAnnotCount(page.h) }.clamp(0, 100_000);
    for i in 0..n {
        let Some(a) = Annot::get(page, i) else { continue };
        if unsafe { b.FPDFAnnot_GetSubtype(a.h) } == FPDF_ANNOT_WIDGET {
            a.set_string(TAG, &format!("{k}:{i}"));
        }
    }
}

fn load(pdf: &[u8], password: Option<&str>) -> Result<Document, String> {
    let options = LoadOptions {
        max_decompressed_size: Some(MAX_DECODED),
        strict: false,
        password: password.map(str::to_string),
        ..Default::default()
    };
    let doc = Document::load_mem_with_options(pdf, options).map_err(|e| e.to_string())?;
    if doc.is_encrypted() {
        return Err("the file is still encrypted".into());
    }
    Ok(doc)
}

fn reference(o: &Object) -> Option<ObjectId> {
    o.as_reference().ok()
}

fn dict_of(doc: &Document, id: ObjectId) -> Option<&Dictionary> {
    doc.get_dictionary(id).ok()
}

fn name_is(d: &Dictionary, key: &[u8], name: &[u8]) -> bool {
    d.get(key).and_then(Object::as_name).is_ok_and(|n| n == name)
}

/// The four numbers of a `/Rect`.
fn rect_of(doc: &Document, d: &Dictionary) -> Option<[f32; 4]> {
    let arr = d.get_deref(b"Rect", doc).and_then(Object::as_array).ok()?;
    let mut out = [0f32; 4];
    if arr.len() != 4 {
        return None;
    }
    for (o, v) in out.iter_mut().zip(arr) {
        *o = doc.dereference(v).ok()?.1.as_float().ok()?;
    }
    Some(out)
}

/// The `i`th annotation of page `page_index`, when it is an object of its own.
fn source_annot(doc: &Document, pages: &[ObjectId], page_index: i32, i: u32) -> Option<ObjectId> {
    let page = dict_of(doc, *pages.get(usize::try_from(page_index).ok()?)?)?;
    let annots = page.get_deref(b"Annots", doc).and_then(Object::as_array).ok()?;
    reference(annots.get(i as usize)?)
}

/// The field nodes above a widget, nearest first. `None` on a loop or a tree too deep.
fn parents(doc: &Document, widget: ObjectId) -> Option<Vec<ObjectId>> {
    let mut chain = Vec::new();
    let mut at = widget;
    while let Some(p) = dict_of(doc, at).and_then(|d| d.get(b"Parent").ok()).and_then(reference) {
        if p == widget || chain.contains(&p) || chain.len() >= MAX_DEPTH || dict_of(doc, p).is_none() {
            return None;
        }
        chain.push(p);
        at = p;
    }
    Some(chain)
}

/// Copies objects from a source file into the save, following references. Pages and
/// the catalog are never followed, and the copy stops at a budget: what is past it
/// becomes `null`.
struct Copier<'s> {
    src: &'s Document,
    map: HashMap<ObjectId, ObjectId>,
    objects: usize,
    bytes: usize,
}

impl<'s> Copier<'s> {
    fn new(src: &'s Document) -> Self {
        Self { src, map: HashMap::new(), objects: 0, bytes: 0 }
    }

    fn copy(&mut self, out: &mut Document, o: &Object, depth: usize) -> Object {
        if depth > MAX_DEPTH {
            return Object::Null;
        }
        match o {
            Object::Reference(id) => {
                if let Some(new) = self.map.get(id) {
                    return Object::Reference(*new);
                }
                let Ok(target) = self.src.get_object(*id) else { return Object::Null };
                let structural = |d: &Dictionary| d.has_type(b"Page") || d.has_type(b"Pages") || d.has_type(b"Catalog");
                if target.as_dict().is_ok_and(structural) || self.objects >= MAX_COPIED_OBJECTS {
                    return Object::Null;
                }
                self.objects += 1;
                let new = out.new_object_id();
                self.map.insert(*id, new);
                let copied = self.copy(out, target, depth + 1);
                out.objects.insert(new, copied);
                Object::Reference(new)
            }
            Object::Array(items) => Object::Array(items.iter().map(|i| self.copy(out, i, depth + 1)).collect()),
            Object::Dictionary(d) => Object::Dictionary(self.copy_dict(out, d, depth, &[])),
            Object::Stream(s) => {
                self.bytes = self.bytes.saturating_add(s.content.len());
                if self.bytes > MAX_COPIED_BYTES {
                    return Object::Null;
                }
                let mut copy = s.clone();
                copy.dict = self.copy_dict(out, &s.dict, depth, &[]);
                Object::Stream(copy)
            }
            other => other.clone(),
        }
    }

    /// A dictionary without `skip`, and without the keys that lead back up the tree.
    fn copy_dict(&mut self, out: &mut Document, d: &Dictionary, depth: usize, skip: &[&[u8]]) -> Dictionary {
        let mut copy = Dictionary::new();
        for (k, v) in d.iter() {
            if k == b"Parent" || k == b"P" || skip.contains(&k.as_slice()) {
                continue;
            }
            copy.set(k.clone(), self.copy(out, v, depth + 1));
        }
        copy
    }
}

/// Keys of a field node that are rebuilt, or not carried over (scripts and actions).
const NODE_SKIP: &[&[u8]] = &[b"Kids", b"AA", b"A"];

/// Whether a widget's `/A` may stay in a save: only a single GoTo inside the file, or a
/// URI to a web or mail address. Anything else (JavaScript, Launch, SubmitForm,
/// ImportData, a `/Next` chain, a name that is not written out) is dropped.
fn safe_action(doc: &Document, a: &Object) -> bool {
    let Some(action) = doc.dereference(a).ok().and_then(|(_, o)| o.as_dict().ok()) else { return false };
    if action.has(b"Next") {
        return false;
    }
    let name = |key: &[u8]| action.get(key).and_then(Object::as_name).ok();
    match name(b"S") {
        Some(b"GoTo") => true,
        Some(b"URI") => action
            .get(b"URI")
            .and_then(Object::as_str)
            .map(|u| String::from_utf8_lossy(u).trim().to_ascii_lowercase())
            .is_ok_and(|u| u.starts_with("http://") || u.starts_with("https://") || u.starts_with("mailto:")),
        _ => false,
    }
}

/// One source file being read for its field tree.
struct SourceTree {
    doc: Document,
    pages: Vec<ObjectId>,
}

/// Puts the form back into a save PDFium wrote: links each copied field to its
/// parents, read from the source files, lists the fields in `/AcroForm`, and writes
/// the values filled in onto the fields that hold them. Returns the new bytes and
/// whether every source could be read; `None` when the save has no tagged fields.
pub fn restore(pdf: &[u8], plan: &Plan) -> Result<Option<(Vec<u8>, bool)>, String> {
    let mut out = load(pdf, None)?;

    // The widgets PDFium copied, by output page and index on the source page.
    let mut tags: Vec<(usize, u32, ObjectId)> = Vec::new();
    for (id, obj) in out.objects.iter_mut() {
        let Ok(d) = obj.as_dict_mut() else { continue };
        let Some(tag) = d.remove(TAG.as_bytes()) else { continue };
        // The form works again, so what a field would run must go: scripts are never
        // carried into a save.
        d.remove(b"AA");
        let text = tag.as_str().map(|s| String::from_utf8_lossy(s).into_owned()).unwrap_or_default();
        let Some((k, i)) = text.split_once(':') else { continue };
        if let (Ok(k), Ok(i)) = (k.parse(), i.parse()) {
            tags.push((k, i, *id));
        }
    }
    if tags.is_empty() {
        return Ok(None);
    }
    tags.sort_unstable();
    for &(_, _, widget) in &tags {
        let keep = dict_of(&out, widget).and_then(|d| d.get(b"A").ok()).is_none_or(|a| safe_action(&out, a));
        if let (false, Ok(d)) = (keep, out.get_dictionary_mut(widget)) {
            d.remove(b"A");
        }
    }

    let mut complete = true;
    let mut trees: HashMap<DocId, Option<SourceTree>> = HashMap::new();
    for (id, s) in &plan.sources {
        let tree = (s.bytes.len() <= MAX_RESTORE_SOURCE)
            .then(|| load(s.bytes, s.password).ok())
            .flatten()
            .map(|doc| SourceTree { pages: doc.get_pages().into_values().collect(), doc });
        complete &= tree.is_some();
        trees.insert(*id, tree);
    }
    let mut copiers: HashMap<DocId, Copier> =
        trees.iter().filter_map(|(id, t)| t.as_ref().map(|t| (*id, Copier::new(&t.doc)))).collect();

    // Field nodes made in the save, by source object; and each node's children.
    let mut nodes: HashMap<(DocId, ObjectId), ObjectId> = HashMap::new();
    let mut kids: HashMap<ObjectId, Vec<ObjectId>> = HashMap::new();
    let mut roots: Vec<ObjectId> = Vec::new();
    let mut widget_at: HashMap<(usize, u32), ObjectId> = HashMap::new();
    for &(k, i, widget) in &tags {
        let Some(&(doc_id, page_index)) = plan.pages.get(k) else { continue };
        let Some(Some(tree)) = trees.get(&doc_id) else { continue };
        let src = &tree.doc;
        let Some(src_widget) = source_annot(src, &tree.pages, page_index, i) else { continue };
        let Some(src_dict) = dict_of(src, src_widget) else { continue };
        // The same annotation on both sides: the tag is only trusted with a second sign.
        let same_place = match (rect_of(src, src_dict), dict_of(&out, widget).and_then(|d| rect_of(&out, d))) {
            (Some(a), Some(b)) => a.iter().zip(b).all(|(x, y)| (x - y).abs() < 0.01),
            _ => false,
        };
        if !same_place || !name_is(src_dict, b"Subtype", b"Widget") {
            continue;
        }
        let Some(chain) = parents(src, src_widget) else { continue };
        let field_type = std::iter::once(src_widget)
            .chain(chain.iter().copied())
            .find_map(|id| dict_of(src, id)?.get(b"FT").and_then(Object::as_name).ok());
        // A signature is only valid in the file it signed.
        if field_type.is_none_or(|t| t == b"Sig") {
            continue;
        }
        widget_at.insert((k, i), widget);

        let Some(copier) = copiers.get_mut(&doc_id) else { continue };
        let mut child = widget;
        let mut linked = false;
        for anc in chain {
            let known = nodes.get(&(doc_id, anc)).copied();
            let node = match known {
                Some(n) => n,
                None => {
                    let Some(d) = dict_of(src, anc) else { break };
                    let copy = copier.copy_dict(&mut out, d, 0, NODE_SKIP);
                    let n = out.add_object(copy);
                    nodes.insert((doc_id, anc), n);
                    n
                }
            };
            if let Ok(d) = out.get_dictionary_mut(child) {
                d.set("Parent", Object::Reference(node));
            }
            let list = kids.entry(node).or_default();
            if !list.contains(&child) {
                list.push(child);
            }
            child = node;
            // A node made earlier is already linked to its own parents.
            if known.is_some() {
                linked = true;
                break;
            }
        }
        if !linked && !roots.contains(&child) {
            roots.push(child);
        }
    }
    for (node, list) in kids {
        if let Ok(d) = out.get_dictionary_mut(node) {
            d.set("Kids", Object::Array(list.into_iter().map(Object::Reference).collect()));
        }
    }

    // Values: PDFium wrote them on the copy it filled, but the field that holds a
    // value may be a parent, which came from the source file as it was.
    for (k, value) in &plan.values {
        let Some(&widget) = widget_at.get(&(*k, value.index)) else { continue };
        let Some(w) = dict_of(&out, widget) else { continue };
        let holder = match w.get(b"Parent").ok().and_then(reference) {
            Some(parent) if !w.has(b"T") => parent,
            _ => widget,
        };
        let new = match value.kind {
            // A button's value is the name of the state its widget is in.
            FieldKind::Checkbox | FieldKind::Radio => match w.get(b"AS").and_then(Object::as_name) {
                Ok(state) => Object::Name(state.to_vec()),
                Err(_) => continue,
            },
            _ => match &value.text {
                Some(t) => lopdf::text_string(t),
                None => continue,
            },
        };
        if let Ok(d) = out.get_dictionary_mut(holder) {
            d.set("V", new);
            // The picked indices of a list would disagree with the new value.
            d.remove(b"I");
        }
    }

    // The field list, with the defaults fields are drawn with (font, text style).
    let mut acro = Dictionary::new();
    acro.set("Fields", Object::Array(roots.into_iter().map(Object::Reference).collect()));
    let mut ids: Vec<DocId> = copiers.keys().copied().collect();
    ids.sort_unstable();
    for id in ids {
        let (Some(Some(tree)), Some(copier)) = (trees.get(&id), copiers.get_mut(&id)) else { continue };
        let Some(form) = tree.doc.catalog().ok().and_then(|c| c.get_deref(b"AcroForm", &tree.doc).ok()?.as_dict().ok())
        else {
            continue;
        };
        for key in [b"DA".as_slice(), b"Q", b"DR"] {
            if let (false, Ok(v)) = (acro.has(key), form.get(key)) {
                let copied = copier.copy(&mut out, v, 0);
                acro.set(key, copied);
            }
        }
    }
    let acro = out.add_object(acro);
    out.catalog_mut().map_err(|e| e.to_string())?.set("AcroForm", Object::Reference(acro));

    // What was taken out (actions, scripts) must not stay behind as loose objects.
    out.prune_objects();
    let mut bytes = Vec::with_capacity(pdf.len() + 4096);
    out.save_to(&mut bytes).map_err(|e| e.to_string())?;
    Ok(Some((bytes, complete)))
}

/// Restores the form of a save of `pages` pages and checks that PDFium opens the
/// result with the same page count. On any failure the save is kept as PDFium wrote
/// it, with a warning: its fields still show, but can no longer be filled in.
pub fn restore_checked(lib: &super::pdf::Lib, saved: Vec<u8>, plan: &Plan, pages: usize) -> (Vec<u8>, Option<String>) {
    if plan.is_empty() {
        return (saved, None);
    }
    let checked = restore(&saved, plan).and_then(|done| match done {
        None => Ok(None),
        Some((bytes, complete)) => {
            let doc = Doc::load(lib, bytes.clone())?;
            if doc.page_count() as usize != pages {
                return Err("page count changed".into());
            }
            Ok(Some((bytes, complete)))
        }
    });
    match checked {
        Ok(None) => (saved, None),
        Ok(Some((bytes, complete))) => (bytes, (!complete).then(|| RESTORE_FAILED.into())),
        Err(_) => (saved, Some(RESTORE_FAILED.into())),
    }
}

#[cfg(test)]
mod tests;
