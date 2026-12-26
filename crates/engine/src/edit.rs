//! Applies edits to pages, renders pages and builds output documents.
//!
//! Edits are a pure description (see `protocol::PageEdits`); source documents are
//! never modified. Rendering an edited page copies that one page into a scratch
//! document first, and saving copies every page into a fresh document.

use std::collections::{HashMap, HashSet};
use std::ffi::{c_int, c_uint, c_ulong};
use std::io::Cursor;

use image::codecs::jpeg::JpegEncoder;
use image::codecs::png::{CompressionType, FilterType, PngEncoder};
use image::{ExtendedColorType, ImageEncoder};
use pdfium_render::prelude::{FPDF_FONT, FPDF_PAGEOBJECT, FS_MATRIX};

use super::annots;
use super::content;
use super::forms;
use super::subset;
use super::image::{self as picture, Picture, Pictures};
use super::inline;
use super::fonts::{FontSource, Fonts, is_cjk};
use super::pdf::{
    Doc, FPDF_ANNOT_FILEATTACHMENT, FPDF_ANNOT_LINK, FPDF_ANNOT_MOVIE, FPDF_ANNOT_RICHMEDIA,
    FPDF_ANNOT_SCREEN, FPDF_ANNOT_SOUND, FPDF_ANNOT_THREED, FPDF_FONT_TRUETYPE, FontCache, Lib,
    FPDF_BITMAP_BGRA, FPDF_BITMAP_BGRX, FPDF_PAGEOBJ_IMAGE, FPDF_PAGEOBJ_TEXT, PDFACTION_GOTO, PDFACTION_URI, Page, Widgets, obj_matrix, read_cstr, read_utf16, to_wide,
};
use crate::geometry::Matrix;
use crate::protocol::{
    Align, DocId, Equation, FontSpec, ImageFormat, InlineMath, InlineSize, MAX_MISSING_CHARS, Origin, OutputPage, PageEdits, SourceFont,
    SourceUse,
    TextBlock, Watermark,
};

pub const MAX_RENDER_WIDTH: i32 = 4000;
pub const MAX_RENDER_HEIGHT: i32 = 6000;
const MAX_OUTPUT_PAGES: usize = 100_000;

// ---------- layout (pure) ----------

#[derive(Debug, PartialEq)]
pub struct LaidLine {
    pub text: String,
    pub width: f32,
    /// Byte offset in the input where this line starts.
    pub start: usize,
}

/// Breaks `text` into lines. Explicit newlines always break; with `wrap` set, lines
/// also break between words (or inside a word that is wider than the box). The first
/// line of each paragraph (after an explicit newline) is `indent` narrower.
pub fn layout(
    text: &str,
    wrap: Option<f32>,
    indent: f32,
    measure: &mut dyn FnMut(&str) -> f32,
) -> Vec<LaidLine> {
    layout_from(text, wrap, indent, false, &mut |_, s| measure(s))
}

/// `layout`, for text that may carry on from lines above it (`continued`): its first
/// line is then no paragraph's first, and is not indented. `measure` is given where
/// in `text` (in bytes) the piece it measures starts, for text whose parts are
/// drawn in different fonts.
pub fn layout_from(
    text: &str,
    wrap: Option<f32>,
    indent: f32,
    continued: bool,
    measure: &mut dyn FnMut(usize, &str) -> f32,
) -> Vec<LaidLine> {
    let mut out = Vec::new();
    fn push(out: &mut Vec<LaidLine>, measure: &mut dyn FnMut(usize, &str) -> f32, s: &str, start: usize) {
        let t = s.trim_end().to_string();
        let width = measure(start, &t);
        out.push(LaidLine { text: t, width, start });
    }
    let mut hard_start = 0usize;
    for hard in text.split('\n') {
        let Some(max) = wrap else {
            push(&mut out, &mut *measure, hard, hard_start);
            hard_start += hard.len() + 1;
            continue;
        };
        let first_line = out.len();
        let indent = if continued && hard_start == 0 { 0.0 } else { indent };
        let limit = |out: &Vec<LaidLine>| if out.len() == first_line { max - indent } else { max };
        let mut current = String::new();
        let mut cur_start = hard_start;
        let mut pos = hard_start;
        for token in break_tokens(hard) {
            let candidate = format!("{current}{token}");
            if current.trim().is_empty() || measure(cur_start, candidate.trim_end()) <= limit(&out) {
                current = candidate;
            } else {
                push(&mut out, &mut *measure, &current, cur_start);
                current = token.to_string();
                cur_start = pos;
            }
            pos += token.len();
            // A single word wider than the box: break it between characters.
            while measure(cur_start, current.trim_end()) > limit(&out) && current.trim_end().chars().count() > 1 {
                let max = limit(&out);
                let chars: Vec<char> = current.chars().collect();
                let mut fit = 1;
                while fit < chars.len() && measure(cur_start, &chars[..=fit].iter().collect::<String>()) <= max {
                    fit += 1;
                }
                let head: String = chars[..fit].iter().collect();
                let head_len = head.len();
                push(&mut out, &mut *measure, &head, cur_start);
                cur_start += head_len;
                current = chars[fit..].iter().collect();
            }
        }
        push(&mut out, &mut *measure, &current, cur_start);
        hard_start += hard.len() + 1;
    }
    out
}

/// Characters a line must not start with: closing brackets and punctuation, small
/// kana and the prolonged sound mark (the Japanese and Chinese line-breaking rules).
const NO_BREAK_BEFORE: &str = "、。，．,.:;?!)]}）］｝〕〉》」』】〙〗〟’”｠»ゝゞーァィゥェォッャュョヮヵヶぁぃぅぇぉっゃゅょゎゕゖ々〻‐゠–〜～？！：；・%％‰℃°";
/// Characters a line must not end with: opening brackets and quotes.
const NO_BREAK_AFTER: &str = "([{（［｛〔〈《「『【〘〖〝‘“｟«";

/// Splits a line of text where it may wrap: after a run of spaces, and between two
/// characters when either is CJK (which has no spaces between words), except where
/// the line-breaking rules above forbid it. Each piece keeps its trailing spaces.
pub(crate) fn break_tokens(s: &str) -> Vec<&str> {
    let mut out = Vec::new();
    let mut start = 0;
    let mut prev: Option<char> = None;
    for (i, c) in s.char_indices() {
        if let Some(p) = prev {
            let after_space = p == ' ' && c != ' ';
            let cjk = (is_cjk(p) || is_cjk(c))
                && p != ' '
                && c != ' '
                && !NO_BREAK_BEFORE.contains(c)
                && !NO_BREAK_AFTER.contains(p);
            if after_space || cjk {
                out.push(&s[start..i]);
                start = i;
            }
        }
        prev = Some(c);
    }
    if start < s.len() || out.is_empty() {
        out.push(&s[start..]);
    }
    out
}

/// An equation's drawing commands (validated) as parts, each a list of
/// (command, its numbers), split at the command that starts the next part.
pub(crate) fn equation_parts(cmds: &[f32]) -> Vec<Vec<(i32, &[f32])>> {
    let mut parts = vec![Vec::new()];
    let mut i = 0;
    while i < cmds.len() {
        let op = cmds[i] as i32;
        let n = match op {
            0 | 1 => 2,
            2 => 6,
            _ => 0,
        };
        let Some(args) = cmds.get(i + 1..i + 1 + n) else { break };
        if op == 4 {
            parts.push(Vec::new());
        } else {
            parts.last_mut().unwrap().push((op, args));
        }
        i += 1 + n;
    }
    parts
}

/// The marked-content tag on the path objects of an equation NovaQuire drew.
pub const EQUATION_MARK: &str = "NQEquation";
/// PDFium's nonzero winding fill.
const FPDF_FILLMODE_WINDING: c_int = 2;

