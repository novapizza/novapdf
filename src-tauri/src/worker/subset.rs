//! Font subsetting for saves.
//!
//! Text the user writes in an installed TrueType font is embedded with the whole font
//! file (`fonts.rs`), often several hundred kilobytes for a single line. After the save
//! is built, each such font is cut down to the glyphs its pages use.
//!
//! PDFium writes these fonts as a Type0 font with `/Identity-H` encoding over a
//! `/CIDFontType2` with no `/CIDToGIDMap`, so every code in the content is a glyph id of
//! the full font. The subset numbers its glyphs from 0, so instead of rewriting any text,
//! the CIDFont gets a `/CIDToGIDMap` from the old glyph ids (the CIDs, still used by the
//! content, `/W` and `/ToUnicode`) to the new ones. Content streams stay byte for byte.
//!
//! Only fonts whose file is exactly one this save embedded are touched (that includes a
//! source page's copy of the same file, from an earlier save), and only when every use
//! of them can be seen: each reference must come from a page's font resources, and the
//! content must parse to the end. Anything else leaves the font whole.

use std::collections::{BTreeSet, HashMap};

use lopdf::content::Content;
use lopdf::{Dictionary, Document, LoadOptions, Object, ObjectId, Stream};

/// Most decoded data (a font file, or the whole file's streams) read while subsetting.
const MAX_DECODED: usize = 256 * 1024 * 1024;
/// Most decoded content of one page read for the glyphs it uses. Its operations are
/// all held at once, so pages with more content keep their fonts whole.
const MAX_PAGE_CONTENT: usize = 16 * 1024 * 1024;
/// Deepest `q` nesting tracked for the current font.
const MAX_GSTATE_DEPTH: usize = 256;

/// One embedded font that may be subset.
struct Candidate {
    type0: ObjectId,
    cid_font: ObjectId,
    descriptor: ObjectId,
    file: ObjectId,
    /// Index into the embedded font files.
    data: usize,
    glyphs: BTreeSet<u16>,
    /// Set when a use of the font cannot be followed: the font is left whole.
    unsure: bool,
}

/// Replaces each embedded copy of `fonts` (whole TrueType files this save embedded)
/// with a subset of the glyphs its pages use. `None` when nothing was subset.
pub fn subset_fonts(pdf: &[u8], fonts: &[&[u8]]) -> Result<Option<Vec<u8>>, String> {
    if fonts.is_empty() {
        return Ok(None);
    }
    let options = LoadOptions { max_decompressed_size: Some(MAX_DECODED), strict: false, ..Default::default() };
    let mut doc = Document::load_mem_with_options(pdf, options).map_err(|e| e.to_string())?;
    let mut candidates = find_candidates(&doc, fonts);
    if candidates.is_empty() {
        return Ok(None);
    }
    collect_glyphs(&doc, &mut candidates);

    let mut changed = false;
    for c in candidates.iter().filter(|c| !c.unsure) {
        if let Some((file, map)) = subset_one(fonts[c.data], &c.glyphs) {
            apply(&mut doc, c, file, map)?;
            changed = true;
        }
    }
    if !changed {
        return Ok(None);
    }
    let mut out = Vec::new();
    doc.save_to(&mut out).map_err(|e| e.to_string())?;
    Ok(Some(out))
}

/// Subsets a save and checks that PDFium opens the result with the same page count.
/// On any failure, or when nothing could be subset, the save is kept as it was.
pub fn subset_checked(lib: &super::pdf::Lib, saved: Vec<u8>, fonts: &[&[u8]], pages: usize) -> Vec<u8> {
    let checked = subset_fonts(&saved, fonts).ok().flatten().filter(|bytes| {
        bytes.len() < saved.len()
            && super::pdf::Doc::load(lib, bytes.clone()).is_ok_and(|d| d.page_count() as usize == pages)
    });
    checked.unwrap_or(saved)
}

// ---------- finding the fonts ----------

