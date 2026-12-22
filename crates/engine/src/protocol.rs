//! Messages exchanged between the app (host) and the sandboxed PDF worker process,
//! plus the edit model shared with the UI.
//!
//! Wire format, in both directions, over the worker's stdin/stdout:
//!   [u32 LE header length][header JSON][u32 LE payload length][payload bytes]
//! Lengths are bounded on read so a misbehaving peer cannot make the other side
//! allocate unbounded memory.

use serde::{Deserialize, Serialize};
use std::io::{self, Read, Write};

pub type DocId = u32;

pub const MAX_HEADER_BYTES: u32 = 64 * 1024 * 1024;
pub const MAX_PAYLOAD_BYTES: u32 = 1536 * 1024 * 1024;
/// Largest input PDF (checked by the host before reading, and by the worker before
/// mapping a shared section).
pub const MAX_DOC_BYTES: u64 = 512 * 1024 * 1024;
/// Largest Word file converted. Much lower than for PDFs: importing Word files is a
/// side feature, and its converter is young, so it gets less input to work with.
pub const MAX_DOCX_BYTES: u64 = 25 * 1024 * 1024;
/// Largest PDF a Word conversion may produce.
pub const MAX_CONVERTED_BYTES: usize = 100 * 1024 * 1024;

// ---------- Edit model (shared with the UI, camelCase JSON) ----------

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FontSpec {
    pub family: String,
    #[serde(default)]
    pub bold: bool,
    #[serde(default)]
    pub italic: bool,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, Default)]
#[serde(rename_all = "lowercase")]
pub enum Align {
    #[default]
    Left,
    Center,
    Right,
    /// Flush on both sides; the last line of each paragraph stays left-aligned.
    Justify,
}

fn one() -> f32 {
    1.0
}

/// A block of text the app draws onto a page: an edited paragraph or a new text box.
/// Coordinates are in "display space": PDF points, origin at the top-left of the page
/// as shown (after the page's own /Rotate and crop box), y pointing down.
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct TextBlock {
    pub id: String,
    /// Left edge of the block.
    pub x: f32,
    /// Baseline of the first line.
    pub baseline: f32,
    /// Wrap width. `None` means lines only break at explicit newlines.
    pub width: Option<f32>,
    pub text: String,
    pub font: FontSpec,
    pub size: f32,
    pub color: [u8; 3],
    /// Baseline-to-baseline distance as a multiple of `size`.
    pub line_height: f32,
    #[serde(default)]
    pub align: Align,
    /// First-line indent of each paragraph (after every explicit newline), in points.
    #[serde(default)]
    pub indent: f32,
    /// Horizontal glyph scale (1 = normal). Used to match the metrics of the original
    /// font when the substitute font is a little wider.
    #[serde(default = "one")]
    pub h_scale: f32,
    /// The text continues in another box, so the last line is justified too.
    #[serde(default)]
    pub continues: bool,
    /// The original text this block replaces: its own font is kept when it has every
    /// character of the new text.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<SourceFont>,
    /// The mathematics in the text (`$…$`), typeset by the UI, in the order it is
    /// in the text. A `$…$` whose LaTeX is not here is drawn as text.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub math: Vec<InlineMath>,
    /// The paragraph of the file this block replaces, as it was. While the block
    /// still has that paragraph's place and style, the lines the edit left alone
    /// are kept as the file drew them, and only the rest is drawn again.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub origin: Option<Origin>,
    /// Lines break only at explicit newlines though the block has a width: the
    /// width is then the box lines are aligned in, and a line wider than it grows
    /// out of the box away from the edge it is aligned to (a table cell in a
    /// right-aligned column grows to the left).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub no_wrap: bool,
}

impl TextBlock {
    /// The width lines wrap at, if they wrap.
    pub fn wrap_width(&self) -> Option<f32> {
        if self.no_wrap { None } else { self.width }
    }
}

/// A paragraph of the file as a text block was made from it: its text and lines, and
/// the place and style the block started with (what `Paragraph` gave, as the app
/// rounded it).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Origin {
    pub text: String,
    pub lines: Vec<ParaLine>,
    pub x: f32,
    pub baseline: f32,
    pub width: Option<f32>,
    pub font: FontSpec,
    pub size: f32,
    pub color: [u8; 3],
    pub line_height: f32,
    #[serde(default)]
    pub align: Align,
    #[serde(default)]
    pub indent: f32,
    #[serde(default = "one")]
    pub h_scale: f32,
}

/// One line of a paragraph of the file.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ParaLine {
    /// Where the line starts in the paragraph's text, in characters (code points).
    pub start: u32,
    pub baseline: f32,
    /// The text objects that draw it (indices on the original page).
    pub objects: Vec<u32>,
    /// Which object drew which part of the line: each run starts at a character of
    /// the paragraph's text and reaches to the next run's start, or the line's end.
    /// Empty when the line's text is not its objects' characters in order (a line
    /// with mathematics rebuilt as LaTeX).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub runs: Vec<ParaRun>,
}

/// A run of a paragraph's line drawn by one text object.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq)]
pub struct ParaRun {
    /// Where the run starts in the paragraph's text, in characters.
    pub start: u32,
    pub object: u32,
}

/// Most lines of one paragraph listed.
pub const MAX_PARA_LINES: usize = 5000;

impl Origin {
    pub fn validate(&self) -> Result<(), String> {
        let bad = || Err("Text block has an invalid original paragraph".to_string());
        if self.text.chars().count() > MAX_TEXT_CHARS || self.lines.len() > MAX_PARA_LINES {
            return bad();
        }
        if self.lines.iter().map(|l| l.objects.len() + l.runs.len()).sum::<usize>() > MAX_INDEX_LIST {
            return bad();
        }
        if self.lines.iter().any(|l| !coord_ok(l.baseline)) || !coord_ok(self.x) || !coord_ok(self.baseline) {
            return bad();
        }
        validate_font(&self.font)
    }
}

/// One `$…$` of a block's text, typeset: its LaTeX, its box and baseline (down from
/// the top) in ems, and its outlines as `Equation.cmds` has them.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct InlineMath {
    pub latex: String,
    pub width: f32,
    pub height: f32,
    pub baseline: f32,
    pub cmds: Vec<f32>,
}

/// Most `$…$` drawn as mathematics in one block.
pub const MAX_INLINE_MATH: usize = 64;
/// Most numbers in the outlines of all the mathematics in one page's blocks.
pub const MAX_INLINE_NUMBERS: usize = 1_000_000;

