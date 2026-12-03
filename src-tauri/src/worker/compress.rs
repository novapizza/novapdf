//! Compression of a saved file (*Compress…*).
//!
//! Runs in the worker on bytes PDFium has just written, never on input files, with lopdf,
//! like `content::apply_removals` and `encrypt.rs`. Every level makes the same lossless
//! changes: page thumbnails and private application data (`/PieceInfo`) are dropped,
//! identical streams are merged, uncompressed streams are Flate-compressed, and objects
//! are written into object streams with a cross-reference stream. The lossy levels also
//! shrink pictures shown at more than their target resolution and re-encode pictures as
//! JPEG.
//!
//! A picture's resolution comes from the size it is drawn at: page content is walked
//! (`content::xobject_draws`), through Form XObjects, and a picture keeps enough pixels
//! for its largest use. A picture is changed only when every reference to it is in an
//! XObject dictionary that walk covered, so a picture also used somewhere the walk does
//! not see (a pattern, an annotation's appearance, a soft mask, a Type 3 glyph) is left
//! as it is. Only plain pictures are re-encoded: 8 bits per component, gray or RGB
//! (device or ICC-based), uncompressed, Flate or JPEG. Anything else stays untouched.

use std::collections::hash_map::DefaultHasher;
use std::collections::{HashMap, HashSet};
use std::hash::{Hash, Hasher};
use std::rc::Rc;

use image::codecs::jpeg::JpegEncoder;
use image::imageops::FilterType;
use image::{DynamicImage, ExtendedColorType, GrayImage, ImageEncoder, RgbImage};
use lopdf::{Dictionary, Document, LoadOptions, Object, ObjectId, SaveOptions, Stream};

use super::content::{self, IDENTITY, M, mul};
use crate::protocol::CompressLevel;

/// Most decoded bytes read from one stream.
const MAX_STREAM: usize = 256 * 1024 * 1024;
/// Largest picture decoded, in pixels and per side.
const MAX_PIXELS: u64 = 60_000_000;
const MAX_SIDE: u32 = 30_000;
/// Deepest nesting of Form XObjects followed.
const MAX_FORM_DEPTH: usize = 32;
/// Most (picture, transformation) pairs the walk keeps; past it, no picture is changed.
const MAX_DRAWS: usize = 2_000_000;
/// Most decoded Form XObject content read in one walk; past it, no picture is changed.
const MAX_FORM_BYTES: usize = 512 * 1024 * 1024;
/// A picture is shrunk only when it has at least this much more resolution than needed.
const SHRINK_ABOVE: f32 = 1.25;

/// Target resolution (pixels per inch) and JPEG quality of a lossy level.
fn image_settings(level: CompressLevel) -> Option<(f32, u8)> {
    match level {
        CompressLevel::Lossless => None,
        CompressLevel::Balanced => Some((150.0, 75)),
        CompressLevel::Smallest => Some((96.0, 60)),
    }
}

pub struct Compressed {
    pub bytes: Vec<u8>,
    /// How many pictures were re-encoded.
    pub images: usize,
}

/// Compresses `pdf`. The result is never larger: if compression does not help, the
/// input comes back unchanged.
pub fn compress(pdf: &[u8], level: CompressLevel) -> Result<Compressed, String> {
    let fail = |e: lopdf::Error| format!("The file could not be compressed: {e}");
    let options = LoadOptions { max_decompressed_size: Some(MAX_STREAM), strict: false, ..Default::default() };
    let mut doc = Document::load_mem_with_options(pdf, options).map_err(fail)?;
    if doc.is_encrypted() {
        return Err("The file could not be compressed: it is encrypted.".into());
    }

    strip_private_data(&mut doc);
    doc.prune_objects();
    let images = match image_settings(level) {
        Some((ppi, quality)) => recompress_images(&mut doc, ppi, quality),
        None => 0,
    };
    merge_duplicate_streams(&mut doc);
    flate_uncompressed_streams(&mut doc);
    doc.prune_objects();
    doc.renumber_objects();

    let mut out = Vec::with_capacity(pdf.len());
    let save = SaveOptions::builder().use_object_streams(true).use_xref_streams(true).compression_level(9).build();
    doc.save_with_options(&mut out, save).map_err(|e| format!("The file could not be compressed: {e}"))?;
    if out.len() >= pdf.len() {
        return Ok(Compressed { bytes: pdf.to_vec(), images: 0 });
    }
    Ok(Compressed { bytes: out, images })
}