fn reference(o: &Object) -> Option<ObjectId> {
    o.as_reference().ok()
}

/// Type0 fonts over a `/CIDFontType2` with identity encoding and glyph mapping whose
/// font file is one of `fonts`, byte for byte.
fn find_candidates(doc: &Document, fonts: &[&[u8]]) -> Vec<Candidate> {
    let mut out = Vec::new();
    for (&id, obj) in &doc.objects {
        let Ok(d) = obj.as_dict() else { continue };
        if !d.has_type(b"Font") || d.get(b"Subtype").and_then(Object::as_name).ok() != Some(b"Type0".as_slice()) {
            continue;
        }
        if d.get(b"Encoding").and_then(Object::as_name).ok() != Some(b"Identity-H".as_slice()) {
            continue;
        }
        let Some(cid_font) = d
            .get(b"DescendantFonts")
            .and_then(Object::as_array)
            .ok()
            .filter(|a| a.len() == 1)
            .and_then(|a| reference(&a[0]))
        else {
            continue;
        };
        let Ok(cid) = doc.get_dictionary(cid_font) else { continue };
        if cid.get(b"Subtype").and_then(Object::as_name).ok() != Some(b"CIDFontType2".as_slice()) {
            continue;
        }
        match cid.get(b"CIDToGIDMap") {
            Err(_) => {}
            Ok(Object::Name(n)) if n == b"Identity" => {}
            Ok(_) => continue,
        }
        let Some(descriptor) = cid.get(b"FontDescriptor").ok().and_then(reference) else { continue };
        let Some(file) = doc.get_dictionary(descriptor).ok().and_then(|f| f.get(b"FontFile2").ok()).and_then(reference) else {
            continue;
        };
        let Ok(stream) = doc.get_object(file).and_then(Object::as_stream) else { continue };
        let Some(data) = matching_font(stream, fonts) else { continue };
        out.push(Candidate { type0: id, cid_font, descriptor, file, data, glyphs: BTreeSet::new(), unsure: false });
    }
    out
}

/// Which of `fonts` the stream holds, byte for byte.
fn matching_font(stream: &Stream, fonts: &[&[u8]]) -> Option<usize> {
    let declared = stream.dict.get(b"Length1").and_then(Object::as_i64).ok()?;
    let same_length: Vec<usize> = (0..fonts.len()).filter(|&i| fonts[i].len() as i64 == declared).collect();
    if same_length.is_empty() {
        return None;
    }
    let bytes = stream.decompressed_content_with_limit(MAX_DECODED).ok()?;
    same_length.into_iter().find(|&i| fonts[i] == bytes.as_slice())
}

// ---------- which glyphs the pages use ----------

/// A dictionary that may be given directly or by reference, with the id of the object
/// that holds it (the referenced one, or `holder` when direct).
fn resolve<'a>(doc: &'a Document, o: &'a Object, holder: ObjectId) -> Option<(ObjectId, &'a Dictionary)> {
    match o {
        Object::Reference(id) => doc.get_dictionary(*id).ok().map(|d| (*id, d)),
        Object::Dictionary(d) => Some((holder, d)),
        _ => None,
    }
}