impl InlineMath {
    pub fn validate(&self) -> Result<(), String> {
        if self.latex.chars().count() > MAX_LATEX_CHARS {
            return Err("Mathematics in a text block is too long".into());
        }
        if !finite_in(self.width, 0.0, 1000.0) || !finite_in(self.height, 0.0, 1000.0) || !finite_in(self.baseline, -1000.0, 1000.0) {
            return Err("Mathematics in a text block has invalid geometry".into());
        }
        validate_outlines(&self.cmds).map_err(|m| format!("Mathematics in a text block {m}"))
    }
}

/// A font of the page to write new text with, instead of an installed one.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SourceFont {
    /// A text object on the original page drawn in that font.
    pub object: u32,
    /// The paragraph's font as the app showed it. A block whose font was changed from
    /// this is drawn with the installed font it now names.
    pub font: FontSpec,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq)]
pub struct Point {
    pub x: f32,
    pub y: f32,
}

/// Geometry of an annotation created in the app, in display space (like `TextBlock`).
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum AnnotShape {
    /// A sticky note; (x, y) is the top-left corner of its icon.
    Note { x: f32, y: f32 },
    /// A text highlight: one rectangle per line of text.
    Highlight { rects: Vec<Rect> },
    /// Free-hand strokes (pen or marker).
    Ink { strokes: Vec<Vec<Point>>, width: f32 },
}

/// An annotation created in the app. Written into `/Annots` on render and save; the
/// page content stream is never touched for it.
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NewAnnot {
    /// Unique id, also written as `/NM`.
    pub id: String,
    #[serde(flatten)]
    pub shape: AnnotShape,
    pub color: [u8; 3],
    #[serde(default = "one")]
    pub opacity: f32,
    #[serde(default)]
    pub contents: String,
    #[serde(default)]
    pub author: String,
    /// PDF date (`D:YYYYMMDDHHmmSS+HH'mm'`), written as `/M` and `/CreationDate`.
    pub date: String,
}

/// An in-place change to an annotation that is already in the file. Changing it in
/// place keeps what the app does not model (appearance, replies, `/NM`, dates).
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct AnnotChange {
    /// Index on the original page.
    pub index: u32,
    /// New text; `None` leaves it as it is (a moved note keeps text that was cut when
    /// listed).
    #[serde(default)]
    pub contents: Option<String>,
    /// New top-left corner of a moved note or drawing, in display space; the size stays.
    #[serde(default)]
    pub at: Option<Point>,
    /// PDF date, written as `/M`.
    pub date: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct PageEdits {
    /// Indices of top-level page objects (on the original page) to remove.
    #[serde(default)]
    pub removed_objects: Vec<u32>,
    /// Indices of annotations (on the original page) to remove.
    #[serde(default)]
    pub removed_annots: Vec<u32>,
    #[serde(default)]
    pub blocks: Vec<TextBlock>,
    /// Changes to annotations already in the file (indices on the original page).
    #[serde(default)]
    pub changed_annots: Vec<AnnotChange>,
    /// Annotations created in the app.
    #[serde(default)]
    pub annotations: Vec<NewAnnot>,
    /// Values filled into form fields already in the file.
    #[serde(default)]
    pub fields: Vec<FieldEdit>,
    /// Pictures of the page replaced by pictures the user picked.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub replaced_images: Vec<ImageReplace>,
    /// Equations written in LaTeX, drawn as vector shapes.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub equations: Vec<Equation>,
    /// Objects of the page moved as they are: nothing is drawn again.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub moved_objects: Vec<ObjectMove>,
}

/// Top-level objects of the original page (the indices `removedObjects` uses) moved
/// together, by a distance in display space. An object that is also removed is gone;
/// one named by two moves is moved by the first.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ObjectMove {
    pub indices: Vec<u32>,
    pub dx: f32,
    pub dy: f32,
}

/// Most groups of objects moved on one page.
pub const MAX_MOVES_PER_PAGE: usize = 2000;

/// An equation added in the app. The UI typesets the LaTeX (MathJax) into outlines;
/// the worker draws them as path objects and keeps the LaTeX with them (a marked
/// content tag), so the equation can be edited as LaTeX again. Geometry is in
/// display space; the outlines are in ems (multiples of `size`) from the top-left.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Equation {
    pub id: String,
    pub latex: String,
    /// Top-left corner of the equation's box.
    pub x: f32,
    pub y: f32,
    /// Font size, in points: one em.
    pub size: f32,
    pub color: [u8; 3],
    /// The box, in ems.
    pub width: f32,
    pub height: f32,
    /// The outlines: 0 x y moves, 1 x y draws a line, 2 x1 y1 x2 y2 x y a curve, 3
    /// closes the shape, 4 starts the next part (a glyph or rule: each is its own
    /// path object, so overlapping parts never cancel each other out).
    pub cmds: Vec<f32>,
}

/// Longest LaTeX source of one equation.
pub const MAX_LATEX_CHARS: usize = 4096;
/// Most numbers in one equation's outlines, and parts.
pub const MAX_EQUATION_NUMBERS: usize = 200_000;
pub const MAX_EQUATION_PARTS: usize = 5000;
/// Most equations added on one page.
pub const MAX_EQUATIONS_PER_PAGE: usize = 100;

impl Equation {
    pub fn validate(&self) -> Result<(), String> {
        let bad = |m: &str| Err(format!("Equation {m}"));
        if self.id.len() > 128 {
            return bad("id is too long");
        }
        if self.latex.chars().count() > MAX_LATEX_CHARS {
            return bad("is too long");
        }
        if !coord_ok(self.x) || !coord_ok(self.y) || !finite_in(self.size, 1.0, 400.0) {
            return bad("has invalid geometry");
        }
        if !finite_in(self.width, 0.0, 1000.0) || !finite_in(self.height, 0.0, 1000.0) {
            return bad("has invalid geometry");
        }
        validate_outlines(&self.cmds).map_err(|m| format!("Equation {m}"))
    }
}

