//! Reads a page's text objects and groups them into editable paragraphs.

use std::collections::HashMap;
use std::ffi::{c_int, c_ulong};
use std::sync::Arc;

use pdfium_render::prelude::{FPDF_PAGEOBJECT, PdfiumLibraryBindings};

use super::edit::{EQUATION_MARK, Writer, decode_latex};
use super::fonts::{Fonts, guess_from_pdf, is_cjk};
use super::inline;
use super::math::{self, Bar, Glyph};
use super::pdf::{
    Doc, FPDF_ANNOT_WATERMARK, FPDF_OBJECT_NAME, FPDF_PAGEOBJ_IMAGE, FPDF_PAGEOBJ_PATH, FPDF_PAGEOBJ_TEXT, FPDF_TEXTRENDERMODE_INVISIBLE, Page, TextPage,
    obj_bounds, obj_fill, obj_matrix, read_cstr, read_utf16, read_utf16_out, upright,
};
use crate::geometry::Matrix;
use crate::protocol::{
    Align, EquationInfo, FontSpec, ImageInfo, LooseText, MAX_EQUATIONS_PER_PAGE, MAX_LATEX_CHARS, MAX_LISTED_IMAGES, MAX_WM_CANDIDATES, MAX_WM_KEY_CHARS, PageText,
    PageWatermarks, ParaLine, ParaRun, Paragraph, Rect, WatermarkCandidate, WatermarkScan,
};

const MAX_TEXT_OBJECTS: i32 = 50_000;
/// Most thin rules (fraction bars) a page's equations are read with.
const MAX_BARS: usize = 4_000;
/// Most glyphs a page's equations are rebuilt from, all together.
const MAX_PAGE_EQUATION_GLYPHS: usize = 20_000;
/// Most characters of a page read one by one for its equations.
const MAX_GLYPHS: i32 = 200_000;

#[derive(Clone)]
pub struct TextObj {
    /// The text object's index on the page. An object cut at column borders
    /// (`cut_at_posts`) is several runs with one index.
    pub index: u32,
    pub text: String,
    /// Origin of the text run (display space).
    pub ox: f32,
    pub baseline: f32,
    /// Display-space bounds.
    pub x0: f32,
    pub y0: f32,
    pub x1: f32,
    pub y1: f32,
    pub size: f32,
    pub upright: bool,
    pub invisible: bool,
    pub transparent: bool,
    pub watermark_mark: bool,
    pub font_name: String,
    pub font_spec: FontSpec,
    pub font_flags: i32,
    pub color: [u8; 3],
}

/// What an object's marked-content tags say about it being a watermark.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum WatermarkTag {
    Yes,
    No,
    /// Inside `/Artifact` with a *name* as /Subtype (as the PDF spec writes
    /// `/Watermark`), which PDFium cannot read: see `content::watermark_objects`.
    NameSubtype,
}

fn watermark_tag(b: &dyn PdfiumLibraryBindings, obj: FPDF_PAGEOBJECT) -> WatermarkTag {
    let n = unsafe { b.FPDFPageObj_CountMarks(obj) }.clamp(0, 64);
    let mut tag = WatermarkTag::No;
    for i in 0..n {
        let mark = unsafe { b.FPDFPageObj_GetMark(obj, i as c_ulong) };
        if mark.is_null() {
            continue;
        }
        let name = read_utf16_out(|buf, len, out| unsafe {
            b.FPDFPageObjMark_GetName(mark, buf, len, out) != 0
        })
        .unwrap_or_default();
        if name == "Watermark" {
            return WatermarkTag::Yes;
        }
        if name == "Artifact" {
            let sub = read_utf16_out(|buf, len, out| unsafe {
                b.FPDFPageObjMark_GetParamStringValue(mark, "Subtype", buf, len, out) != 0
            });
            if sub.as_deref() == Some("Watermark") {
                return WatermarkTag::Yes;
            }
            if unsafe { b.FPDFPageObjMark_GetParamValueType(mark, "Subtype") } == FPDF_OBJECT_NAME {
                tag = WatermarkTag::NameSubtype;
            }
        }
    }
    tag
}

/// For each of the page's first `count` objects, whether it is tagged as a watermark.
/// Tags with a name subtype are read from a one-page copy of the page, only for pages
/// that have them; if that copy cannot be read, those objects count as not tagged.
pub(crate) fn watermark_flags(doc: &Doc, page_index: i32, page: &Page, count: i32) -> Vec<bool> {
    let b = page.b();
    let tags: Vec<WatermarkTag> = (0..count)
        .map(|i| {
            let obj = page.object(i);
            if obj.is_null() { WatermarkTag::No } else { watermark_tag(b, obj) }
        })
        .collect();
    let named = tags.contains(&WatermarkTag::NameSubtype).then(|| named_watermarks(doc, page_index, page)).flatten();
    tags.iter()
        .enumerate()
        .map(|(i, &t)| match t {
            WatermarkTag::Yes => true,
            WatermarkTag::No => false,
            WatermarkTag::NameSubtype => named.as_ref().and_then(|n| n.get(i).copied()).unwrap_or(false),
        })
        .collect()
}

/// `content::watermark_objects` for one page, through a one-page copy written by PDFium
/// (decrypted, and with the page's inherited resources).
fn named_watermarks(doc: &Doc, page_index: i32, page: &Page) -> Option<Vec<bool>> {
    let copy = Doc::new_empty(doc.lib).ok()?;
    copy.import_pages(doc, &[page_index]).ok()?;
    let bytes = copy.save().ok()?;
    super::content::watermark_objects(&bytes, &super::content::describe_objects(page)).ok()
}

/// Maps the odd whitespace PDFs produce (NBSP from font CMaps, en/em spaces, line
/// breaks inside a run) to plain spaces and drops other control characters, so text
/// re-wraps normally when edited.
/// A text object's matrix in display space, and its font size there in points.
fn text_geometry(b: &dyn PdfiumLibraryBindings, obj: FPDF_PAGEOBJECT, display: &Matrix) -> Option<(Matrix, f32)> {
    let dm = obj_matrix(b, obj)?.then(display);
    let mut font_size = 0f32;
    unsafe { b.FPDFTextObj_GetFontSize(obj, &mut font_size) };
    let size = font_size * (dm.c * dm.c + dm.d * dm.d).sqrt();
    (size.is_finite() && size > 0.1).then_some((dm, size))
}

pub fn normalize_text(s: &str) -> String {
    s.chars()
        .filter_map(|c| match c {
            '\u{A0}' | '\u{2000}'..='\u{200A}' | '\u{202F}' | '\u{205F}' | '\u{3000}' | '\t' | '\r' | '\n' => Some(' '),
            '\u{200B}' | '\u{FEFF}' | '\u{FFFE}' | '\u{FFFF}' => None,
            c if c.is_control() => None,
            c => Some(c),
        })
        .collect()
}

pub(crate) fn read_text_obj(
    page: &Page,
    tp: &TextPage,
    display: &Matrix,
    index: i32,
    obj: FPDF_PAGEOBJECT,
    watermark_mark: bool,
) -> Option<TextObj> {
    let b = page.b();
    if unsafe { b.FPDFPageObj_GetType(obj) } != FPDF_PAGEOBJ_TEXT {
        return None;
    }
    let text = normalize_text(&read_utf16(|buf, len| unsafe {
        b.FPDFTextObj_GetText(obj, tp.h, buf, len)
    }));
    if text.trim().is_empty() {
        return None;
    }
    let (dm, size) = text_geometry(b, obj, display)?;
    let upright = upright(&dm);

    let [l, bt, r, t] = obj_bounds(b, obj)?;
    let (x0, y0, x1, y1) = display.apply_rect(l, bt, r, t);

    let font = unsafe { b.FPDFTextObj_GetFont(obj) };
    let (font_name, weight, italic_angle, flags) = if font.is_null() {
        (String::new(), 400, 0, 0)
    } else {
        let name = read_cstr(|buf, len| unsafe { b.FPDFFont_GetBaseFontName(font, buf, len) });
        let weight = unsafe { b.FPDFFont_GetWeight(font) };
        let mut angle: c_int = 0;
        unsafe { b.FPDFFont_GetItalicAngle(font, &mut angle) };
        let flags = unsafe { b.FPDFFont_GetFlags(font) };
        (name, weight, angle, flags)
    };
    let [cr, cg, cb, _] = obj_fill(b, obj);

    Some(TextObj {
        index: index as u32,
        text,
        ox: dm.e,
        baseline: dm.f,
        x0,
        y0,
        x1,
        y1,
        size,
        upright,
        invisible: unsafe { b.FPDFTextObj_GetTextRenderMode(obj) } == FPDF_TEXTRENDERMODE_INVISIBLE,
        transparent: unsafe { b.FPDFPageObj_HasTransparency(obj) } != 0,
        watermark_mark,
        font_spec: guess_from_pdf(&font_name, weight, italic_angle, flags),
        font_name,
        font_flags: flags,
        color: [cr, cg, cb],
    })
}