/// Compresses a save of `pages` pages and checks that PDFium opens the result with the
/// same page count. On any failure the save is kept as it was, with a warning.
pub fn compress_checked(lib: &super::pdf::Lib, saved: Vec<u8>, level: CompressLevel, pages: usize) -> (Vec<u8>, Option<String>) {
    let checked = compress(&saved, level).and_then(|c| {
        let doc = super::pdf::Doc::load(lib, c.bytes.clone())?;
        if doc.page_count() as usize != pages {
            return Err("page count changed".into());
        }
        Ok(c.bytes)
    });
    match checked {
        Ok(bytes) => (bytes, None),
        Err(_) => (saved, Some(COMPRESS_FAILED.into())),
    }
}

pub const COMPRESS_FAILED: &str = "The file could not be compressed, so it was saved without compression.";

// ---------- lossless steps ----------

/// Drops page thumbnails and `/PieceInfo` (private data of the application that made
/// the file; Illustrator keeps a whole editable copy there).
fn strip_private_data(doc: &mut Document) {
    for obj in doc.objects.values_mut() {
        let dict = match obj {
            Object::Dictionary(d) => d,
            Object::Stream(s) => &mut s.dict,
            _ => continue,
        };
        dict.remove(b"PieceInfo");
        if dict.has_type(b"Page") {
            dict.remove(b"Thumb");
        }
    }
}

/// Streams that are part of the file's structure, or read as plain text by some tools.
fn keep_stream_as_is(s: &Stream) -> bool {
    s.dict.has_type(b"XRef") || s.dict.has_type(b"ObjStm") || s.dict.has_type(b"Metadata")
}

/// Points every reference to a stream at the first identical stream (same dictionary
/// and data): the same font or picture imported twice, as merging a file into itself does.
fn merge_duplicate_streams(doc: &mut Document) {
    let mut first: HashMap<u64, Vec<ObjectId>> = HashMap::new();
    let mut replace: HashMap<ObjectId, ObjectId> = HashMap::new();
    for (&id, obj) in &doc.objects {
        let Object::Stream(s) = obj else { continue };
        if keep_stream_as_is(s) {
            continue;
        }
        let mut h = DefaultHasher::new();
        s.content.hash(&mut h);
        s.dict.len().hash(&mut h);
        let seen = first.entry(h.finish()).or_default();
        let same = seen.iter().copied().find(|other| matches!(doc.objects.get(other), Some(Object::Stream(o)) if o == s));
        match same {
            Some(other) => {
                replace.insert(id, other);
            }
            None => seen.push(id),
        }
    }
    if replace.is_empty() {
        return;
    }
    doc.traverse_objects(|obj| {
        if let Object::Reference(r) = obj
            && let Some(to) = replace.get(r)
        {
            *r = *to;
        }
    });
}

fn flate_uncompressed_streams(doc: &mut Document) {
    for obj in doc.objects.values_mut() {
        if let Object::Stream(s) = obj
            && !keep_stream_as_is(s)
        {
            // Only compresses streams with no filter, and only when it helps.
            let _ = s.compress();
        }
    }
}

// ---------- where pictures are drawn ----------

/// The indirect object that holds an XObject dictionary: its identity in the walk.
type DictKey = ObjectId;
/// A picture and the transformation it is drawn with.
type Use = (ObjectId, M);

fn num(o: &Object) -> Option<f32> {
    o.as_float().ok().filter(|v| v.is_finite())
}

fn matrix_of(dict: &Dictionary) -> M {
    let m: Vec<f32> = dict
        .get(b"Matrix")
        .and_then(Object::as_array)
        .map(|a| a.iter().filter_map(num).collect())
        .unwrap_or_default();
    if m.len() == 6 { [m[0], m[1], m[2], m[3], m[4], m[5]] } else { IDENTITY }
}

/// The walk could not be finished safely: no picture is changed.
struct TooComplex;

struct Scan<'a> {
    doc: &'a Document,
    /// Each XObject dictionary the walk used, and whether every content that used it was read.
    dicts: HashMap<DictKey, (&'a Dictionary, bool)>,
    /// Each Form XObject seen, with its own XObject dictionary (if it has resources).
    forms: HashMap<ObjectId, Option<DictKey>>,
    /// The pictures each form draws, in the form's parent space (its `/Matrix` applied),
    /// keyed by form and by the XObject dictionary it inherits when it has none.
    memo: HashMap<(ObjectId, Option<DictKey>), Rc<Vec<Use>>>,
    in_progress: HashSet<ObjectId>,
    draws: usize,
    form_bytes: usize,
}