/// Checks drawing commands (`Equation.cmds`): known commands, each with its
/// numbers, all in range, in no more than the most parts. The error says what is
/// wrong, to follow the name of what was drawn.
fn validate_outlines(cmds: &[f32]) -> Result<(), &'static str> {
    if cmds.len() > MAX_EQUATION_NUMBERS {
        return Err("is too large");
    }
    let (mut i, mut parts) = (0, 1);
    while i < cmds.len() {
        let n = match cmds[i] {
            op if op == 0.0 || op == 1.0 => 2,
            op if op == 2.0 => 6,
            op if op == 3.0 => 0,
            op if op == 4.0 => {
                parts += 1;
                0
            }
            _ => return Err("has an unknown drawing command"),
        };
        let args = cmds.get(i + 1..i + 1 + n).ok_or("drawing is cut short")?;
        if args.iter().any(|v| !finite_in(*v, -1000.0, 1000.0)) {
            return Err("has invalid geometry");
        }
        i += 1 + n;
    }
    if parts > MAX_EQUATION_PARTS {
        return Err("is too large");
    }
    Ok(())
}

/// A picture of the page swapped for one the user picked. The new picture keeps the
/// old one's place, box and drawing order, and is fitted inside the box.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ImageReplace {
    /// Index of the image object on the original page.
    pub index: u32,
    /// The picture, as the host holds it (`Request::LoadImage`).
    pub image: u32,
}

/// Largest picture file the user may pick to replace one on a page.
pub const MAX_IMAGE_BYTES: u64 = 25 * 1024 * 1024;
/// The error a worker gives for a request naming a picture it does not have (any
/// more): the host sends the picture again and retries.
pub const IMAGE_NOT_LOADED: &str = "A picked picture is no longer loaded.";
/// Most picture bytes the host keeps for the pictures the user picked.
pub const MAX_HELD_IMAGE_BYTES: u64 = 1024 * 1024 * 1024;

/// Most pictures replaced on one page.
pub const MAX_REPLACED_IMAGES: usize = 200;
/// Most pictures listed for one page.
pub const MAX_LISTED_IMAGES: usize = 2000;

impl PageEdits {
    pub fn is_empty(&self) -> bool {
        self.page_is_unchanged() && self.fields.is_empty()
    }

    /// Nothing but form fields is changed: the page can be drawn or copied as it is.
    pub fn page_is_unchanged(&self) -> bool {
        self.equations.is_empty()
            && self.moved_objects.is_empty()
            && self.replaced_images.is_empty()
            && self.removed_objects.is_empty()
            && self.removed_annots.is_empty()
            && self.blocks.is_empty()
            && self.changed_annots.is_empty()
            && self.annotations.is_empty()
    }
}

/// A value filled into a form field already in the file. Exactly one of `text`,
/// `checked` and `selected` is set, matching the field's kind.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FieldEdit {
    /// Index of the field's widget among the annotations of the original page.
    pub index: u32,
    /// New text of a text field.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    /// New state of a check box; a radio button can only be turned on.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub checked: Option<bool>,
    /// Index of the option picked in a dropdown or list.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub selected: Option<u32>,
}