/// What one path object of an equation NovaQuire drew says about it: the equation's
/// id, and on its first part the LaTeX, size and box (page space).
struct EquationPart {
    id: String,
    first: Option<(String, f32, [f32; 4])>,
}

fn equation_part(b: &dyn PdfiumLibraryBindings, obj: FPDF_PAGEOBJECT) -> Option<EquationPart> {
    if unsafe { b.FPDFPageObj_GetType(obj) } != FPDF_PAGEOBJ_PATH {
        return None;
    }
    let n = unsafe { b.FPDFPageObj_CountMarks(obj) }.clamp(0, 64);
    for i in 0..n {
        let mark = unsafe { b.FPDFPageObj_GetMark(obj, i as c_ulong) };
        if mark.is_null() {
            continue;
        }
        let name = read_utf16_out(|buf, len, out| unsafe { b.FPDFPageObjMark_GetName(mark, buf, len, out) != 0 });
        if name.as_deref() != Some(EQUATION_MARK) {
            continue;
        }
        let param = |key: &str| {
            read_utf16_out(|buf, len, out| unsafe { b.FPDFPageObjMark_GetParamStringValue(mark, key, buf, len, out) != 0 })
        };
        let id = param("Id")?;
        let first = (|| {
            let latex = decode_latex(&param("Latex")?)?;
            let size: f32 = param("Size")?.parse().ok()?;
            let nums: Vec<f32> = param("Box")?.split(' ').filter_map(|v| v.parse().ok()).collect();
            let rect: [f32; 4] = nums.try_into().ok()?;
            (size.is_finite() && rect.iter().all(|v| v.is_finite())).then_some((latex, size, rect))
        })();
        return Some(EquationPart { id, first });
    }
    None
}