impl<'a> Scan<'a> {
    /// The XObject dictionary of a resources object, and the object that holds it.
    fn xobjects(&self, resources: &'a Object, owner: ObjectId) -> Option<(DictKey, &'a Dictionary)> {
        let (owner, res) = match resources {
            Object::Reference(id) => (*id, self.doc.get_dictionary(*id).ok()?),
            Object::Dictionary(d) => (owner, d),
            _ => return None,
        };
        match res.get(b"XObject").ok()? {
            Object::Reference(id) => Some((*id, self.doc.get_dictionary(*id).ok()?)),
            Object::Dictionary(d) => Some((owner, d)),
            _ => None,
        }
    }

    /// The nearest `/Resources` of a page, looking up the page tree.
    fn page_xobjects(&self, page: ObjectId) -> Option<(DictKey, &'a Dictionary)> {
        let mut node = page;
        for _ in 0..64 {
            let dict = self.doc.get_dictionary(node).ok()?;
            if let Ok(res) = dict.get(b"Resources") {
                return self.xobjects(res, node);
            }
            node = dict.get(b"Parent").and_then(Object::as_reference).ok()?;
        }
        None
    }

    fn mark(&mut self, (key, dict): (DictKey, &'a Dictionary), ok: bool) {
        let entry = self.dicts.entry(key).or_insert((dict, true));
        entry.1 &= ok;
    }

    /// The pictures `content` draws, directly or through forms, in content space.
    fn uses(&mut self, content: Result<Vec<u8>, ()>, xobjects: Option<(DictKey, &'a Dictionary)>, depth: usize) -> Result<Vec<Use>, TooComplex> {
        let draws = content.and_then(|c| content::xobject_draws(&c, &IDENTITY).map_err(|_| ()));
        let Some((key, dict)) = xobjects else { return Ok(Vec::new()) };
        let Ok(draws) = draws else {
            // Pictures this content draws cannot be measured.
            self.mark((key, dict), false);
            return Ok(Vec::new());
        };
        self.mark((key, dict), true);
        let mut out = Vec::new();
        for d in draws {
            let Ok(Object::Reference(id)) = dict.get(&d.name) else { continue };
            let Ok(Object::Stream(s)) = self.doc.get_object(*id) else { continue };
            match s.dict.get(b"Subtype").and_then(Object::as_name) {
                Ok(b"Image") => out.push((*id, d.ctm)),
                Ok(b"Form") => {
                    let inner = self.form(*id, s, (key, dict), depth + 1)?;
                    out.extend(inner.iter().map(|(img, m)| (*img, mul(m, &d.ctm))));
                }
                _ => {}
            }
            if out.len() > MAX_DRAWS {
                return Err(TooComplex);
            }
        }
        self.draws += out.len();
        if self.draws > MAX_DRAWS {
            return Err(TooComplex);
        }
        Ok(out)
    }

    fn form(&mut self, id: ObjectId, s: &'a Stream, parent: (DictKey, &'a Dictionary), depth: usize) -> Result<Rc<Vec<Use>>, TooComplex> {
        if depth > MAX_FORM_DEPTH || self.in_progress.contains(&id) {
            return Err(TooComplex);
        }
        let own = s.dict.get(b"Resources").ok().and_then(|r| self.xobjects(r, id));
        self.forms.insert(id, own.map(|(k, _)| k));
        let memo_key = (id, if own.is_some() { None } else { Some(parent.0) });
        if let Some(done) = self.memo.get(&memo_key) {
            return Ok(done.clone());
        }
        let remaining = MAX_FORM_BYTES.saturating_sub(self.form_bytes);
        let content = s.decompressed_content_with_limit(remaining.min(MAX_STREAM)).map_err(|_| ());
        if let Ok(c) = &content {
            self.form_bytes += c.len();
        }
        self.in_progress.insert(id);
        let uses = self.uses(content, Some(own.unwrap_or(parent)), depth);
        self.in_progress.remove(&id);
        let matrix = matrix_of(&s.dict);
        let done: Rc<Vec<Use>> = Rc::new(uses?.into_iter().map(|(img, m)| (img, mul(&m, &matrix))).collect());
        self.memo.insert(memo_key, done.clone());
        Ok(done)
    }
}

/// Every page's content, concatenated.
fn page_content(doc: &Document, page: ObjectId) -> Result<Vec<u8>, ()> {
    let mut content = Vec::new();
    for id in doc.get_page_contents(page) {
        let remaining = MAX_STREAM.saturating_sub(content.len());
        let s = doc.get_object(id).and_then(Object::as_stream).map_err(|_| ())?;
        content.extend(s.decompressed_content_with_limit(remaining).map_err(|_| ())?);
        content.push(b'\n');
    }
    Ok(content)
}

/// How many times each object is referenced in the whole document.
fn count_references(doc: &Document) -> HashMap<ObjectId, usize> {
    let mut counts: HashMap<ObjectId, usize> = HashMap::new();
    let mut stack: Vec<&Object> = doc.objects.values().collect();
    stack.extend(doc.trailer.iter().map(|(_, v)| v));
    while let Some(obj) = stack.pop() {
        match obj {
            Object::Reference(id) => *counts.entry(*id).or_default() += 1,
            Object::Array(a) => stack.extend(a.iter()),
            Object::Dictionary(d) => stack.extend(d.iter().map(|(_, v)| v)),
            Object::Stream(s) => stack.extend(s.dict.iter().map(|(_, v)| v)),
            _ => {}
        }
    }
    counts
}

/// The pictures that can be changed, with the largest size each is drawn at (points).
fn measure_images(doc: &Document) -> HashMap<ObjectId, (f32, f32)> {
    let mut scan = Scan {
        doc,
        dicts: HashMap::new(),
        forms: HashMap::new(),
        memo: HashMap::new(),
        in_progress: HashSet::new(),
        draws: 0,
        form_bytes: 0,
    };
    let mut sizes: HashMap<ObjectId, (f32, f32)> = HashMap::new();
    for (_, page) in doc.get_pages() {
        let xobjects = scan.page_xobjects(page);
        let Ok(uses) = scan.uses(page_content(doc, page), xobjects, 0) else {
            return HashMap::new();
        };
        for (img, m) in uses {
            let (w, h) = (m[0].hypot(m[1]), m[2].hypot(m[3]));
            let size = sizes.entry(img).or_insert((0.0, 0.0));
            *size = (size.0.max(w), size.1.max(h));
        }
    }

    // References from XObject dictionaries the walk read in full.
    let walked_refs = |covered: &HashSet<DictKey>| {
        let mut counts: HashMap<ObjectId, usize> = HashMap::new();
        for key in covered {
            for (_, v) in scan.dicts[key].0.iter() {
                if let Object::Reference(id) = v {
                    *counts.entry(*id).or_default() += 1;
                }
            }
        }
        counts
    };
    let total = count_references(doc);
    let mut covered: HashSet<DictKey> = scan.dicts.iter().filter(|(_, (_, ok))| *ok).map(|(k, _)| *k).collect();
    // A form also used where the walk does not see it (an annotation's appearance, say)
    // may draw its pictures larger: its pictures are not covered. Repeat for nested forms.
    loop {
        let walked = walked_refs(&covered);
        let before = covered.len();
        for (form, own) in &scan.forms {
            if walked.get(form).copied().unwrap_or(0) < total.get(form).copied().unwrap_or(0)
                && let Some(k) = own
            {
                covered.remove(k);
            }
        }
        if covered.len() == before {
            let walked = walked_refs(&covered);
            sizes.retain(|id, (w, h)| {
                *w > 0.0 && *h > 0.0 && walked.get(id).copied().unwrap_or(0) == total.get(id).copied().unwrap_or(usize::MAX)
            });
            return sizes;
        }
    }
}

// ---------- re-encoding pictures ----------

fn recompress_images(doc: &mut Document, ppi: f32, quality: u8) -> usize {
    let sizes = measure_images(doc);
    let mut changed = 0;
    for (id, size) in sizes {
        let Ok(Object::Stream(s)) = doc.get_object(id) else { continue };
        let Some(new) = recompress(doc, s, size, ppi, quality) else { continue };
        doc.objects.insert(id, Object::Stream(new));
        changed += 1;
    }
    changed
}

/// Components per pixel of a colour space a JPEG can hold as it is: 1 or 3.
fn components(doc: &Document, cs: &Object) -> Option<u8> {
    let (_, cs) = doc.dereference(cs).ok()?;
    match cs {
        Object::Name(n) if n == b"DeviceGray" => Some(1),
        Object::Name(n) if n == b"DeviceRGB" => Some(3),
        Object::Array(a) if a.len() == 2 && a[0].as_name().ok() == Some(b"ICCBased") => {
            let (_, profile) = doc.dereference(&a[1]).ok()?;
            match profile.as_stream().ok()?.dict.get(b"N").and_then(Object::as_i64).ok()? {
                1 => Some(1),
                3 => Some(3),
                _ => None,
            }
        }
        _ => None,
    }
}

/// The picture's pixels, if it is one this module can re-encode.
fn decode(doc: &Document, s: &Stream) -> Option<DynamicImage> {
    let d = &s.dict;
    let int = |k: &[u8]| d.get(k).and_then(Object::as_i64).ok();
    let (w, h) = (u32::try_from(int(b"Width")?).ok()?, u32::try_from(int(b"Height")?).ok()?);
    let plain = int(b"BitsPerComponent") == Some(8)
        && !d.get(b"ImageMask").and_then(Object::as_bool).unwrap_or(false)
        // A colour-key mask names exact colours, which JPEG does not keep.
        && !matches!(d.get(b"Mask"), Ok(Object::Array(_)))
        && (1..=MAX_SIDE).contains(&w)
        && (1..=MAX_SIDE).contains(&h)
        && u64::from(w) * u64::from(h) <= MAX_PIXELS;
    if !plain {
        return None;
    }
    let comps = components(doc, d.get(b"ColorSpace").ok()?)?;
    let filters = if d.has(b"Filter") { s.filters().ok()? } else { Vec::new() };
    if filters == [b"DCTDecode".as_slice()] {
        if d.has(b"DecodeParms") {
            return None;
        }
        let mut reader = image::ImageReader::with_format(std::io::Cursor::new(&s.content), image::ImageFormat::Jpeg);
        let mut limits = image::Limits::default();
        limits.max_image_width = Some(MAX_SIDE);
        limits.max_image_height = Some(MAX_SIDE);
        limits.max_alloc = Some(MAX_PIXELS * 4);
        reader.limits(limits);
        let img = reader.decode().ok()?;
        let expected = if comps == 1 { image::ColorType::L8 } else { image::ColorType::Rgb8 };
        return (img.width() == w && img.height() == h && img.color() == expected).then_some(img);
    }
    let lossless = [b"FlateDecode".as_slice(), b"LZWDecode", b"ASCII85Decode", b"ASCIIHexDecode", b"RunLengthDecode"];
    if !filters.iter().all(|f| lossless.contains(f)) {
        return None;
    }
    let len = (u64::from(w) * u64::from(h) * u64::from(comps)) as usize;
    let mut data = if filters.is_empty() { s.content.clone() } else { s.decompressed_content_with_limit(len.max(1) + 64).ok()? };
    if data.len() < len {
        return None;
    }
    data.truncate(len);
    if comps == 1 {
        GrayImage::from_raw(w, h, data).map(DynamicImage::ImageLuma8)
    } else {
        RgbImage::from_raw(w, h, data).map(DynamicImage::ImageRgb8)
    }
}

/// Pixel size for a picture drawn at `size` points: shrunk to `ppi` when it has much more.
fn target_size(w: u32, h: u32, size: (f32, f32), ppi: f32) -> (u32, u32) {
    let need_w = size.0 / 72.0 * ppi;
    let need_h = size.1 / 72.0 * ppi;
    let scale = (need_w / w as f32).max(need_h / h as f32);
    if !scale.is_finite() || scale * SHRINK_ABOVE > 1.0 {
        return (w, h);
    }
    let shrink = |v: u32| ((v as f32 * scale).round() as u32).clamp(1, v);
    (shrink(w), shrink(h))
}

/// The picture as a smaller JPEG, or `None` if it cannot be re-encoded or would not get
/// at least 10% smaller.
fn recompress(doc: &Document, s: &Stream, size: (f32, f32), ppi: f32, quality: u8) -> Option<Stream> {
    let img = decode(doc, s)?;
    let (w, h) = target_size(img.width(), img.height(), size, ppi);
    let img = if (w, h) == (img.width(), img.height()) { img } else { img.resize_exact(w, h, FilterType::Triangle) };
    let (raw, color) = match &img {
        DynamicImage::ImageLuma8(g) => (g.as_raw(), ExtendedColorType::L8),
        DynamicImage::ImageRgb8(c) => (c.as_raw(), ExtendedColorType::Rgb8),
        _ => return None,
    };
    let mut jpeg = Vec::new();
    JpegEncoder::new_with_quality(&mut jpeg, quality).write_image(raw, w, h, color).ok()?;
    if jpeg.len() * 10 >= s.content.len() * 9 {
        return None;
    }
    let mut dict = s.dict.clone();
    dict.remove(b"DecodeParms");
    dict.set("Filter", Object::Name(b"DCTDecode".to_vec()));
    dict.set("Width", i64::from(w));
    dict.set("Height", i64::from(h));
    dict.set("BitsPerComponent", 8);
    let mut out = Stream::new(dict, jpeg);
    out.allows_compression = false;
    Some(out)
}

#[cfg(test)]
mod tests;