impl FieldEdit {
    pub fn validate(&self) -> Result<(), String> {
        let set = self.text.is_some() as u8 + self.checked.is_some() as u8 + self.selected.is_some() as u8;
        if set != 1 {
            return Err("A form field needs exactly one value".into());
        }
        if self.text.as_ref().is_some_and(|t| t.chars().count() > MAX_FIELD_TEXT || t.contains('\0')) {
            return Err("Form field text is too long or not valid".into());
        }
        if self.selected.is_some_and(|i| i as usize >= MAX_FIELD_OPTIONS) {
            return Err("Form field option is out of range".into());
        }
        Ok(())
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Watermark {
    pub text: String,
    pub font: FontSpec,
    pub size: f32,
    pub color: [u8; 3],
    /// 0.0 – 1.0
    pub opacity: f32,
    /// Counter-clockwise, in degrees, as seen on screen.
    pub angle: f32,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug)]
#[serde(rename_all = "lowercase")]
pub enum ImageFormat {
    Jpeg,
    Png,
}

/// How hard a save compresses (see `worker/compress.rs`).
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum CompressLevel {
    /// Pictures stay as they are; only the file's structure is compressed.
    Lossless,
    /// Pictures over 150 ppi are shrunk, and pictures are re-encoded as JPEG (quality 75).
    Balanced,
    /// Pictures over 96 ppi are shrunk, and pictures are re-encoded as JPEG (quality 60).
    Smallest,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct OutputPage {
    pub doc_id: DocId,
    pub page_index: i32,
    /// Extra clockwise rotation: 0, 90, 180 or 270.
    #[serde(default)]
    pub rotation: i32,
    #[serde(default)]
    pub edits: Option<PageEdits>,
}

// ---------- Results ----------

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PageInfo {
    /// The page's size in the worker's display space, in points.
    pub width: f32,
    pub height: f32,
    /// Clockwise degrees (0, 90, 180 or 270) the UI starts the page at: the part of the
    /// page's /Rotate its display space leaves out (`Page::frame_turn`), so it shows as
    /// in the file. Absent (0) unless the open asked for `turns`.
    #[serde(default, skip_serializing_if = "is_zero")]
    pub rotation: i32,
}

fn is_zero(v: &i32) -> bool {
    *v == 0
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Rect {
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Paragraph {
    pub id: u32,
    pub object_indices: Vec<u32>,
    pub bounds: Rect,
    pub text: String,
    /// Font the app will use when this paragraph is edited (best local match).
    pub font: FontSpec,
    /// Font name as written in the PDF.
    pub source_font: String,
    pub size: f32,
    pub color: [u8; 3],
    pub line_height: f32,
    pub first_baseline: f32,
    pub align: Align,
    /// True when the paragraph has more than one line, so edits should wrap.
    pub wrap: bool,
    /// Number of lines on the page.
    pub line_count: u32,
    /// First-line indent, in points.
    pub indent: f32,
    /// Horizontal scale that makes the substitute font measure like the original.
    pub h_scale: f32,
    /// True when it mixes fonts/sizes/colors that an edit will unify.
    pub mixed_styles: bool,
    /// A text object of the paragraph whose font an edit keeps (see `SourceFont`):
    /// set when the whole paragraph is in one font.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_object: Option<u32>,
    /// Its lines, in order: an edit keeps the ones it leaves alone (`TextBlock.origin`).
    #[serde(default)]
    pub lines: Vec<ParaLine>,
}

/// A text object that is not part of an editable paragraph (rotated, invisible,
/// or otherwise unusual). It can still be selected and deleted.
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct LooseText {
    pub object_index: u32,
    pub bounds: Rect,
    pub text: String,
    pub rotated: bool,
    pub transparent: bool,
    pub watermark_mark: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PageText {
    pub width: f32,
    pub height: f32,
    pub paragraphs: Vec<Paragraph>,
    pub loose: Vec<LooseText>,
    /// Pictures that are page objects (not inside a Form XObject), at most
    /// `MAX_LISTED_IMAGES`.
    #[serde(default)]
    pub images: Vec<ImageInfo>,
    /// Equations NovaQuire drew, with their LaTeX.
    #[serde(default)]
    pub equations: Vec<EquationInfo>,
}

/// An equation in the file: one NovaQuire added, with its LaTeX, or one Word or
/// LaTeX drew, with LaTeX rebuilt from where its characters sit (`rebuilt`). The
/// objects that draw it are removed when it is edited or deleted.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct EquationInfo {
    pub object_indices: Vec<u32>,
    /// The box it was typeset in, in display space.
    pub bounds: Rect,
    pub latex: String,
    pub size: f32,
    pub color: [u8; 3],
    /// For a rebuilt equation: its main baseline (display space), where an edit
    /// puts the new one's baseline.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub baseline: Option<f32>,
    /// The LaTeX was rebuilt from the page, a best guess for the user to check.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub rebuilt: bool,
}

/// A picture on the page, which Edit can replace or delete.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ImageInfo {
    /// Index of the image object on the page, as `removedObjects` and
    /// `ImageReplace` use.
    pub object_index: u32,
    /// Its box in display space.
    pub bounds: Rect,
    /// Drawn turned off the page's axes.
    pub rotated: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct PageWatermarks {
    pub page_index: i32,
    /// Page objects tagged as a watermark.
    pub objects: Vec<u32>,
    /// Untagged page objects whose text matches the search.
    pub text: Vec<u32>,
    pub annots: Vec<u32>,
    /// Untagged text shaped like a watermark (at most `MAX_WM_CANDIDATES`). Whether it
    /// is one depends on other pages, so the UI decides once the whole document is in.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub candidates: Vec<WatermarkCandidate>,
}

/// An untagged text object that is large, spans much of its page, and is turned off the
/// axes or see-through.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WatermarkCandidate {
    pub object: u32,
    /// Its text, trimmed, lower-cased, runs of spaces made one, and cut to
    /// `MAX_WM_KEY_CHARS`: the same key on two pages is the same watermark.
    pub key: String,
    /// Big enough to count without a second page (a one-page document).
    pub lone: bool,
}

/// Most watermark candidates listed for one page.
pub const MAX_WM_CANDIDATES: usize = 16;
/// Longest candidate key, in characters.
pub const MAX_WM_KEY_CHARS: usize = 200;

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct WatermarkScan {
    pub pages: Vec<PageWatermarks>,
    pub marked_objects: u32,
    pub annotations: u32,
    pub matching_text: u32,
}

impl WatermarkScan {
    /// Worker output is untrusted: at most `max_pages` pages, and candidates bounded.
    pub fn validate(&self, max_pages: usize) -> Result<(), String> {
        let ok = self.pages.len() <= max_pages
            && self.pages.iter().all(|p| {
                p.candidates.len() <= MAX_WM_CANDIDATES
                    && p.candidates.iter().all(|c| c.key.chars().count() <= MAX_WM_KEY_CHARS)
            });
        if ok { Ok(()) } else { Err("The PDF engine returned an invalid scan.".into()) }
    }
}

/// An annotation already in the file, as listed for the comments overlay and panel.
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct AnnotInfo {
    /// Index on the page (the same index `removedAnnots` and `changedAnnots` use).
    pub index: u32,
    /// PDF subtype name, such as "Text" or "Highlight".
    pub subtype: String,
    /// Bounds in display space.
    pub rect: Rect,
    /// `/Contents` as plain text (never `/RC`), cut to `MAX_ANNOT_TEXT` characters.
    pub contents: String,
    /// True when `contents` was cut: the app must not write it back.
    pub truncated: bool,
    pub author: String,
    /// `/M`, or `/CreationDate` when there is no `/M`, as written in the file.
    pub date: String,
    pub color: Option<[u8; 3]>,
    /// Index of this annotation's `/Popup`.
    pub popup: Option<u32>,
    /// Index of the annotation this one replies to (`/IRT`).
    pub in_reply_to: Option<u32>,
    /// A drawing's strokes, for `/Ink` only. Left out when there are too many points
    /// (see `MAX_PAGE_INK_POINTS`); such a drawing cannot be moved in the app.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ink: Option<InkInfo>,
}

/// The strokes of an ink annotation in the file, in display space.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct InkInfo {
    pub strokes: Vec<Vec<Point>>,
    /// Pen width in points (`/Border`), 1 when the file does not say.
    pub width: f32,
    /// `/CA`, 1 when the file does not say.
    pub opacity: f32,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PageAnnots {
    pub page_index: i32,
    pub annots: Vec<AnnotInfo>,
    /// Comments on the page beyond the per-page cap, not listed.
    pub more: u32,
}

/// The kinds of form field the app fills in. Buttons and signatures are not listed.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum FieldKind {
    Text,
    Checkbox,
    Radio,
    /// A dropdown.
    Combo,
    List,
}

/// A form field's widget on a page, as listed for the form overlay.
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct FieldInfo {
    /// Index among the page's annotations (the index `FieldEdit` uses).
    pub index: u32,
    pub kind: FieldKind,
    /// Full field name, cut to `MAX_FIELD_NAME` characters. Radio buttons of one group
    /// share it.
    pub name: String,
    /// Bounds in display space.
    pub rect: Rect,
    /// Text of a text field, cut to `MAX_FIELD_TEXT` characters (a cut field is
    /// `read_only`). Empty for other kinds.
    pub value: String,
    /// State of a check box or radio button.
    pub checked: bool,
    /// Labels of a dropdown's or list's options.
    pub options: Vec<String>,
    /// Index of the option picked.
    pub selected: Option<u32>,
    /// The file forbids changes, or the app cannot change it safely.
    pub read_only: bool,
    pub multiline: bool,
    pub password: bool,
    /// Most characters the field takes, when the file says.
    pub max_len: Option<u32>,
    /// Font size in points; 0 when the field sizes its text to fit.
    pub font_size: f32,
    /// 0 left, 1 centred, 2 right.
    pub align: u8,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PageFields {
    pub page_index: i32,
    pub fields: Vec<FieldInfo>,
    /// Fields on the page beyond the per-page cap, not listed.
    pub more: u32,
}

/// Most form fields listed or filled on one page.
pub const MAX_FIELDS_PER_PAGE: usize = 2000;
/// Longest text of a form field, in characters.
pub const MAX_FIELD_TEXT: usize = 20_000;
/// Longest field name and option label, in characters.
pub const MAX_FIELD_NAME: usize = 256;
/// Most options listed for one dropdown or list.
pub const MAX_FIELD_OPTIONS: usize = 1000;

impl PageFields {
    /// Checks what a worker listed: it parsed a hostile file, so its output is
    /// untrusted too.
    pub fn validate(&self) -> Result<(), String> {
        let ok = self.fields.len() <= MAX_FIELDS_PER_PAGE
            && self.fields.iter().all(|f| {
                f.name.chars().count() <= MAX_FIELD_NAME
                    && f.value.chars().count() <= MAX_FIELD_TEXT
                    && f.options.len() <= MAX_FIELD_OPTIONS
                    && f.options.iter().all(|o| o.chars().count() <= MAX_FIELD_NAME)
                    && f.selected.is_none_or(|i| (i as usize) < f.options.len())
                    && coord_ok(f.rect.x)
                    && coord_ok(f.rect.y)
                    && finite_in(f.rect.width, 0.0, 20_000.0)
                    && finite_in(f.rect.height, 0.0, 20_000.0)
                    && finite_in(f.font_size, 0.0, 1000.0)
                    && f.align <= 2
            });
        if ok { Ok(()) } else { Err("The PDF engine returned invalid form fields.".into()) }
    }
}

/// Most ink points listed for one page; drawings past it are listed without strokes.
pub const MAX_PAGE_INK_POINTS: usize = 100_000;

impl PageAnnots {
    /// Checks what a worker listed: it parsed a hostile file, so its output is
    /// untrusted too.
    pub fn validate(&self) -> Result<(), String> {
        let mut points = 0;
        let ok = self.annots.len() <= MAX_ANNOTS_PER_PAGE
            && self.annots.iter().all(|a| {
                a.ink.as_ref().is_none_or(|ink| {
                    points += ink.strokes.iter().map(Vec::len).sum::<usize>();
                    ink_ok(ink)
                })
            })
            && points <= MAX_PAGE_INK_POINTS;
        if ok { Ok(()) } else { Err("The PDF engine returned invalid comments.".into()) }
    }
}

fn ink_ok(ink: &InkInfo) -> bool {
    finite_in(ink.width, 0.0, 200.0) && finite_in(ink.opacity, 0.0, 1.0) && strokes_ok(&ink.strokes)
}

/// Ink strokes within the caps, none empty, every point finite and in range.
fn strokes_ok(strokes: &[Vec<Point>]) -> bool {
    !strokes.is_empty()
        && strokes.len() <= MAX_INK_STROKES
        && strokes.iter().all(|s| !s.is_empty())
        && strokes.iter().map(Vec::len).sum::<usize>() <= MAX_INK_POINTS
        && strokes.iter().flatten().all(|p| coord_ok(p.x) && coord_ok(p.y))
}

/// Characters of a page in PDFium's reading order, for text selection and highlights.
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct TextChars {
    /// One UTF-16 code unit per character.
    pub codes: Vec<u16>,
    /// x, y, width, height per character, in display space. Zero size for characters
    /// PDFium inserted (spaces and line breaks between text objects).
    pub boxes: Vec<f32>,
}

/// One bookmark of a document's outline. The tree is sent flat, in document order,
/// with each entry's depth, so a hostile, deeply nested outline cannot overflow a
/// recursive decoder on either side.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct OutlineItem {
    /// Cut to `MAX_OUTLINE_TITLE` characters.
    pub title: String,
    /// 0 for top-level entries; at most `MAX_OUTLINE_DEPTH`.
    pub depth: u32,
    /// Page the bookmark goes to, or `None` when it has no destination in this file
    /// (a link to another file, a script, or a broken destination).
    pub page_index: Option<i32>,
    /// Where on that page, in display space (0 = top), when the destination says.
    pub y: Option<f32>,
    /// Whether the file shows this entry's children expanded.
    pub open: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Outline {
    pub items: Vec<OutlineItem>,
    /// True when entries were left out (too many, too deep, or a loop in the file).
    pub truncated: bool,
}

/// Most outline entries listed for one document.
pub const MAX_OUTLINE_ITEMS: usize = 10_000;
/// Deepest outline level listed (0-based); deeper entries are left out.
pub const MAX_OUTLINE_DEPTH: u32 = 32;
/// Longest outline title, in characters.
pub const MAX_OUTLINE_TITLE: usize = 500;

impl Outline {
    /// Checks what a worker returned: it parsed a hostile file, so its output is
    /// untrusted too.
    pub fn validate(&self) -> Result<(), String> {
        let ok = self.items.len() <= MAX_OUTLINE_ITEMS
            && self.items.iter().all(|it| {
                it.depth <= MAX_OUTLINE_DEPTH
                    && it.title.chars().count() <= MAX_OUTLINE_TITLE
                    && it.page_index.is_none_or(|p| p >= 0)
                    && it.y.is_none_or(coord_ok)
            });
        if ok { Ok(()) } else { Err("The PDF engine returned an invalid outline.".into()) }
    }
}

// ---------- Requests / responses ----------

#[derive(Serialize, Deserialize, Debug)]
#[serde(tag = "op", rename_all = "camelCase")]
pub enum Request {
    /// Payload: the PDF bytes. `password` opens a file protected with one. With
    /// `turns`, the reply gives each page's size unturned and its /Rotate, which loads
    /// every page (about 1 ms a page), so only the open the UI sees asks for it; without,
    /// only the reply's page count is meant to be used.
    #[serde(rename_all = "camelCase")]
    Open {
        doc_id: DocId,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        password: Option<String>,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        turns: bool,
    },
    /// No payload: the PDF bytes are in a read-only shared-memory section (Windows).
    /// `handle` is a section handle the host has already duplicated into the worker
    /// with map-read access only; the worker maps it and then closes the handle.
    #[serde(rename_all = "camelCase")]
    OpenShared {
        doc_id: DocId,
        handle: u64,
        len: u64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        password: Option<String>,
        /// As for `Open`.
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        turns: bool,
    },
    #[serde(rename_all = "camelCase")]
    Close { doc_id: DocId },
    #[serde(rename_all = "camelCase")]
    Render {
        doc_id: DocId,
        page_index: i32,
        width: i32,
        format: ImageFormat,
        /// Extra clockwise rotation: 0, 90, 180 or 270.
        #[serde(default)]
        rotation: i32,
        edits: Option<PageEdits>,
        watermark: Option<Watermark>,
    },
    #[serde(rename_all = "camelCase")]
    Extract { doc_id: DocId, page_index: i32 },
    /// Watermarks on pages `first .. first + count` (at most `MAX_ANNOT_PAGES`).
    #[serde(rename_all = "camelCase")]
    FindWatermarks { doc_id: DocId, text: Option<String>, first: i32, count: i32 },
    /// Comments on pages `first .. first + count` (at most `MAX_ANNOT_PAGES`).
    #[serde(rename_all = "camelCase")]
    Annotations { doc_id: DocId, first: i32, count: i32 },
    /// Form fields on pages `first .. first + count` (at most `MAX_ANNOT_PAGES`). The
    /// reply is empty when the document has no form.
    #[serde(rename_all = "camelCase")]
    Fields { doc_id: DocId, first: i32, count: i32 },
    #[serde(rename_all = "camelCase")]
    TextChars { doc_id: DocId, page_index: i32 },
    /// The document's bookmarks.
    #[serde(rename_all = "camelCase")]
    Outline { doc_id: DocId },
    Save {
        pages: Vec<OutputPage>,
        watermark: Option<Watermark>,
        sanitize: bool,
        /// Encrypts the saved file: set when a page comes from a password-protected file.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        encrypt: Option<Encrypt>,
        /// Compresses the saved file (before it is encrypted).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        compress: Option<CompressLevel>,
    },
    /// Line breaks for text drawn with the given style (no document needed).
    Layout(LayoutArgs),
    /// Payload: a picture file (PNG or JPEG) the user picked, to replace pictures on
    /// pages with (`ImageReplace::image`). The worker decodes it within limits and
    /// keeps a few; the host sends it again to a worker that lost it.
    #[serde(rename_all = "camelCase")]
    LoadImage { id: u32 },
    /// Payload: a Word (.docx) file. Replies with a `Converted` and the PDF bytes.
    ConvertDocx,
}

/// The error for a Word file in a build without Word import.
pub const DOCX_UNSUPPORTED: &str = "Word files cannot be opened in this version of the app.";

/// Longest list of missing fonts a conversion reports, and longest name in it.
pub const MAX_MISSING_FONTS: usize = 50;
pub const MAX_FONT_NAME: usize = 256;

/// What a Word conversion reports besides the PDF.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Converted {
    /// Font families the file asks for that are not installed (others were drawn).
    pub missing_fonts: Vec<String>,
}

impl Converted {
    /// Checks a worker's reply, and the PDF it sent with it: the worker parsed a
    /// hostile file, so both are untrusted.
    pub fn validate(&self, pdf: &[u8]) -> Result<(), String> {
        let fonts_ok = self.missing_fonts.len() <= MAX_MISSING_FONTS
            && self.missing_fonts.iter().all(|f| f.chars().count() <= MAX_FONT_NAME);
        if !fonts_ok || !pdf.starts_with(b"%PDF-") || pdf.len() > MAX_CONVERTED_BYTES {
            return Err("The Word converter returned an invalid file.".into());
        }
        Ok(())
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct LayoutArgs {
    pub text: String,
    pub font: FontSpec,
    pub size: f32,
    pub width: Option<f32>,
    #[serde(default)]
    pub indent: f32,
    #[serde(default = "one")]
    pub h_scale: f32,
    /// Measure with this page's font, as a block with `source` is drawn.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<LayoutSource>,
    /// The mathematics in the text (`$…$`): the LaTeX and width, in ems, of each,
    /// as `TextBlock.math` has them.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub math: Vec<InlineSize>,
}

/// How wide one `$…$` of a text is, in ems.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct InlineSize {
    pub latex: String,
    pub width: f32,
}

/// Where the font of a `SourceFont` is: a page of an open document.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LayoutSource {
    pub doc_id: DocId,
    pub page_index: i32,
    #[serde(flatten)]
    pub font: SourceFont,
}

impl LayoutArgs {
    pub fn validate(&self) -> Result<(), String> {
        if self.text.chars().count() > MAX_TEXT_CHARS || self.text.contains('\r') {
            return Err("Text is too long or not normalised".into());
        }
        if !finite_in(self.size, 0.5, 1000.0)
            || self.width.is_some_and(|w| !finite_in(w, 1.0, 20_000.0))
            || !finite_in(self.indent, -5000.0, 5000.0)
            || !finite_in(self.h_scale, 0.5, 2.0)
        {
            return Err("Layout settings are out of range".into());
        }
        if let Some(s) = &self.source {
            if s.page_index < 0 {
                return Err("Layout settings are out of range".into());
            }
            validate_font(&s.font.font)?;
        }
        if self.math.len() > MAX_INLINE_MATH
            || self.math.iter().any(|m| m.latex.chars().count() > MAX_LATEX_CHARS || !finite_in(m.width, 0.0, 1000.0))
        {
            return Err("Layout settings are out of range".into());
        }
        validate_font(&self.font)
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct LayoutResult {
    /// Where each line starts, as character offsets into the text.
    pub line_starts: Vec<u32>,
    /// How wide each line is as drawn, in points.
    #[serde(default)]
    pub line_widths: Vec<f32>,
    /// For a layout that named a font of the page (`LayoutArgs.source`): whether
    /// that font is the one the text is drawn in.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_font: Option<SourceUse>,
}

/// Whether text is drawn in the font of the page it asked for. When it is not,
/// `missing` has the characters that font has no glyph for (the first
/// `MAX_MISSING_CHARS`); it is empty when the font cannot be used for another reason.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SourceUse {
    pub kept: bool,
    pub missing: String,
}

/// Most characters listed as missing from a font.
pub const MAX_MISSING_CHARS: usize = 12;

/// The error a worker gives for a file that needs a password, or got the wrong one.
/// The host matches on it to ask the user for one.
pub const NEEDS_PASSWORD: &str = "This PDF is protected with a password.";

/// The error a Home cover gives for a Word file: it has no cover until it is
/// converted, which happens only when it opens.
pub const WORD_COVER: &str = "This is a Word file.";

/// Longest password accepted. PDF passwords are at most 127 bytes; this leaves room for
/// what people paste, while keeping requests small.
pub const MAX_PASSWORD_BYTES: usize = 1024;

/// A password from the user: not empty, within bounds, and with no NUL (PDFium reads it
/// as a C string, so a NUL would silently cut it short).
pub fn validate_password(p: &str) -> Result<(), String> {
    if p.is_empty() {
        return Err("Enter a password".into());
    }
    if p.len() > MAX_PASSWORD_BYTES || p.contains('\0') {
        return Err("That password is not valid.".into());
    }
    Ok(())
}

/// AES-256 encryption for a saved file (PDF 2.0, revision 6).
#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Encrypt {
    /// Needed to open the saved file.
    pub password: String,
    /// The file encryption key: 32 random bytes, made by the host (the sandboxed worker
    /// may not reach the OS random source).
    pub key: Vec<u8>,
}

/// Never prints the password or the key.
impl std::fmt::Debug for Encrypt {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Encrypt { .. }")
    }
}

impl Encrypt {
    pub fn validate(&self) -> Result<(), String> {
        validate_password(&self.password)?;
        if self.key.len() != 32 {
            return Err("The encryption key is invalid.".into());
        }
        Ok(())
    }
}

impl Request {
    /// Documents that must be loaded in the worker before this request runs.
    /// Pictures that must be loaded in the worker before this request runs.
    pub fn image_ids(&self) -> Vec<u32> {
        let mut ids: Vec<u32> = match self {
            Request::Render { edits: Some(e), .. } => e.replaced_images.iter().map(|r| r.image).collect(),
            Request::Save { pages, .. } => {
                pages.iter().flat_map(|p| p.edits.iter().flat_map(|e| e.replaced_images.iter().map(|r| r.image))).collect()
            }
            _ => Vec::new(),
        };
        ids.sort_unstable();
        ids.dedup();
        ids
    }