/// Every place a candidate is referenced from must be a page's font resources, and the
/// pages' content is read for the codes shown in that font.
fn collect_glyphs(doc: &Document, candidates: &mut [Candidate]) {
    let by_id: HashMap<ObjectId, usize> = candidates.iter().enumerate().map(|(i, c)| (c.type0, i)).collect();

    // References to each candidate in the whole file.
    let mut total = vec![0usize; candidates.len()];
    for obj in doc.objects.values() {
        count_refs(obj, &by_id, &mut total, 0);
    }

    // References from page font resources (each font dictionary counted once).
    let mut seen_font_dicts = std::collections::HashSet::new();
    let mut from_pages = vec![0usize; candidates.len()];
    let mut pages: Vec<(ObjectId, HashMap<Vec<u8>, usize>)> = Vec::new();
    for (_, page_id) in doc.get_pages() {
        let Ok(page) = doc.get_dictionary(page_id) else { continue };
        let Some((res_holder, res)) = page.get(b"Resources").ok().and_then(|r| resolve(doc, r, page_id)) else { continue };
        let Some((font_holder, font_dict)) = res.get(b"Font").ok().and_then(|f| resolve(doc, f, res_holder)) else { continue };
        let mut names = HashMap::new();
        let first_time = seen_font_dicts.insert(font_holder);
        for (name, value) in font_dict.iter() {
            if let Some(&i) = reference(value).and_then(|id| by_id.get(&id)) {
                names.insert(name.clone(), i);
                if first_time {
                    from_pages[i] += 1;
                }
            }
        }
        if !names.is_empty() {
            pages.push((page_id, names));
        }
    }
    for (i, c) in candidates.iter_mut().enumerate() {
        if total[i] != from_pages[i] {
            c.unsure = true;
        }
    }

    for (page_id, names) in pages {
        let content = match page_content(doc, page_id) {
            Some(c) => c,
            None => {
                names.values().for_each(|&i| candidates[i].unsure = true);
                continue;
            }
        };
        read_codes(&content, &names, candidates);
    }
}

fn count_refs(obj: &Object, by_id: &HashMap<ObjectId, usize>, total: &mut [usize], depth: usize) {
    if depth > 64 {
        return;
    }
    match obj {
        Object::Reference(id) => {
            if let Some(&i) = by_id.get(id) {
                total[i] += 1;
            }
        }
        Object::Array(a) => a.iter().for_each(|o| count_refs(o, by_id, total, depth + 1)),
        Object::Dictionary(d) => d.iter().for_each(|(_, o)| count_refs(o, by_id, total, depth + 1)),
        Object::Stream(s) => s.dict.iter().for_each(|(_, o)| count_refs(o, by_id, total, depth + 1)),
        _ => {}
    }
}

/// A page's decoded content, its streams joined by newlines; `None` past
/// `MAX_PAGE_CONTENT`.
fn page_content(doc: &Document, page_id: ObjectId) -> Option<Vec<u8>> {
    let mut content = Vec::new();
    for id in doc.get_page_contents(page_id) {
        let remaining = MAX_PAGE_CONTENT.checked_sub(content.len())?;
        let data = doc.get_object(id).and_then(Object::as_stream).and_then(|s| s.decompressed_content_with_limit(remaining)).ok()?;
        content.extend_from_slice(&data);
        content.push(b'\n');
    }
    Some(content)
}

/// Adds the codes shown in each candidate font (by resource name in `names`) to its
/// glyphs. A Form XObject drawn while a candidate is the current font could show text
/// in it without naming it, so that font is left whole; so is any font on a page whose
/// content cannot be parsed to the end (a lenient parse could stop early and miss
/// glyphs, which would then be missing from the subset).
fn read_codes(content: &[u8], names: &HashMap<Vec<u8>, usize>, candidates: &mut [Candidate]) {
    let Ok(parsed) = Content::decode_strict(content) else {
        names.values().for_each(|&i| candidates[i].unsure = true);
        return;
    };
    let mut current: Option<usize> = None;
    let mut stack: Vec<Option<usize>> = Vec::new();
    let mut untracked = 0usize;
    for op in &parsed.operations {
        match op.operator.as_str() {
            "q" => {
                if stack.len() < MAX_GSTATE_DEPTH {
                    stack.push(current);
                } else {
                    untracked += 1;
                }
            }
            "Q" => {
                if untracked > 0 {
                    untracked -= 1;
                } else if let Some(f) = stack.pop() {
                    current = f;
                }
            }
            "Tf" => current = op.operands.first().and_then(|o| o.as_name().ok()).and_then(|n| names.get(n)).copied(),
            "Tj" | "'" | "\"" | "TJ" => {
                let Some(i) = current else { continue };
                let glyphs = &mut candidates[i].glyphs;
                let mut add = |o: &Object| {
                    if let Object::String(bytes, _) = o {
                        glyphs.extend(bytes.chunks_exact(2).map(|p| u16::from_be_bytes([p[0], p[1]])));
                    }
                };
                match op.operands.last() {
                    Some(Object::Array(items)) => items.iter().for_each(&mut add),
                    Some(o) => add(o),
                    None => {}
                }
            }
            "Do" => {
                if let Some(i) = current {
                    candidates[i].unsure = true;
                }
            }
            _ => {}
        }
    }
}