/// LaTeX as kept in a mark: ASCII only (a mark's string is bytes, read back as
/// PDFDocEncoding), with `%` and anything else percent-encoded as UTF-8.
pub fn encode_latex(latex: &str) -> String {
    let mut out = String::with_capacity(latex.len());
    for byte in latex.bytes() {
        if byte.is_ascii() && byte != b'%' && !byte.is_ascii_control() {
            out.push(byte as char);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

/// The inverse of `encode_latex`; `None` when it is not one's output.
pub fn decode_latex(s: &str) -> Option<String> {
    let mut bytes = Vec::with_capacity(s.len());
    let mut it = s.bytes();
    while let Some(c) = it.next() {
        if c == b'%' {
            let hex = [it.next()?, it.next()?];
            bytes.push(u8::from_str_radix(std::str::from_utf8(&hex).ok()?, 16).ok()?);
        } else {
            bytes.push(c);
        }
    }
    String::from_utf8(bytes).ok()
}

/// Most path segments of a glyph compared: plenty to tell two glyphs apart.
const MAX_GLYPH_SEGMENTS: i32 = 256;

/// The outline PDFium draws for `c` in `font` (segment types and points), or `None`
/// when it has none to give (a Type3 font, an unloadable font).
fn glyph_outline(b: &dyn pdfium_render::prelude::PdfiumLibraryBindings, font: FPDF_FONT, c: char) -> Option<Vec<(i32, f32, f32)>> {
    unsafe {
        let path = b.FPDFFont_GetGlyphPath(font, c as u32, 1000.0);
        if path.is_null() {
            return None;
        }
        let n = b.FPDFGlyphPath_CountGlyphSegments(path).clamp(0, MAX_GLYPH_SEGMENTS);
        Some(
            (0..n)
                .map(|i| {
                    let seg = b.FPDFGlyphPath_GetGlyphPathSegment(path, i);
                    let (mut x, mut y) = (0f32, 0f32);
                    b.FPDFPathSegment_GetPoint(seg, &mut x, &mut y);
                    (b.FPDFPathSegment_GetType(seg), x, y)
                })
                .collect(),
        )
    }
}

/// The room between the ink of `text`'s last character and where its advance ends,
/// drawn in `font` at `size`: what a line's measured width has past what is seen.
/// Nothing when the font gives no outline for it.
fn right_bearing(b: &dyn pdfium_render::prelude::PdfiumLibraryBindings, font: FPDF_FONT, size: f32, text: &str) -> f32 {
    let Some(c) = text.chars().rev().find(|c| !c.is_whitespace()) else { return 0.0 };
    let Some(ink) = glyph_outline(b, font, c).and_then(|o| o.iter().map(|p| p.1).reduce(f32::max)) else { return 0.0 };
    let mut advance = 0f32;
    if unsafe { b.FPDFFont_GetGlyphWidth(font, c as u32, size, &mut advance) } == 0 {
        return 0.0;
    }
    // `glyph_outline` is in ems: its points are multiples of the size.
    (advance - ink * size).max(0.0)
}

/// Whether `got`, read back from a probe written with `probe`, is the same text: the
/// same characters in order, and some space where the probe has one. (PDFium's text
/// reading may add spacing, and reads a font's space back as a no-break space when
/// that is what its /ToUnicode says.)
pub(crate) fn reads_back(probe: &str, got: &str) -> bool {
    let visible = |s: &str| -> Vec<char> { s.chars().filter(|c| !c.is_whitespace() && !c.is_control()).collect() };
    visible(probe) == visible(got) && (!probe.contains(char::is_whitespace) || got.contains(char::is_whitespace))
}

/// Line starts of `text` as character (Unicode scalar) offsets, for the UI.
pub fn line_starts_in_chars(text: &str, lines: &[LaidLine]) -> Vec<u32> {
    let mut out = Vec::with_capacity(lines.len());
    let (mut chars, mut last) = (0usize, 0usize);
    for l in lines {
        chars += text[last..l.start].chars().count();
        last = l.start;
        out.push(chars as u32);
    }
    out
}

/// True when line `i` is the first line of a paragraph (start of text or after a newline).
fn starts_paragraph(text: &str, lines: &[LaidLine], i: usize) -> bool {
    i == 0 || text[..lines[i].start].ends_with('\n')
}

// ---------- keeping the lines an edit left alone ----------

/// Where an edited paragraph's text first differs from the original's, by lines:
/// the original's first `lead` lines are whole before the change.
#[derive(Debug, PartialEq)]
pub(super) struct Split {
    /// How many characters the two texts start with in common.
    pub same: usize,
    pub lead: usize,
    /// Where the line after them starts in the typed text: in bytes, and in characters.
    pub rest: usize,
    pub rest_char: usize,
    /// From this character on, the typed text is the original's end.
    pub tail_from: usize,
    /// How many characters longer the typed text is than the original.
    pub longer: isize,
    /// For each character of the typed text, the character of the original it is,
    /// or takes its style from (`old_chars`).
    pub old: Vec<Option<usize>>,
}

/// Most cells of the table `old_chars` matches the changed parts of two texts in:
/// past it, everything between what they start and end with counts as typed in.
const MAX_MATCH_CELLS: usize = 4_000_000;

/// For each character of `new`, the character of `old` it is: the two texts matched
/// by their longest common subsequence, between what they start with (`same`
/// characters) and end with (`tail`) in common. A character that is in `new` only
/// was typed in. Typed where characters of `old` were cut, it stands for them, one
/// for one (the last for any more), so a superscript "2" typed over as "3" is still
/// a superscript, and a word typed over a bold one is bold. Typed where nothing was
/// cut, it goes with the one before it, so it is drawn like the text it was typed
/// after; typed at the start of a word (after a space, or at the very start) it goes
/// with what follows.
pub(super) fn old_chars(old: &[char], new: &[char], same: usize, tail: usize) -> Vec<Option<usize>> {
    let (a, b) = (&old[same..old.len() - tail], &new[same..new.len() - tail]);
    let mut is: Vec<Option<usize>> = (0..same).map(Some).collect();
    let mut mid: Vec<Option<usize>> = vec![None; b.len()];
    if !a.is_empty() && !b.is_empty() && a.len().saturating_mul(b.len()) <= MAX_MATCH_CELLS {
        // lcs[i][j]: the longest common subsequence of a[i..] and b[j..].
        let w = b.len() + 1;
        let mut lcs = vec![0u32; (a.len() + 1) * w];
        for i in (0..a.len()).rev() {
            for j in (0..b.len()).rev() {
                lcs[i * w + j] = if a[i] == b[j] { lcs[(i + 1) * w + j + 1] + 1 } else { lcs[(i + 1) * w + j].max(lcs[i * w + j + 1]) };
            }
        }
        let (mut i, mut j) = (0, 0);
        while i < a.len() && j < b.len() {
            if a[i] == b[j] {
                mid[j] = Some(same + i);
                i += 1;
                j += 1;
            } else if lcs[(i + 1) * w + j] >= lcs[i * w + j + 1] {
                i += 1;
            } else {
                j += 1;
            }
        }
    }
    is.extend(mid);
    is.extend((0..tail).map(|k| Some(old.len() - tail + k)));
    // Each stretch of typed-in characters, with what is before and after it.
    let mut k = 0;
    while k < is.len() {
        if is[k].is_some() {
            k += 1;
            continue;
        }
        let end = (k..is.len()).find(|&e| is[e].is_some()).unwrap_or(is.len());
        let before = k.checked_sub(1).and_then(|p| is[p]);
        let after = is.get(end).copied().flatten();
        // The characters of `old` cut where these were typed: between the ones
        // before and after them. Spaces only when nothing else was cut.
        let cut: Vec<usize> = (before.map_or(0, |b| b + 1)..after.unwrap_or(old.len())).collect();
        let marks: Vec<usize> = cut.iter().copied().filter(|&c| !old[c].is_whitespace()).collect();
        let cut = if marks.is_empty() { cut } else { marks };
        if let Some(&last) = cut.last() {
            for (t, slot) in is[k..end].iter_mut().enumerate() {
                *slot = Some(cut.get(t).copied().unwrap_or(last));
            }
        } else {
            let starts_word = k == 0 || new[k - 1].is_whitespace();
            let like = if starts_word { after.or(before) } else { before.or(after) };
            is[k..end].fill(like);
        }
        k = end;
    }
    is
}

/// Compares `typed` with the paragraph it came from. Line starts are in characters;
/// `None` when they are not a paragraph's (not rising from 0, or past the text).
pub(super) fn split_at_change(origin: &Origin, typed: &str) -> Option<Split> {
    let old: Vec<char> = origin.text.chars().collect();
    let new: Vec<char> = typed.chars().collect();
    let starts: Vec<usize> = origin.lines.iter().map(|l| l.start as usize).collect();
    if starts.first() != Some(&0) || starts.windows(2).any(|w| w[0] >= w[1]) || starts.last().is_some_and(|&s| s > old.len()) {
        return None;
    }
    let same = old.iter().zip(&new).take_while(|(a, b)| a == b).count();
    let room = old.len().min(new.len()) - same;
    let tail = old.iter().rev().zip(new.iter().rev()).take(room).take_while(|(a, b)| a == b).count();
    // A line is whole before the change when the next one starts at or before it;
    // the last line, only when nothing changed at all.
    let unchanged = old == new;
    let lead = (0..starts.len())
        .take_while(|&i| match starts.get(i + 1) {
            Some(&next) => next <= same,
            None => unchanged,
        })
        .count();
    let rest_char = starts.get(lead).copied().unwrap_or(new.len());
    let rest = typed.char_indices().nth(rest_char).map_or(typed.len(), |(b, _)| b);
    let matched = old_chars(&old, &new, same, tail);
    Some(Split { same, lead, rest, rest_char, tail_from: new.len() - tail, longer: new.len() as isize - old.len() as isize, old: matched })
}

impl Split {
    /// The character of the original that character `c` of the typed text is, or
    /// takes its style from.
    pub(super) fn was(&self, c: usize) -> Option<usize> {
        self.old.get(c).copied().flatten()
    }
}

/// Whether the text left to draw comes back to the original's lines: the first of
/// its lines (`starts`: where each starts in the typed text, in characters) that
/// starts where an original line did, with only unchanged text from there on. Gives
/// that line's place among the new lines and among the original's: from it on, the
/// original lines can stay.
pub(super) fn rejoins(origin: &Origin, split: &Split, starts: &[usize]) -> Option<(usize, usize)> {
    starts.iter().enumerate().find_map(|(m, &c)| {
        if c < split.tail_from {
            return None;
        }
        let was = usize::try_from(c as isize - split.longer).ok()?;
        let j = origin.lines.iter().position(|l| l.start as usize == was)?;
        (j >= split.lead).then_some((m, j))
    })
}

/// How far a block is from the paragraph it came from, when it still has that
/// paragraph's width and style: only then can lines of the original stand in for
/// lines of the block.
pub(super) fn moved_only(b: &TextBlock, o: &Origin) -> Option<(f32, f32)> {
    let near = |a: f32, b: f32| (a - b).abs() < 1e-3;
    let width = match (b.width, o.width) {
        (None, None) => true,
        (Some(a), Some(b)) => near(a, b),
        _ => false,
    };
    let same = width
        && b.font == o.font
        && b.color == o.color
        && b.align == o.align
        && near(b.size, o.size)
        && near(b.line_height, o.line_height)
        && near(b.indent, o.indent)
        && near(b.h_scale, o.h_scale);
    same.then_some((b.x - o.x, b.baseline - o.baseline))
}

/// The part of a block that is drawn when lines of the original stand for the rest.
pub struct Part {
    text: String,
    /// Baseline of its first line.
    baseline: f32,
    /// Lines of the original are kept above it: its first line starts no paragraph.
    continued: bool,
    /// How many of its lines are drawn, when lines of the original are kept below.
    lines: Option<usize>,
}

/// How one block is drawn: in which styles, and which part of it.
pub struct BlockPlan {
    /// None when there is nothing of it to draw.
    styled: Option<Styled>,
    part: Option<Part>,
}

/// `s`, a piece of `set`'s prepared text starting at byte `at` of it, cut where the
/// style changes: each part with the style it is drawn in.
fn styled_pieces<'s>(set: &Inline, st: &Styled, at: usize, s: &'s str) -> Vec<(usize, &'s str)> {
    let mut out: Vec<(usize, &str)> = Vec::new();
    let mut from = 0;
    let mut current = None;
    for (k, _) in s.char_indices() {
        let style = st.at(set.text.original(at + k));
        match current {
            Some(c) if c != style => {
                out.push((c, &s[from..k]));
                from = k;
                current = Some(style);
            }
            None => current = Some(style),
            _ => {}
        }
    }
    if let Some(c) = current {
        out.push((c, &s[from..]));
    }
    out
}

/// What a page's edits come to, worked out on the page as the file has it, before
/// anything on it changes.
pub struct EditPlan {
    /// Objects the edits remove that stay after all: lines of a paragraph its edit
    /// left alone. With each, how far it moves, in display space.
    keep: HashMap<u32, (f32, f32)>,
    blocks: Vec<BlockPlan>,
}

impl EditPlan {
    /// The objects that go: the ones the edits remove, less the ones kept.
    pub fn removed(&self, page: &Page, edits: &PageEdits) -> Vec<u32> {
        let count = page.object_count().max(0) as u32;
        let mut out: Vec<u32> = edits.removed_objects.iter().copied().filter(|i| *i < count && !self.keep.contains_key(i)).collect();
        out.sort_unstable();
        out.dedup();
        out
    }
}

// ---------- writing text into a document ----------

/// A block's text ready for layout, with what its mathematics needs.
struct Inline {
    text: inline::Prepared,
    /// The width in points of each piece of mathematics in `text`, in order.
    widths: Vec<f32>,
    /// The text without its mathematics: what the font must have the characters of.
    prose: String,
}

impl Inline {
    /// `math`: the LaTeX and width in ems of each piece sent with the text.
    fn new<'a>(text: &str, math: impl Iterator<Item = (&'a str, f32)>, size: f32) -> Self {
        let (latex, ems): (Vec<&str>, Vec<f32>) = math.unzip();
        let text = inline::prepare(text, &latex);
        let widths = text.math.iter().map(|&k| ems[k] * size).collect();
        let prose = text.text.chars().filter(|c| inline::stands_for(*c).is_none()).collect();
        Inline { text, widths, prose }
    }
}

enum Metrics {
    Pdf(FPDF_FONT),
    Ttf { advances: std::cell::RefCell<HashMap<char, f32>>, data: std::sync::Arc<Vec<u8>> },
}

/// One way a part of a block's text is drawn.
struct Style {
    font: FPDF_FONT,
    metrics: Metrics,
    size: f32,
    color: [u8; 3],
    /// How far under the line's baseline it is drawn (above it when negative): a
    /// subscript, a superscript.
    drop: f32,
    /// Horizontal glyph scale.
    hs: f32,
    /// For a font with no space glyph (many of LaTeX's): how wide a space is left
    /// between words, in ems. The words are then drawn one by one.
    gap: Option<f32>,
}

/// The space left between words drawn in a font that has no space glyph, in ems.
const WORD_GAP: f32 = 1.0 / 3.0;
/// Most other copies of a font on a page asked for a character one of them lacks.
const MAX_SIBLING_FONTS: usize = 8;
/// Most page objects looked at for those copies.
const MAX_FONT_SCAN: i32 = 50_000;