    pub fn doc_ids(&self) -> Vec<DocId> {
        match self {
            Request::Open { .. }
            | Request::OpenShared { .. }
            | Request::Close { .. }
            | Request::ConvertDocx
            | Request::LoadImage { .. } => vec![],
            Request::Layout(args) => args.source.iter().map(|s| s.doc_id).collect(),
            Request::Render { doc_id, .. }
            | Request::Extract { doc_id, .. }
            | Request::FindWatermarks { doc_id, .. }
            | Request::Annotations { doc_id, .. }
            | Request::Fields { doc_id, .. }
            | Request::TextChars { doc_id, .. }
            | Request::Outline { doc_id } => vec![*doc_id],
            Request::Save { pages, .. } => {
                let mut ids: Vec<DocId> = pages.iter().map(|p| p.doc_id).collect();
                ids.sort_unstable();
                ids.dedup();
                ids
            }
        }
    }
}

#[derive(Serialize, Deserialize, Debug)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum Response {
    Ok { result: serde_json::Value },
    Err { message: String },
}

// ---------- Framing (blocking; the worker side) ----------

pub fn write_frame<W: Write>(w: &mut W, header: &[u8], payload: &[u8]) -> io::Result<()> {
    w.write_all(&(header.len() as u32).to_le_bytes())?;
    w.write_all(header)?;
    w.write_all(&(payload.len() as u32).to_le_bytes())?;
    w.write_all(payload)?;
    w.flush()
}