// ---------- subsetting ----------

/// The subset font file and the CIDToGIDMap stream data for it, if the font allows
/// subsetting and the subset is smaller.
fn subset_one(font: &[u8], glyphs: &BTreeSet<u16>) -> Option<(Vec<u8>, Vec<u8>)> {
    let face = ttf_parser::Face::parse(font, 0).ok()?;
    if !face.is_subsetting_allowed() {
        return None;
    }
    let count = face.number_of_glyphs();
    let used: Vec<u16> = glyphs.iter().copied().filter(|&g| g < count).collect();
    let mut remapper = subsetter::GlyphRemapper::new();
    for &g in &used {
        remapper.remap(g);
    }
    let file = subsetter::subset(font, 0, &remapper).ok()?;
    if file.len() >= font.len() {
        return None;
    }
    // Two bytes (big-endian) per CID up to the highest one used.
    let top = used.last().copied().unwrap_or(0) as usize;
    let mut map = vec![0u8; 2 * (top + 1)];
    for &g in &used {
        let new = remapper.get(g)?;
        map[2 * g as usize..2 * g as usize + 2].copy_from_slice(&new.to_be_bytes());
    }
    Some((file, map))
}

/// A subset tag ("ABCDEF+") from the glyphs kept, as the PDF spec asks of subset fonts.
fn subset_tag(map: &[u8]) -> Vec<u8> {
    // FNV-1a.
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for &b in map {
        h ^= b as u64;
        h = h.wrapping_mul(0x0100_0000_01b3);
    }
    let mut tag: Vec<u8> = (0..6).map(|k| b'A' + ((h >> (k * 5)) % 26) as u8).collect();
    tag.push(b'+');
    tag
}

fn apply(doc: &mut Document, c: &Candidate, file: Vec<u8>, map: Vec<u8>) -> Result<(), String> {
    let err = |e: lopdf::Error| e.to_string();
    let tag = subset_tag(&map);
    let tagged = |name: &Object| -> Option<Object> {
        let n = name.as_name().ok()?;
        let mut v = tag.clone();
        v.extend_from_slice(n);
        Some(Object::Name(v))
    };

    let mut font_file = Stream::new(Dictionary::from_iter([("Length1", Object::Integer(file.len() as i64))]), file);
    let _ = font_file.compress();
    doc.objects.insert(c.file, Object::Stream(font_file));

    let mut map_stream = Stream::new(Dictionary::new(), map);
    let _ = map_stream.compress();
    let map_id = doc.add_object(map_stream);

    let cid = doc.get_dictionary_mut(c.cid_font).map_err(err)?;
    cid.set("CIDToGIDMap", Object::Reference(map_id));
    if let Some(n) = cid.get(b"BaseFont").ok().and_then(tagged) {
        cid.set("BaseFont", n);
    }
    let type0 = doc.get_dictionary_mut(c.type0).map_err(err)?;
    if let Some(n) = type0.get(b"BaseFont").ok().and_then(tagged) {
        type0.set("BaseFont", n);
    }
    let descriptor = doc.get_dictionary_mut(c.descriptor).map_err(err)?;
    if let Some(n) = descriptor.get(b"FontName").ok().and_then(tagged) {
        descriptor.set("FontName", n);
    }
    Ok(())
}

#[cfg(test)]
mod tests;