/// Letters whose height is compared between a font and the one that stands in for
/// it: a few of each height (capitals, x-height, ascenders, digits).
const HEIGHT_SAMPLES: &str = "HEnxoaedhk0258";
/// Most letters compared.
const MAX_HEIGHT_SAMPLES: usize = 8;

/// How much larger a stand-in font is set so its letters are as tall as the
/// original's: the middle one of the ratios of their heights (`pairs`: a letter's
/// height in the original, and in the stand-in), kept within a tenth either way.
/// Fonts within 2% of each other are left alone, as are fonts with nothing to compare.
pub(super) fn height_scale(pairs: &[(f32, f32)]) -> f32 {
    let mut ratios: Vec<f32> = pairs.iter().filter(|(a, b)| *a > 0.0 && *b > 0.0).map(|(a, b)| a / b).collect();
    if ratios.is_empty() {
        return 1.0;
    }
    ratios.sort_by(f32::total_cmp);
    let middle = ratios[ratios.len() / 2].clamp(0.9, 1.1);
    if (middle - 1.0).abs() < 0.02 { 1.0 } else { middle }
}

/// A font's name without the tag a subset has before it ("ABCDEF+Times" is Times).
pub(super) fn base_font_name(name: &str) -> &str {
    match name.split_once('+') {
        Some((tag, rest)) if tag.len() == 6 && tag.bytes().all(|b| b.is_ascii_uppercase()) => rest,
        _ => name,
    }
}

/// The styles a text is drawn in. A plain block has one; a block made from a
/// paragraph of the file has one for each run of that paragraph it still has
/// characters of, in the run's own font, size, colour and place on the line.
pub struct Styled {
    styles: Vec<Style>,
    /// Where each style starts in the text, in bytes, rising from 0.
    runs: Vec<(usize, usize)>,
}

impl Styled {
    /// Which style the character at byte `at` of the text is drawn in.
    fn at(&self, at: usize) -> usize {
        let k = self.runs.partition_point(|&(start, _)| start <= at);
        self.runs[k.saturating_sub(1)].1
    }
}

/// What `Writer::styles` knows of the paragraph a text came from: the paragraph,
/// how the typed text differs from it, and where in the typed text (in characters)
/// the text to style starts.
struct Was<'o> {
    origin: &'o Origin,
    split: &'o Split,
    from: usize,
}

/// What a character is drawn in: a text object's own font and look, the font
/// `TextBlock.source` names in the block's look, or an installed font in the look
/// of an object (`Some`) or of the block.
#[derive(Clone, Copy, PartialEq, Eq, Hash)]
enum Look {
    Run(u32),
    Source,
    /// Another copy of the font on the page (its handle), in the look of an object
    /// (`Some`) or of the block: files often embed one font as several subsets, and
    /// one may have the glyph another lacks.
    Sibling(Option<u32>, usize),
    Installed(Option<u32>),
}

pub struct Writer<'a, 'l> {
    doc: &'a Doc<'l>,
    cache: FontCache<'l>,
    fonts: &'a mut Fonts,
    /// TrueType files embedded in `doc`, for `subset::subset_checked`.
    embedded: Vec<std::sync::Arc<Vec<u8>>>,
    /// Pictures that replace pictures of the page (`PageEdits::replaced_images`).
    pictures: Option<&'a Pictures>,
}

impl<'a, 'l> Writer<'a, 'l> {
    pub fn new(doc: &'a Doc<'l>, fonts: &'a mut Fonts) -> Self {
        Self { doc, cache: FontCache::new(doc.lib), fonts, embedded: Vec::new(), pictures: None }
    }

    /// The pictures the edits name in `replaced_images`.
    pub fn with_pictures(mut self, pictures: &'a Pictures) -> Self {
        self.pictures = Some(pictures);
        self
    }

    /// The TrueType font files this writer embedded, each once.
    pub fn embedded_fonts(&self) -> Vec<std::sync::Arc<Vec<u8>>> {
        self.embedded.clone()
    }

    fn font_for(&mut self, spec: &FontSpec, text: &str) -> Result<(FPDF_FONT, Metrics), String> {
        let b = self.doc.lib.b();
        let doc_h = self.doc.h;
        match self.fonts.source_for(spec, text)? {
            FontSource::Standard(name) => {
                let f = self
                    .cache
                    .get_or_load(name, || unsafe { b.FPDFText_LoadStandardFont(doc_h, name) })?;
                Ok((f, Metrics::Pdf(f)))
            }
            FontSource::TrueType { key, data } => {
                let f = self.cache.get_or_load(&key, || unsafe {
                    #[cfg(target_arch = "wasm32")]
                    crate::pdf::headroom(data.len());
                    b.FPDFText_LoadFont(
                        doc_h,
                        data.as_ptr(),
                        data.len() as c_uint,
                        FPDF_FONT_TRUETYPE,
                        1,
                    )
                })?;
                if !self.embedded.iter().any(|d| std::sync::Arc::ptr_eq(d, &data)) {
                    self.embedded.push(data.clone());
                }
                Ok((f, Metrics::Ttf { advances: Default::default(), data }))
            }
        }
    }