fn read_len<R: Read>(r: &mut R, max: u32) -> io::Result<usize> {
    let mut buf = [0u8; 4];
    r.read_exact(&mut buf)?;
    let len = u32::from_le_bytes(buf);
    if len > max {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "frame too large"));
    }
    Ok(len as usize)
}

pub fn read_frame<R: Read>(r: &mut R) -> io::Result<(Vec<u8>, Vec<u8>)> {
    let n = read_len(r, MAX_HEADER_BYTES)?;
    let mut header = vec![0u8; n];
    r.read_exact(&mut header)?;
    let n = read_len(r, MAX_PAYLOAD_BYTES)?;
    let mut payload = vec![0u8; n];
    r.read_exact(&mut payload)?;
    Ok((header, payload))
}

// ---------- Framing (async; the host side) ----------

#[cfg(feature = "host")]
pub mod async_io {
    use super::*;
    use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

    pub async fn write_frame<W: AsyncWrite + Unpin>(
        w: &mut W,
        header: &[u8],
        payload: &[u8],
    ) -> io::Result<()> {
        if payload.len() > MAX_PAYLOAD_BYTES as usize {
            return Err(io::Error::new(io::ErrorKind::InvalidInput, "payload too large"));
        }
        w.write_all(&(header.len() as u32).to_le_bytes()).await?;
        w.write_all(header).await?;
        w.write_all(&(payload.len() as u32).to_le_bytes()).await?;
        w.write_all(payload).await?;
        w.flush().await
    }