/// Adds one path object to the equation it belongs to (by id, in page order).
fn add_equation_part(
    equations: &mut Vec<(String, EquationInfo)>,
    part: EquationPart,
    index: u32,
    b: &dyn PdfiumLibraryBindings,
    obj: FPDF_PAGEOBJECT,
    display: &Matrix,
) {
    if equations.len() >= MAX_EQUATIONS_PER_PAGE * 4 && !equations.iter().any(|(id, _)| *id == part.id) {
        return;
    }
    let at = match equations.iter().position(|(id, _)| *id == part.id) {
        Some(at) => at,
        None => {
            let [cr, cg, cb, _] = obj_fill(b, obj);
            let info = EquationInfo {
                object_indices: Vec::new(),
                bounds: Rect { x: 0.0, y: 0.0, width: 0.0, height: 0.0 },
                latex: String::new(),
                size: 0.0,
                color: [cr, cg, cb],
                baseline: None,
                rebuilt: false,
            };
            equations.push((part.id.clone(), info));
            equations.len() - 1
        }
    };
    let eq = &mut equations[at].1;
    eq.object_indices.push(index);
    if let Some((latex, size, [l, bt, r, t])) = part.first {
        let (x0, y0, x1, y1) = display.apply_rect(l, bt, r, t);
        eq.bounds = Rect { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
        eq.latex = latex;
        eq.size = size;
    }
}

/// A picture on the page: its box in display space, and whether it is drawn turned.
fn image_info(b: &dyn PdfiumLibraryBindings, display: &Matrix, index: i32, obj: FPDF_PAGEOBJECT) -> Option<ImageInfo> {
    let [l, bt, r, t] = obj_bounds(b, obj)?;
    let (x0, y0, x1, y1) = display.apply_rect(l, bt, r, t);
    let m = obj_matrix(b, obj)?.then(display);
    let bounds = Rect { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
    (bounds.width > 0.0 && bounds.height > 0.0 && bounds.width.is_finite() && bounds.height.is_finite())
        .then(|| ImageInfo { object_index: index as u32, bounds, rotated: off_axis_deg(m.a, m.b) > 0.5 })
}

pub fn extract_page(doc: &Doc, page_index: i32, fonts: &mut Fonts) -> Result<PageText, String> {
    let page = doc.page(page_index)?;
    let (width, height) = page.size();
    let display = page.display_matrix();
    let tp = page.text_page()?;

    let count = page.object_count().min(MAX_TEXT_OBJECTS);
    let watermarks = watermark_flags(doc, page_index, &page, count);
    let mut items = Vec::new();
    let mut loose = Vec::new();
    let mut images = Vec::new();
    let mut equations: Vec<(String, EquationInfo)> = Vec::new();
    let mut bars: Vec<Bar> = Vec::new();
    // Thin vertical rules: a table's column borders.
    let mut posts: Vec<Bar> = Vec::new();
    for i in 0..count {
        let obj = page.object(i);
        if obj.is_null() {
            continue;
        }
        if let Some(part) = equation_part(page.b(), obj) {
            add_equation_part(&mut equations, part, i as u32, page.b(), obj, &display);
            continue;
        }
        if unsafe { page.b().FPDFPageObj_GetType(obj) } == FPDF_PAGEOBJ_PATH {
            if bars.len() + posts.len() < MAX_BARS
                && let Some([l, bt, r, t]) = obj_bounds(page.b(), obj)
            {
                let (x0, y0, x1, y1) = display.apply_rect(l, bt, r, t);
                if math::is_bar(x0, y0, x1, y1) {
                    bars.push(Bar { index: i as u32, x0, y0, x1, y1 });
                } else if is_post(x0, y0, x1, y1) {
                    posts.push(Bar { index: i as u32, x0, y0, x1, y1 });
                }
            }
            continue;
        }
        if unsafe { page.b().FPDFPageObj_GetType(obj) } == FPDF_PAGEOBJ_IMAGE {
            if images.len() < MAX_LISTED_IMAGES
                && let Some(info) = image_info(page.b(), &display, i, obj)
            {
                images.push(info);
            }
            continue;
        }
        let Some(t) = read_text_obj(&page, &tp, &display, i, obj, watermarks[i as usize]) else {
            continue;
        };
        if t.invisible {
            // OCR layers over scanned images: editing them changes nothing visible.
            continue;
        }
        if t.upright && !t.watermark_mark {
            items.push(t);
        } else {
            loose.push(LooseText {
                object_index: t.index,
                bounds: Rect { x: t.x0, y: t.y0, width: t.x1 - t.x0, height: t.y1 - t.y0 },
                text: t.text.trim().to_string(),
                rotated: !t.upright,
                transparent: t.transparent,
                watermark_mark: t.watermark_mark,
            });
        }
    }

    // Equations. A math font's characters are read one by one, with what the glyphs
    // Word leaves unmapped draw; display equations come out of the paragraphs and
    // are listed with LaTeX rebuilt from where their characters sit.
    let mut items = cut_at_posts(items, &posts, &page, &tp, &display);
    let math_page = items.iter().any(|t| math::is_math_font(&t.font_name));
    let glyphs = if math_page { read_glyphs(&page, &tp, &display, &items, fonts) } else { HashMap::new() };
    for (&k, gs) in &glyphs {
        if math::is_math_font(&items[k].font_name) {
            let text = normalize_text(&gs.iter().map(|g| g.ch).collect::<String>());
            if !text.trim().is_empty() {
                items[k].text = text;
            }
        }
    }
    let lines = build_lines(&items, &posts);
    let mut in_equation = vec![false; lines.len()];
    let mut rebuilt = Vec::new();
    // Glyphs left to rebuild equations from on this page, in lines or on their own.
    let mut budget = MAX_PAGE_EQUATION_GLYPHS;
    if math_page {
        for group in math::find(&lines, &items, &bars) {
            if equations.len() + rebuilt.len() >= MAX_EQUATIONS_PER_PAGE {
                break;
            }
            let n: usize = group.iter().flat_map(|&l| &lines[l].items).map(|k| glyphs.get(k).map_or(0, Vec::len)).sum();
            if n > budget {
                break;
            }
            budget -= n;
            if let Some(eq) = rebuilt_equation(&group, &lines, &items, &bars, &glyphs) {
                for &l in &group {
                    in_equation[l] = true;
                }
                rebuilt.push(eq);
            }
        }
    }
    let mut lines: Vec<Line> = lines.into_iter().zip(in_equation).filter(|(_, e)| !e).map(|(l, _)| l).collect();
    if math_page {
        inline_math(&mut lines, &items, &glyphs, &bars, &mut budget);
    }
    let groups = group_paragraphs(&lines, &items, &bars);
    let mut built: Vec<(Paragraph, Vec<(String, f32)>)> = groups
        .into_iter()
        .enumerate()
        .map(|(id, g)| make_paragraph(id as u32, &g, &lines, &items, fonts))
        .collect();

    // Match the substitute font's metrics to the original, so re-typeset text breaks
    // onto the same lines. Fonts are loaded into a scratch document, never this one.
    if let Ok(scratch) = Doc::new_empty(doc.lib) {
        let mut writer = Writer::new(&scratch, fonts);
        for (para, line_widths) in &mut built {
            // A paragraph in one font keeps that font when edited (`SourceFont`), so it
            // is measured in that font: what is left is the run's own horizontal
            // scaling and spacing.
            let texts: Vec<&str> = line_widths.iter().map(|(t, _)| t.as_str()).collect();
            let source = para.source_object.map(|o| unsafe { page.b().FPDFTextObj_GetFont(page.object(o as i32)) });
            let natural = match source.filter(|f| !f.is_null()) {
                Some(font) => Ok(texts.iter().map(|t| pdf_font_width(page.b(), font, para.size, t)).collect()),
                None => writer.text_widths(&para.font, para.size, &texts),
            };
            if let Ok(natural) = natural {
                calibrate(para, line_widths, &natural);
            }
        }
    }
    let mut paragraphs: Vec<Paragraph> = built.into_iter().map(|(p, _)| p).collect();
    column_align(&mut paragraphs);

    let mut equations: Vec<EquationInfo> = equations.into_iter().map(|(_, e)| e).filter(|e| !e.latex.is_empty()).collect();
    equations.extend(rebuilt);
    Ok(PageText { width, height, paragraphs, loose, images, equations })
}

/// The characters of a page's text objects one by one, by index into `items`. A
/// character with no mapping in a math font is looked up in the installed font:
/// PDFium reports its code, which in the Identity-encoded fonts Word embeds is the
/// glyph id.
fn read_glyphs(page: &Page, tp: &TextPage, display: &Matrix, items: &[TextObj], fonts: &mut Fonts) -> HashMap<usize, Vec<Glyph>> {
    let b = page.b();
    // An object cut at column borders (`cut_at_posts`) is several items.
    let mut by_object: HashMap<usize, Vec<usize>> = HashMap::new();
    for (k, t) in items.iter().enumerate() {
        by_object.entry(page.object(t.index as i32) as usize).or_default().push(k);
    }
    let mut maps: HashMap<String, Option<Arc<HashMap<u16, char>>>> = HashMap::new();
    let mut out: HashMap<usize, Vec<Glyph>> = HashMap::new();
    let count = unsafe { b.FPDFText_CountChars(tp.h) }.clamp(0, MAX_GLYPHS);
    let mut next = 0;
    while next < count {
        let at = next;
        next += 1;
        let obj = unsafe { b.FPDFText_GetTextObject(tp.h, at) };
        let Some(ks) = by_object.get(&(obj as usize)) else { continue };
        if unsafe { b.FPDFText_IsGenerated(tp.h, at) } == 1 {
            continue;
        }
        let t = &items[ks[0]];
        let code = unsafe { b.FPDFText_GetUnicode(tp.h, at) };
        // PDFium flags most codes it found no character for, but not one that lands
        // in a right-to-left script (glyph 1877 reads as Arabic U+0755): in a math
        // font, a character of a script mathematics never uses is a glyph number too.
        let unmapped = unsafe { b.FPDFText_HasUnicodeMapError(tp.h, at) } == 1
            || (math::is_math_font(&t.font_name) && char::from_u32(code).is_some_and(|c| !math::in_math_font(c)));
        let ch = if unmapped {
            let map = maps
                .entry(t.font_name.clone())
                .or_insert_with(|| if math::is_math_font(&t.font_name) { fonts.glyph_chars(&t.font_spec.family) } else { None });
            match map {
                Some(m) => u16::try_from(code).ok().and_then(|g| m.get(&g).copied()).unwrap_or('\u{FFFD}'),
                None => char::from_u32(code).unwrap_or('\u{FFFD}'),
            }
        } else if (0xD800..0xDC00).contains(&code) && next < count {
            // Past U+FFFF, as a surrogate pair.
            let low = unsafe { b.FPDFText_GetUnicode(tp.h, next) };
            if (0xDC00..0xE000).contains(&low) {
                next += 1;
                char::from_u32(0x10000 + ((code - 0xD800) << 10) + (low - 0xDC00)).unwrap_or('\u{FFFD}')
            } else {
                '\u{FFFD}'
            }
        } else {
            char::from_u32(code).unwrap_or('\u{FFFD}')
        };
        let (mut l, mut r, mut bt, mut top) = (0f64, 0f64, 0f64, 0f64);
        unsafe { b.FPDFText_GetCharBox(tp.h, at, &mut l, &mut r, &mut bt, &mut top) };
        let (x0, y0, x1, y1) = display.apply_rect(l as f32, bt as f32, r as f32, top as f32);
        let (mut ox, mut oy) = (0f64, 0f64);
        unsafe { b.FPDFText_GetCharOrigin(tp.h, at, &mut ox, &mut oy) };
        let (_, baseline) = display.apply(ox as f32, oy as f32);
        let style = math::style_of(&t.font_name, t.font_spec.italic);
        let mid = (x0 + x1) / 2.0;
        let k = ks.iter().copied().min_by(|&a, &b| outside(&items[a], mid).total_cmp(&outside(&items[b], mid))).unwrap_or(ks[0]);
        out.entry(k).or_default().push(Glyph { ch, style, x0, y0, x1, y1, baseline, size: t.size });
    }
    out
}

/// A display equation (lines of `lines`) with its LaTeX rebuilt, or `None` when
/// nothing could be rebuilt.
fn rebuilt_equation(group: &[usize], lines: &[Line], items: &[TextObj], bars: &[Bar], glyphs: &HashMap<usize, Vec<Glyph>>) -> Option<EquationInfo> {
    let members: Vec<usize> = group.iter().flat_map(|&l| lines[l].items.iter().copied()).collect();
    let (mut x0, mut y0, mut x1, mut y1) = (f32::MAX, f32::MAX, f32::MIN, f32::MIN);
    for &k in &members {
        let t = &items[k];
        (x0, y0, x1, y1) = (x0.min(t.x0), y0.min(t.y0), x1.max(t.x1), y1.max(t.y1));
    }
    let size = members.iter().map(|&k| items[k].size).fold(0.0, f32::max);
    // Rules within the equation's box, not wider than it (a table's rules are).
    let near: Vec<Bar> = bars
        .iter()
        .filter(|b| b.x0 >= x0 - size && b.x1 <= x1 + size && b.y0 >= y0 - 0.5 * size && b.y1 <= y1 + 0.5 * size)
        .copied()
        .collect();
    let gs: Vec<Glyph> = members.iter().flat_map(|k| glyphs.get(k).into_iter().flatten().cloned()).collect();
    let r = math::rebuild(&gs, &near)?;
    if r.latex.chars().count() > MAX_LATEX_CHARS {
        return None;
    }
    let mut object_indices: Vec<u32> = members.iter().map(|&k| items[k].index).collect();
    for b in near.iter().filter(|b| r.bars.contains(&b.index)) {
        (x0, y0, x1, y1) = (x0.min(b.x0), y0.min(b.y0), x1.max(b.x1), y1.max(b.y1));
        object_indices.push(b.index);
    }
    object_indices.sort_unstable();
    // The colour most of its characters are drawn in.
    let mut colors: HashMap<[u8; 3], usize> = HashMap::new();
    for &k in &members {
        *colors.entry(items[k].color).or_default() += items[k].text.chars().count();
    }
    let color = colors.into_iter().max_by_key(|&(c, n)| (n, c)).map(|(c, _)| c).unwrap_or([0, 0, 0]);
    Some(EquationInfo {
        object_indices,
        bounds: Rect { x: x0, y: y0, width: x1 - x0, height: y1 - y0 },
        latex: r.latex,
        size: r.size,
        color,
        baseline: Some(r.baseline),
        rebuilt: true,
    })
}

// ---------- table columns ----------

/// Whether a path's box is a thin vertical rule: a table's column border, as `is_bar`
/// is a horizontal one.
fn is_post(x0: f32, y0: f32, x1: f32, y1: f32) -> bool {
    math::is_bar(y0, x0, y1, x1)
}

/// How far `x` is outside a run's box across the line: 0 inside it.
fn outside(t: &TextObj, x: f32) -> f32 {
    (t.x0 - x).max(x - t.x1).max(0.0)
}

/// Where a vertical rule is across the page.
fn post_x(p: &Bar) -> f32 {
    (p.x0 + p.x1) / 2.0
}

/// Whether a vertical rule runs past text on `baseline`: from at least half its size
/// above the baseline down to it.
fn post_spans(p: &Bar, baseline: f32, size: f32) -> bool {
    p.y0 <= baseline - 0.5 * size && p.y1 >= baseline
}

/// Where column borders run through a run's text, left to right: each is between two
/// of its characters, not at its ends.
fn cuts_through(t: &TextObj, posts: &[Bar]) -> Vec<f32> {
    let edge = 0.25 * t.size;
    let mut cuts: Vec<f32> = posts
        .iter()
        .filter(|p| post_spans(p, t.baseline, t.size))
        .map(post_x)
        .filter(|&x| x > t.x0 + edge && x < t.x1 - edge)
        .collect();
    cuts.sort_by(f32::total_cmp);
    // A border drawn as two rules side by side (Word draws one per cell) is one cut.
    cuts.dedup_by(|b, a| *b - *a <= 1.0);
    cuts
}

/// A character of a text object as the text page has it, in display space.
#[derive(Clone, Copy, Debug)]
pub(super) struct CutChar {
    pub ch: char,
    /// Its box across the line; empty for a space PDFium put in (`generated`).
    pub x0: f32,
    pub x1: f32,
    /// Where its origin is: the pen's place before it.
    pub ox: f32,
    pub generated: bool,
}

/// Most characters of one text object read to cut it at column borders.
const MAX_CUT_CHARS: usize = 4_000;
/// Most text objects of a page cut at column borders.
const MAX_CUT_OBJECTS: usize = 2_000;

/// `t` cut at `cuts` (from `cuts_through`) into one run per cell with text, from its
/// characters in reading order. A run whose text is all in one cell, with only
/// spaces past a border, is one run that starts where its text does. `None` when the
/// characters do not read as `t`'s text (the text page saw it differently).
pub(super) fn cut_run(t: &TextObj, cuts: &[f32], chars: &[CutChar]) -> Option<Vec<TextObj>> {
    let visible = |s: &str| s.chars().filter(|c| !c.is_whitespace()).collect::<String>();
    let mut parts: Vec<(String, f32, f32, Option<f32>)> = vec![(String::new(), f32::MAX, f32::MIN, None); cuts.len() + 1];
    for c in chars {
        let at = if c.generated || c.x1 <= c.x0 { c.ox } else { (c.x0 + c.x1) / 2.0 };
        let part = &mut parts[cuts.partition_point(|&x| x < at)];
        part.0.push(c.ch);
        if !c.ch.is_whitespace() && !c.generated {
            part.1 = part.1.min(c.x0);
            part.2 = part.2.max(c.x1);
            part.3.get_or_insert(c.ox);
        }
    }
    let joined: String = parts.iter().map(|p| visible(&p.0)).collect();
    if joined != visible(&t.text) {
        return None;
    }
    let out: Vec<TextObj> = parts
        .into_iter()
        .filter_map(|(text, x0, x1, ox)| {
            let text = normalize_text(&text);
            Some(TextObj { text, ox: ox?, x0, x1, ..t.clone() })
        })
        .collect();
    (!out.is_empty()).then_some(out)
}

/// Cuts each text object a column border runs through into one run per cell. Word
/// writes a table row as one text object, its cells spaced apart with `TJ`; read
/// whole, the row would be one line, and editing one cell would edit them all. The
/// runs keep the object's index: a paragraph made of one draws with the whole
/// object, so the UI keeps the other cells as blocks when it removes it.
fn cut_at_posts(items: Vec<TextObj>, posts: &[Bar], page: &Page, tp: &TextPage, display: &Matrix) -> Vec<TextObj> {
    if posts.is_empty() {
        return items;
    }
    let cuts: Vec<Vec<f32>> = items.iter().map(|t| cuts_through(t, posts)).collect();
    let b = page.b();
    let mut wanted: HashMap<usize, usize> = HashMap::new();
    for (k, c) in cuts.iter().enumerate() {
        if !c.is_empty() && wanted.len() < MAX_CUT_OBJECTS {
            wanted.insert(page.object(items[k].index as i32) as usize, k);
        }
    }
    if wanted.is_empty() {
        return items;
    }
    let mut chars: HashMap<usize, Vec<CutChar>> = HashMap::new();
    let count = unsafe { b.FPDFText_CountChars(tp.h) }.clamp(0, MAX_GLYPHS);
    let mut next = 0;
    while next < count {
        let at = next;
        next += 1;
        let obj = unsafe { b.FPDFText_GetTextObject(tp.h, at) };
        let Some(&k) = wanted.get(&(obj as usize)) else { continue };
        let list = chars.entry(k).or_default();
        if list.len() >= MAX_CUT_CHARS {
            continue;
        }
        let code = unsafe { b.FPDFText_GetUnicode(tp.h, at) };
        let ch = if (0xD800..0xDC00).contains(&code) && next < count {
            // Past U+FFFF, as a surrogate pair.
            let low = unsafe { b.FPDFText_GetUnicode(tp.h, next) };
            if (0xDC00..0xE000).contains(&low) {
                next += 1;
                char::from_u32(0x10000 + ((code - 0xD800) << 10) + (low - 0xDC00)).unwrap_or('\u{FFFD}')
            } else {
                '\u{FFFD}'
            }
        } else {
            char::from_u32(code).unwrap_or('\u{FFFD}')
        };
        let (mut l, mut r, mut bt, mut top) = (0f64, 0f64, 0f64, 0f64);
        unsafe { b.FPDFText_GetCharBox(tp.h, at, &mut l, &mut r, &mut bt, &mut top) };
        let (x0, _, x1, _) = display.apply_rect(l as f32, bt as f32, r as f32, top as f32);
        let (mut ox, mut oy) = (0f64, 0f64);
        unsafe { b.FPDFText_GetCharOrigin(tp.h, at, &mut ox, &mut oy) };
        let (ox, _) = display.apply(ox as f32, oy as f32);
        let generated = unsafe { b.FPDFText_IsGenerated(tp.h, at) } == 1;
        list.push(CutChar { ch, x0, x1, ox, generated });
    }
    let mut out = Vec::with_capacity(items.len());
    for (k, t) in items.into_iter().enumerate() {
        match chars.get(&k).and_then(|cs| cut_run(&t, &cuts[k], cs)) {
            Some(parts) => out.extend(parts),
            None => out.push(t),
        }
    }
    out
}

// ---------- lines ----------

pub struct Line {
    pub items: Vec<usize>,
    pub x0: f32,
    pub x1: f32,
    pub top: f32,
    pub bottom: f32,
    pub baseline: f32,
    pub size: f32,
    pub text: String,
    /// Index of the item whose style dominates the line.
    pub style: usize,
    pub mixed: bool,
    /// The items that are scripts of another (`attach_scripts`).
    pub scripts: Vec<usize>,
    /// The text with its mathematics as LaTeX between dollars (`inline_math`), for a
    /// line that has some.
    pub source: Option<String>,
}

fn same_style(a: &TextObj, b: &TextObj) -> bool {
    a.font_name == b.font_name
        && (a.size - b.size).abs() <= 0.06 * a.size.max(b.size)
        && color_dist(a.color, b.color) <= 24
}

fn color_dist(a: [u8; 3], b: [u8; 3]) -> u32 {
    (0..3).map(|i| (a[i] as i32 - b[i] as i32).unsigned_abs()).max().unwrap_or(0)
}

/// Builds lines from runs. `posts`: the page's thin vertical rules; runs with one
/// between them (cells of a table) are never one line.
pub fn build_lines(items: &[TextObj], posts: &[Bar]) -> Vec<Line> {
    let mut order: Vec<usize> = (0..items.len()).collect();
    order.sort_by(|&a, &b| items[a].baseline.total_cmp(&items[b].baseline));

    // Rows: runs that share a baseline.
    let mut rows: Vec<Vec<usize>> = Vec::new();
    for i in order {
        let it = &items[i];
        match rows.last_mut() {
            Some(row) if (it.baseline - items[row[0]].baseline).abs() <= 0.3 * it.size.max(1.0) => {
                row.push(i)
            }
            _ => rows.push(vec![i]),
        }
    }

    for row in &mut rows {
        row.sort_by(|&a, &b| items[a].ox.total_cmp(&items[b].ox));
    }
    let script = attach_scripts(&mut rows, items);

    let mut lines = Vec::new();
    for row in rows {
        // Split a row into segments at wide gaps (columns, table cells) and at
        // column borders.
        let mut seg: Vec<usize> = Vec::new();
        let mut seg_x1 = f32::MIN;
        for i in row {
            let it = &items[i];
            let gap = it.ox - seg_x1;
            if let Some(&last) = seg.last()
                && (gap > 1.2 * it.size.max(4.0) || ruled_between(&items[last], it, posts))
            {
                lines.push(make_line(std::mem::take(&mut seg), items, &script));
                seg_x1 = f32::MIN;
            }
            seg_x1 = seg_x1.max(it.x1);
            seg.push(i);
        }
        if !seg.is_empty() {
            lines.push(make_line(seg, items, &script));
        }
    }
    lines
}

/// Whether a column border runs between two runs of a row, `a` before `b`: after
/// where `a` starts, up to where `b` starts.
fn ruled_between(a: &TextObj, b: &TextObj, posts: &[Bar]) -> bool {
    posts.iter().any(|p| {
        let x = post_x(p);
        x > a.ox.max(a.x0) && x <= b.ox.max(b.x0) && post_spans(p, b.baseline, b.size)
    })
}

/// A script is set smaller than what it belongs to (0.7 of it in TeX and Word).
const SCRIPT_SIZE: f32 = 0.9;
/// How many rows above and below a run its base is looked for in.
const SCRIPT_ROWS: usize = 8;

/// Whether `s` is a script of `b`: smaller, starting in it or right after it, raised
/// by up to 0.6 of its size or lowered by up to 0.35 (Word and TeX raise by about
/// 0.45 and lower by 0.2; a limit under a ∑ sits lower). Small print on the
/// baseline is not a script.
fn script_of(s: &TextObj, b: &TextObj) -> bool {
    let lowered = s.baseline - b.baseline;
    s.size < SCRIPT_SIZE * b.size
        && lowered >= -0.6 * b.size
        && lowered <= 0.35 * b.size
        && lowered.abs() >= 0.08 * b.size
        && s.ox >= b.ox
        && s.ox - b.x1 <= 0.35 * b.size
        && s.y0 < b.y1
        && s.y1 > b.y0
}

/// Whether `s` carries on a script `t` drawn as several runs ("(⌈", "0.95𝑛", "⌉)"):
/// the same size, on its baseline, right after it.
fn carries_on(s: &TextObj, t: &TextObj) -> bool {
    (s.size - t.size).abs() <= 0.06 * t.size
        && (s.baseline - t.baseline).abs() <= 0.3 * t.size
        && s.ox >= t.ox
        && s.ox - t.x1 <= 0.35 * t.size
}

/// The run in a row (sorted by x) that `s` is a script of, or the script it carries
/// on: one of the few that start before it.
fn base_in(row: &[usize], s: &TextObj, items: &[TextObj], script: &[bool]) -> Option<usize> {
    let end = row.partition_point(|&i| items[i].ox <= s.ox);
    row[end.saturating_sub(4)..end]
        .iter()
        .rev()
        .copied()
        .find(|&i| script_of(s, &items[i]) || script[i] && !std::ptr::eq(s, &items[i]) && carries_on(s, &items[i]))
}

/// How many times the rows are gone over: each pass attaches one more run of a
/// script drawn as several.
const SCRIPT_PASSES: usize = 12;

/// Moves subscripts and superscripts to the row of what they belong to. A raised
/// "final" on 𝑞, or a subscript lowered past the row's tolerance, shares no baseline
/// with its line and would be read as a line of its own. `rows` are in baseline
/// order, each sorted by x. Returns which items are scripts.
fn attach_scripts(rows: &mut Vec<Vec<usize>>, items: &[TextObj]) -> Vec<bool> {
    let mut script = vec![false; items.len()];
    for _ in 0..SCRIPT_PASSES {
        let mut found: Vec<usize> = Vec::new();
        let mut moves: Vec<(usize, usize, usize)> = Vec::new();
        for (r, row) in rows.iter().enumerate() {
            for &i in row.iter().filter(|&&i| !script[i]) {
                let s = &items[i];
                if base_in(row, s, items, &script).is_some() {
                    found.push(i);
                    continue;
                }
                let near = (r.saturating_sub(SCRIPT_ROWS)..(r + SCRIPT_ROWS + 1).min(rows.len()))
                    .filter(|&o| o != r)
                    .filter_map(|o| base_in(&rows[o], s, items, &script).map(|b| (o, (items[b].baseline - s.baseline).abs())))
                    .min_by(|a, b| a.1.total_cmp(&b.1));
                if let Some((to, _)) = near {
                    found.push(i);
                    moves.push((r, i, to));
                }
            }
        }
        if found.is_empty() {
            break;
        }
        for i in found {
            script[i] = true;
        }
        for &(from, i, to) in &moves {
            rows[from].retain(|&k| k != i);
            rows[to].push(i);
        }
        // Emptied rows stay until the end, so the rows near one keep their places.
        for row in rows.iter_mut() {
            row.sort_by(|&a, &b| items[a].ox.total_cmp(&items[b].ox));
        }
    }
    rows.retain(|row| !row.is_empty());
    script
}

/// One line from the runs of a row segment. `script`: which items are scripts of
/// another; the line's style, baseline and height are those of the rest.
/// The text of runs in x order, a space added where a gap between two is one.
/// `other`: text to use in place of a run's own; an empty one leaves the run out.
fn join_text(seg: &[usize], items: &[TextObj], other: &HashMap<usize, String>) -> String {
    let mut text = String::new();
    let mut prev_x1: Option<f32> = None;
    for &i in seg {
        let it = &items[i];
        let t = other.get(&i).map_or(it.text.as_str(), String::as_str);
        if let Some(px1) = prev_x1
            && !t.is_empty()
        {
            let gap = it.ox - px1;
            let boundary_space = text.ends_with(char::is_whitespace) || t.starts_with(char::is_whitespace);
            if gap > 0.18 * it.size && !boundary_space && !cjk_join(&text, t) {
                text.push(' ');
            }
        }
        text.push_str(t);
        prev_x1 = Some(prev_x1.map_or(it.x1, |p| p.max(it.x1)));
    }
    text
}

fn make_line(seg: Vec<usize>, items: &[TextObj], script: &[bool]) -> Line {
    let text = join_text(&seg, items, &HashMap::new());
    let (mut x0, mut x1, mut top, mut bottom) = (f32::MAX, f32::MIN, f32::MAX, f32::MIN);
    for &i in &seg {
        let it = &items[i];
        x0 = x0.min(it.ox);
        x1 = x1.max(it.x1);
        top = top.min(it.y0);
        bottom = bottom.max(it.y1);
    }

    // Dominant style: the one covering the most characters, scripts aside.
    let body: Vec<usize> = seg.iter().copied().filter(|&i| !script[i]).collect();
    let body = if body.is_empty() { seg.clone() } else { body };
    let mut best = body[0];
    let mut best_chars = 0usize;
    for &i in &body {
        let chars: usize = body
            .iter()
            .filter(|&&j| same_style(&items[i], &items[j]))
            .map(|&j| items[j].text.chars().count())
            .sum();
        if chars > best_chars {
            best = i;
            best_chars = chars;
        }
    }
    let mixed = seg.iter().any(|&j| !same_style(&items[best], &items[j]));
    let baseline = items[best].baseline;
    let size = items[best].size;
    // Scripts kept on the line (`attach_scripts`) do not make it taller.
    if body.len() < seg.len() {
        top = body.iter().map(|&i| items[i].y0).fold(f32::MAX, f32::min);
        bottom = body.iter().map(|&i| items[i].y1).fold(f32::MIN, f32::max);
    }
    Line {
        x0,
        x1,
        top,
        bottom,
        baseline,
        size,
        text: collapse_spaces(text.trim_end()),
        style: best,
        mixed,
        scripts: seg.iter().copied().filter(|&i| script[i]).collect(),
        items: seg,
        source: None,
    }
}

// ---------- mathematics in a line ----------

/// Most runs of mathematics in the lines of one page that are rebuilt as LaTeX.
const MAX_INLINE_RUNS: usize = 600;

/// Punctuation at the ends of a run of mathematics that belongs to the sentence.
fn sentence_mark(c: char) -> bool {
    matches!(c, ',' | '.' | ';' | ':')
}

/// Whether a run reads as words set in a math font ("For each request"), which
/// rebuilt as LaTeX would lose their spaces.
fn worded(text: &str) -> bool {
    text.split_whitespace().filter(|w| w.chars().filter(char::is_ascii_alphabetic).count() >= 4).count() >= 2
}

/// Gives each line of prose that has mathematics in it (𝑞 with a subscript and a
/// raised "final", a Σ) its text with that mathematics as LaTeX between dollars:
/// "…the scope and $q_t^{final}$ is…". A run of mathematics is runs in a math font,
/// one after the other, with their scripts; it is rebuilt from where its
/// characters sit, as a display equation is. A run that does not rebuild stays as
/// its characters. `budget`: the glyphs left to rebuild from on this page.
fn inline_math(lines: &mut [Line], items: &[TextObj], glyphs: &HashMap<usize, Vec<Glyph>>, bars: &[Bar], budget: &mut usize) {
    let mut runs_left = MAX_INLINE_RUNS;
    for line in lines.iter_mut() {
        if !line.items.iter().any(|&i| math::is_math_font(&items[i].font_name)) {
            continue;
        }
        // Runs of the line's items (by place in `line.items`).
        let mut runs: Vec<Vec<usize>> = Vec::new();
        let mut open = false;
        for &i in &line.items {
            let mathy = math::is_math_font(&items[i].font_name) || (open && line.scripts.contains(&i));
            match (mathy, open) {
                (true, true) => runs.last_mut().unwrap().push(i),
                (true, false) => runs.push(vec![i]),
                _ => {}
            }
            open = mathy;
        }
        let mut other: HashMap<usize, String> = HashMap::new();
        for run in runs {
            if runs_left == 0 {
                break;
            }
            let flat = join_text(&run, items, &HashMap::new());
            let core = flat.trim_matches(|c: char| c.is_whitespace() || sentence_mark(c));
            if core.is_empty() || worded(core) || !run.iter().any(|&i| math::has_sign(&items[i])) {
                continue;
            }
            let mut gs: Vec<Glyph> = run.iter().flat_map(|i| glyphs.get(i).into_iter().flatten().cloned()).filter(|g| !g.ch.is_whitespace()).collect();
            gs.sort_by(|a, b| a.x0.total_cmp(&b.x0));
            let lead = gs.iter().take_while(|g| sentence_mark(g.ch)).count();
            let trail = gs[lead..].iter().rev().take_while(|g| sentence_mark(g.ch)).count();
            let gs = &gs[lead..gs.len() - trail];
            if gs.is_empty() || gs.len() > *budget {
                continue;
            }
            *budget -= gs.len();
            runs_left -= 1;
            let (x0, y0, x1, y1) = gs.iter().fold((f32::MAX, f32::MAX, f32::MIN, f32::MIN), |(x0, y0, x1, y1), g| (x0.min(g.x0), y0.min(g.y0), x1.max(g.x1), y1.max(g.y1)));
            let near: Vec<Bar> = bars.iter().filter(|b| b.x0 >= x0 - 1.0 && b.x1 <= x1 + 1.0 && b.y0 >= y0 && b.y1 <= y1).copied().collect();
            let Some(latex) = math::rebuild(gs, &near).map(|r| r.latex) else { continue };
            // It must read back as the one piece of mathematics it is.
            let written = format!("${latex}$");
            if latex.chars().count() > MAX_LATEX_CHARS || !matches!(inline::spans(&written)[..], [s] if s.latex == latex) {
                continue;
            }
            let start = flat.len() - flat.trim_start_matches(|c: char| c.is_whitespace() || sentence_mark(c)).len();
            other.insert(run[0], format!("{}{written}{}", &flat[..start], &flat[start + core.len()..]));
            for &i in &run[1..] {
                other.insert(i, String::new());
            }
        }
        if !other.is_empty() {
            line.source = Some(collapse_spaces(join_text(&line.items, items, &other).trim_end()));
        }
    }
}

/// Whether `before` and `after` meet between two CJK characters, where a gap or a
/// line break is not a space: CJK text has no spaces between words.
fn cjk_join(before: &str, after: &str) -> bool {
    before.chars().next_back().is_some_and(is_cjk) && after.chars().next().is_some_and(is_cjk)
}

fn collapse_spaces(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        if c == ' ' && out.ends_with(' ') {
            continue;
        }
        out.push(c);
    }
    out
}

// ---------- paragraphs ----------

/// Whether a line starts with the number of a step or list item: "12:", "3.", "4)".
fn numbered(text: &str) -> bool {
    let rest = text.trim_start_matches(|c: char| c.is_ascii_digit());
    rest.len() < text.len() && text.len() - rest.len() <= 3 && rest.starts_with([':', '.', ')']) && !rest[1..].starts_with(|c: char| c.is_ascii_digit())
}

/// Whether the break between two lines was made on purpose: the lower line starts
/// with a step's number, or its first word would have fitted after the upper line,
/// before `right` (where the text they are set in ends). Steps of an algorithm and
/// items of a list break this way; a sentence wraps where the next word does not
/// fit.
pub fn broken_on_purpose(upper: &Line, lower: &Line, right: f32) -> bool {
    let chars = lower.text.chars().count().max(1) as f32;
    let first = lower.text.split_whitespace().next().map_or(0, |w| w.chars().count()) as f32;
    let word = (lower.x1 - lower.x0) * first / chars;
    numbered(&lower.text) || upper.x1 + word + 0.5 * upper.size <= right
}

/// Whether a rule is drawn between two lines, the upper one first: a table's row
/// border, so the lines are in two cells. The rule reaches past both lines' text
/// on each side, as a border does past a cell's padding; an underline ends with its
/// text.
fn ruled_apart(upper: &Line, lower: &Line, rules: &[Bar]) -> bool {
    const PAST: f32 = 1.0;
    let (x0, x1) = (upper.x0.min(lower.x0), upper.x1.max(lower.x1));
    rules.iter().any(|r| {
        let mid = (r.y0 + r.y1) / 2.0;
        mid > upper.baseline && mid < lower.baseline - 0.5 * lower.size && r.x0 <= x0 - PAST && r.x1 >= x1 + PAST
    })
}

/// Thin horizontal rules with the ones that carry on from each other joined: Word
/// draws a table's row border as one piece per cell, each starting where the one
/// before it ended (or within a point of it).
pub(super) fn join_rules(rules: &[Bar]) -> Vec<Bar> {
    const TOUCH: f32 = 1.0;
    /// Pieces whose middles are this close are on one row.
    const ROW: f32 = 0.5;
    let mid = |r: &Bar| (r.y0 + r.y1) / 2.0;
    let mut sorted: Vec<&Bar> = rules.iter().collect();
    sorted.sort_by(|a, b| mid(a).total_cmp(&mid(b)));
    let mut out: Vec<Bar> = Vec::with_capacity(sorted.len());
    let mut from = 0;
    while from < sorted.len() {
        let top = mid(sorted[from]);
        let to = from + sorted[from..].iter().take_while(|r| mid(r) - top <= ROW).count();
        let row = &mut sorted[from..to];
        row.sort_by(|a, b| a.x0.total_cmp(&b.x0));
        let start = out.len();
        for r in row.iter() {
            match out[start..].last_mut() {
                Some(last) if r.x0 <= last.x1 + TOUCH => last.x1 = last.x1.max(r.x1),
                _ => out.push(Bar { index: r.index, x0: r.x0, y0: r.y0, x1: r.x1, y1: r.y1 }),
            }
        }
        from = to;
    }
    out
}

/// Groups lines into paragraphs. `rules`: the page's thin horizontal rules; lines
/// with one between them (rows of a table) never join.
pub fn group_paragraphs(lines: &[Line], items: &[TextObj], rules: &[Bar]) -> Vec<Vec<usize>> {
    let rules = &join_rules(rules);
    let mut order: Vec<usize> = (0..lines.len()).collect();
    order.sort_by(|&a, &b| {
        lines[a]
            .baseline
            .total_cmp(&lines[b].baseline)
            .then(lines[a].x0.total_cmp(&lines[b].x0))
    });

    struct Para {
        lines: Vec<usize>,
        spacing: Option<f32>,
        /// Where its longest line ends.
        right: f32,
    }
    let mut paras: Vec<Para> = Vec::new();

    for li in order {
        let l = &lines[li];
        let mut best: Option<(usize, f32)> = None;
        for (pi, p) in paras.iter().enumerate() {
            let last = &lines[*p.lines.last().unwrap()];
            if !same_style(&items[last.style], &items[l.style]) {
                continue;
            }
            let delta = l.baseline - last.baseline;
            // Body text line spacing is rarely above 1.6×; a larger gap after a single
            // line usually means a paragraph break (spacing after, blank line).
            let max_delta = if p.spacing.is_none() { 1.6 } else { 2.0 };
            if delta < 0.8 * l.size || delta > max_delta * l.size {
                continue;
            }
            if let Some(sp) = p.spacing
                && (delta - sp).abs() > 0.2 * l.size
            {
                continue;
            }
            let overlap = l.x1.min(last.x1) - l.x0.max(last.x0);
            if overlap <= 0.0 {
                continue;
            }
            let left_ok = (l.x0 - last.x0).abs() <= (0.6 * l.size).max(2.0);
            let center_ok = ((l.x0 + l.x1) / 2.0 - (last.x0 + last.x1) / 2.0).abs() <= 2.0;
            let right_ok = (l.x1 - last.x1).abs() <= 2.0;
            // Second line of a paragraph whose first line is indented.
            let indent_ok = p.lines.len() == 1 && last.x0 - l.x0 > 0.0 && last.x0 - l.x0 <= 4.0 * l.size;
            if !(left_ok || center_ok || right_ok || indent_ok) {
                continue;
            }
            // Lines set from a left edge: a break made on purpose starts a new
            // paragraph, so an edit does not run steps or list items together.
            if (left_ok || indent_ok) && !center_ok && !right_ok && broken_on_purpose(last, l, p.right.max(l.x1)) {
                continue;
            }
            // Last, as it looks at every rule: few lines get this far.
            if ruled_apart(last, l, rules) {
                continue;
            }
            if best.is_none_or(|(_, d)| delta < d) {
                best = Some((pi, delta));
            }
        }
        match best {
            Some((pi, delta)) => {
                let p = &mut paras[pi];
                p.spacing.get_or_insert(delta);
                p.right = p.right.max(l.x1);
                p.lines.push(li);
            }
            None => paras.push(Para { lines: vec![li], spacing: None, right: l.x1 }),
        }
    }
    paras.into_iter().map(|p| p.lines).collect()
}

/// Sets `h_scale` so every original line, measured in the font an edit draws with
/// (`natural`, one width per line), fits in the width it had on the page. Justified lines are stretched, so the tightest line
/// is the best estimate of the natural ratio.
fn calibrate(para: &mut Paragraph, lines: &[(String, f32)], natural: &[f32]) {
    let mut ratio = f32::MAX;
    for ((text, actual), natural) in lines.iter().zip(natural) {
        if text.chars().count() < 8 || *natural <= 0.0 || *actual <= 0.0 {
            continue;
        }
        ratio = ratio.min(actual / natural);
    }
    if ratio < 0.995 {
        para.h_scale = (ratio.max(0.8) * 1000.0).floor() / 1000.0;
    }
}

/// Which object drew which part of a line, for a paragraph whose text has the line
/// (trimmed) from character `start`. The line's text is its objects' characters in
/// reading order, with spaces added or dropped between them, so each object's run
/// starts at the line's next visible character once the objects before it have
/// been counted off. Empty when that does not come out even: a line whose
/// mathematics was rebuilt as LaTeX reads differently from its objects.
fn line_runs(line: &Line, items: &[TextObj], start: u32) -> Vec<ParaRun> {
    let visible = |s: &str| s.chars().filter(|c| !c.is_whitespace()).count();
    let text = line.text.trim();
    if line.source.is_some() || line.items.iter().map(|&i| visible(&items[i].text)).sum::<usize>() != visible(text) {
        return Vec::new();
    }
    // Where each visible character of the line is, in characters from its start.
    let at: Vec<u32> = text.chars().enumerate().filter(|(_, c)| !c.is_whitespace()).map(|(k, _)| k as u32).collect();
    let mut seen = 0;
    let mut runs = Vec::with_capacity(line.items.len());
    for &i in &line.items {
        let n = visible(&items[i].text);
        // An object of spaces only draws nothing of its own.
        if n > 0 {
            runs.push(ParaRun { start: start + at[seen], object: items[i].index });
        }
        seen += n;
    }
    runs
}

/// Gives one-line paragraphs the alignment of the column they are in. A line alone
/// says nothing of how it is aligned; the lines above and below it do: the cells of
/// a table's column of numbers share a right edge, those of a centred column a
/// centre. A line takes the edge it shares with more one-line paragraphs of its
/// size that it is over or under than it shares a left edge with; with none, or as
/// many on the left, it stays left-aligned.
pub(super) fn column_align(paragraphs: &mut [Paragraph]) {
    const TOL: f32 = 1.0;
    let cells: Vec<(usize, f32, f32, f32)> = paragraphs
        .iter()
        .enumerate()
        .filter(|(_, p)| p.line_count == 1)
        .map(|(i, p)| (i, p.bounds.x, p.bounds.x + p.bounds.width, p.size))
        .collect();
    for &(i, x0, x1, size) in &cells {
        let (mut left, mut right, mut centre) = (0, 0, 0);
        for &(j, o0, o1, other) in &cells {
            // In the same column: one over the other, in text of the same size.
            if j == i || o0 >= x1 || o1 <= x0 || (other - size).abs() > 0.1 * size {
                continue;
            }
            left += ((o0 - x0).abs() <= TOL) as u32;
            right += ((o1 - x1).abs() <= TOL) as u32;
            centre += (((o0 + o1) - (x0 + x1)).abs() <= 2.0 * TOL) as u32;
        }
        paragraphs[i].align = if right > left {
            Align::Right
        } else if centre > left && centre > right {
            Align::Center
        } else {
            Align::Left
        };
    }
}

fn make_paragraph(
    id: u32,
    group: &[usize],
    lines: &[Line],
    items: &[TextObj],
    fonts: &mut Fonts,
) -> (Paragraph, Vec<(String, f32)>) {
    let ls: Vec<&Line> = group.iter().map(|&i| &lines[i]).collect();
    let first = ls[0];
    let style = &items[first.style];

    let x0 = ls.iter().map(|l| l.x0).fold(f32::MAX, f32::min);
    let x1 = ls.iter().map(|l| l.x1).fold(f32::MIN, f32::max);
    let top = ls.iter().map(|l| l.top).fold(f32::MAX, f32::min);
    let bottom = ls.iter().map(|l| l.bottom).fold(f32::MIN, f32::max);

    // The lines joined: as their characters, and with mathematics as `$…$`. With
    // them, where each line starts in the joined text, in characters.
    let joined = |of: &dyn Fn(&Line) -> &str| {
        let mut text = String::new();
        let mut starts = Vec::with_capacity(ls.len());
        let mut chars = 0u32;
        for (i, l) in ls.iter().enumerate() {
            let t = of(l).trim();
            if i > 0 && !text.ends_with('-') && !cjk_join(&text, t) {
                text.push(' ');
                chars += 1;
            }
            starts.push(chars);
            text.push_str(t);
            chars += t.chars().count() as u32;
        }
        (text, starts)
    };
    let (flat, flat_starts) = joined(&|l| &l.text);
    let (text, starts) = if ls.iter().any(|l| l.source.is_some()) {
        joined(&|l| l.source.as_deref().unwrap_or(&l.text))
    } else {
        (flat.clone(), flat_starts)
    };
    let para_lines = ls
        .iter()
        .zip(starts)
        .map(|(l, start)| ParaLine {
            start,
            baseline: l.baseline,
            objects: unique(l.items.iter().map(|&i| items[i].index)),
            runs: line_runs(l, items, start),
        })
        .collect();

    let spread = |f: &dyn Fn(&Line) -> f32, range: std::ops::Range<usize>| {
        let vals: Vec<f32> = ls[range].iter().map(|l| f(l)).collect();
        if vals.is_empty() {
            return 0.0;
        }
        vals.iter().cloned().fold(f32::MIN, f32::max) - vals.iter().cloned().fold(f32::MAX, f32::min)
    };
    let n = ls.len();
    let tol = (0.15 * first.size).max(1.5);

    // First-line indent: the other lines share a left edge and the first starts further in.
    let indent = if n >= 2 {
        let rest_x0 = ls[1..].iter().map(|l| l.x0).fold(f32::MAX, f32::min);
        let d = first.x0 - rest_x0;
        if spread(&|l| l.x0, 1..n) <= tol && d > tol && d < 0.3 * (x1 - x0) { d } else { 0.0 }
    } else {
        0.0
    };
    let left_edge_ok = if indent > 0.0 { spread(&|l| l.x0, 1..n) <= tol } else { spread(&|l| l.x0, 0..n) <= tol };

    let align = if n < 2 {
        Align::Left
    } else if left_edge_ok && spread(&|l| l.x1, 0..n - 1) <= tol && (n >= 3 || ls[n - 1].x1 < x1 - tol) {
        // Every line but the last reaches the same right edge.
        Align::Justify
    } else if left_edge_ok {
        Align::Left
    } else if spread(&|l| (l.x0 + l.x1) / 2.0, 0..n) <= 2.0 {
        Align::Center
    } else if spread(&|l| l.x1, 0..n) <= 2.0 {
        Align::Right
    } else {
        Align::Left
    };

    let line_height = if ls.len() >= 2 {
        ((ls[ls.len() - 1].baseline - first.baseline) / (ls.len() - 1) as f32 / first.size)
            .clamp(0.8, 3.0)
    } else {
        1.2
    };

    let mixed = ls.iter().any(|l| l.mixed);
    let font = fonts.resolve_display(&style.font_spec, style.font_flags, &flat);

    // A line with mathematics is not measured: its width is not its text's.
    let line_widths = ls.iter().map(|l| (if l.source.is_some() { String::new() } else { l.text.trim().to_string() }, l.x1 - l.x0)).collect();
    let para = Paragraph {
        id,
        object_indices: unique(ls.iter().flat_map(|l| l.items.iter().map(|&i| items[i].index))),
        bounds: Rect { x: x0, y: top, width: x1 - x0, height: bottom - top },
        text,
        font,
        source_font: style.font_name.clone(),
        size: first.size,
        color: style.color,
        line_height,
        first_baseline: first.baseline,
        align,
        wrap: ls.len() >= 2,
        line_count: ls.len() as u32,
        indent,
        h_scale: 1.0,
        mixed_styles: mixed,
        source_object: (!mixed).then_some(style.index),
        lines: para_lines,
    };
    (para, line_widths)
}

/// Object indices in order, each once: the runs of an object cut at column borders
/// share its index.
fn unique(indices: impl Iterator<Item = u32>) -> Vec<u32> {
    let mut seen = std::collections::HashSet::new();
    indices.filter(|i| seen.insert(*i)).collect()
}

/// Width of `text` in a font of the page, as PDFium measures it.
fn pdf_font_width(b: &dyn PdfiumLibraryBindings, font: pdfium_render::prelude::FPDF_FONT, size: f32, text: &str) -> f32 {
    text.chars()
        .map(|c| {
            let mut w = 0f32;
            unsafe { b.FPDFFont_GetGlyphWidth(font, c as u32, size, &mut w) };
            w
        })
        .sum()
}

// ---------- watermark detection ----------

// Untagged watermarks. A text object is a candidate when it is set large, spans much of
// its page, and is turned off the axes or see-through. The thresholds come from a tax
// preview whose watermark is one 50 pt text object turned 55°, light grey but opaque,
// spanning 79% of the page both ways, the same on every page.

/// Turns within this many degrees of 0/90/180/270 count as upright, so vertical table
/// labels and slightly skewed scans stay out (the measured watermark sits 35° off).
const WM_AXIS_TOLERANCE_DEG: f32 = 10.0;
/// Smallest font size, in points: body and table text is well under (measured: 50).
const WM_MIN_SIZE: f32 = 24.0;
/// Share of the page's width or height the bounds must span (measured: 0.79).
const WM_MIN_SPAN: f32 = 0.4;
/// Span at which one object counts without a second page (a one-page document).
const WM_LONE_SPAN: f32 = 0.6;

/// How far a text run's direction (`a`, `b` of its display matrix) turns from the
/// nearest axis, 0–45°.
pub(crate) fn off_axis_deg(a: f32, b: f32) -> f32 {
    let deg = b.atan2(a).to_degrees().rem_euclid(90.0);
    deg.min(90.0 - deg)
}

/// Whether text looks like a watermark rather than body text: turned off the axes or
/// see-through. Upright opaque text never does. Both the untagged scan and a search by
/// text use this rule.
pub(crate) fn watermark_styled(off_axis: f32, transparent: bool) -> bool {
    off_axis > WM_AXIS_TOLERANCE_DEG || transparent
}

/// Whether a text object is shaped like an untagged watermark. `span`: the larger share
/// of the page's width or height its bounds cover.
pub(crate) fn watermark_shaped(off_axis: f32, transparent: bool, size: f32, span: f32) -> bool {
    watermark_styled(off_axis, transparent) && size >= WM_MIN_SIZE && span >= WM_MIN_SPAN
}

/// The text a candidate is grouped by across pages: spacing and case don't count.
pub(crate) fn watermark_key(text: &str) -> String {
    let text = normalize_text(text);
    let words: Vec<&str> = text.split_whitespace().collect();
    words.join(" ").to_lowercase().chars().take(MAX_WM_KEY_CHARS).collect()
}

/// `Some(lone)` when the object is visible text shaped like an untagged watermark;
/// `lone` when it spans `WM_LONE_SPAN` of the page.
fn candidate_shape(b: &dyn PdfiumLibraryBindings, obj: FPDF_PAGEOBJECT, display: &Matrix, (pw, ph): (f32, f32)) -> Option<bool> {
    if unsafe { b.FPDFPageObj_GetType(obj) } != FPDF_PAGEOBJ_TEXT
        || unsafe { b.FPDFTextObj_GetTextRenderMode(obj) } == FPDF_TEXTRENDERMODE_INVISIBLE
    {
        return None;
    }
    let (dm, size) = text_geometry(b, obj, display)?;
    let [l, bt, r, t] = obj_bounds(b, obj)?;
    let (x0, y0, x1, y1) = display.apply_rect(l, bt, r, t);
    let span = ((x1 - x0).abs() / pw).max((y1 - y0).abs() / ph);
    let transparent = unsafe { b.FPDFPageObj_HasTransparency(obj) } != 0;
    (span.is_finite() && watermark_shaped(off_axis_deg(dm.a, dm.b), transparent, size, span))
        .then_some(span >= WM_LONE_SPAN)
}

/// The page's text page, loaded the first time it is needed.
fn loaded<'a, 'p>(page: &'p Page, tp: &'a mut Option<TextPage<'p>>) -> Result<&'a TextPage<'p>, String> {
    let t = match tp.take() {
        Some(t) => t,
        None => page.text_page()?,
    };
    Ok(tp.insert(t))
}

/// Watermarks on pages `first .. first + count` (pages past the end are skipped), so a
/// long document is scanned in short requests that leave room for thumbnails.
pub fn find_watermarks(doc: &Doc, text: Option<&str>, first: i32, count: i32) -> Result<WatermarkScan, String> {
    let query = text
        .map(|t| t.trim().to_lowercase())
        .filter(|t| !t.is_empty());
    let mut scan = WatermarkScan::default();
    for page_index in first.max(0)..first.saturating_add(count).min(doc.page_count()) {
        let page = doc.page(page_index)?;
        let b = page.b();
        let mut found = PageWatermarks { page_index, ..Default::default() };

        let display = page.display_matrix();
        let size = page.display_size();
        let mut tp = None;
        let count = page.object_count().min(MAX_TEXT_OBJECTS);
        let watermarks = watermark_flags(doc, page_index, &page, count);
        for i in 0..count {
            let obj = page.object(i);
            if obj.is_null() {
                continue;
            }
            if watermarks[i as usize] {
                found.objects.push(i as u32);
                scan.marked_objects += 1;
                continue;
            }
            if found.candidates.len() < MAX_WM_CANDIDATES
                && let Some(lone) = candidate_shape(b, obj, &display, size)
            {
                let tp = loaded(&page, &mut tp)?;
                let key = watermark_key(&read_utf16(|buf, len| unsafe { b.FPDFTextObj_GetText(obj, tp.h, buf, len) }));
                if !key.is_empty() {
                    found.candidates.push(WatermarkCandidate { object: i as u32, key, lone });
                }
            }
            // The whole phrase or a piece of it, and only in text that looks like a
            // watermark: body text that reads exactly the phrase stays, and so does a
            // body-text "C" when the watermark says "CONFIDENTIAL".
            if let Some(q) = &query
                && let Some(t) = read_text_obj(&page, loaded(&page, &mut tp)?, &display, i, obj, false)
                && let Some((dm, _)) = text_geometry(b, obj, &display)
                && watermark_styled(off_axis_deg(dm.a, dm.b), t.transparent)
            {
                let s = t.text.trim().to_lowercase();
                if !s.is_empty() && q.contains(&s) {
                    found.text.push(i as u32);
                    scan.matching_text += 1;
                }
            }
        }

        let annots = unsafe { b.FPDFPage_GetAnnotCount(page.h) }.clamp(0, 10_000);
        for i in 0..annots {
            let a = unsafe { b.FPDFPage_GetAnnot(page.h, i) };
            if a.is_null() {
                continue;
            }
            let subtype = unsafe { b.FPDFAnnot_GetSubtype(a) };
            unsafe { b.FPDFPage_CloseAnnot(a) };
            if subtype == FPDF_ANNOT_WATERMARK {
                found.annots.push(i as u32);
                scan.annotations += 1;
            }
        }

        if !found.objects.is_empty() || !found.text.is_empty() || !found.annots.is_empty() || !found.candidates.is_empty() {
            scan.pages.push(found);
        }
    }
    Ok(scan)
}

#[cfg(test)]
mod tests;