    fn measure(&self, metrics: &Metrics, size: f32, s: &str) -> f32 {
        match metrics {
            Metrics::Pdf(font) => {
                let b = self.doc.lib.b();
                s.chars()
                    .map(|c| {
                        let mut w = 0f32;
                        unsafe { b.FPDFFont_GetGlyphWidth(*font, c as u32, size, &mut w) };
                        w
                    })
                    .sum()
            }
            Metrics::Ttf { advances, data } => {
                let face = ttf_parser::Face::parse(data, 0).ok();
                let upem = face.as_ref().map_or(1000.0, |f| f.units_per_em() as f32);
                s.chars()
                    .map(|c| {
                        *advances.borrow_mut().entry(c).or_insert_with(|| {
                            face.as_ref()
                                .and_then(|f| f.glyph_index(c).and_then(|g| f.glyph_hor_advance(g)))
                                .map_or(0.0, |a| a as f32 / upem)
                        }) * size
                    })
                    .sum()
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn add_run(
        &self,
        page: &Page,
        font: FPDF_FONT,
        size: f32,
        text: &str,
        matrix: Matrix,
        rgb: [u8; 3],
        alpha: u8,
    ) -> Result<FPDF_PAGEOBJECT, String> {
        let b = self.doc.lib.b();
        unsafe {
            let obj = b.FPDFPageObj_CreateTextObj(self.doc.h, font, size);
            if obj.is_null() {
                return Err("Could not create a text object".into());
            }
            let wide = to_wide(text);
            if b.FPDFText_SetText(obj, wide.as_ptr()) == 0 {
                b.FPDFPageObj_Destroy(obj);
                return Err("Could not set text".into());
            }
            b.FPDFPageObj_SetFillColor(obj, rgb[0] as c_uint, rgb[1] as c_uint, rgb[2] as c_uint, alpha as c_uint);
            let m: FS_MATRIX = matrix.into();
            b.FPDFPageObj_SetMatrix(obj, &m);
            let _ = b.FPDFPage_InsertObject(page.h, obj);
            Ok(obj)
        }
    }

    /// Lays out text with the same fonts and metrics used to draw it. `math`: the
    /// mathematics in the text (`$…$`), each as wide as it will be drawn.
    #[allow(clippy::too_many_arguments)]
    pub fn measure_lines(
        &mut self,
        text: &str,
        font: &FontSpec,
        size: f32,
        width: Option<f32>,
        indent: f32,
        h_scale: f32,
        math: &[InlineSize],
    ) -> Result<Vec<LaidLine>, String> {
        let set = Inline::new(text, math.iter().map(|m| (m.latex.as_str(), m.width)), size);
        let (_, metrics) = self.font_for(font, if set.prose.is_empty() { " " } else { &set.prose })?;
        Ok(self.lay_out(&set, metrics, size, width, indent, h_scale, false))
    }

    /// Lines of prepared text, their starts as offsets into the text it was made from.
    #[allow(clippy::too_many_arguments)]
    fn lay_out(&self, set: &Inline, metrics: Metrics, size: f32, width: Option<f32>, indent: f32, h_scale: f32, continued: bool) -> Vec<LaidLine> {
        let mut measure = |_: usize, s: &str| inline::measure(s, &set.widths, &mut |t| self.measure(&metrics, size, t) * h_scale);
        let mut lines = layout_from(&set.text.text, width, indent, continued, &mut measure);
        for l in &mut lines {
            l.start = set.text.original(l.start);
        }
        lines
    }

    /// Like `measure_lines`, for text drawn in the font of `src` on `page` when it has
    /// every character (see `source_font`), as `draw_block` draws it.
    #[allow(clippy::too_many_arguments)]
    pub fn measure_lines_from(
        &mut self,
        page: &Page,
        src: &SourceFont,
        text: &str,
        font: &FontSpec,
        size: f32,
        width: Option<f32>,
        indent: f32,
        h_scale: f32,
        math: &[InlineSize],
    ) -> Result<Vec<LaidLine>, String> {
        self.measure_from(page, src, text, font, size, width, indent, h_scale, math).map(|(lines, _)| lines)
    }

    /// `measure_lines_from`, and whether the page's font was the one measured with:
    /// when it was not, the characters it has no glyph for.
    #[allow(clippy::too_many_arguments)]
    pub fn measure_from(
        &mut self,
        page: &Page,
        src: &SourceFont,
        text: &str,
        font: &FontSpec,
        size: f32,
        width: Option<f32>,
        indent: f32,
        h_scale: f32,
        math: &[InlineSize],
    ) -> Result<(Vec<LaidLine>, SourceUse), String> {
        let set = Inline::new(text, math.iter().map(|m| (m.latex.as_str(), m.width)), size);
        match self.source_probe(page, src, font, &set.prose) {
            Ok(f) => Ok((self.lay_out(&set, Metrics::Pdf(f), size, width, indent, h_scale, false), SourceUse { kept: true, missing: String::new() })),
            Err(missing) => {
                let lines = self.measure_lines(text, font, size, width, indent, h_scale, math)?;
                Ok((lines, SourceUse { kept: false, missing }))
            }
        }
    }

    /// The font of the original text `src` on `page` (a copy of the original page in
    /// this writer's document), when it is the font `text` is measured in: only
    /// while the block still asks for the paragraph's own font, and when that font
    /// has every character of `text` (`covers`). Or why not: the characters it has
    /// no glyph for (the first `MAX_MISSING_CHARS`; none when the font cannot be
    /// used at all).
    fn source_probe(&self, page: &Page, src: &SourceFont, font: &FontSpec, text: &str) -> Result<FPDF_FONT, String> {
        let unusable = String::new;
        if src.font != *font || src.object >= page.object_count().max(0) as u32 {
            return Err(unusable());
        }
        let b = self.doc.lib.b();
        let obj = page.object(src.object as i32);
        if obj.is_null() || unsafe { b.FPDFPageObj_GetType(obj) } != FPDF_PAGEOBJ_TEXT {
            return Err(unusable());
        }
        let f = unsafe { b.FPDFTextObj_GetFont(obj) };
        if f.is_null() {
            return Err(unusable());
        }
        let wanted: std::collections::BTreeSet<char> = text.chars().filter(|c| !c.is_control() && !c.is_whitespace()).collect();
        let has = self.covers(page, f, &wanted);
        // In the order typed, each once.
        let mut seen = HashSet::new();
        let missing: String = text.chars().filter(|c| wanted.contains(c) && !has.contains(c) && seen.insert(*c)).take(MAX_MISSING_CHARS).collect();
        if missing.is_empty() { Ok(f) } else { Err(missing) }
    }

    /// Natural width of each string when drawn in `font` (no horizontal scaling).
    pub fn text_widths(&mut self, font: &FontSpec, size: f32, texts: &[&str]) -> Result<Vec<f32>, String> {
        let all = texts.concat();
        let (_, mut metrics) = self.font_for(font, if all.is_empty() { " " } else { &all })?;
        Ok(texts.iter().map(|t| self.measure(&mut metrics, size, t)).collect())
    }

    /// Applies removals and text blocks. Returns true when PDFium must regenerate the
    /// page content (objects were removed or added).
    pub fn apply_edits(&mut self, page: &Page, edits: &PageEdits) -> Result<bool, String> {
        self.apply_edits_with(page, edits, true)
    }

    /// Like `apply_edits`, but with `remove_objects` false the objects to remove stay
    /// on the page: the caller removes them from the saved content bytes instead (see
    /// `content.rs`), because PDFium rewriting the original content damages it.
    pub fn apply_edits_with(&mut self, page: &Page, edits: &PageEdits, remove_objects: bool) -> Result<bool, String> {
        let plan = self.plan(page, edits)?;
        self.apply_planned(page, edits, &plan, remove_objects)
    }

    /// Works out how the page's blocks are drawn: each one's font, and for a block
    /// made from a paragraph of the file (`TextBlock.origin`), which of that
    /// paragraph's lines stay as the file drew them.
    ///
    /// The lines before the first change stay where they are. The text from there on
    /// is laid out again; if one of its lines starts where an original line started,
    /// with nothing changed after it, the original lines from that one on stay too,
    /// moved up or down to follow. Only the lines in between are drawn.
    pub fn plan(&mut self, page: &Page, edits: &PageEdits) -> Result<EditPlan, String> {
        self.plan_with(page, edits, true)
    }

    /// `plan`; with `keep_lines` false every block is drawn whole, as if none had
    /// come from a paragraph of the file.
    pub fn plan_with(&mut self, page: &Page, edits: &PageEdits, keep_lines: bool) -> Result<EditPlan, String> {
        edits.validate()?;
        let removed: HashSet<u32> = edits.removed_objects.iter().copied().collect();
        // An object two blocks came from (a table row Word wrote as one object, cut
        // into cells) draws text of both: kept for one, it would draw the other's
        // old text too, so each is drawn whole.
        let mut named: HashMap<u32, usize> = HashMap::new();
        for o in edits.blocks.iter().filter_map(|b| b.origin.as_ref()) {
            let own: HashSet<u32> = o.lines.iter().flat_map(|l| l.objects.iter().copied()).collect();
            for i in own {
                *named.entry(i).or_default() += 1;
            }
        }
        let shared: HashSet<u32> = named.into_iter().filter(|&(_, n)| n > 1).map(|(i, _)| i).collect();
        let mut plan = EditPlan { keep: HashMap::new(), blocks: Vec::with_capacity(edits.blocks.len()) };
        for bl in &edits.blocks {
            let typed = bl.text.replace("\r\n", "\n").replace('\r', "\n");
            let math = || bl.math.iter().map(|m| (m.latex.as_str(), m.width));
            // The paragraph the block came from, while the block still looks like it.
            let from = bl.origin.as_ref().and_then(|o| {
                let by = moved_only(bl, o)?;
                let split = split_at_change(o, &typed)?;
                self.lines_can_stay(page, o, &removed, &shared, &plan.keep).then_some((o, by, split))
            });
            let Some((o, (tx, ty), split)) = from else {
                let set = Inline::new(&typed, math(), bl.size);
                let styled = self.styles(page, bl, &typed, &set, None)?;
                plan.blocks.push(BlockPlan { styled, part: None });
                continue;
            };
            if !keep_lines || (split.lead == 0 && split.tail_from >= typed.chars().count()) {
                // No line stays, but each part is still drawn as its run was.
                let set = Inline::new(&typed, math(), bl.size);
                let styled = self.styles(page, bl, &typed, &set, Some(Was { origin: o, split: &split, from: 0 }))?;
                plan.blocks.push(BlockPlan { styled, part: None });
                continue;
            }
            let stay = |keep: &mut HashMap<u32, (f32, f32)>, lines: &[crate::protocol::ParaLine], by: (f32, f32)| {
                keep.extend(lines.iter().flat_map(|l| l.objects.iter().map(move |&i| (i, by))));
            };
            stay(&mut plan.keep, &o.lines[..split.lead], (tx, ty));
            let Some(first) = o.lines.get(split.lead) else {
                // Nothing changed: every line stays, and nothing is drawn.
                let part = Part { text: String::new(), baseline: bl.baseline, continued: true, lines: Some(0) };
                plan.blocks.push(BlockPlan { styled: None, part: Some(part) });
                continue;
            };
            let rest = &typed[split.rest..];
            let set = Inline::new(rest, math(), bl.size);
            let styled = self.styles(page, bl, rest, &set, Some(Was { origin: o, split: &split, from: split.rest_char }))?;
            let continued = split.lead > 0;
            let lines = match &styled {
                Some(st) => self.lay_out_styled(&set, st, bl.wrap_width(), bl.indent, continued),
                None => Vec::new(),
            };
            let starts: Vec<usize> = lines.iter().map(|l| split.rest_char + rest[..l.start].chars().count()).collect();
            let baseline = if continued { first.baseline + ty } else { bl.baseline };
            let back = rejoins(o, &split, &starts);
            if let Some((m, j)) = back {
                let to = baseline + m as f32 * bl.size * bl.line_height;
                stay(&mut plan.keep, &o.lines[j..], (tx, to - o.lines[j].baseline));
            }
            let part = Part { text: rest.to_string(), baseline, continued, lines: back.map(|(m, _)| m) };
            plan.blocks.push(BlockPlan { styled, part: Some(part) });
        }
        Ok(plan)
    }

    /// The styles `text` (a block's, or the part of it that is drawn; `set` is it
    /// prepared) is drawn in. `None` for text with nothing to draw.
    ///
    /// A character that is still one of the paragraph's (`was`) is drawn as the text
    /// object it came from: in that object's font, size and colour, as far under or
    /// over the line as it was. A typed-in character takes the style of the one
    /// before the change. A character a font has no glyph for goes to an installed
    /// font in the same look, alone: the rest keep the font. Text with no paragraph
    /// behind it is drawn in the block's look, in the font `TextBlock.source` names
    /// where that font has the character.
    fn styles(&mut self, page: &Page, bl: &TextBlock, text: &str, set: &Inline, was: Option<Was>) -> Result<Option<Styled>, String> {
        if text.trim().is_empty() {
            return Ok(None);
        }
        let b = self.doc.lib.b();
        let count = page.object_count().max(0) as u32;
        let chars: Vec<(usize, char)> = text.char_indices().collect();
        // Characters inside `$…$` that is drawn as mathematics are no font's to draw.
        let in_math = |at: usize| set.text.spans().any(|(start, len)| at >= start && at < start + len);

        // The text object each character came from, with the line it was on.
        let run_of = |k: usize| -> Option<(u32, f32)> {
            let w = was.as_ref()?;
            let old = w.split.was(w.from + k)? as u32;
            let line = w.origin.lines.iter().rev().find(|l| l.start <= old)?;
            let run = line.runs.iter().rev().find(|r| r.start <= old)?;
            (line.objects.contains(&run.object) && run.object < count).then_some((run.object, line.baseline))
        };
        // What the page says of each of those objects, read once.
        let display = page.display_matrix();
        let tp = if was.is_some() { page.text_page().ok() } else { None };
        let mut objects: HashMap<u32, Option<(FPDF_FONT, super::extract::TextObj)>> = HashMap::new();
        let mut object = |i: u32| -> Option<FPDF_FONT> {
            objects
                .entry(i)
                .or_insert_with(|| {
                    let obj = page.object(i as i32);
                    let read = super::extract::read_text_obj(page, tp.as_ref()?, &display, i as i32, obj, false)?;
                    let font = unsafe { b.FPDFTextObj_GetFont(obj) };
                    (!font.is_null()).then_some((font, read))
                })
                .as_ref()
                .map(|(f, _)| *f)
        };
        let source = bl.source.as_ref().filter(|s| s.font == bl.font && s.object < count).and_then(|s| {
            let obj = page.object(s.object as i32);
            let font = if !obj.is_null() && unsafe { b.FPDFPageObj_GetType(obj) } == FPDF_PAGEOBJ_TEXT { unsafe { b.FPDFTextObj_GetFont(obj) } } else { std::ptr::null_mut() };
            (!font.is_null()).then_some(font)
        });

        // The font each character asks for, and the line its run was on.
        let asked: Vec<Option<(Look, FPDF_FONT, f32)>> = (0..chars.len())
            .map(|k| match run_of(k).and_then(|(o, line)| object(o).map(|f| (Look::Run(o), f, line))) {
                Some(found) => Some(found),
                None => source.map(|f| (Look::Source, f, 0.0)),
            })
            .collect();
        // Which characters each of those fonts can really draw.
        let mut wanted: HashMap<usize, std::collections::BTreeSet<char>> = HashMap::new();
        for (k, &(at, c)) in chars.iter().enumerate() {
            if let Some((_, f, _)) = asked[k]
                && !c.is_whitespace()
                && !c.is_control()
                && !in_math(at)
            {
                wanted.entry(f as usize).or_default().insert(c);
            }
        }
        let drawable: HashMap<usize, HashSet<char>> = wanted.iter().map(|(&f, set)| (f, self.covers(page, f as FPDF_FONT, set))).collect();
        // A character a font lacks may be in another copy of that font on the page.
        let mut stand_in: HashMap<(usize, char), usize> = HashMap::new();
        for (&f, set) in &wanted {
            let mut missing: std::collections::BTreeSet<char> = set.iter().copied().filter(|c| !drawable[&f].contains(c)).collect();
            if missing.is_empty() {
                continue;
            }
            for other in self.siblings(page, f as FPDF_FONT) {
                let has = self.covers(page, other, &missing);
                for c in has {
                    missing.remove(&c);
                    stand_in.insert((f, c), other as usize);
                }
                if missing.is_empty() {
                    break;
                }
            }
        }

        // Each character's look; a space goes with what is before it.
        let mut looks: Vec<(Look, f32)> = Vec::with_capacity(chars.len());
        for (k, &(at, c)) in chars.iter().enumerate() {
            let look = match asked[k] {
                _ if (c.is_whitespace() || in_math(at)) && k > 0 => looks[k - 1],
                Some((look, f, line)) if c.is_whitespace() || c.is_control() || drawable.get(&(f as usize)).is_some_and(|d| d.contains(&c)) => (look, line),
                Some((look, f, line)) => {
                    let like = if let Look::Run(o) = look { Some(o) } else { None };
                    match stand_in.get(&(f as usize, c)) {
                        Some(&other) => (Look::Sibling(like, other), line),
                        None => (Look::Installed(like), if like.is_some() { line } else { 0.0 }),
                    }
                }
                None => (Look::Installed(None), 0.0),
            };
            looks.push(look);
        }

        // One style for each look in use, with the characters an installed font is
        // asked to have.
        let mut order: Vec<Look> = Vec::new();
        let mut theirs: HashMap<Look, String> = HashMap::new();
        let mut lines_of: HashMap<Look, f32> = HashMap::new();
        for (k, &(look, line)) in looks.iter().enumerate() {
            if !theirs.contains_key(&look) {
                order.push(look);
                lines_of.insert(look, line);
            }
            let (at, c) = chars[k];
            let t = theirs.entry(look).or_default();
            if !in_math(at) {
                t.push(c);
            }
        }
        // A paragraph in one font was measured in that font (`calibrate`): its own
        // scale applies to it. One in several was measured in an installed font.
        let own_scale = if bl.source.is_some() { bl.h_scale } else { 1.0 };
        let mut styles = Vec::with_capacity(order.len());
        for look in &order {
            let read = |i: u32| objects.get(&i).and_then(|o| o.as_ref());
            let has = theirs[look].as_str();
            let has = if has.trim().is_empty() { " " } else { has };
            // The look of the block, or of the object the characters came from.
            let (size, color, drop) = match *look {
                Look::Run(o) | Look::Sibling(Some(o), _) | Look::Installed(Some(o)) => {
                    let Some((_, t)) = read(o) else { return Err("A text object of the paragraph could not be read".into()) };
                    let drop = t.baseline - lines_of[look];
                    (t.size, t.color, if drop.abs() < 0.02 * t.size { 0.0 } else { drop })
                }
                _ => (bl.size, bl.color, 0.0),
            };
            // A font of the page, or an installed one.
            let of_page = match *look {
                Look::Run(o) => read(o).map(|(f, _)| (*f, own_scale)),
                Look::Source => source.map(|f| (f, bl.h_scale)),
                Look::Sibling(like, f) => Some((f as FPDF_FONT, if like.is_some() { own_scale } else { bl.h_scale })),
                Look::Installed(_) => None,
            };
            let style = match of_page {
                Some((font, hs)) => {
                    // Words are set apart by hand when the font has no space to set between them.
                    let gap = (has.contains(' ') && !self.has_space(page, font, has)).then_some(WORD_GAP);
                    Style { font, metrics: Metrics::Pdf(font), size, color, drop, hs, gap }
                }
                None => {
                    // An installed font as near the run's as there is: its weight and slant.
                    let spec = match *look {
                        Look::Installed(Some(o)) => read(o).map(|(_, t)| self.fonts.resolve_display(&t.font_spec, t.font_flags, has)),
                        _ => None,
                    };
                    let (font, metrics) = self.font_for(spec.as_ref().unwrap_or(&bl.font), has)?;
                    // Standing in for a font of the page, it is set as tall as that font.
                    let stands_for = match *look {
                        Look::Installed(Some(o)) => read(o).map(|(f, _)| *f),
                        _ => source,
                    };
                    let size = size * stands_for.map_or(1.0, |of| self.stand_in_scale(of, font));
                    Style { font, metrics, size, color, drop, hs: bl.h_scale, gap: None }
                }
            };
            styles.push(style);
        }
        let mut runs: Vec<(usize, usize)> = Vec::new();
        for (k, (look, _)) in looks.iter().enumerate() {
            let style = order.iter().position(|l| l == look).unwrap_or(0);
            if runs.last().is_none_or(|&(_, last)| last != style) {
                runs.push((chars[k].0, style));
            }
        }
        if let Some(first) = runs.first_mut() {
            first.0 = 0;
        }
        Ok(Some(Styled { styles, runs }))
    }

    /// The characters of `chars` that `font` (a font of the page) can write and draw.
    ///
    /// A subset embedded in the file often lacks characters the document never used,
    /// and keeps the whole /ToUnicode of the font it was cut from: so each character
    /// must draw a glyph that is not the font's .notdef (what a code with no glyph
    /// draws; U+E000, a private-use character, gets it), and written into a probe
    /// text object it must read back the same.
    fn covers(&self, page: &Page, font: FPDF_FONT, chars: &std::collections::BTreeSet<char>) -> HashSet<char> {
        let b = self.doc.lib.b();
        let notdef = glyph_outline(b, font, '\u{E000}');
        let drawn: Vec<char> = chars
            .iter()
            .copied()
            .filter(|&c| glyph_outline(b, font, c).is_some_and(|g| !g.is_empty() && Some(&g) != notdef.as_ref()))
            .collect();
        if drawn.is_empty() {
            return HashSet::new();
        }
        if self.reads(page, font, &drawn.iter().collect::<String>()) {
            return drawn.into_iter().collect();
        }
        // Some of them do not read back: find which, one by one.
        drawn.into_iter().filter(|c| self.reads(page, font, &c.to_string())).collect()
    }

    /// The other fonts on `page` that are `font` under another tag: the same font
    /// embedded again, often as a subset with other glyphs.
    fn siblings(&self, page: &Page, font: FPDF_FONT) -> Vec<FPDF_FONT> {
        let b = self.doc.lib.b();
        let name_of = |f: FPDF_FONT| read_cstr(|buf, len| unsafe { b.FPDFFont_GetBaseFontName(f, buf, len) });
        let name = name_of(font);
        let wanted = base_font_name(&name);
        let mut out: Vec<FPDF_FONT> = Vec::new();
        if wanted.is_empty() {
            return out;
        }
        for i in 0..page.object_count().clamp(0, MAX_FONT_SCAN) {
            let obj = page.object(i);
            if obj.is_null() || unsafe { b.FPDFPageObj_GetType(obj) } != FPDF_PAGEOBJ_TEXT {
                continue;
            }
            let f = unsafe { b.FPDFTextObj_GetFont(obj) };
            if f.is_null() || f == font || out.contains(&f) || base_font_name(&name_of(f)) != wanted {
                continue;
            }
            out.push(f);
            if out.len() == MAX_SIBLING_FONTS {
                break;
            }
        }
        out
    }

    /// How much larger `with` is set when it stands in for `of`, a font of the page
    /// that lacks a character: so that its letters are as tall as the letters
    /// around them (`height_scale`). Two fonts at one size can differ by a tenth.
    fn stand_in_scale(&self, of: FPDF_FONT, with: FPDF_FONT) -> f32 {
        let b = self.doc.lib.b();
        let height = |f: FPDF_FONT, c: char| {
            let g = glyph_outline(b, f, c)?;
            let (lo, hi) = g.iter().fold((f32::MAX, f32::MIN), |(lo, hi), p| (lo.min(p.2), hi.max(p.2)));
            (hi > lo).then_some(hi - lo)
        };
        // A letter the original has no glyph for draws its .notdef: no measure of it.
        let notdef = glyph_outline(b, of, '\u{E000}');
        let pairs: Vec<(f32, f32)> = HEIGHT_SAMPLES
            .chars()
            .filter(|&c| glyph_outline(b, of, c).is_some_and(|g| Some(&g) != notdef.as_ref()))
            .filter_map(|c| Some((height(of, c)?, height(with, c)?)))
            .take(MAX_HEIGHT_SAMPLES)
            .collect();
        height_scale(&pairs)
    }

    /// Whether `font` sets a space between words: `text` (which it can write) reads
    /// back with its spaces when written with it. A font with no space glyph (TeX
    /// sets each word in its place) writes one of no width, and the words read as one.
    fn has_space(&self, page: &Page, font: FPDF_FONT, text: &str) -> bool {
        let Some(c) = text.chars().find(|c| !c.is_whitespace()) else { return true };
        let mut width = 0f32;
        let wide = unsafe { self.doc.lib.b().FPDFFont_GetGlyphWidth(font, ' ' as u32, 12.0, &mut width) } != 0 && width > 0.0;
        wide && self.reads(page, font, &format!("{c} {c}"))
    }

    /// How wide `t` is in `style`, before its horizontal scale.
    fn width_in(&self, style: &Style, t: &str) -> f32 {
        match style.gap {
            None => self.measure(&style.metrics, style.size, t),
            Some(gap) => t.split(' ').map(|w| self.measure(&style.metrics, style.size, w)).sum::<f32>() + t.matches(' ').count() as f32 * gap * style.size,
        }
    }

    /// Whether `text`, written with `font` into a probe text object on `page`, reads
    /// back as it was written.
    fn reads(&self, page: &Page, font: FPDF_FONT, text: &str) -> bool {
        let b = self.doc.lib.b();
        unsafe {
            let t = b.FPDFPageObj_CreateTextObj(self.doc.h, font, 12.0);
            if t.is_null() {
                return false;
            }
            let wide = to_wide(text);
            let got = if b.FPDFText_SetText(t, wide.as_ptr()) != 0 {
                b.FPDFPage_InsertObject(page.h, t);
                let got = page.text_page().ok().map(|tp| read_utf16(|buf, len| b.FPDFTextObj_GetText(t, tp.h, buf, len)));
                b.FPDFPage_RemoveObject(page.h, t);
                got
            } else {
                None
            };
            b.FPDFPageObj_Destroy(t);
            got.is_some_and(|g| reads_back(text, &g))
        }
    }

    /// How wide `s` is, a piece of `set`'s prepared text that starts at byte `at` of
    /// it: each part measured in the style it is drawn in.
    fn measure_styled(&self, set: &Inline, st: &Styled, at: usize, s: &str) -> f32 {
        let mut width = 0.0;
        for (style, piece) in styled_pieces(set, st, at, s) {
            let style = &st.styles[style];
            width += inline::measure(piece, &set.widths, &mut |t| self.width_in(style, t) * style.hs);
        }
        width
    }

    /// Lines of prepared text in its styles, their starts as offsets into the text
    /// it was made from.
    fn lay_out_styled(&self, set: &Inline, st: &Styled, width: Option<f32>, indent: f32, continued: bool) -> Vec<LaidLine> {
        let mut measure = |at: usize, s: &str| self.measure_styled(set, st, at, s);
        let mut lines = layout_from(&set.text.text, width, indent, continued, &mut measure);
        for l in &mut lines {
            l.start = set.text.original(l.start);
        }
        lines
    }

    /// Whether the lines of `o` can stand for lines of a block: each object of them
    /// is a text object of the page that the edits remove, and is in no other line
    /// or block (`shared`: the objects more than one block came from).
    fn lines_can_stay(&self, page: &Page, o: &Origin, removed: &HashSet<u32>, shared: &HashSet<u32>, kept: &HashMap<u32, (f32, f32)>) -> bool {
        let b = self.doc.lib.b();
        let count = page.object_count().max(0) as u32;
        let mut seen = HashSet::new();
        !o.lines.is_empty()
            && o.lines.iter().flat_map(|l| &l.objects).all(|&i| {
                i < count
                    && removed.contains(&i)
                    && !shared.contains(&i)
                    && !kept.contains_key(&i)
                    && seen.insert(i)
                    && unsafe { b.FPDFPageObj_GetType(page.object(i as i32)) } == FPDF_PAGEOBJ_TEXT
            })
    }

    /// Applies edits as `plan` (made for this page and these edits) has them.
    pub fn apply_planned(&mut self, page: &Page, edits: &PageEdits, plan: &EditPlan, remove_objects: bool) -> Result<bool, String> {
        edits.validate()?;
        let b = self.doc.lib.b();
        let display = page.display_matrix();
        let inv = display.invert().ok_or("Page has an invalid size")?;

        // Comments first: their indices refer to the original page, before removals.
        let shown = page.display_size();
        annots::apply_changes(page, &display, shown, &edits.changed_annots)?;

        // Collect handles first: removing shifts the indices of later objects.
        let count = page.object_count().max(0) as u32;
        let mut indices = plan.removed(page, edits);
        if !remove_objects {
            indices.clear();
        }
        let objs: Vec<FPDF_PAGEOBJECT> = indices.iter().map(|&i| page.object(i as i32)).collect();

        // Pictures replaced in place, in renders and in saves that fall back to PDFium
        // (other saves swap them in the content bytes, see `content.rs`): the image
        // object keeps its place in the drawing order and its clipping.
        let mut replaced: Vec<(FPDF_PAGEOBJECT, std::sync::Arc<Picture>)> = Vec::new();
        if remove_objects {
            for r in &edits.replaced_images {
                let obj = if r.index < count { page.object(r.index as i32) } else { std::ptr::null_mut() };
                if obj.is_null() || unsafe { b.FPDFPageObj_GetType(obj) } != FPDF_PAGEOBJ_IMAGE {
                    continue;
                }
                let pic = self.pictures.and_then(|p| p.get(&r.image)).ok_or(crate::protocol::IMAGE_NOT_LOADED)?;
                replaced.push((obj, pic.clone()));
            }
        }
        for (obj, pic) in &replaced {
            self.replace_image(page, *obj, pic)?;
        }

        // Objects moved as they are, in renders and in saves that fall back to PDFium
        // (other saves move them in the content bytes, see `content.rs`). The clip an
        // object is drawn under moves with it, so it is never cut off.
        let mut moved = 0;
        if remove_objects {
            for m in page_moves(page, edits, plan) {
                let obj = page.object(m.index as i32);
                if obj.is_null() {
                    continue;
                }
                unsafe {
                    b.FPDFPageObj_Transform(obj, 1.0, 0.0, 0.0, 1.0, m.dx as f64, m.dy as f64);
                    b.FPDFPageObj_TransformClipPath(obj, 1.0, 0.0, 0.0, 1.0, m.dx as f64, m.dy as f64);
                }
                moved += 1;
            }
        }

        // Blocks are drawn before the objects they replace are removed: a block may
        // write with the font of one of them (`source_font`), which lives only as long
        // as some object uses it. Object indices refer to the original page, so every
        // block's font was found (`plan`) before anything is added.
        for (block, how) in edits.blocks.iter().zip(&plan.blocks) {
            self.draw_block(page, &inv, block, how.styled.as_ref(), how.part.as_ref())?;
        }
        for eq in &edits.equations {
            self.draw_equation(page, &inv, eq)?;
        }

        for obj in &objs {
            if !obj.is_null() && unsafe { b.FPDFPage_RemoveObject(page.h, *obj) } != 0 {
                unsafe { b.FPDFPageObj_Destroy(*obj) };
            }
        }

        let annot_count = unsafe { b.FPDFPage_GetAnnotCount(page.h) }.max(0) as u32;
        let mut annots: Vec<u32> = edits.removed_annots.iter().copied().filter(|&i| i < annot_count).collect();
        annots.sort_unstable_by(|a, b| b.cmp(a));
        annots.dedup();
        for i in annots {
            unsafe { b.FPDFPage_RemoveAnnot(page.h, i as c_int) };
        }
        // Annotations live in /Annots, not in the content stream, so they never make
        // the page content need regenerating.
        annots::add(page, &inv, shown, &edits.annotations)?;

        Ok(!objs.is_empty() || !edits.blocks.is_empty() || !replaced.is_empty() || !edits.equations.is_empty() || moved > 0)
    }

    /// Draws an equation: one filled path object per part (glyph or rule), each
    /// tagged `/NQEquation` with the equation's id; the first part also keeps the
    /// LaTeX, size and box, so `extract` can offer it for editing again.
    fn draw_equation(&self, page: &Page, inv: &Matrix, eq: &Equation) -> Result<(), String> {
        eq.validate()?;
        let b = self.doc.lib.b();
        let to_page = |x: f32, y: f32| inv.apply(eq.x + x * eq.size, eq.y + y * eq.size);
        let (l, bt, r, t) = inv.apply_rect(eq.x, eq.y + eq.height * eq.size, eq.x + eq.width * eq.size, eq.y);
        let mut first = true;
        for ops in equation_parts(&eq.cmds) {
            let Some(&(0, start)) = ops.first() else { continue };
            unsafe {
                let (x, y) = to_page(start[0], start[1]);
                let path = b.FPDFPageObj_CreateNewPath(x, y);
                if path.is_null() {
                    return Err("Could not draw the equation".into());
                }
                for (op, a) in &ops[1..] {
                    match op {
                        0 => {
                            let (x, y) = to_page(a[0], a[1]);
                            b.FPDFPath_MoveTo(path, x, y);
                        }
                        1 => {
                            let (x, y) = to_page(a[0], a[1]);
                            b.FPDFPath_LineTo(path, x, y);
                        }
                        2 => {
                            let (x1, y1) = to_page(a[0], a[1]);
                            let (x2, y2) = to_page(a[2], a[3]);
                            let (x3, y3) = to_page(a[4], a[5]);
                            b.FPDFPath_BezierTo(path, x1, y1, x2, y2, x3, y3);
                        }
                        _ => {
                            b.FPDFPath_Close(path);
                        }
                    }
                }
                b.FPDFPath_SetDrawMode(path, FPDF_FILLMODE_WINDING, 0);
                b.FPDFPageObj_SetFillColor(path, eq.color[0] as c_uint, eq.color[1] as c_uint, eq.color[2] as c_uint, 255);
                let mark = b.FPDFPageObj_AddMark(path, EQUATION_MARK);
                if !mark.is_null() {
                    b.FPDFPageObjMark_SetStringParam(self.doc.h, path, mark, "Id", &eq.id);
                    if first {
                        b.FPDFPageObjMark_SetStringParam(self.doc.h, path, mark, "Latex", &encode_latex(&eq.latex));
                        b.FPDFPageObjMark_SetStringParam(self.doc.h, path, mark, "Size", &eq.size.to_string());
                        b.FPDFPageObjMark_SetStringParam(self.doc.h, path, mark, "Box", &format!("{l} {bt} {r} {t}"));
                    }
                }
                b.FPDFPage_InsertObject(page.h, path);
            }
            first = false;
        }
        Ok(())
    }

    /// Puts `pic` into an image object of `page`, fitted inside the object's box.
    fn replace_image(&self, page: &Page, obj: FPDF_PAGEOBJECT, pic: &Picture) -> Result<(), String> {
        let b = self.doc.lib.b();
        let old = obj_matrix(b, obj).ok_or("The picture has no position")?;
        let format = if pic.opaque { FPDF_BITMAP_BGRX } else { FPDF_BITMAP_BGRA };
        // Native PDFium reads the pixels in place through a mutable pointer.
        #[cfg_attr(target_arch = "wasm32", allow(unused_mut))]
        let mut px = pic.bgra();
        unsafe {
            #[cfg(not(target_arch = "wasm32"))]
            let bmp = {
                let bmp = b.FPDFBitmap_CreateEx(
                    pic.width as c_int,
                    pic.height as c_int,
                    format,
                    px.as_mut_ptr() as *mut std::ffi::c_void,
                    (pic.width * 4) as c_int,
                );
                if bmp.is_null() {
                    return Err("Could not allocate the picture".into());
                }
                bmp
            };
            // In a browser PDFium can't read our heap: it owns the bitmap and the
            // pixels are copied into it.
            #[cfg(target_arch = "wasm32")]
            let bmp = {
                let _ = format;
                let bmp = b.FPDFBitmap_Create(pic.width as c_int, pic.height as c_int, if pic.opaque { 0 } else { 1 });
                if bmp.is_null() {
                    return Err("Could not allocate the picture".into());
                }
                if b.FPDFBitmap_GetStride(bmp) != (pic.width * 4) as c_int || !b.FPDFBitmap_SetBuffer(bmp, &px) {
                    b.FPDFBitmap_Destroy(bmp);
                    return Err("Could not allocate the picture".into());
                }
                bmp
            };
            #[cfg(not(target_arch = "wasm32"))]
            let ok = {
                let mut page_h = page.h;
                b.FPDFImageObj_SetBitmap(&mut page_h, 1, obj, bmp)
            };
            // Nor can it read a list of pages from our heap. The list only names pages
            // whose cached copy of the picture to drop, and this page has none: it is
            // a copy that has not been drawn yet.
            #[cfg(target_arch = "wasm32")]
            let ok = b.FPDFImageObj_SetBitmap(std::ptr::null_mut(), 0, obj, bmp);
            b.FPDFBitmap_Destroy(bmp);
            if ok == 0 {
                return Err("Could not replace the picture".into());
            }
            let m: FS_MATRIX = picture::fit(&old, pic.width, pic.height).then(&old).into();
            b.FPDFPageObj_SetMatrix(obj, &m);
        }
        Ok(())
    }

    /// Draws a block in the styles `plan` found for it. `part`: the part of it to
    /// draw, when lines of the file stand for the rest.
    fn draw_block(&self, page: &Page, inv: &Matrix, block: &TextBlock, styled: Option<&Styled>, part: Option<&Part>) -> Result<(), String> {
        let typed = match part {
            Some(p) => p.text.clone(),
            None => block.text.replace("\r\n", "\n").replace('\r', "\n"),
        };
        let Some(st) = styled.filter(|_| !typed.trim().is_empty()) else { return Ok(()) };
        let continued = part.is_some_and(|p| p.continued);
        let first_baseline = part.map_or(block.baseline, |p| p.baseline);
        let drawn_lines = part.and_then(|p| p.lines).unwrap_or(usize::MAX);
        // Each `$…$` with outlines is one character from here on, as wide as they are.
        let set = Inline::new(&typed, block.math.iter().map(|m| (m.latex.as_str(), m.width)), block.size);
        let text = set.text.text.as_str();
        let size = block.size;
        let line_step = size * block.line_height;

        // The runs of each line: where it starts across the page, the line, where its
        // text starts in the prepared text, and the text.
        let mut runs: Vec<(f32, usize, usize, String)> = Vec::new();
        // The runs as what is drawn: text in a style, or the nth piece of mathematics.
        let mut drawn: Vec<(f32, usize, Result<(usize, String), usize>)> = Vec::new();
        let mut measure = |at: usize, s: &str| self.measure_styled(&set, st, at, s);
        // A line that does not wrap is aligned in a box the app took from what is
        // seen of the original (a cell's ink), so it is placed by its own ink: the
        // room after its last character does not count as part of it.
        let by_ink = block.no_wrap && block.width.is_some();
        let seen = |line: &LaidLine| {
            let Some((last, _)) = line.text.char_indices().rev().find(|(_, c)| !c.is_whitespace()).filter(|_| by_ink) else { return line.width };
            let style = &st.styles[st.at(set.text.original(line.start + last))];
            line.width - right_bearing(self.doc.lib.b(), style.font, style.size, &line.text) * style.hs
        };
        let lines = layout_from(text, block.wrap_width(), block.indent, continued, &mut measure);
        // Text that carries on from kept lines does not start with a paragraph's first line.
        let indent_of = |i: usize| if starts_paragraph(text, &lines, i) && !(continued && i == 0) { block.indent } else { 0.0 };
        let widest = lines.iter().enumerate().map(|(i, l)| l.width + indent_of(i)).fold(0.0, f32::max);
        let box_width = block.width.unwrap_or(widest);
        for (i, line) in lines.iter().enumerate().take(drawn_lines) {
            if line.text.is_empty() {
                continue;
            }
            let indent = indent_of(i);
            let left = block.x + indent;
            let avail = box_width - indent;
            let last_line = i + 1 == lines.len();
            let last_of_paragraph = last_line || starts_paragraph(text, &lines, i + 1);
            let justify = block.align == Align::Justify && block.wrap_width().is_some() && (!last_of_paragraph || (last_line && block.continues));
            if justify {
                // Words, or for CJK text without spaces the pieces it may break
                // into, so the extra width goes between characters. Each with
                // where it starts in the line.
                let mut words: Vec<(usize, &str)> = Vec::new();
                let mut at = 0;
                for w in line.text.split(' ') {
                    if !w.is_empty() {
                        words.push((at, w));
                    }
                    at += w.len() + 1;
                }
                if words.len() == 1 && line.text.chars().any(is_cjk) {
                    let (mut at, word) = words[0];
                    words = break_tokens(word)
                        .into_iter()
                        .map(|t| {
                            let here = at;
                            at += t.len();
                            (here, t)
                        })
                        .collect();
                }
                if words.len() > 1 {
                    let widths: Vec<f32> = words.iter().map(|&(at, w)| measure(line.start + at, w)).collect();
                    let gap = (avail - widths.iter().sum::<f32>()) / (words.len() - 1) as f32;
                    // A nearly empty line would be stretched absurdly: leave it ragged.
                    // (Gaps above one em would also read as column breaks on extraction.)
                    if gap > 0.0 && gap < size * 1.15 {
                        let mut x = left;
                        for (&(at, w), ww) in words.iter().zip(&widths) {
                            runs.push((x, i, line.start + at, w.to_string()));
                            x += ww + gap;
                        }
                        continue;
                    }
                }
            }
            let x = match block.align {
                Align::Left | Align::Justify => left,
                Align::Center => left + (avail - seen(line)) / 2.0,
                Align::Right => left + avail - seen(line),
            };
            runs.push((x, i, line.start, line.text.clone()));
        }
        for (x, i, start, t) in runs {
            let mut x = x;
            for (style, piece) in styled_pieces(&set, st, start, &t) {
                let look = &st.styles[style];
                for part in inline::pieces(piece) {
                    match part {
                        // In a font with no space, each word is set where it goes.
                        inline::Piece::Text(s) if look.gap.is_some() => {
                            for (n, word) in s.split(' ').enumerate() {
                                if n > 0 {
                                    x += look.gap.unwrap_or(0.0) * look.size * look.hs;
                                }
                                if !word.is_empty() {
                                    drawn.push((x, i, Ok((style, word.to_string()))));
                                    x += self.measure(&look.metrics, look.size, word) * look.hs;
                                }
                            }
                        }
                        inline::Piece::Text(s) => {
                            drawn.push((x, i, Ok((style, s.to_string()))));
                            x += self.measure(&look.metrics, look.size, s) * look.hs;
                        }
                        inline::Piece::Math(n) => {
                            drawn.push((x, i, Err(n)));
                            x += set.widths.get(n).copied().unwrap_or(0.0);
                        }
                    }
                }
            }
        }
        for (x, i, what) in drawn {
            let y = first_baseline + i as f32 * line_step;
            match what {
                Ok((style, t)) => {
                    let look = &st.styles[style];
                    let scale = Matrix::new(look.hs, 0.0, 0.0, 1.0, 0.0, 0.0);
                    let m = scale.then(&Matrix::glyph_to_display(x, y + look.drop, 0.0)).then(inv);
                    self.add_run(page, look.font, look.size, &t, m, look.color, 255)?;
                }
                Err(n) => {
                    let Some(math) = set.text.math.get(n).and_then(|&k| block.math.get(k)) else { continue };
                    self.draw_inline(page, inv, block, n, math, x, y)?;
                }
            }
        }
        Ok(())
    }

    /// Draws one piece of a block's mathematics with its baseline on the line's, as
    /// an equation of its own: the block's nth, in the block's size and colour.
    #[allow(clippy::too_many_arguments)]
    fn draw_inline(&self, page: &Page, inv: &Matrix, block: &TextBlock, n: usize, math: &InlineMath, x: f32, baseline: f32) -> Result<(), String> {
        let id: String = block.id.chars().take(100).collect();
        let eq = Equation {
            id: format!("{id}~{n}"),
            latex: math.latex.clone(),
            x,
            y: baseline - math.baseline * block.size,
            size: block.size,
            color: block.color,
            width: math.width,
            height: math.height,
            cmds: math.cmds.clone(),
        };
        // An equation's size has narrower limits than a block's: past them the
        // mathematics is left out, and its room stays.
        if eq.validate().is_err() {
            return Ok(());
        }
        self.draw_equation(page, inv, &eq)
    }

    /// Draws a watermark centred on the page and tags it as a PDF watermark artifact,
    /// so it can be found (and removed) later.
    pub fn draw_watermark(&mut self, page: &Page, wm: &Watermark) -> Result<(), String> {
        wm.validate()?;
        let b = self.doc.lib.b();
        // Upright on the page as shown (`page.size()` is that size too).
        let display = page.shown_matrix();
        let inv = display.invert().ok_or("Page has an invalid size")?;
        let (pw, ph) = page.size();
        let text = wm.text.replace(['\r', '\n'], " ");
        let (font, mut metrics) = self.font_for(&wm.font, &text)?;
        let w = self.measure(&mut metrics, wm.size, &text);
        let (s, c) = wm.angle.to_radians().sin_cos();
        let cap = 0.35 * wm.size;
        let dx = c * w / 2.0 - s * cap;
        let dy = -s * w / 2.0 - c * cap;
        let m = Matrix::glyph_to_display(pw / 2.0 - dx, ph / 2.0 - dy, wm.angle).then(&inv);
        let alpha = (wm.opacity.clamp(0.0, 1.0) * 255.0).round() as u8;
        let obj = self.add_run(page, font, wm.size, &text, m, wm.color, alpha)?;
        unsafe {
            let mark = b.FPDFPageObj_AddMark(obj, "Artifact");
            if !mark.is_null() {
                b.FPDFPageObjMark_SetStringParam(self.doc.h, obj, mark, "Type", "Pagination");
                b.FPDFPageObjMark_SetStringParam(self.doc.h, obj, mark, "Subtype", "Watermark");
            }
        }
        Ok(())
    }
}

/// Removes annotations that can run code, launch files or carry embedded content.
/// Returns how many were removed.
pub fn sanitize_page(doc: &Doc, page: &Page) -> u32 {
    let b = doc.lib.b();
    let n = unsafe { b.FPDFPage_GetAnnotCount(page.h) }.clamp(0, 100_000);
    let mut removed = 0;
    for i in (0..n).rev() {
        let a = unsafe { b.FPDFPage_GetAnnot(page.h, i) };
        if a.is_null() {
            continue;
        }
        let subtype = unsafe { b.FPDFAnnot_GetSubtype(a) };
        let remove = match subtype {
            FPDF_ANNOT_FILEATTACHMENT | FPDF_ANNOT_SOUND | FPDF_ANNOT_MOVIE | FPDF_ANNOT_SCREEN
            | FPDF_ANNOT_RICHMEDIA | FPDF_ANNOT_THREED => true,
            FPDF_ANNOT_LINK => unsafe {
                let link = b.FPDFAnnot_GetLink(a);
                let action = if link.is_null() { std::ptr::null_mut() } else { b.FPDFLink_GetAction(link) };
                if action.is_null() {
                    false
                } else {
                    match b.FPDFAction_GetType(action) {
                        PDFACTION_GOTO => false,
                        PDFACTION_URI => !uri_is_safe(doc, action),
                        // JavaScript, Launch, remote/embedded GoTo and anything unknown.
                        _ => true,
                    }
                }
            },
            _ => false,
        };
        unsafe { b.FPDFPage_CloseAnnot(a) };
        if remove && unsafe { b.FPDFPage_RemoveAnnot(page.h, i) } != 0 {
            removed += 1;
        }
    }
    removed
}

fn uri_is_safe(doc: &Doc, action: pdfium_render::prelude::FPDF_ACTION) -> bool {
    let b = doc.lib.b();
    let needed = unsafe { b.FPDFAction_GetURIPath(doc.h, action, std::ptr::null_mut(), 0) } as usize;
    if needed == 0 || needed > 64 * 1024 {
        return false;
    }
    let mut buf = vec![0u8; needed];
    unsafe {
        b.FPDFAction_GetURIPath(doc.h, action, buf.as_mut_ptr() as *mut _, needed as c_ulong)
    };
    let uri = String::from_utf8_lossy(&buf).trim_end_matches('\0').trim().to_ascii_lowercase();
    uri.starts_with("http://") || uri.starts_with("https://") || uri.starts_with("mailto:")
}

// ---------- rendering ----------

pub fn render_size(page_w: f32, page_h: f32, width: i32) -> (i32, i32) {
    let mut w = width.clamp(16, MAX_RENDER_WIDTH);
    let aspect = if page_w > 0.0 { page_h / page_w } else { 1.414 };
    let mut h = (w as f32 * aspect).round() as i32;
    if h > MAX_RENDER_HEIGHT {
        h = MAX_RENDER_HEIGHT;
        w = ((h as f32 / aspect).round() as i32).max(1);
    }
    (w.max(1), h.max(1))
}

/// Drops the alpha channel in place, so a large page needs one pixel buffer, not two.
fn rgba_to_rgb(mut px: Vec<u8>) -> Vec<u8> {
    let n = px.len() / 4;
    for i in 0..n {
        let (s, d) = (i * 4, i * 3);
        px[d] = px[s];
        px[d + 1] = px[s + 1];
        px[d + 2] = px[s + 2];
    }
    px.truncate(n * 3);
    px
}

fn encode(rgba: Vec<u8>, w: i32, h: i32, format: ImageFormat) -> Result<Vec<u8>, String> {
    let rgb = rgba_to_rgb(rgba);
    let mut out = Cursor::new(Vec::with_capacity(rgb.len() / 8));
    let res = match format {
        ImageFormat::Jpeg => JpegEncoder::new_with_quality(&mut out, 85).write_image(
            &rgb,
            w as u32,
            h as u32,
            ExtendedColorType::Rgb8,
        ),
        ImageFormat::Png => PngEncoder::new_with_quality(&mut out, CompressionType::Fast, FilterType::Sub)
            .write_image(&rgb, w as u32, h as u32, ExtendedColorType::Rgb8),
    };
    drop(rgb);
    res.map_err(|e| format!("Could not encode the page image: {e}"))?;
    Ok(out.into_inner())
}

fn render_loaded(
    page: &Page,
    width: i32,
    extra_quarter_turns: i32,
    format: ImageFormat,
    widgets: Option<&Widgets>,
) -> Result<Vec<u8>, String> {
    let (mut pw, mut ph) = page.size();
    if extra_quarter_turns.rem_euclid(2) == 1 {
        std::mem::swap(&mut pw, &mut ph);
    }
    let (w, h) = render_size(pw, ph, width);
    let rgba = page.render_rgba(w, h, extra_quarter_turns, widgets)?;
    encode(rgba, w, h, format)
}

#[allow(clippy::too_many_arguments)]
pub fn render(
    lib: &Lib,
    src: &Doc,
    page_index: i32,
    width: i32,
    format: ImageFormat,
    rotation: i32,
    edits: Option<&PageEdits>,
    watermark: Option<&Watermark>,
    fonts: &mut Fonts,
    pictures: &Pictures,
) -> Result<Vec<u8>, String> {
    let quarter = rotation.rem_euclid(360) / 90;
    // Form fields are drawn from the source, or from a copy of it with the new values
    // filled in: PDFium's page render leaves fields out, and a scratch copy of the
    // page has lost its form.
    let filled = match edits.filter(|e| !e.fields.is_empty()) {
        Some(e) => {
            let filled = forms::Filled::new(src)?;
            filled.apply(page_index, &e.fields)?;
            Some(filled)
        }
        None => None,
    };
    let form_src = filled.as_ref().map_or(src, |f| f.doc());
    let edits = edits.filter(|e| !e.page_is_unchanged());
    if edits.is_none() && watermark.is_none() {
        let fp = forms::FormPage::open(form_src, page_index)?;
        return render_loaded(&fp.page, width, quarter, format, fp.widgets(quarter).as_ref());
    }

    let scratch = Doc::new_empty(lib)?;
    scratch.import_pages(src, &[page_index])?;
    let page = scratch.page(0)?;
    {
        let mut writer = Writer::new(&scratch, fonts).with_pictures(pictures);
        if let Some(e) = edits {
            writer.apply_edits(&page, e)?;
        }
        if quarter != 0 {
            page.set_rotation(page.rotation() + quarter);
        }
        if let Some(wm) = watermark {
            writer.draw_watermark(&page, wm)?;
        }
    }
    let fp = match form_src.form() {
        Some(_) => Some(forms::FormPage::open(form_src, page_index)?),
        None => None,
    };
    // The scratch page is already turned; the fields' page is turned to match.
    let widgets = fp.as_ref().and_then(|fp| fp.widgets(quarter));
    render_loaded(&page, width, 0, format, widgets.as_ref())
}

// ---------- saving ----------

/// The saved document, plus warnings for the user.
pub struct Saved {
    pub bytes: Vec<u8>,
    pub warnings: Vec<String>,
}

pub fn save(
    lib: &Lib,
    docs: &HashMap<DocId, Doc>,
    pages: &[OutputPage],
    watermark: Option<&Watermark>,
    sanitize: bool,
    fonts: &mut Fonts,
    pictures: &Pictures,
) -> Result<Saved, String> {
    if pages.is_empty() {
        return Err("There are no pages to save.".into());
    }
    if pages.len() > MAX_OUTPUT_PAGES {
        return Err("Too many pages.".into());
    }
    if let Some(wm) = watermark {
        wm.validate()?;
    }

    // Removed objects are cut out of the saved content bytes, leaving the rest of the
    // page byte-for-byte as it was (see `content.rs`). Pages where that cannot be done
    // safely fall back to PDFium removing them, which may disturb the page's layout.
    let mut fallback: HashSet<usize> = HashSet::new();
    // Fonts embedded whole for new text are cut down to the glyphs used (`subset.rs`).
    // Last, the form is put back (`forms.rs`): PDFium's page copy leaves it behind.
    let finish = |bytes: Vec<u8>, embedded: &[std::sync::Arc<Vec<u8>>], fallback: &HashSet<usize>, form: &forms::Plan| {
        let files: Vec<&[u8]> = embedded.iter().map(|d| d.as_slice()).collect();
        let bytes = if files.is_empty() { bytes } else { subset::subset_checked(lib, bytes, &files, pages.len()) };
        let (bytes, form_warning) = forms::restore_checked(lib, bytes, form, pages.len());
        let mut warnings = fallback_warnings(fallback);
        warnings.extend(form_warning);
        Saved { bytes, warnings }
    };
    // Before that, a page that kept lines of edited paragraphs (`Writer::plan`) is
    // built once more with those paragraphs drawn whole: a kept line that has to
    // move may be one the content bytes cannot move.
    let mut whole: HashSet<usize> = HashSet::new();
    for _ in 0..3 {
        let Built { bytes, removals, embedded, form } = build(lib, docs, pages, watermark, sanitize, fonts, pictures, &fallback, &whole)?;
        if removals.is_empty() {
            return Ok(finish(bytes, &embedded, &fallback, &form));
        }
        match content::apply_removals(&bytes, &removals) {
            Ok(bytes) => {
                // The result must still open in PDFium.
                let check = Doc::load(lib, bytes.clone()).map_err(|e| format!("The edited file failed a check: {e}"))?;
                if check.page_count() as usize != pages.len() {
                    return Err("The edited file failed a check: page count changed.".into());
                }
                return Ok(finish(bytes, &embedded, &fallback, &form));
            }
            Err(content::RemovalError::Pages(failed)) => {
                for page in failed {
                    let kept_lines = pages[page].edits.as_ref().is_some_and(|e| e.blocks.iter().any(|b| b.origin.is_some()));
                    if !(kept_lines && whole.insert(page)) {
                        fallback.insert(page);
                    }
                }
            }
            Err(content::RemovalError::Document(_)) => fallback.extend(removals.iter().map(|r| r.page)),
        }
    }
    Err("Could not save the edited pages.".into())
}

fn fallback_warnings(pages: &HashSet<usize>) -> Vec<String> {
    if pages.is_empty() {
        return Vec::new();
    }
    let mut list: Vec<usize> = pages.iter().map(|p| p + 1).collect();
    list.sort_unstable();
    let list: Vec<String> = list.iter().map(|n| n.to_string()).collect();
    let what = if list.len() == 1 { "page" } else { "pages" };
    vec![format!("NovaQuire rebuilt {what} {}. Check the layout.", list.join(", "))]
}

/// The objects that move on `page` (a copy of the original page), each once and by a
/// distance in page space: the ones `e` moves (one that is removed is left out, and
/// the first move that names an object counts), and the lines `plan` keeps of
/// paragraphs that were edited, which move with their block and with the text
/// drawn above them.
fn page_moves(page: &Page, e: &PageEdits, plan: &EditPlan) -> Vec<content::Move> {
    let Some(inv) = page.display_matrix().invert() else { return Vec::new() };
    let count = page.object_count().max(0) as u32;
    let mut seen: HashSet<u32> = e.removed_objects.iter().copied().filter(|i| !plan.keep.contains_key(i)).collect();
    let mut by: std::collections::BTreeMap<u32, (f32, f32)> = std::collections::BTreeMap::new();
    for m in &e.moved_objects {
        by.extend(m.indices.iter().filter(|&&i| i < count && seen.insert(i)).map(|&i| (i, (m.dx, m.dy))));
    }
    for (&i, &(dx, dy)) in plan.keep.iter().filter(|(i, _)| **i < count) {
        let at = by.entry(i).or_default();
        *at = (at.0 + dx, at.1 + dy);
    }
    let (x0, y0) = inv.apply(0.0, 0.0);
    by.into_iter()
        .filter_map(|(index, (dx, dy))| {
            let (x, y) = inv.apply(dx, dy);
            let (dx, dy) = (x - x0, y - y0);
            (dx != 0.0 || dy != 0.0).then_some(content::Move { index, dx, dy })
        })
        .collect()
}

/// The pictures replaced on `page` (a copy of the original page), for the save's
/// pass over the content bytes: each new picture as image streams, and where it goes
/// inside the old one's box.
fn replacements(page: &Page, e: &PageEdits, pictures: &Pictures) -> Result<Vec<content::Replacement>, String> {
    let b = page.b();
    let count = page.object_count().max(0) as u32;
    let mut out = Vec::new();
    for r in &e.replaced_images {
        let obj = if r.index < count { page.object(r.index as i32) } else { std::ptr::null_mut() };
        if obj.is_null() || unsafe { b.FPDFPageObj_GetType(obj) } != FPDF_PAGEOBJ_IMAGE {
            continue;
        }
        let pic = pictures.get(&r.image).ok_or(crate::protocol::IMAGE_NOT_LOADED)?;
        let old = obj_matrix(b, obj).ok_or("The picture has no position")?;
        let fit = picture::fit(&old, pic.width, pic.height);
        let (image, smask) = pic.pdf_streams()?;
        out.push(content::Replacement { index: r.index, cm: [fit.a, fit.b, fit.c, fit.d, fit.e, fit.f], image, smask });
    }
    Ok(out)
}

/// Builds the output with PDFium. Objects to remove stay in place (except on
/// `pdfium_removal` pages); they are returned for `content::apply_removals`.
#[allow(clippy::too_many_arguments)]
fn build<'d>(
    lib: &Lib,
    docs: &'d HashMap<DocId, Doc>,
    pages: &[OutputPage],
    watermark: Option<&Watermark>,
    sanitize: bool,
    fonts: &mut Fonts,
    pictures: &Pictures,
    pdfium_removal: &HashSet<usize>,
    whole_blocks: &HashSet<usize>,
) -> Result<Built<'d>, String> {
    // Form values are filled into a second copy of each source, and its pages are
    // the ones copied: PDFium has then written each value and redrawn its field.
    let mut form = forms::Plan::default();
    let mut filled: HashMap<DocId, forms::Filled> = HashMap::new();
    for (k, p) in pages.iter().enumerate() {
        let src = docs.get(&p.doc_id).ok_or("A source document is no longer open")?;
        form.pages.push((p.doc_id, p.page_index));
        if src.form().is_none() {
            continue;
        }
        if let Some(bytes) = src.bytes() {
            form.sources.entry(p.doc_id).or_insert(forms::Source { bytes, password: src.password() });
        }
        let Some(e) = p.edits.as_ref().filter(|e| !e.fields.is_empty()) else { continue };
        let copy = match filled.entry(p.doc_id) {
            std::collections::hash_map::Entry::Occupied(o) => o.into_mut(),
            std::collections::hash_map::Entry::Vacant(v) => v.insert(forms::Filled::new(src)?),
        };
        form.values.extend(copy.apply(p.page_index, &e.fields)?.into_iter().map(|v| (k, v)));
    }

    // Only catalog-free page copies end up in `out`: document-level JavaScript,
    // OpenAction, embedded files and XFA from the sources are never carried over.
    let out = Doc::new_empty(lib)?;
    let mut i = 0;
    while i < pages.len() {
        let mut j = i;
        while j + 1 < pages.len() && pages[j + 1].doc_id == pages[i].doc_id {
            j += 1;
        }
        let src = match filled.get(&pages[i].doc_id) {
            Some(copy) => copy.doc(),
            None => docs.get(&pages[i].doc_id).ok_or("A source document is no longer open")?,
        };
        let indices: Vec<i32> = pages[i..=j].iter().map(|p| p.page_index).collect();
        out.import_pages(src, &indices)?;
        i = j + 1;
    }

    // Before any annotation moves: mark each copied field with where it came from.
    for (k, p) in pages.iter().enumerate() {
        if form.sources.contains_key(&p.doc_id) {
            forms::tag_widgets(&out.page(k as i32)?, k);
        }
    }

    let mut removals = Vec::new();
    let embedded;
    {
        let mut writer = Writer::new(&out, fonts).with_pictures(pictures);
        for (k, p) in pages.iter().enumerate() {
            let edits = p.edits.as_ref().filter(|e| !e.page_is_unchanged());
            let quarter = p.rotation.rem_euclid(360) / 90;
            if edits.is_none() && quarter == 0 && watermark.is_none() && !sanitize {
                continue;
            }
            let page = out.page(k as i32)?;
            let mut changed = false;
            if let Some(e) = edits {
                let in_pdfium = pdfium_removal.contains(&k);
                // Before anything on the page changes: what stays of edited paragraphs.
                let plan = writer.plan_with(&page, e, !whole_blocks.contains(&k))?;
                let remove = plan.removed(&page, e);
                let replace = if in_pdfium { Vec::new() } else { replacements(&page, e, pictures)? };
                let moves = if in_pdfium { Vec::new() } else { page_moves(&page, e, &plan) };
                if !in_pdfium && (!remove.is_empty() || !replace.is_empty() || !moves.is_empty()) {
                    // Describe the original objects before new ones are added.
                    removals.push(content::PageRemoval { page: k, objects: content::describe_objects(&page), remove, replace, moves });
                }
                changed |= writer.apply_planned(&page, e, &plan, in_pdfium)?;
            }
            if quarter != 0 {
                page.set_rotation(page.rotation() + quarter);
            }
            if let Some(wm) = watermark {
                writer.draw_watermark(&page, wm)?;
                changed = true;
            }
            if sanitize {
                sanitize_page(&out, &page);
            }
            if edits.is_some_and(|e| !e.annotations.is_empty()) {
                page.generate_annot_appearances()?;
            }
            if changed {
                page.generate_content()?;
            }
        }
        embedded = writer.embedded_fonts();
    }
    Ok(Built { bytes: out.save()?, removals, embedded, form })
}

/// A save built by PDFium, before removals are applied and fonts subset.
struct Built<'d> {
    /// What `forms::restore` needs to put the form back.
    form: forms::Plan<'d>,
    bytes: Vec<u8>,
    removals: Vec<content::PageRemoval>,
    /// TrueType files embedded whole for new text (see `subset.rs`).
    embedded: Vec<std::sync::Arc<Vec<u8>>>,
}

#[cfg(test)]
mod tests;