    async fn read_len<R: AsyncRead + Unpin>(r: &mut R, max: u32) -> io::Result<usize> {
        let len = r.read_u32_le().await?;
        if len > max {
            return Err(io::Error::new(io::ErrorKind::InvalidData, "frame too large"));
        }
        Ok(len as usize)
    }

    pub async fn read_frame<R: AsyncRead + Unpin>(r: &mut R) -> io::Result<(Vec<u8>, Vec<u8>)> {
        let n = read_len(r, MAX_HEADER_BYTES).await?;
        let mut header = vec![0u8; n];
        r.read_exact(&mut header).await?;
        let n = read_len(r, MAX_PAYLOAD_BYTES).await?;
        let mut payload = vec![0u8; n];
        r.read_exact(&mut payload).await?;
        Ok((header, payload))
    }
}

// ---------- Input validation ----------

pub const MAX_BLOCKS_PER_PAGE: usize = 2000;
pub const MAX_TEXT_CHARS: usize = 200_000;
pub const MAX_INDEX_LIST: usize = 200_000;

fn finite_in(v: f32, lo: f32, hi: f32) -> bool {
    v.is_finite() && v >= lo && v <= hi
}

fn validate_font(f: &FontSpec) -> Result<(), String> {
    if f.family.len() > 256 {
        return Err("Font family name is too long".into());
    }
    Ok(())
}

impl PageEdits {
    pub fn validate(&self) -> Result<(), String> {
        if self.removed_objects.len() > MAX_INDEX_LIST || self.removed_annots.len() > MAX_INDEX_LIST {
            return Err("Too many removed objects".into());
        }
        if self.blocks.len() > MAX_BLOCKS_PER_PAGE {
            return Err("Too many text blocks on one page".into());
        }
        if self.blocks.iter().flat_map(|b| &b.math).map(|m| m.cmds.len()).sum::<usize>() > MAX_INLINE_NUMBERS {
            return Err("Too much mathematics in the text of one page".into());
        }
        for b in &self.blocks {
            if b.math.len() > MAX_INLINE_MATH {
                return Err("Too much mathematics in one text block".into());
            }
            for m in &b.math {
                m.validate()?;
            }
            if b.text.chars().count() > MAX_TEXT_CHARS {
                return Err("Text block is too long".into());
            }
            if !finite_in(b.x, -20_000.0, 20_000.0)
                || !finite_in(b.baseline, -20_000.0, 20_000.0)
                || !finite_in(b.size, 0.5, 1000.0)
                || !finite_in(b.line_height, 0.5, 5.0)
                || b.width.is_some_and(|w| !finite_in(w, 1.0, 20_000.0))
                || !finite_in(b.indent, -5000.0, 5000.0)
                || !finite_in(b.h_scale, 0.5, 2.0)
                || b.id.len() > 128
            {
                return Err("Text block has invalid geometry".into());
            }
            validate_font(&b.font)?;
            if let Some(s) = &b.source {
                validate_font(&s.font)?;
            }
            if let Some(o) = &b.origin {
                o.validate()?;
            }
        }
        if self.annotations.len() > MAX_ANNOTS_PER_PAGE || self.changed_annots.len() > MAX_ANNOTS_PER_PAGE {
            return Err("Too many comments on one page".into());
        }
        for a in &self.annotations {
            a.validate()?;
        }
        for c in &self.changed_annots {
            if c.contents.as_ref().is_some_and(|t| t.chars().count() > MAX_ANNOT_TEXT) {
                return Err("Comment text is too long".into());
            }
            if c.at.is_some_and(|p| !coord_ok(p.x) || !coord_ok(p.y)) {
                return Err("Comment has invalid geometry".into());
            }
            validate_pdf_date(&c.date)?;
        }
        if self.equations.len() > MAX_EQUATIONS_PER_PAGE {
            return Err("Too many equations on one page".into());
        }
        for e in &self.equations {
            e.validate()?;
        }
        if self.replaced_images.len() > MAX_REPLACED_IMAGES {
            return Err("Too many pictures replaced on one page".into());
        }
        let mut seen = std::collections::HashSet::new();
        for r in &self.replaced_images {
            if !seen.insert(r.index) || self.removed_objects.contains(&r.index) {
                return Err("A picture is replaced twice, or replaced and removed".into());
            }
        }
        if self.moved_objects.len() > MAX_MOVES_PER_PAGE
            || self.moved_objects.iter().map(|m| m.indices.len()).sum::<usize>() > MAX_INDEX_LIST
        {
            return Err("Too many moved objects".into());
        }
        if self.moved_objects.iter().any(|m| !coord_ok(m.dx) || !coord_ok(m.dy)) {
            return Err("A moved object has an invalid distance".into());
        }
        if self.fields.len() > MAX_FIELDS_PER_PAGE {
            return Err("Too many form fields on one page".into());
        }
        for f in &self.fields {
            f.validate()?;
        }
        Ok(())
    }
}

/// Most comments created or changed on one page, and listed per page.
pub const MAX_ANNOTS_PER_PAGE: usize = 1000;
/// Longest comment text, in characters.
pub const MAX_ANNOT_TEXT: usize = 20_000;
/// Most pages listed by one `Annotations` request.
pub const MAX_ANNOT_PAGES: i32 = 50;
const MAX_HIGHLIGHT_RECTS: usize = 2000;
/// Most strokes, and points over all strokes, in one drawing.
pub const MAX_INK_STROKES: usize = 500;
pub const MAX_INK_POINTS: usize = 50_000;

/// A coordinate in display space: finite and within ±20 000 points.
pub fn coord_ok(v: f32) -> bool {
    finite_in(v, -20_000.0, 20_000.0)
}

/// Accepts `D:YYYYMMDDHHmmSS` with an optional `Z` or `±HH'mm'` offset.
pub fn validate_pdf_date(d: &str) -> Result<(), String> {
    // Bytes, not str slices: a non-ASCII input must be rejected, not panic.
    let b = d.as_bytes();
    let ok = (6..=32).contains(&b.len())
        && b.starts_with(b"D:")
        && b[2..6].iter().all(u8::is_ascii_digit)
        && b[2..].iter().all(|&c| c.is_ascii_digit() || matches!(c, b'+' | b'-' | b'Z' | b'\''));
    if ok { Ok(()) } else { Err("Comment date is not a PDF date".into()) }
}

impl NewAnnot {
    pub fn validate(&self) -> Result<(), String> {
        if self.id.is_empty() || self.id.len() > 128 {
            return Err("Comment id is invalid".into());
        }
        if self.contents.chars().count() > MAX_ANNOT_TEXT || self.author.chars().count() > 256 {
            return Err("Comment text is too long".into());
        }
        if !finite_in(self.opacity, 0.05, 1.0) {
            return Err("Comment opacity is out of range".into());
        }
        validate_pdf_date(&self.date)?;
        let geometry_ok = match &self.shape {
            AnnotShape::Note { x, y } => coord_ok(*x) && coord_ok(*y),
            AnnotShape::Highlight { rects } => {
                !rects.is_empty()
                    && rects.len() <= MAX_HIGHLIGHT_RECTS
                    && rects.iter().all(|r| {
                        coord_ok(r.x)
                            && coord_ok(r.y)
                            && finite_in(r.width, 0.0, 20_000.0)
                            && finite_in(r.height, 0.0, 20_000.0)
                    })
            }
            AnnotShape::Ink { strokes, width } => finite_in(*width, 0.1, 200.0) && strokes_ok(strokes),
        };
        if geometry_ok { Ok(()) } else { Err("Comment has invalid geometry".into()) }
    }
}

impl Watermark {
    pub fn validate(&self) -> Result<(), String> {
        if self.text.trim().is_empty() || self.text.chars().count() > 500 {
            return Err("Watermark text must be 1–500 characters".into());
        }
        if !finite_in(self.size, 1.0, 1000.0)
            || !finite_in(self.opacity, 0.0, 1.0)
            || !finite_in(self.angle, -360.0, 360.0)
        {
            return Err("Watermark settings are out of range".into());
        }
        validate_font(&self.font)
    }
}

#[cfg(test)]
mod tests;
