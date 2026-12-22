//! End-to-end checks against the real PDFium library (src-tauri/pdfium).
//! PDFium can be bound once per process and is not thread-safe, so everything
//! runs inside one test.

use std::collections::HashMap;
use std::path::PathBuf;

use novapdf_engine::protocol::{
    Align, AnnotChange, AnnotShape, CompressLevel, FieldEdit, FieldInfo, FontSpec, ImageFormat, NewAnnot,
    Equation, ImageReplace, InlineMath, InlineSize, ObjectMove, Origin, OutputPage, PageText, Paragraph, PageEdits, Point, Rect, SourceFont, TextBlock, Watermark,
};
use novapdf_engine::protocol::{Request, Response};
use novapdf_engine::{Backing, Engine};
use novapdf_engine::annots;
use novapdf_engine::compress;
use novapdf_engine::encrypt;
use novapdf_engine::forms;
use novapdf_engine::edit::{self, Writer};
use novapdf_engine::extract;
use novapdf_engine::fonts::Fonts;
use novapdf_engine::image::{Pictures, Store};
use novapdf_engine::outline;
use novapdf_engine::pdf::{Doc, Lib};
use novapdf_engine::subset;

fn helvetica() -> FontSpec {
    FontSpec { family: "Helvetica".into(), bold: false, italic: false }
}

fn block(id: &str, x: f32, baseline: f32, width: Option<f32>, text: &str) -> TextBlock {
    TextBlock {
        id: id.into(),
        x,
        baseline,
        width,
        text: text.into(),
        font: helvetica(),
        size: 12.0,
        color: [0, 0, 0],
        line_height: 1.25,
        align: Align::Left,
        indent: 0.0,
        h_scale: 1.0,
        continues: false,
        source: None,
        math: Vec::new(),
        origin: None,
        no_wrap: false,
    }
}

/// Bounding box of non-white pixels in a rendered image.
fn ink_box(png: &[u8]) -> (u32, u32, u32, u32, u32, u32) {
    let img = image::load_from_memory(png).unwrap().to_luma8();
    let (w, h) = img.dimensions();
    let (mut x0, mut y0, mut x1, mut y1) = (u32::MAX, u32::MAX, 0, 0);
    for (x, y, p) in img.enumerate_pixels() {
        if p.0[0] < 128 {
            x0 = x0.min(x);
            y0 = y0.min(y);
            x1 = x1.max(x);
            y1 = y1.max(y);
        }
    }
    (x0, y0, x1, y1, w, h)
}

#[test]
fn full_pipeline() {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../src-tauri/pdfium");
    let lib = Lib::load(Some(&dir)).expect("PDFium must be installed: npm run setup:pdfium");
    let mut fonts = Fonts::new();

    // ---- 1. Build a source PDF: two paragraphs, a watermark, one rotated page.
    let source_bytes = {
        let doc = Doc::new_empty(&lib).unwrap();
        {
            let page = doc.new_page(612.0, 792.0).unwrap();
            let mut w = Writer::new(&doc, &mut fonts);
            let edits = PageEdits {
                blocks: vec![
                    block("a", 72.0, 100.0, Some(300.0),
                        "The quick brown fox jumps over the lazy dog. Pack my box with five dozen liquor jugs. Sphinx of black quartz, judge my vow."),
                    block("b", 72.0, 300.0, None, "Second paragraph"),
                ],
                ..Default::default()
            };
            assert!(w.apply_edits(&page, &edits).unwrap());
            w.draw_watermark(&page, &Watermark {
                text: "CONFIDENTIAL".into(),
                font: helvetica(),
                size: 60.0,
                color: [200, 0, 0],
                opacity: 0.3,
                angle: 45.0,
            }).unwrap();
            page.generate_content().unwrap();
        }
        {
            let page = doc.new_page(612.0, 792.0).unwrap();
            page.set_rotation(1);
            let mut w = Writer::new(&doc, &mut fonts);
            // Display space of a 90°-rotated Letter page is 792 × 612.
            let edits = PageEdits {
                blocks: vec![block("r", 100.0, 200.0, None, "Rotated page text")],
                ..Default::default()
            };
            w.apply_edits(&page, &edits).unwrap();
            page.generate_content().unwrap();
        }
        doc.save().unwrap()
    };
    assert!(source_bytes.starts_with(b"%PDF-"));

    let src = Doc::load(&lib, source_bytes.clone()).unwrap();
    assert_eq!(src.page_count(), 2);

    // ---- 2. Extraction groups wrapped lines into one paragraph.
    let text = extract::extract_page(&src, 0, &mut fonts).unwrap();
    let p0 = text
        .paragraphs
        .iter()
        .find(|p| p.text.starts_with("The quick"))
        .expect("first paragraph");
    assert!(p0.wrap, "multi-line paragraph should wrap: {:?}", p0.text);
    assert!(p0.text.ends_with("judge my vow."), "{}", p0.text);
    assert!((p0.first_baseline - 100.0).abs() < 0.5, "baseline {}", p0.first_baseline);
    assert!((p0.bounds.x - 72.0).abs() < 1.0, "x {}", p0.bounds.x);
    assert!((p0.line_height - 1.25).abs() < 0.02, "line height {}", p0.line_height);
    assert_eq!(p0.font.family, "Helvetica");
    assert!(text.paragraphs.iter().any(|p| p.text == "Second paragraph"));
    let wm = text.loose.iter().find(|l| l.text == "CONFIDENTIAL").expect("watermark is loose text");
    assert!(wm.watermark_mark && wm.rotated && wm.transparent);

    // ---- 3. Coordinates agree with what PDFium renders (upright and rotated pages).
    let png = edit::render(&lib, &src, 0, 612, ImageFormat::Png, 0, None, None, &mut fonts, &Default::default()).unwrap();
    let rotated_png = edit::render(&lib, &src, 1, 792, ImageFormat::Png, 0, None, None, &mut fonts, &Default::default()).unwrap();
    let (_, _, _, _, w, h) = ink_box(&png);
    assert_eq!((w, h), (612, 792));
    let rot_text = extract::extract_page(&src, 1, &mut fonts).unwrap();
    let rp = &rot_text.paragraphs[0];
    assert_eq!(rp.text, "Rotated page text");
    assert!((rp.bounds.x - 100.0).abs() < 1.5 && (rp.first_baseline - 200.0).abs() < 0.5);
    let (x0, y0, _, y1, w, h) = ink_box(&rotated_png);
    assert_eq!((w, h), (792, 612));
    assert!((x0 as f32 - 100.0).abs() <= 3.0, "rendered x {x0}");
    assert!(y1 as f32 <= 203.0 && y0 as f32 >= 185.0, "rendered y {y0}..{y1}");

    // ---- 4. Watermark detection.
    let scan = extract::find_watermarks(&src, None, 0, 50).unwrap();
    assert_eq!(scan.marked_objects, 1);
    let scan_text = extract::find_watermarks(&src, Some("confidential"), 0, 50).unwrap();
    assert!(scan_text.marked_objects + scan_text.matching_text >= 1);

    // ---- 5. Edit: replace the paragraph with Vietnamese text (needs an embedded
    //         TrueType font), drop the watermark, reorder and rotate pages.
    let mut removed = p0.object_indices.clone();
    removed.extend(scan.pages[0].objects.iter().copied());
    let edits = PageEdits {
        removed_objects: removed,
        blocks: vec![TextBlock {
            text: "Xin chào Việt Nam — tiếng Việt có dấu".into(),
            ..block("v", p0.bounds.x, p0.first_baseline, Some(p0.bounds.width), "")
        }],
        ..Default::default()
    };
    let mut docs = HashMap::new();
    docs.insert(1, Doc::load(&lib, source_bytes.clone()).unwrap());
    let out_pages = vec![
        OutputPage { doc_id: 1, page_index: 1, rotation: 0, edits: None },
        OutputPage { doc_id: 1, page_index: 0, rotation: 90, edits: Some(edits) },
    ];
    let saved = edit::save(&lib, &docs, &out_pages, None, true, &mut fonts, &Default::default()).unwrap().bytes;
    std::fs::create_dir_all(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../src-tauri/target")).ok();
    std::fs::write(
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../src-tauri/target/pipeline-output.pdf"),
        &saved,
    )
    .unwrap();

    let out = Doc::load(&lib, saved).unwrap();
    assert_eq!(out.page_count(), 2);
    // Page order swapped; second page now rotated, so its display size is landscape.
    let (pw, ph) = out.page_size(1).unwrap();
    assert!(pw > ph, "rotated page should be landscape: {pw}x{ph}");
    let edited = extract::extract_page(&out, 1, &mut fonts).unwrap();
    let all_text: String = edited
        .paragraphs
        .iter()
        .map(|p| p.text.clone())
        .chain(edited.loose.iter().map(|l| l.text.clone()))
        .collect::<Vec<_>>()
        .join(" | ");
    assert!(all_text.contains("Việt Nam"), "edited text missing: {all_text} {:?}", all_text.chars().filter(|c| !c.is_ascii()).map(|c| format!("U+{:04X}", c as u32)).collect::<Vec<_>>());
    assert!(!all_text.contains("quick brown"), "old text still present: {all_text}");
    assert!(!all_text.contains("CONFIDENTIAL"), "watermark still present: {all_text}");
    assert!(all_text.contains("Second paragraph"));
    let preview = edit::render(&lib, &out, 1, 900, ImageFormat::Png, 0, None, None, &mut fonts, &Default::default()).unwrap();
    std::fs::write(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../src-tauri/target/pipeline-page2.png"), &preview).unwrap();

    // ---- 6. Rendering an edited page with a new watermark through the scratch path.
    let wm = Watermark {
        text: "DRAFT".into(),
        font: helvetica(),
        size: 48.0,
        color: [0, 0, 255],
        opacity: 0.5,
        angle: 30.0,
    };
    let jpeg = edit::render(&lib, &src, 0, 400, ImageFormat::Jpeg, 90, None, Some(&wm), &mut fonts, &Default::default()).unwrap();
    assert!(jpeg.starts_with(&[0xFF, 0xD8, 0xFF]));
    let img = image::load_from_memory(&jpeg).unwrap();
    assert!(img.width() == 400 && img.height() < 400, "rotated render should be landscape");

    // ---- 7. Garbage input is rejected cleanly, not crashed on.
    assert!(Doc::load(&lib, b"%PDF-1.7\nnot really a pdf".to_vec()).is_err());
    assert!(Doc::load(&lib, vec![0u8; 10]).is_err());

    // ---- 8. Linked paragraphs: splitting at a measured line start, then drawing the
    // first part in a box of the same width, gives exactly that many lines on the page.
    let long = "Paragraphs that cross a page break are edited as one. The first box keeps its \
                lines and the rest flows into the box on the next page, measured with the same \
                font metrics that draw it, so the split always matches the rendered result.";
    let scratch = Doc::new_empty(&lib).unwrap();
    let lines = Writer::new(&scratch, &mut fonts).measure_lines(long, &helvetica(), 12.0, Some(220.0), 0.0, 1.0, &[]).unwrap();
    assert!(lines.len() >= 4, "expected several lines, got {}", lines.len());
    let starts = edit::line_starts_in_chars(long, &lines);
    assert_eq!(starts[0], 0);
    let cut = starts[2] as usize;
    let part_a: String = long.chars().take(cut).collect::<String>().trim_end().to_string();
    let linked = {
        let doc = Doc::new_empty(&lib).unwrap();
        {
            let page = doc.new_page(612.0, 792.0).unwrap();
            let edits = PageEdits {
                blocks: vec![block("la", 72.0, 600.0, Some(220.0), &part_a)],
                ..Default::default()
            };
            Writer::new(&doc, &mut fonts).apply_edits(&page, &edits).unwrap();
            page.generate_content().unwrap();
        }
        doc.save().unwrap()
    };
    let linked = Doc::load(&lib, linked).unwrap();
    let text = extract::extract_page(&linked, 0, &mut fonts).unwrap();
    assert_eq!(text.paragraphs.len(), 1);
    assert_eq!(text.paragraphs[0].line_count, 2, "{:?}", text.paragraphs[0].text);

    // ---- 9. Editing a justified, indented paragraph keeps its lines. The source is drawn
    // 6% narrower than the substitute font, as when a PDF embeds a slightly different
    // Times; extraction must detect the layout and calibrate, so unchanged text
    // re-typesets onto the same number of lines.
    let body = concat!(
        "Evaluation metrics likewise reflect different objectives. Execution Accuracy compares ",
        "the execution result of predicted SQL with that of the reference query. Test-Suite ",
        "Accuracy evaluates a query over multiple database states to reduce the likelihood ",
        "that an incorrect query coincidentally returns the correct result."
    );
    let original = TextBlock {
        align: Align::Justify,
        indent: 18.0,
        h_scale: 0.94,
        line_height: 1.15,
        size: 10.0,
        ..block("src", 72.0, 200.0, Some(300.0), body)
    };
    let justified = {
        let doc = Doc::new_empty(&lib).unwrap();
        {
            let page = doc.new_page(612.0, 792.0).unwrap();
            let edits = PageEdits { blocks: vec![original.clone()], ..Default::default() };
            Writer::new(&doc, &mut fonts).apply_edits(&page, &edits).unwrap();
            page.generate_content().unwrap();
        }
        doc.save().unwrap()
    };
    let justified = Doc::load(&lib, justified).unwrap();
    let pt = extract::extract_page(&justified, 0, &mut fonts).unwrap();
    assert_eq!(pt.paragraphs.len(), 1, "{:?}", pt.paragraphs.iter().map(|p| &p.text).collect::<Vec<_>>());
    let para = &pt.paragraphs[0];
    assert_eq!(para.align, Align::Justify);
    assert!((para.indent - 18.0).abs() < 1.0, "indent {}", para.indent);
    assert!(para.h_scale <= 0.945 && para.h_scale > 0.85, "h_scale {}", para.h_scale);
    // Re-typeset exactly as the editor does for an unchanged paragraph.
    let width = para.bounds.width + 0.5;
    let relaid = Writer::new(&scratch, &mut fonts)
        .measure_lines(&para.text, &para.font, para.size, Some(width), para.indent, para.h_scale, &[])
        .unwrap();
    assert_eq!(relaid.len() as u32, para.line_count, "re-typeset text gained lines");

    // ---- 10. Saving a removal must not move other text. Word-style content: one text
    // block split across two content streams, the second positioning its lines
    // relative to the first, with TJ spacing. PDFium rewriting a stream breaks both.
    let split = split_stream_pdf();
    let src = Doc::load(&lib, split.clone()).unwrap();
    let before = extract::extract_page(&src, 0, &mut fonts).unwrap();
    let line_one = before.paragraphs.iter().find(|p| p.text.starts_with("Line one")).unwrap();
    let mut docs = HashMap::new();
    docs.insert(7, Doc::load(&lib, split).unwrap());
    let edits = PageEdits { removed_objects: line_one.object_indices.clone(), ..Default::default() };
    let saved = edit::save(
        &lib,
        &docs,
        &[OutputPage { doc_id: 7, page_index: 0, rotation: 0, edits: Some(edits) }],
        None,
        true,
        &mut fonts, &Default::default())
    .unwrap();
    assert!(saved.warnings.is_empty(), "{:?}", saved.warnings);
    let out = Doc::load(&lib, saved.bytes).unwrap();
    let after = extract::extract_page(&out, 0, &mut fonts).unwrap();
    assert!(!after.paragraphs.iter().any(|p| p.text.starts_with("Line one")), "removed text is still there");
    for p in before.paragraphs.iter().filter(|p| !p.text.starts_with("Line one")) {
        let q = after.paragraphs.iter().find(|q| q.text == p.text).unwrap_or_else(|| panic!("lost {:?}", p.text));
        assert!(
            (q.bounds.x - p.bounds.x).abs() < 0.05 && (q.first_baseline - p.first_baseline).abs() < 0.05,
            "{:?} moved: {:?} -> {:?}",
            p.text,
            (p.bounds.x, p.first_baseline),
            (q.bounds.x, q.first_baseline)
        );
        assert!((q.bounds.width - p.bounds.width).abs() < 0.05, "{:?} lost its spacing", p.text);
    }

    // ---- 11. Text search for watermarks: upright opaque text never matches, not even
    // when it reads exactly the phrase, and a blank query is the same as no query.
    let wm_src = Doc::load(&lib, source_bytes.clone()).unwrap();
    let scan = extract::find_watermarks(&wm_src, Some("  Second Paragraph "), 0, 50).unwrap();
    assert_eq!((scan.marked_objects, scan.matching_text), (1, 0), "upright body text stays: {scan:?}");
    assert!(scan.pages[0].text.is_empty(), "{scan:?}");
    // The tagged watermark is listed once, as tagged, even when the search names it.
    let scan = extract::find_watermarks(&wm_src, Some("confidential"), 0, 50).unwrap();
    assert_eq!((scan.marked_objects, scan.matching_text), (1, 0), "{scan:?}");
    // A page range past the end finds nothing; a range scans only its own pages.
    let past = extract::find_watermarks(&wm_src, None, wm_src.page_count(), 5).unwrap();
    assert!(past.pages.is_empty() && past.marked_objects == 0);
    let scan = extract::find_watermarks(&wm_src, Some("Second paragraph and more"), 0, 50).unwrap();
    assert_eq!(scan.matching_text, 0, "upright body text is never a fragment match");
    let scan = extract::find_watermarks(&wm_src, Some("   "), 0, 50).unwrap();
    assert_eq!((scan.marked_objects, scan.matching_text), (1, 0));

    // ---- 12. Sanitizing on save removes annotations that can run code or carry files,
    // keeps safe links, notes and watermark annotations; without sanitize all stay.
    let annotated = annotated_pdf();
    let adoc = Doc::load(&lib, annotated.clone()).unwrap();
    let scan = extract::find_watermarks(&adoc, None, 0, 50).unwrap();
    assert_eq!(scan.annotations, 1);
    assert_eq!(scan.pages[0].annots, [6]);
    let mut docs = HashMap::new();
    docs.insert(8, Doc::load(&lib, annotated).unwrap());
    let page0 = || OutputPage { doc_id: 8, page_index: 0, rotation: 0, edits: None };
    let all = annots_of(&edit::save(&lib, &docs, &[page0()], None, false, &mut fonts, &Default::default()).unwrap().bytes);
    assert_eq!(all.len(), 8, "{all:?}");
    let safe = annots_of(&edit::save(&lib, &docs, &[page0()], None, true, &mut fonts, &Default::default()).unwrap().bytes);
    assert_eq!(
        safe,
        ["Link/URI:https://example.com", "Link/GoTo", "Watermark", "Text"],
        "unsafe annotations must be removed"
    );
    // removedAnnots edits drop exactly the listed annotations.
    let edits = PageEdits { removed_annots: vec![7, 0, 99], ..Default::default() };
    let pruned = edit::save(&lib, &docs, &[OutputPage { edits: Some(edits), ..page0() }], None, false, &mut fonts, &Default::default())
        .unwrap()
        .bytes;
    let pruned = annots_of(&pruned);
    assert_eq!(pruned.len(), 6, "{pruned:?}");
    assert!(!pruned.iter().any(|a| a == "Text" || a == "Link/JavaScript"), "{pruned:?}");

    // ---- 13. Saving with a watermark stamps every page; saving nothing is an error.
    let stamped = edit::save(&lib, &docs, &[page0(), page0()], Some(&wm), false, &mut fonts, &Default::default()).unwrap();
    let stamped = Doc::load(&lib, stamped.bytes).unwrap();
    assert_eq!(stamped.page_count(), 2);
    assert_eq!(extract::find_watermarks(&stamped, None, 0, 50).unwrap().marked_objects, 2);
    let second = extract::find_watermarks(&stamped, None, 1, 1).unwrap();
    assert_eq!((second.marked_objects, second.pages[0].page_index), (1, 1));
    assert!(edit::save(&lib, &docs, &[], None, true, &mut fonts, &Default::default()).is_err());
    let missing = OutputPage { doc_id: 404, ..page0() };
    assert!(edit::save(&lib, &docs, &[missing], None, true, &mut fonts, &Default::default()).is_err());

    // ---- 14. Drawing centred / right-aligned blocks, blank lines and empty blocks, and
    // rendering with an extra rotation, on a blank page.
    let blank = {
        let doc = Doc::new_empty(&lib).unwrap();
        doc.new_page(612.0, 792.0).unwrap();
        Doc::load(&lib, doc.save().unwrap()).unwrap()
    };
    let only = |b: TextBlock| PageEdits { blocks: vec![b], ..Default::default() };
    let right = only(TextBlock { align: Align::Right, ..block("r", 72.0, 100.0, Some(300.0), "Right edge") });
    let png = edit::render(&lib, &blank, 0, 612, ImageFormat::Png, 0, Some(&right), None, &mut fonts, &Default::default()).unwrap();
    let (x0, _, x1, _, _, _) = ink_box(&png);
    assert!((x1 as f32 - 372.0).abs() <= 3.0 && x0 > 250, "right-aligned ink {x0}..{x1}");
    let centred = only(TextBlock {
        align: Align::Center,
        ..block("c", 72.0, 100.0, Some(300.0), "Centred\n\nlines")
    });
    let png = edit::render(&lib, &blank, 0, 612, ImageFormat::Png, 0, Some(&centred), None, &mut fonts, &Default::default()).unwrap();
    let (x0, y0, x1, y1, _, _) = ink_box(&png);
    assert!(((x0 + x1) as f32 / 2.0 - 222.0).abs() <= 3.0, "centred ink {x0}..{x1}");
    // Three lines (one blank) at 15 pt spacing: the last baseline is at 130.
    assert!(y0 >= 85 && (125..=134).contains(&y1), "centred ink rows {y0}..{y1}");
    let empty = only(block("e", 72.0, 100.0, Some(300.0), " \n "));
    let png = edit::render(&lib, &blank, 0, 612, ImageFormat::Png, 0, Some(&empty), None, &mut fonts, &Default::default()).unwrap();
    assert_eq!(ink_box(&png).0, u32::MAX, "an empty block draws nothing");
    let turned = edit::render(&lib, &blank, 0, 300, ImageFormat::Png, 270, None, None, &mut fonts, &Default::default()).unwrap();
    let (_, _, _, _, w, h) = ink_box(&turned);
    assert!(w == 300 && h < w, "a quarter turn renders landscape: {w}x{h}");

    // ---- 15. Layout through the worker's measuring path.
    let lines = Writer::new(&scratch, &mut fonts)
        .measure_lines("", &helvetica(), 12.0, Some(100.0), 0.0, 1.0, &[])
        .unwrap();
    assert_eq!(lines.len(), 1);
    let narrow = Writer::new(&scratch, &mut fonts)
        .measure_lines("Hello world", &helvetica(), 12.0, Some(100.0), 0.0, 0.5, &[])
        .unwrap();
    let wide = Writer::new(&scratch, &mut fonts)
        .measure_lines("Hello world", &helvetica(), 12.0, Some(100.0), 0.0, 1.0, &[])
        .unwrap();
    assert!((narrow[0].width * 2.0 - wide[0].width).abs() < 0.01, "h_scale scales widths");

    // ---- 16. Comments. The page has a CropBox that does not start at (0, 0), so
    // display space is offset from page space by (100, 742).
    let commented = comment_pdf();
    let cdoc = Doc::load(&lib, commented.clone()).unwrap();
    let listed = annots::list(&cdoc, 0, 5).unwrap();
    assert_eq!(listed.len(), 1);
    let list0 = &listed[0].annots;
    let kinds: Vec<(u32, &str)> = list0.iter().map(|a| (a.index, a.subtype.as_str())).collect();
    assert_eq!(kinds, [(0, "Text"), (2, "Text"), (3, "Highlight")], "popup and hidden note are not listed");
    let note = &list0[0];
    assert_eq!((note.contents.as_str(), note.author.as_str()), ("old", "Ann"));
    assert_eq!(note.date, "D:20240101000000Z");
    assert_eq!((note.popup, note.in_reply_to), (Some(1), None));
    assert_eq!(list0[1].in_reply_to, Some(0));
    assert!((note.rect.x - 50.0).abs() < 0.01 && (note.rect.y - 72.0).abs() < 0.01, "{:?}", note.rect);
    assert_eq!(list0[2].color, Some([255, 255, 0]));
    assert!(annots::list(&cdoc, 1, 1).is_err() && annots::list(&cdoc, 0, 0).is_err());

    // Character boxes in display space: "Hello" starts at x 50, baseline 142.
    let chars = annots::text_chars(&cdoc, 0).unwrap();
    assert_eq!(String::from_utf16_lossy(&chars.codes), "Hello");
    assert_eq!(chars.boxes.len(), 20);
    let (hx, hy, hh) = (chars.boxes[0], chars.boxes[1], chars.boxes[3]);
    assert!((hx - 50.0).abs() < 1.5 && hy < 142.0 && hy + hh > 142.0, "H box {:?}", &chars.boxes[..4]);

    let date = "D:20261126093000+07'00'";
    let new_annots = vec![
        NewAnnot {
            id: "note-1".into(),
            shape: AnnotShape::Note { x: 60.0, y: 100.0 },
            color: [255, 200, 0],
            opacity: 1.0,
            contents: "A new note".into(),
            author: "Linh".into(),
            date: date.into(),
        },
        NewAnnot {
            id: "hl-1".into(),
            shape: AnnotShape::Highlight { rects: vec![Rect { x: 50.0, y: 118.0, width: 60.0, height: 30.0 }] },
            color: [255, 235, 59],
            opacity: 0.5,
            contents: String::new(),
            author: String::new(),
            date: date.into(),
        },
        NewAnnot {
            id: "ink-1".into(),
            shape: AnnotShape::Ink {
                strokes: vec![vec![Point { x: 200.0, y: 300.0 }, Point { x: 300.0, y: 300.0 }]],
                width: 6.0,
            },
            color: [0, 0, 255],
            opacity: 1.0,
            contents: String::new(),
            author: String::new(),
            date: date.into(),
        },
    ];
    let comment_edits = PageEdits {
        changed_annots: vec![AnnotChange { index: 0, contents: Some("new <text>".into()), at: None, date: date.into() }],
        annotations: new_annots.clone(),
        ..Default::default()
    };
    let mut cdocs = HashMap::new();
    cdocs.insert(9, Doc::load(&lib, commented.clone()).unwrap());
    let out = OutputPage { doc_id: 9, page_index: 0, rotation: 0, edits: Some(comment_edits.clone()) };
    let saved = edit::save(&lib, &cdocs, &[out], None, true, &mut fonts, &Default::default()).unwrap().bytes;
    // Comment-only edits never rewrite the page content.
    assert_eq!(page_content(&saved), page_content(&commented), "content stream must be unchanged");
    let dicts = annot_dicts(&saved);
    assert_eq!(dicts.len(), 8, "5 original + 3 new");
    for (sub, nm, flags) in [("Text", "note-1", 28), ("Highlight", "hl-1", 4), ("Ink", "ink-1", 4)] {
        let d = dicts.iter().find(|d| d.contains(&format!("/NM ({nm})"))).unwrap_or_else(|| panic!("{nm}: {dicts:?}"));
        assert!(d.contains(&format!("/Subtype /{sub}")), "{d}");
        assert!(d.contains("/AP"), "{nm} needs an appearance stream: {d}");
        assert!(d.contains(&format!("/F {flags}")), "{nm} flags: {d}");
        assert!(d.contains(&format!("/M ({date})")) && d.contains("/CreationDate"), "{d}");
    }
    let old = dicts.iter().find(|d| d.contains("/NM (n1)")).unwrap();
    assert!(old.contains("new <text>") && old.contains("new &lt;text&gt;"), "contents and /RC updated: {old}");
    assert!(old.contains("/Popup"), "changed in place keeps its popup: {old}");
    assert!(dicts.iter().any(|d| d.contains("/IRT")), "the reply still points at the note");

    let reloaded = Doc::load(&lib, saved.clone()).unwrap();
    let relisted = &annots::list(&reloaded, 0, 1).unwrap()[0].annots;
    let new_note = relisted.iter().find(|a| a.contents == "A new note").expect("new note listed");
    assert_eq!((new_note.subtype.as_str(), new_note.author.as_str()), ("Text", "Linh"));
    assert!(
        (new_note.rect.x - 60.0).abs() < 0.01 && (new_note.rect.y - 100.0).abs() < 0.01,
        "note lands where it was placed: {:?}",
        new_note.rect
    );
    assert_eq!(relisted.iter().find(|a| a.index == 0).unwrap().contents, "new <text>");
    // The ink stroke is drawn: blue pixels along y = 300 (display), x 200..300.
    let png = edit::render(&lib, &reloaded, 0, 412, ImageFormat::Png, 0, None, None, &mut fonts, &Default::default()).unwrap();
    let img = image::load_from_memory(&png).unwrap().to_rgb8();
    let px = img.get_pixel(250, 300).0;
    assert!(px[2] > 150 && px[0] < 100, "ink pixel {px:?}");
    // The same edits render through the scratch path (thumbnails).
    let thumb = edit::render(&lib, &cdoc, 0, 412, ImageFormat::Png, 0, Some(&comment_edits), None, &mut fonts, &Default::default()).unwrap();
    let px = image::load_from_memory(&thumb).unwrap().to_rgb8().get_pixel(250, 300).0;
    assert!(px[2] > 150 && px[0] < 100, "ink in a rendered thumbnail {px:?}");

    // Deleting a note together with its popup and reply leaves the rest.
    let delete = PageEdits { removed_annots: vec![0, 1, 2], ..Default::default() };
    let out = OutputPage { doc_id: 9, page_index: 0, rotation: 0, edits: Some(delete) };
    let pruned = annot_dicts(&edit::save(&lib, &cdocs, &[out], None, true, &mut fonts, &Default::default()).unwrap().bytes);
    assert_eq!(pruned.len(), 2, "{pruned:?}");
    assert!(pruned.iter().all(|d| !d.contains("/Popup") && !d.contains("/IRT")), "{pruned:?}");

    // Moving a note in the file: its rect moves (same size), its text and rich text stay.
    let mut save_with = |edits: PageEdits| {
        let out = OutputPage { doc_id: 9, page_index: 0, rotation: 0, edits: Some(edits) };
        edit::save(&lib, &cdocs, &[out], None, true, &mut fonts, &Default::default()).map(|s| s.bytes)
    };
    let move_to = |index: u32, x: f32, y: f32| PageEdits {
        changed_annots: vec![AnnotChange { index, contents: None, at: Some(Point { x, y }), date: date.into() }],
        ..Default::default()
    };
    let moved = save_with(move_to(0, 300.0, 400.0)).unwrap();
    assert_eq!(page_content(&moved), page_content(&commented), "a move leaves the content alone");
    let moved_doc = Doc::load(&lib, moved.clone()).unwrap();
    let moved_list = annots::list(&moved_doc, 0, 1).unwrap().remove(0).annots;
    let m = moved_list.iter().find(|a| a.index == 0).unwrap();
    assert!((m.rect.x - 300.0).abs() < 0.01 && (m.rect.y - 400.0).abs() < 0.01, "{:?}", m.rect);
    assert!((m.rect.width - note.rect.width).abs() < 0.01 && (m.rect.height - note.rect.height).abs() < 0.01);
    assert_eq!(m.contents, "old", "a move keeps the text");
    let d = annot_dicts(&moved).into_iter().find(|d| d.contains("/NM (n1)")).unwrap();
    assert!(d.contains("/RC") && d.contains(&format!("/M ({date})")), "{d}");
    // Highlights stay with their text; nothing goes off the page (412 × 692 here).
    assert!(save_with(move_to(3, 10.0, 10.0)).unwrap_err().contains("Only notes and drawings"));
    assert!(save_with(move_to(0, 400.0, 10.0)).unwrap_err().contains("outside the page"));
    let off = PageEdits {
        annotations: vec![NewAnnot { shape: AnnotShape::Note { x: 10.0, y: 690.0 }, ..new_annots[0].clone() }],
        ..Default::default()
    };
    assert!(save_with(off).unwrap_err().contains("outside the page"));
    let off_ink = PageEdits {
        annotations: vec![NewAnnot {
            shape: AnnotShape::Ink { strokes: vec![vec![Point { x: 10.0, y: 10.0 }, Point { x: 500.0, y: 10.0 }]], width: 2.0 },
            ..new_annots[2].clone()
        }],
        ..Default::default()
    };
    assert!(save_with(off_ink).unwrap_err().contains("outside the page"));

    // On a page rotated in the app, comments are placed before the rotation, so they
    // turn with the page.
    let out = OutputPage { doc_id: 9, page_index: 0, rotation: 90, edits: Some(comment_edits) };
    let turned = Doc::load(&lib, edit::save(&lib, &cdocs, &[out], None, true, &mut fonts, &Default::default()).unwrap().bytes).unwrap();
    let turned_note = annots::list(&turned, 0, 1).unwrap().remove(0).annots;
    let turned_note = turned_note.iter().find(|a| a.contents == "A new note").unwrap();
    // Saved with /Rotate 90 over upright content: display space stays unturned (its text
    // reads upright there; the UI starts the page at 90°), so the note is where it was put.
    let turned_page = turned.page(0).unwrap();
    assert_eq!((turned_page.rotation(), turned_page.frame_turn()), (1, 0));
    assert!((turned_note.rect.x - 60.0).abs() < 0.5 && (turned_note.rect.y - 100.0).abs() < 0.5, "{:?}", turned_note.rect);

    // ---- 17. Drawings in the file: listed with their strokes in display space, and
    // moved in place (Rect and InkList), drawn at the new place after a save. First the
    // app's own drawing saved above (its appearance stream written by PDFium).
    let own = annots::list(&reloaded, 0, 1).unwrap().remove(0).annots;
    let own = own.iter().find(|a| a.subtype == "Ink").expect("the saved drawing is listed");
    let info = own.ink.as_ref().expect("its strokes are listed");
    assert_eq!(info.strokes, [vec![Point { x: 200.0, y: 300.0 }, Point { x: 300.0, y: 300.0 }]]);
    assert_eq!((info.width, info.opacity), (6.0, 1.0));
    let mut cdocs = HashMap::new();
    cdocs.insert(10, Doc::load(&lib, saved.clone()).unwrap());
    let shift = |index: u32, at: (f32, f32)| PageEdits {
        changed_annots: vec![AnnotChange { index, contents: None, at: Some(Point { x: at.0, y: at.1 }), date: date.into() }],
        ..Default::default()
    };
    let edits = shift(own.index, (own.rect.x + 40.0, own.rect.y + 100.0));
    let out = OutputPage { doc_id: 10, page_index: 0, rotation: 0, edits: Some(edits.clone()) };
    let moved = Doc::load(&lib, edit::save(&lib, &cdocs, &[out], None, true, &mut fonts, &Default::default()).unwrap().bytes).unwrap();
    let after = annots::list(&moved, 0, 1).unwrap().remove(0).annots;
    let after = after.iter().find(|a| a.index == own.index).unwrap();
    assert!((after.rect.x - own.rect.x - 40.0).abs() < 0.05 && (after.rect.y - own.rect.y - 100.0).abs() < 0.05, "{:?}", after.rect);
    let pts = &after.ink.as_ref().unwrap().strokes[0];
    assert!((pts[0].x - 240.0).abs() < 0.05 && (pts[0].y - 400.0).abs() < 0.05 && (pts[1].x - 340.0).abs() < 0.05, "{pts:?}");
    let blue = |png: &[u8], x: u32, y: u32| {
        let px = image::load_from_memory(png).unwrap().to_rgb8().get_pixel(x, y).0;
        px[2] > 150 && px[0] < 100
    };
    let png = edit::render(&lib, &moved, 0, 412, ImageFormat::Png, 0, None, None, &mut fonts, &Default::default()).unwrap();
    assert!(blue(&png, 290, 400) && !blue(&png, 250, 300), "the saved drawing is drawn where it was moved to");
    // Thumbnails render the move through the scratch path.
    let thumb = edit::render(&lib, &cdocs[&10], 0, 412, ImageFormat::Png, 0, Some(&edits), None, &mut fonts, &Default::default()).unwrap();
    assert!(blue(&thumb, 290, 400) && !blue(&thumb, 250, 300), "a moved drawing in a thumbnail");

    // Drawings from other tools on a page turned in the file (/Rotate 90): one with an
    // appearance stream in its own form space, one without (PDFium draws it from the
    // InkList), and one with more points than are listed.
    let inked = ink_pdf();
    cdocs.insert(11, Doc::load(&lib, inked.clone()).unwrap());
    let listed = annots::list(&cdocs[&11], 0, 1).unwrap().remove(0).annots;
    assert_eq!(listed.iter().map(|a| a.subtype.as_str()).collect::<Vec<_>>(), ["Ink", "Ink", "Ink"]);
    let (with_ap, plain, huge) = (&listed[0], &listed[1], &listed[2]);
    // Page (55..145, 60) on a page turned 90° shows as a vertical line at x 60.
    let s = &with_ap.ink.as_ref().unwrap().strokes[0];
    assert!((s[0].x - 60.0).abs() < 0.05 && (s[0].y - 55.0).abs() < 0.05 && (s[1].y - 145.0).abs() < 0.05, "{s:?}");
    assert_eq!((with_ap.ink.as_ref().unwrap().width, with_ap.ink.as_ref().unwrap().opacity), (4.0, 0.5));
    assert_eq!(plain.ink.as_ref().unwrap().width, 1.0, "no /Border: 1 pt");
    assert!(huge.ink.is_none(), "past the point cap no strokes are listed");
    let centre = |a: &novapdf_engine::protocol::AnnotInfo| {
        let s = &a.ink.as_ref().unwrap().strokes[0];
        ((s[0].x + s[s.len() - 1].x) / 2.0, (s[0].y + s[s.len() - 1].y) / 2.0)
    };
    let ((ax, ay), (bx, by)) = (centre(with_ap), centre(plain));
    let edits = PageEdits {
        changed_annots: vec![
            AnnotChange { index: 0, contents: None, at: Some(Point { x: with_ap.rect.x + 100.0, y: with_ap.rect.y + 50.0 }), date: date.into() },
            AnnotChange { index: 1, contents: None, at: Some(Point { x: plain.rect.x - 50.0, y: plain.rect.y + 30.0 }), date: date.into() },
        ],
        ..Default::default()
    };
    let out = OutputPage { doc_id: 11, page_index: 0, rotation: 0, edits: Some(edits) };
    let saved_ink = edit::save(&lib, &cdocs, &[out], None, true, &mut fonts, &Default::default()).unwrap().bytes;
    let dicts = annot_dicts(&saved_ink);
    assert!(dicts[0].contains("/AP"), "the appearance stream is kept: {}", dicts[0]);
    let moved = Doc::load(&lib, saved_ink).unwrap();
    let relisted = annots::list(&moved, 0, 1).unwrap().remove(0).annots;
    assert_eq!(centre(&relisted[0]), (ax + 100.0, ay + 50.0), "InkList moved");
    assert_eq!(centre(&relisted[1]), (bx - 50.0, by + 30.0), "InkList moved");
    let png = edit::render(&lib, &moved, 0, 600, ImageFormat::Png, 0, None, None, &mut fonts, &Default::default()).unwrap();
    let rgb = image::load_from_memory(&png).unwrap().to_rgb8();
    let at = |x: f32, y: f32| rgb.get_pixel(x.round() as u32, y.round() as u32).0;
    let (a_new, a_old) = (at(ax + 100.0, ay + 50.0), at(ax, ay));
    assert!(a_new[2] > 150 && a_new[0] < 200 && a_old[0] > 200, "drawn by its AP at the new place: {a_new:?} {a_old:?}");
    let (b_new, b_old) = (at(bx - 50.0, by + 30.0), at(bx, by));
    // A 1 pt red line: anti-aliased to pink at this scale.
    assert!(b_new[0] > 200 && b_new[1] < 180 && b_old[1] > 200, "drawn from the InkList at the new place: {b_new:?} {b_old:?}");
    // A drawing with too many points to list does not move either.
    let out = OutputPage { doc_id: 11, page_index: 0, rotation: 0, edits: Some(shift(2, (huge.rect.x + 5.0, huge.rect.y))) };
    let err = edit::save(&lib, &cdocs, &[out], None, true, &mut fonts, &Default::default()).map(|_| ()).unwrap_err();
    assert!(err.contains("too large"), "{err}");

    // ---- 18. Outline: flat, in document order, with depth, page and display-space y.
    let odoc = Doc::load(&lib, outline_pdf()).unwrap();
    let o = outline::list(&odoc);
    let rows: Vec<(&str, u32, Option<i32>, bool)> =
        o.items.iter().map(|i| (i.title.as_str(), i.depth, i.page_index, i.open)).collect();
    assert_eq!(
        rows,
        [
            ("Intro", 0, Some(0), true),
            ("Back ground", 1, Some(1), false),
            ("Action", 0, Some(2), false),
            ("Hidden child", 1, Some(0), false),
            ("Web", 0, None, false),
            ("Loop", 0, None, false),
        ],
        "{o:?}"
    );
    let ys: Vec<Option<i32>> = o.items.iter().map(|i| i.y.map(|y| y.round() as i32)).collect();
    // /XYZ 0 700 on a plain Letter page; /Fit has no y; /XYZ null 600 on a page whose
    // CropBox top is 742; a y above the page is clamped to its top.
    assert_eq!(ys, [Some(92), None, Some(142), Some(0), None, None]);
    // "Loop" points back at "Intro": the walk stops there and says so.
    assert!(o.truncated);
    // A document without an outline has none.
    let plain = Doc::load(&lib, comment_pdf()).unwrap();
    assert_eq!(outline::list(&plain), Default::default());

    // ---- 19. Untagged watermarks: large text turned off the axes or see-through is a
    // candidate, keyed by its text; vertical labels, small rotated headers, body text
    // and invisible OCR text are not. Removing the candidates keeps everything else.
    let wdoc = Doc::load(&lib, untagged_watermark_pdf()).unwrap();
    let scan = extract::find_watermarks(&wdoc, None, 0, 50).unwrap();
    assert_eq!((scan.marked_objects, scan.annotations, scan.matching_text), (0, 0, 0));
    let found: Vec<Vec<(u32, &str, bool)>> = scan
        .pages
        .iter()
        .map(|p| p.candidates.iter().map(|c| (c.object, c.key.as_str(), c.lone)).collect())
        .collect();
    assert_eq!(
        found,
        [
            vec![(0, "sample copy", true), (4, "draft draft", true)],
            vec![(0, "sample copy", true)],
            vec![(1, "one off", false), (2, "draft draft", true)],
        ],
        "{scan:?}"
    );
    // Chunks find the same per page.
    assert_eq!(extract::find_watermarks(&wdoc, None, 2, 1).unwrap().pages[0].candidates, scan.pages[2].candidates);
    // A search still lists its matches apart from the candidates.
    let searched = extract::find_watermarks(&wdoc, Some("draft draft"), 0, 50).unwrap();
    assert_eq!((searched.matching_text, searched.pages[0].text.as_slice()), (2, &[4][..]));
    // Upright opaque body text that reads exactly the phrase is not a match.
    let body = extract::find_watermarks(&wdoc, Some("Body text stays"), 0, 50).unwrap();
    assert_eq!(body.matching_text, 0, "{body:?}");
    let mut wdocs = HashMap::new();
    wdocs.insert(12, Doc::load(&lib, untagged_watermark_pdf()).unwrap());
    let edits = PageEdits { removed_objects: vec![0, 4], ..Default::default() };
    let out = OutputPage { doc_id: 12, page_index: 0, rotation: 0, edits: Some(edits) };
    let cleaned = Doc::load(&lib, edit::save(&lib, &wdocs, &[out], None, false, &mut fonts, &Default::default()).unwrap().bytes).unwrap();
    assert!(extract::find_watermarks(&cleaned, None, 0, 50).unwrap().pages.is_empty());
    let left = extract::extract_page(&cleaned, 0, &mut fonts).unwrap();
    let mut texts: Vec<&str> = left.paragraphs.iter().map(|p| p.text.as_str()).chain(left.loose.iter().map(|l| l.text.as_str())).collect();
    texts.sort_unstable();
    assert_eq!(texts, ["Body text stays", "Column label running up the page", "Q1 total"]);

    // ---- 20. Compression: a save of a page with a large picture drawn 2 inches wide is
    // much smaller, opens in PDFium and draws the picture in the same place.
    let mut docs = HashMap::new();
    docs.insert(7, Doc::load(&lib, image_pdf()).unwrap());
    let page = OutputPage { doc_id: 7, page_index: 0, rotation: 0, edits: None };
    let saved = edit::save(&lib, &docs, &[page], None, true, &mut fonts, &Default::default()).unwrap().bytes;
    let (small, warning) = compress::compress_checked(&lib, saved.clone(), CompressLevel::Balanced, 1);
    assert_eq!(warning, None);
    assert!(small.len() * 5 < saved.len(), "{} -> {}", saved.len(), small.len());
    let before = Doc::load(&lib, saved.clone()).unwrap();
    let after = Doc::load(&lib, small).unwrap();
    let png = |d: &Doc| edit::render(&lib, d, 0, 612, ImageFormat::Png, 0, None, None, &mut Fonts::new(), &Default::default()).unwrap();
    let (b, a) = (ink_box(&png(&before)), ink_box(&png(&after)));
    assert!((b.0 as i32 - 72).abs() <= 1 && (b.2 as i32 - 216).abs() <= 1, "{b:?}");
    assert!([(b.0, a.0), (b.1, a.1), (b.2, a.2), (b.3, a.3)].iter().all(|(x, y)| x.abs_diff(*y) <= 1), "{b:?} {a:?}");
    // A file that cannot be compressed, or a result with the wrong page count, keeps the
    // save as it was, with a warning.
    let junk = b"%PDF-1.7
not really".to_vec();
    assert_eq!(compress::compress_checked(&lib, junk.clone(), CompressLevel::Lossless, 1), (junk, Some(compress::COMPRESS_FAILED.into())));
    let (kept, warning) = compress::compress_checked(&lib, saved.clone(), CompressLevel::Lossless, 2);
    assert_eq!((kept == saved, warning.as_deref()), (true, Some(compress::COMPRESS_FAILED)));

    // ---- 21. Watermarks tagged as the PDF spec and Acrobat do, with the name
    // /Subtype /Watermark (PDFium cannot read name values), inline or through the
    // /Properties the page inherits. A /Header artifact is not a watermark.
    let spec = Doc::load(&lib, spec_watermark_pdf()).unwrap();
    let scan = extract::find_watermarks(&spec, None, 0, 50).unwrap();
    assert_eq!(scan.marked_objects, 2, "{scan:?}");
    assert_eq!(scan.pages[0].objects, [1, 2]);
    let text = extract::extract_page(&spec, 0, &mut fonts).unwrap();
    let marked: Vec<(&str, bool)> = text.loose.iter().map(|l| (l.text.as_str(), l.watermark_mark)).collect();
    assert_eq!(marked, [("DRAFT", true), ("SPEC", true)]);
    let paragraphs: Vec<&str> = text.paragraphs.iter().map(|p| p.text.as_str()).collect();
    assert_eq!(paragraphs, ["Running header", "Body text"]);

    // ---- 22. Font subsetting: text that needs an installed TrueType font embeds only
    // the glyphs used. The page draws exactly as with the whole font, its text reads
    // back the same, and a save through `edit::save` is subset too.
    let text = "Xin chào Việt Nam — tiếng Việt có dấu";
    let (full, files) = {
        let doc = Doc::new_empty(&lib).unwrap();
        let page = doc.new_page(612.0, 792.0).unwrap();
        let mut w = Writer::new(&doc, &mut fonts);
        w.apply_edits(&page, &PageEdits { blocks: vec![block("t", 72.0, 100.0, None, text)], ..Default::default() }).unwrap();
        let files = w.embedded_fonts();
        drop(w);
        page.generate_content().unwrap();
        drop(page);
        (doc.save().unwrap(), files)
    };
    assert_eq!(files.len(), 1, "one TrueType font is embedded");
    let file_refs: Vec<&[u8]> = files.iter().map(|f| f.as_slice()).collect();
    let small = subset::subset_checked(&lib, full.clone(), &file_refs, 1);
    assert!(small.len() * 4 < full.len(), "{} -> {}", full.len(), small.len());
    let (before, after) = (Doc::load(&lib, full.clone()).unwrap(), Doc::load(&lib, small.clone()).unwrap());
    let pixels = |d: &Doc| {
        let png = edit::render(&lib, d, 0, 612, ImageFormat::Png, 0, None, None, &mut Fonts::new(), &Default::default()).unwrap();
        image::load_from_memory(&png).unwrap().to_rgba8().into_raw()
    };
    assert!(pixels(&before) == pixels(&after), "the subset page draws differently");
    let read = |d: &Doc| extract::extract_page(d, 0, &mut Fonts::new()).unwrap().paragraphs[0].text.clone();
    assert_eq!(read(&after), read(&before));
    // Not this save's font: left alone.
    assert_eq!(subset::subset_checked(&lib, full.clone(), &[b"other".as_slice()], 1), full);

    let mut docs = HashMap::new();
    docs.insert(9, Doc::load(&lib, full.clone()).unwrap());
    let edits = PageEdits { blocks: vec![block("u", 72.0, 300.0, None, "Đây là một dòng mới")], ..Default::default() };
    let page = OutputPage { doc_id: 9, page_index: 0, rotation: 0, edits: Some(edits) };
    let saved = edit::save(&lib, &docs, &[page], None, false, &mut fonts, &Default::default()).unwrap().bytes;
    let fonts_in = |pdf: &[u8]| -> Vec<(String, bool)> {
        let d = lopdf::Document::load_mem(pdf).unwrap();
        let mut v: Vec<(String, bool)> = d
            .objects
            .values()
            .filter_map(|o| o.as_dict().ok())
            .filter(|f| f.get(b"Subtype").and_then(lopdf::Object::as_name).ok() == Some(b"CIDFontType2".as_slice()))
            .map(|f| (String::from_utf8_lossy(f.get(b"BaseFont").unwrap().as_name().unwrap()).into_owned(), f.get(b"CIDToGIDMap").is_ok()))
            .collect();
        v.sort();
        v
    };
    // Both the new text's font and the source page's whole copy of the same file (from a
    // save without subsetting) are subset, each to the glyphs its own page text uses.
    let found = fonts_in(&saved);
    assert_eq!(found.len(), 2, "{found:?}");
    assert!(found.iter().all(|(name, mapped)| *mapped && name.as_bytes()[6] == b'+'), "{found:?}");
    assert!(saved.len() * 4 < full.len(), "{} -> {}", full.len(), saved.len());

    // ---- 23. Pages whose file has /Rotate. Display space is turned to the frame in
    // which the page's text reads upright. A page drawn turned to read upright as shown
    // (section 1's second page, as landscape exports do) keeps its /Rotate as the frame.
    // A page whose upright content the /Rotate turns, as NovaQuire saves a page turned in
    // Organize, is read unturned, so its lines group into paragraphs again. A page with
    // no text keeps its /Rotate.
    let first = Doc::load(&lib, source_bytes.clone()).unwrap();
    let drawn = first.page(1).unwrap();
    assert_eq!((drawn.rotation(), drawn.frame_turn(), drawn.display_size()), (1, 1, (792.0, 612.0)));
    let turned_bytes = {
        let doc = Doc::new_empty(&lib).unwrap();
        {
            let page = doc.new_page(612.0, 792.0).unwrap();
            let mut w = Writer::new(&doc, &mut fonts);
            let edits = PageEdits {
                blocks: vec![block("t", 72.0, 100.0, Some(300.0),
                    "Upright content on a page the file turns, long enough to wrap onto a second line.")],
                ..Default::default()
            };
            w.apply_edits(&page, &edits).unwrap();
            page.generate_content().unwrap();
            page.set_rotation(1);
        }
        {
            let page = doc.new_page(612.0, 792.0).unwrap();
            page.set_rotation(3);
            page.generate_content().unwrap();
        }
        doc.save().unwrap()
    };
    let turned = Doc::load(&lib, turned_bytes).unwrap();
    let up = turned.page(0).unwrap();
    assert_eq!((up.rotation(), up.frame_turn(), up.display_size()), (1, 0, (612.0, 792.0)));
    let up_text = extract::extract_page(&turned, 0, &mut fonts).unwrap();
    let texts: Vec<&str> = up_text.paragraphs.iter().map(|p| p.text.as_str()).collect();
    assert!(up_text.paragraphs.iter().any(|p| p.text.starts_with("Upright content") && p.wrap), "{texts:?}");
    assert!(up_text.loose.is_empty(), "{:?}", up_text.loose.iter().map(|l| &l.text).collect::<Vec<_>>());
    // Still shown turned, as the file says: PDFium renders its /Rotate.
    let up_png = edit::render(&lib, &turned, 0, 792, ImageFormat::Png, 0, None, None, &mut fonts, &Default::default()).unwrap();
    let (_, _, _, _, w, h) = ink_box(&up_png);
    assert_eq!((w, h), (792, 612));
    let blank = turned.page(1).unwrap();
    assert_eq!((blank.rotation(), blank.frame_turn()), (3, 3));

    // ---- 24. Form fields: listed with their values, drawn in renders, filled in on a
    // second copy of the document, and still a working form after a save.
    let form_bytes = form_pdf();
    let mut docs = HashMap::new();
    docs.insert(11, Doc::load(&lib, form_bytes.clone()).unwrap());
    docs.insert(13, Doc::load(&lib, outline_pdf()).unwrap());
    let src = &docs[&11];
    let listed = forms::list(src, 0, 5).unwrap();
    assert_eq!(listed.len(), 1);
    let summary = |fields: &[FieldInfo]| -> Vec<String> {
        fields
            .iter()
            .map(|f| format!("{} {:?} {} [{}] {} {:?}", f.index, f.kind, f.name, f.value, f.checked, f.selected))
            .collect()
    };
    assert_eq!(
        summary(&listed[0].fields),
        [
            "1 Text form.name [Old] false None",
            "2 Text city [Hanoi] false None",
            "3 Radio sex [] false None",
            "4 Radio sex [] false None",
            "5 Checkbox agree [] false None",
            "6 Combo country [] false Some(0)",
        ]
    );
    let name = &listed[0].fields[0];
    assert_eq!((name.rect.x, name.rect.y, name.rect.width, name.rect.height), (100.0, 72.0, 200.0, 20.0));
    assert_eq!((name.max_len, name.font_size, name.read_only), (Some(40), 12.0, false));
    assert_eq!(listed[0].fields[5].options, ["Vietnam", "Japan", "Denmark"]);
    listed[0].validate().unwrap();
    assert!(forms::list(src, 1, 1).is_err());
    // A document without a form lists nothing, and is not asked page by page.
    assert!(forms::list(&Doc::load(&lib, outline_pdf()).unwrap(), 0, 3).unwrap().is_empty());

    // Renders draw the fields: the text in the file shows, and a ticked box is dark.
    let dark = |png: &[u8], (x0, y0, x1, y1): (u32, u32, u32, u32)| -> usize {
        let img = image::load_from_memory(png).unwrap().to_luma8();
        (y0..y1).flat_map(|y| (x0..x1).map(move |x| (x, y))).filter(|&(x, y)| img.get_pixel(x, y).0[0] < 128).count()
    };
    const NAME: (u32, u32, u32, u32) = (100, 72, 300, 92);
    const CITY: (u32, u32, u32, u32) = (100, 112, 300, 132);
    const RADIO_M: (u32, u32, u32, u32) = (100, 158, 114, 172);
    const RADIO_F: (u32, u32, u32, u32) = (130, 158, 144, 172);
    const AGREE: (u32, u32, u32, u32) = (100, 198, 114, 212);
    let plain = edit::render(&lib, src, 0, 612, ImageFormat::Png, 0, None, None, &mut fonts, &Default::default()).unwrap();
    assert!(dark(&plain, NAME) > 20 && dark(&plain, CITY) > 20, "field text is drawn");
    assert_eq!((dark(&plain, AGREE), dark(&plain, RADIO_F)), (0, 0));

    let text = |index: u32, t: &str| FieldEdit { index, text: Some(t.into()), checked: None, selected: None };
    let check = |index: u32, on: bool| FieldEdit { index, text: None, checked: Some(on), selected: None };
    let pick = |index: u32, i: u32| FieldEdit { index, text: None, checked: None, selected: Some(i) };
    let fill = PageEdits {
        fields: vec![text(1, "Linh Nguyen"), text(2, ""), check(4, true), check(5, true), pick(6, 1)],
        ..Default::default()
    };
    assert!(!fill.is_empty() && fill.page_is_unchanged());
    fill.validate().unwrap();
    // Fields only: drawn from a filled copy. With a text box too: the page comes from a
    // scratch copy and the fields are drawn over it, also when the page is turned.
    let filled = edit::render(&lib, src, 0, 612, ImageFormat::Png, 0, Some(&fill), None, &mut fonts, &Default::default()).unwrap();
    assert!(dark(&filled, AGREE) > 100 && dark(&filled, RADIO_F) > 100, "ticked boxes are drawn");
    assert_eq!((dark(&filled, RADIO_M), dark(&filled, CITY)), (0, 0), "an emptied field is blank");
    assert_ne!(dark(&filled, NAME), dark(&plain, NAME));
    let mixed = PageEdits { blocks: vec![block("f", 72.0, 400.0, None, "Stamp")], ..fill.clone() };
    let over = edit::render(&lib, src, 0, 612, ImageFormat::Png, 0, Some(&mixed), None, &mut fonts, &Default::default()).unwrap();
    assert!(dark(&over, AGREE) > 100 && dark(&over, (70, 385, 120, 402)) > 20);
    let turned = edit::render(&lib, src, 0, 792, ImageFormat::Png, 90, Some(&mixed), None, &mut fonts, &Default::default()).unwrap();
    // Turned 90° clockwise, the point (x, y) of a 792-high page shows at (792 - y, x).
    assert!(dark(&turned, (792 - 212, 100, 792 - 198, 114)) > 100, "fields turn with the page");
    // A value of the wrong kind, or an option the field does not have, is refused.
    for bad in [check(1, true), text(5, "x"), pick(6, 9), check(3, false)] {
        let e = PageEdits { fields: vec![bad], ..Default::default() };
        assert!(edit::render(&lib, src, 0, 100, ImageFormat::Png, 0, Some(&e), None, &mut fonts, &Default::default()).is_err());
    }
    // An edit for something that is not a field (the comment at index 0) is skipped.
    let stray = PageEdits { fields: vec![text(0, "x"), text(99, "x")], ..Default::default() };
    edit::render(&lib, src, 0, 100, ImageFormat::Png, 0, Some(&stray), None, &mut fonts, &Default::default()).unwrap();
    // The source document is as it was.
    assert_eq!(summary(&forms::list(src, 0, 1).unwrap()[0].fields)[0], "1 Text form.name [Old] false None");

    // Saved with the comment removed (so every annotation index shifts), a new comment
    // and a text box: the result is a form again, with names, values and defaults.
    let save_edits = PageEdits {
        removed_annots: vec![0],
        annotations: vec![NewAnnot {
            id: "n1".into(),
            shape: AnnotShape::Note { x: 400.0, y: 300.0 },
            color: [255, 200, 0],
            opacity: 1.0,
            contents: "note".into(),
            author: "a".into(),
            date: "D:20261215120000Z".into(),
        }],
        ..mixed.clone()
    };
    let page = OutputPage { doc_id: 11, page_index: 0, rotation: 0, edits: Some(save_edits) };
    let saved = edit::save(&lib, &docs, &[page], None, false, &mut fonts, &Default::default()).unwrap();
    assert!(saved.warnings.is_empty(), "{:?}", saved.warnings);
    let after = [
        "0 Text form.name [Linh Nguyen] false None",
        "1 Text city [] false None",
        "2 Radio sex [] false None",
        "3 Radio sex [] true None",
        "4 Checkbox agree [] true None",
        "5 Combo country [] false Some(1)",
    ];
    let reopened = Doc::load(&lib, saved.bytes.clone()).unwrap();
    assert_eq!(summary(&forms::list(&reopened, 0, 1).unwrap()[0].fields), after);
    let again = edit::render(&lib, &reopened, 0, 612, ImageFormat::Png, 0, None, None, &mut fonts, &Default::default()).unwrap();
    assert!(dark(&again, AGREE) > 100 && dark(&again, RADIO_F) > 100 && dark(&again, RADIO_M) == 0);
    let d = lopdf::Document::load_mem(&saved.bytes).unwrap();
    let acro = d.catalog().unwrap().get_deref(b"AcroForm", &d).unwrap().as_dict().unwrap();
    let roots = acro.get(b"Fields").unwrap().as_array().unwrap();
    let mut names: Vec<String> = roots
        .iter()
        .map(|r| {
            let f = d.get_dictionary(r.as_reference().unwrap()).unwrap();
            let v = f.get(b"V").map(|v| format!("{v:?}")).unwrap_or_default();
            format!("{} {v}", String::from_utf8_lossy(f.get(b"T").unwrap().as_str().unwrap()))
        })
        .collect();
    names.sort();
    assert_eq!(names.len(), 5, "{names:?}");
    assert!(names[1].starts_with("city ") && !names[1].contains("Hanoi"), "{names:?}");
    assert!(names[4].starts_with("sex /F"), "{names:?}");
    assert_eq!(acro.get(b"DA").unwrap().as_str().unwrap(), b"/Helv 12 Tf 0 g");
    let dr_fonts = acro.get_deref(b"DR", &d).unwrap().as_dict().unwrap().get_deref(b"Font", &d).unwrap().as_dict().unwrap();
    assert!(dr_fonts.has(b"Helv"));
    // The tag that tied copies to their source is gone, and so are scripts.
    let raw = String::from_utf8_lossy(&saved.bytes);
    assert!(!raw.contains("NQSrc"), "the tag is left in the save");
    assert!(!raw.contains("app.alert") && !raw.contains("/AA"), "a script is left in the save");

    // The saved file can be filled in and saved again.
    let mut docs2 = HashMap::new();
    docs2.insert(12, reopened);
    let second = PageEdits { fields: vec![text(1, "Da Nang"), check(2, true), check(4, false)], ..Default::default() };
    let page = OutputPage { doc_id: 12, page_index: 0, rotation: 0, edits: Some(second) };
    let saved2 = edit::save(&lib, &docs2, &[page], None, false, &mut fonts, &Default::default()).unwrap();
    assert!(saved2.warnings.is_empty());
    let twice = Doc::load(&lib, saved2.bytes).unwrap();
    assert_eq!(
        summary(&forms::list(&twice, 0, 1).unwrap()[0].fields),
        [after[0], "1 Text city [Da Nang] false None", "2 Radio sex [] true None", "3 Radio sex [] false None", "4 Checkbox agree [] false None", after[5]]
    );

    // A page saved twice, next to a page from a file without a form: one form, and
    // the plain file's page is untouched.
    let pages = [
        OutputPage { doc_id: 13, page_index: 0, rotation: 0, edits: None },
        OutputPage { doc_id: 11, page_index: 0, rotation: 0, edits: None },
        OutputPage { doc_id: 11, page_index: 0, rotation: 90, edits: Some(fill.clone()) },
    ];
    let merged = edit::save(&lib, &docs, &pages, None, true, &mut fonts, &Default::default()).unwrap();
    assert!(merged.warnings.is_empty());
    let merged = Doc::load(&lib, merged.bytes).unwrap();
    let both = forms::list(&merged, 0, 3).unwrap();
    assert_eq!((both[0].fields.len(), both[1].fields.len(), both[2].fields.len()), (0, 6, 6));

    // A protected file: the copy that is filled in, and the field tree, open with its password.
    let locked = encrypt::encrypt(&form_bytes, "pw", &[7u8; 32]).unwrap();
    let mut docs3 = HashMap::new();
    docs3.insert(14, Doc::load_from(&lib, Backing::Owned(locked), Some("pw")).unwrap());
    let page = OutputPage { doc_id: 14, page_index: 0, rotation: 0, edits: Some(fill.clone()) };
    let unlocked = edit::save(&lib, &docs3, &[page], None, false, &mut fonts, &Default::default()).unwrap();
    assert!(unlocked.warnings.is_empty(), "{:?}", unlocked.warnings);
    let unlocked = Doc::load(&lib, unlocked.bytes).unwrap();
    assert_eq!(summary(&forms::list(&unlocked, 0, 1).unwrap()[0].fields)[0], "1 Text form.name [Linh Nguyen] false None");

    // A save whose field tree cannot be read keeps PDFium's bytes and says so.
    let plan = forms::Plan {
        pages: vec![(11, 0)],
        sources: HashMap::from([(11, forms::Source { bytes: b"not a pdf", password: None })]),
        values: Vec::new(),
    };
    let tagged = {
        let out = Doc::new_empty(&lib).unwrap();
        out.import_pages(src, &[0]).unwrap();
        forms::tag_widgets(&out.page(0).unwrap(), 0);
        out.save().unwrap()
    };
    let (kept, warning) = forms::restore_checked(&lib, tagged.clone(), &plan, 1);
    assert_eq!(warning.as_deref(), Some(forms::RESTORE_FAILED));
    assert!(!String::from_utf8_lossy(&kept).contains("NQSrc"), "the tag is taken out all the same");
    let (kept, warning) = forms::restore_checked(&lib, b"junk".to_vec(), &plan, 1);
    assert_eq!((kept.as_slice(), warning.as_deref()), (b"junk".as_slice(), Some(forms::RESTORE_FAILED)));
    let (kept, warning) = forms::restore_checked(&lib, tagged, &plan, 2);
    assert!(String::from_utf8_lossy(&kept).contains("NQSrc") && warning.is_some(), "a failed check keeps the save");

    // ---- 25. CJK text. CJK system fonts ship as collections (.ttc): the face is cut
    // out and embedded, so the text draws instead of falling back to Helvetica, which
    // has no CJK glyphs. Wrapped lines break between characters and read back without
    // spaces; the save is subset like any other embedded font.
    cjk_section(&lib, &mut fonts);

    // ---- 26. An edited paragraph keeps the font embedded in the file while that font
    // has every character typed; otherwise, or with its font changed, it falls back to
    // an installed font. Layout measures with the font that is drawn.
    source_font_section(&lib, &mut fonts);

    // ---- 27. Pictures: listed, replaced (fitted inside the old box, in the old one's
    // place in the drawing order) in renders and saves, and deleted.
    picture_section(&lib, &mut fonts);

    // ---- 28. Equations: drawn as path objects tagged with their LaTeX, read back for
    // editing, and replaced by an edit.
    equation_section(&lib, &mut fonts);

    // ---- 29. Equations Word drew: Cambria Math embedded with a ToUnicode map that
    // leaves out its script-size and display-size glyphs. Found apart from the prose,
    // read with those glyphs' characters, rebuilt as LaTeX, and removed by an edit.
    word_equation_section(&lib, &mut fonts);

    // ---- 30. Tables: cells stacked in a column are lines one under the other, and
    // only the border drawn between them says they are not one paragraph.
    table_section(&lib, &mut fonts);

    // ---- 31. Mathematics in a text block: each `$…$` sent with its outlines takes
    // the room they need in the line, never breaks, and is drawn on the baseline.
    inline_math_section(&lib, &mut fonts);

    // ---- 32. Moved objects: text, a picture and a shape moved as they are, in
    // renders and in saves, with everything else where it was.
    move_section(&lib, &mut fonts);

    // ---- 33. An edited paragraph keeps the lines the edit left alone: they stay
    // as the file drew them, and only the lines that changed are drawn again.
    kept_lines_section(&lib, &mut fonts);

    // ---- 34. A table's column of numbers: its cells are right-aligned, and an
    // edited cell keeps its right edge.
    column_section(&lib, &mut fonts);

    // ---- 35. A line in several styles keeps them through an edit: each part is
    // drawn as the run it came from, and typed text takes the style beside it.
    styled_runs_section(&lib, &mut fonts);

    // ---- 36. A table row Word wrote as one text object: cut at its column borders
    // into a paragraph per cell, and one cell edited with the others kept.
    row_object_section(&lib, &mut fonts);

    // ---- 37. The engine as the worker runs it: each request through
    // `Engine::respond`, as JSON, with its errors.
    engine_section(&lib, &source_bytes);
}

/// Sends one request to the engine, as the worker does: `Ok` with the result and
/// bytes, or `Err` with the message.
fn ask(engine: &mut Engine, req: serde_json::Value, payload: Vec<u8>) -> Result<(serde_json::Value, Vec<u8>), String> {
    let req: Request = serde_json::from_value(req).unwrap();
    match engine.respond(req, payload) {
        (Response::Ok { result }, bytes) => Ok((result, bytes)),
        (Response::Err { message }, _) => Err(message),
    }
}

fn engine_section(lib: &Lib, source: &[u8]) {
    use serde_json::json;
    let mut engine = Engine::new(lib);
    // A font handed in (as the web version does) is one new text can be set in.
    engine.add_font(std::fs::read(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fonts/Tuffy.ttf")).unwrap());
    let (lines, _) = ask(&mut engine, json!({ "op": "layout", "text": "Tuffy", "font": { "family": "Tuffy" }, "size": 12, "width": null }), Vec::new()).unwrap();
    assert_eq!(lines["lineStarts"], json!([0]));

    // Open: one entry per page, in display space. Section 1's second page is drawn to
    // read upright as shown, so its /Rotate is its frame and nothing is left to turn.
    let (pages, _) = ask(&mut engine, json!({ "op": "open", "docId": 1, "turns": true }), source.to_vec()).unwrap();
    let pages = pages.as_array().unwrap();
    assert_eq!(pages.len(), 2);
    assert_eq!((pages[1]["width"].as_f64(), pages[1]["height"].as_f64()), (Some(792.0), Some(612.0)));
    assert!(pages[1].get("rotation").is_none());
    // A page whose upright text a /Rotate turns starts turned, with `turns` only.
    let turned = {
        let doc = Doc::new_empty(lib).unwrap();
        let page = doc.new_page(612.0, 792.0).unwrap();
        let mut fonts = Fonts::new();
        let edits = PageEdits { blocks: vec![block("t", 72.0, 100.0, None, "Upright text")], ..Default::default() };
        Writer::new(&doc, &mut fonts).apply_edits(&page, &edits).unwrap();
        page.generate_content().unwrap();
        page.set_rotation(1);
        drop(page);
        doc.save().unwrap()
    };
    let (pages, _) = ask(&mut engine, json!({ "op": "open", "docId": 5, "turns": true }), turned.clone()).unwrap();
    assert_eq!(pages[0]["rotation"], 90);
    // Its size is in display space: unturned.
    assert_eq!((pages[0]["width"].as_f64(), pages[0]["height"].as_f64()), (Some(612.0), Some(792.0)));
    let (pages, _) = ask(&mut engine, json!({ "op": "open", "docId": 2 }), turned).unwrap();
    assert!(pages[0].get("rotation").is_none());
    let (_, _) = ask(&mut engine, json!({ "op": "open", "docId": 2 }), source.to_vec()).unwrap();
    assert_eq!(ask(&mut engine, json!({ "op": "open", "docId": 3 }), b"not a pdf".to_vec()).unwrap_err(), "This file is not a valid PDF or is damaged.");
    assert!(ask(&mut engine, json!({ "op": "open", "docId": 3, "password": "x".repeat(10_000) }), source.to_vec()).is_err());
    // Shared memory is the worker's to map; the engine alone refuses it.
    assert!(ask(&mut engine, json!({ "op": "openShared", "docId": 3, "handle": 1, "len": 10 }), Vec::new()).is_err());

    // Reading requests.
    let (_, png) = ask(&mut engine, json!({ "op": "render", "docId": 1, "pageIndex": 0, "width": 300, "format": "png", "edits": null, "watermark": null }), Vec::new()).unwrap();
    assert!(png.starts_with(b"\x89PNG"));
    let (text, _) = ask(&mut engine, json!({ "op": "extract", "docId": 1, "pageIndex": 0 }), Vec::new()).unwrap();
    assert!(text["paragraphs"][0]["text"].as_str().unwrap().starts_with("The quick brown fox"));
    let (marks, _) = ask(&mut engine, json!({ "op": "findWatermarks", "docId": 1, "text": "CONFIDENTIAL", "first": 0, "count": 2 }), Vec::new()).unwrap();
    assert!(marks["markedObjects"].as_u64().unwrap() + marks["matchingText"].as_u64().unwrap() >= 1);
    for op in ["annotations", "fields"] {
        assert!(ask(&mut engine, json!({ "op": op, "docId": 1, "first": 0, "count": 2 }), Vec::new()).is_ok(), "{op}");
    }
    assert!(ask(&mut engine, json!({ "op": "textChars", "docId": 1, "pageIndex": 0 }), Vec::new()).is_ok());
    let (outline, _) = ask(&mut engine, json!({ "op": "outline", "docId": 1 }), Vec::new()).unwrap();
    assert_eq!(outline["items"].as_array().unwrap().len(), 0);
    for op in ["extract", "textChars"] {
        assert_eq!(ask(&mut engine, json!({ "op": op, "docId": 9, "pageIndex": 0 }), Vec::new()).unwrap_err(), "Document is not open", "{op}");
    }
    for op in ["findWatermarks", "annotations", "fields"] {
        assert_eq!(ask(&mut engine, json!({ "op": op, "docId": 9, "first": 0, "count": 1 }), Vec::new()).unwrap_err(), "Document is not open", "{op}");
    }
    assert_eq!(ask(&mut engine, json!({ "op": "outline", "docId": 9 }), Vec::new()).unwrap_err(), "Document is not open");
    assert_eq!(ask(&mut engine, json!({ "op": "render", "docId": 9, "pageIndex": 0, "width": 300, "format": "png", "edits": null, "watermark": null }), Vec::new()).unwrap_err(), "Document is not open");

    // Layout, plain and in a font of the page.
    let layout = json!({ "op": "layout", "text": "The quick brown fox jumps over the lazy dog.", "font": { "family": "Helvetica" }, "size": 12, "width": 100 });
    let (lines, _) = ask(&mut engine, layout.clone(), Vec::new()).unwrap();
    assert!(lines["lineStarts"].as_array().unwrap().len() > 1);
    assert!(lines["sourceFont"].is_null());
    let para = &text["paragraphs"][0];
    let mut sourced = layout.clone();
    sourced["source"] = json!({ "docId": 1, "pageIndex": 0, "object": para["sourceObject"], "font": para["font"] });
    let (lines, _) = ask(&mut engine, sourced.clone(), Vec::new()).unwrap();
    assert!(!lines["sourceFont"].is_null());
    sourced["source"]["docId"] = json!(9);
    assert_eq!(ask(&mut engine, sourced, Vec::new()).unwrap_err(), "Document is not open");
    let mut bad = layout;
    bad["size"] = json!(-1);
    assert!(ask(&mut engine, bad, Vec::new()).is_err());

    // Pictures: a render that names one not loaded asks for it again.
    let picture = {
        let mut out = Vec::new();
        image::RgbImage::from_pixel(4, 4, image::Rgb([200, 0, 0])).write_to(&mut std::io::Cursor::new(&mut out), image::ImageFormat::Png).unwrap();
        out
    };
    let replace = json!({ "replacedImages": [{ "index": 0, "image": 7 }] });
    let render = json!({ "op": "render", "docId": 1, "pageIndex": 0, "width": 300, "format": "png", "edits": replace, "watermark": null });
    assert_eq!(ask(&mut engine, render.clone(), Vec::new()).unwrap_err(), novapdf_engine::protocol::IMAGE_NOT_LOADED);
    ask(&mut engine, json!({ "op": "loadImage", "id": 7 }), picture).unwrap();
    assert!(ask(&mut engine, json!({ "op": "loadImage", "id": 8 }), b"not a picture".to_vec()).is_err());

    // Save: plain, compressed and encrypted, and refused with a bad key.
    let pages = json!([{ "docId": 1, "pageIndex": 0 }, { "docId": 2, "pageIndex": 1 }]);
    let (result, pdf) = ask(&mut engine, json!({ "op": "save", "pages": pages, "watermark": null, "sanitize": true }), Vec::new()).unwrap();
    assert!(pdf.starts_with(b"%PDF-"));
    assert!(result["warnings"].as_array().unwrap().is_empty());
    let key: Vec<u8> = (0..32).collect();
    let save = json!({ "op": "save", "pages": pages, "watermark": null, "sanitize": true, "compress": "lossless", "encrypt": { "password": "pw", "key": key } });
    let (_, locked) = ask(&mut engine, save.clone(), Vec::new()).unwrap();
    assert_eq!(ask(&mut engine, json!({ "op": "open", "docId": 4 }), locked.clone()).unwrap_err(), novapdf_engine::protocol::NEEDS_PASSWORD);
    let (opened, _) = ask(&mut engine, json!({ "op": "open", "docId": 4, "password": "pw" }), locked).unwrap();
    assert_eq!(opened.as_array().unwrap().len(), 2);
    let mut bad = save;
    bad["encrypt"]["key"] = json!([1, 2, 3]);
    assert_eq!(ask(&mut engine, bad, Vec::new()).unwrap_err(), "The encryption key is invalid.");

    // Word import: garbage is refused, with or without the `docx` feature.
    assert!(ask(&mut engine, json!({ "op": "convertDocx" }), b"not a zip".to_vec()).is_err());

    // Close frees the document; a panic becomes an error reply, not a crash.
    ask(&mut engine, json!({ "op": "close", "docId": 1 }), Vec::new()).unwrap();
    assert_eq!(ask(&mut engine, json!({ "op": "extract", "docId": 1, "pageIndex": 0 }), Vec::new()).unwrap_err(), "Document is not open");
    let (response, _) = engine.run(|_| panic!("hostile input"));
    assert!(matches!(response, Response::Err { message } if message == "Something broke while reading this file"));
}

/// One Letter page with a table row drawn as Word draws it: the three cells in one
/// `TJ` (10 pt Helvetica from x 80, baseline at y 500), spaced apart to their
/// columns, and the column borders as thin filled rectangles, one per cell side.
fn row_object_pdf() -> Vec<u8> {
    use lopdf::{Document, Object, Stream, dictionary};
    let mut doc = Document::with_version("1.7");
    let pages_id = doc.new_object_id();
    let font = doc.add_object(dictionary! { "Type" => "Font", "Subtype" => "Type1", "BaseFont" => "Helvetica" });
    // "Alpha" ends at 105.6, "Beta" is 135.6 to 156.2, "Gamma" starts at 186.2.
    let content = "BT /F1 10 Tf 1 0 0 1 80 500 Tm [(Alpha) -3000 (Beta) -3000 (Gamma)] TJ ET \
                   74 488 0.5 26 re f 120 488 0.5 26 re f 120.4 488 0.5 26 re f 171 488 0.5 26 re f 240 488 0.5 26 re f";
    let content = doc.add_object(Stream::new(dictionary! {}, content.as_bytes().to_vec()));
    let page = doc.add_object(dictionary! {
        "Type" => "Page", "Parent" => pages_id, "Contents" => content,
        "Resources" => dictionary! { "Font" => dictionary! { "F1" => font } },
        "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
    });
    doc.objects.insert(pages_id, Object::Dictionary(dictionary! { "Type" => "Pages", "Kids" => vec![page.into()], "Count" => 1 }));
    let catalog = doc.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages_id });
    doc.trailer.set("Root", catalog);
    let mut out = Vec::new();
    doc.save_to(&mut out).unwrap();
    out
}

fn row_object_section(lib: &Lib, fonts: &mut Fonts) {
    let src = row_object_pdf();
    let doc = Doc::load(lib, src.clone()).unwrap();
    let before = extract::extract_page(&doc, 0, fonts).unwrap();
    let texts: Vec<&str> = before.paragraphs.iter().map(|p| p.text.as_str()).collect();
    assert_eq!(texts, ["Alpha", "Beta", "Gamma"], "a paragraph per cell");
    let object = before.paragraphs[0].object_indices.clone();
    assert!(before.paragraphs.iter().all(|p| p.object_indices == object), "each draws with the row's object");
    // Each cell starts where its text does.
    let xs: Vec<f32> = before.paragraphs.iter().map(|p| p.bounds.x).collect();
    for (x, want) in xs.iter().zip([80.0, 135.6, 186.2]) {
        assert!((x - want).abs() < 1.0, "{xs:?}");
    }

    // Typing into "Beta" takes the row's object: the app keeps the other cells as
    // blocks, unchanged. Unchanged, the first could keep the object as it is, and
    // with it the old "Beta"; an object two blocks came from is drawn again.
    let mut blocks: Vec<TextBlock> = before.paragraphs.iter().map(|p| block_from(p, &p.text)).collect();
    blocks[1].text = "Delta".into();
    for (k, b) in blocks.iter_mut().enumerate() {
        b.id = format!("cell{k}");
    }
    let mut docs = HashMap::new();
    docs.insert(1, Doc::load(lib, src).unwrap());
    let edits = PageEdits { removed_objects: object, blocks, ..Default::default() };
    let page = OutputPage { doc_id: 1, page_index: 0, rotation: 0, edits: Some(edits) };
    let saved = edit::save(lib, &docs, &[page], None, false, fonts, &Default::default()).unwrap();
    assert!(saved.warnings.is_empty(), "{:?}", saved.warnings);
    let after = extract::extract_page(&Doc::load(lib, saved.bytes).unwrap(), 0, fonts).unwrap();
    let texts: Vec<&str> = after.paragraphs.iter().map(|p| p.text.as_str()).collect();
    assert_eq!(texts, ["Alpha", "Delta", "Gamma"]);
    for (p, want) in after.paragraphs.iter().zip(&xs) {
        assert!((p.bounds.x - want).abs() < 1.0, "{} moved: {:?} from {want}", p.text, p.bounds);
    }
}

/// One Letter page with one line, baseline at y 500: "Author" with a subscript "1"
/// (8 pt, 3 pt under the line), plain text, then "bold red" in bold and red.
fn styled_runs_pdf() -> Vec<u8> {
    use lopdf::{Document, Object, Stream, dictionary};
    let mut doc = Document::with_version("1.7");
    let pages_id = doc.new_object_id();
    let font = doc.add_object(dictionary! { "Type" => "Font", "Subtype" => "Type1", "BaseFont" => "Helvetica" });
    let bold = doc.add_object(dictionary! { "Type" => "Font", "Subtype" => "Type1", "BaseFont" => "Helvetica-Bold" });
    let content = "BT /F1 12 Tf 72 500 Td (Author) Tj /F1 8 Tf -3 Ts (1) Tj 0 Ts /F1 12 Tf (, Fellow and ) Tj /F2 12 Tf 1 0 0 rg (bold red) Tj 0 g /F1 12 Tf ( end) Tj ET";
    let content = doc.add_object(Stream::new(dictionary! {}, content.as_bytes().to_vec()));
    let page = doc.add_object(dictionary! {
        "Type" => "Page", "Parent" => pages_id, "Contents" => content,
        "Resources" => dictionary! { "Font" => dictionary! { "F1" => font, "F2" => bold } },
        "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
    });
    doc.objects.insert(pages_id, Object::Dictionary(dictionary! { "Type" => "Pages", "Kids" => vec![page.into()], "Count" => 1 }));
    let catalog = doc.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages_id });
    doc.trailer.set("Root", catalog);
    let mut out = Vec::new();
    doc.save_to(&mut out).unwrap();
    out
}

/// How PDFium wrote the run that shows `text` in a saved page's content: its fill
/// colour, where it is (x, y), its font's name and its size.
fn written_run(content: &str, text: &str) -> ([f32; 3], f32, f32, String, f32) {
    let hex: String = text.bytes().map(|b| format!("{b:02X}")).collect();
    let line = content.lines().find(|l| l.contains(&format!("[<{hex}>] TJ"))).unwrap_or_else(|| panic!("no run {text:?} in {content}"));
    let tokens: Vec<&str> = line.split_whitespace().collect();
    let before = |op: &str, n: usize| {
        let at = tokens.iter().rposition(|t| *t == op).unwrap_or_else(|| panic!("no {op} in {line}"));
        tokens[at - n..at].to_vec()
    };
    let num = |t: &str| t.parse::<f32>().unwrap();
    let rg = before("rg", 3);
    let tm = before("Tm", 6);
    let tf = before("Tf", 2);
    ([num(rg[0]), num(rg[1]), num(rg[2])], num(tm[4]), num(tm[5]), tf[0].to_string(), num(tf[1]))
}

fn styled_runs_section(lib: &Lib, fonts: &mut Fonts) {
    let src = styled_runs_pdf();
    let doc = Doc::load(lib, src.clone()).unwrap();
    let before = extract::extract_page(&doc, 0, fonts).unwrap();
    assert_eq!(before.paragraphs.len(), 1, "{:?}", before.paragraphs.iter().map(|p| &p.text).collect::<Vec<_>>());
    let para = before.paragraphs[0].clone();
    assert_eq!(para.text, "Author1, Fellow and bold red end");
    assert!(para.mixed_styles && para.source_object.is_none());
    // Each object's run of the line, by where its first visible character is.
    let runs: Vec<(u32, u32)> = para.lines[0].runs.iter().map(|r| (r.start, r.object)).collect();
    assert_eq!(runs, [(0, 0), (6, 1), (7, 2), (20, 3), (29, 4)]);

    let mut docs = HashMap::new();
    docs.insert(1, Doc::load(lib, src).unwrap());
    let save = |block: TextBlock, fonts: &mut Fonts| {
        let edits = PageEdits { removed_objects: para.object_indices.clone(), blocks: vec![block], ..Default::default() };
        let view = edit::render(lib, &doc, 0, 612, ImageFormat::Png, 0, Some(&edits), None, fonts, &Default::default()).unwrap();
        let page = OutputPage { doc_id: 1, page_index: 0, rotation: 0, edits: Some(edits) };
        let saved = edit::save(lib, &docs, &[page], None, false, fonts, &Default::default()).unwrap();
        assert!(saved.warnings.is_empty(), "{:?}", saved.warnings);
        let content = String::from_utf8_lossy(&page_content(&saved.bytes)).into_owned();
        let out = Doc::load(lib, saved.bytes).unwrap();
        let png = edit::render(lib, &out, 0, 612, ImageFormat::Png, 0, None, None, fonts, &Default::default()).unwrap();
        assert_eq!(ink_box(&view), ink_box(&png), "the page view shows what is saved");
        (content, extract::extract_page(&out, 0, fonts).unwrap())
    };
    let cell = |text: &str| {
        let mut b = block_from(&para, text);
        // A line that does not wrap, as the app edits it.
        b.width = None;
        b.origin.as_mut().unwrap().width = None;
        b
    };

    // A word changed in the plain part, one typed over a word of the bold red part,
    // and text added at the end.
    let typed = "Author1, Member and bold blue end, more";
    let (content, text) = save(cell(typed), fonts);
    assert_eq!(text.paragraphs.len(), 1, "{:?}", text.paragraphs.iter().map(|p| &p.text).collect::<Vec<_>>());
    assert_eq!(text.paragraphs[0].text, typed);
    let (black, x0, y, plain, size) = written_run(&content, "Author");
    assert_eq!((black, x0, y, size), ([0.0; 3], 72.0, 500.0, 12.0));
    // The subscript is still small and still under the line.
    let (_, x, y, font, size) = written_run(&content, "1");
    assert!(x > x0 + 30.0 && (y - 497.0).abs() < 0.01 && size == 8.0 && font == plain, "{:?}", (x, y, &font, size));
    // What was typed over "Fellow" is plain, on the line.
    let (colour, _, y, font, size) = written_run(&content, ", Member and ");
    assert_eq!((colour, y, &font, size), ([0.0; 3], 500.0, &plain, 12.0));
    // The word typed over "red" is bold and red like the word it replaced.
    let (colour, _, y, bold, size) = written_run(&content, "bold blue ");
    assert_eq!((colour, y, size), ([1.0, 0.0, 0.0], 500.0, 12.0));
    assert_ne!(bold, plain, "the bold run is in the bold font");
    // The end, and the text added after it, are plain again.
    let (colour, _, _, font, _) = written_run(&content, "end, more");
    assert_eq!((colour, &font), ([0.0; 3], &plain));
    // The saved line can be edited again: it lists the same kinds of runs.
    assert_eq!(text.paragraphs[0].lines[0].runs.len(), 5);

    // The subscript typed over ("1" to "2"): what is typed in its place is the
    // subscript still, not text on the line.
    let (content, _) = save(cell("Author2, Fellow and bold red end"), fonts);
    let (_, x, y, font, size) = written_run(&content, "2");
    assert!(x > x0 + 30.0 && (y - 497.0).abs() < 0.01 && size == 8.0 && font == plain, "{:?}", (x, y, &font, size));

    // The block restyled in the app (another size): one style for all of it.
    let mut larger = cell(typed);
    larger.size = 14.0;
    let (content, _) = save(larger, fonts);
    let (colour, _, _, _, size) = written_run(&content, typed);
    assert_eq!((colour, size), ([0.0; 3], 14.0));

    // A paragraph listed without runs (an older app) is drawn in one style too.
    let mut plain_block = cell(typed);
    plain_block.origin.as_mut().unwrap().lines[0].runs.clear();
    let (content, _) = save(plain_block, fonts);
    assert_eq!(written_run(&content, typed).4, 12.0);
}

/// One Letter page with a ruled table of three rows: labels from x 80, and numbers
/// (10 pt Helvetica, 5.56 pt a digit) that end at x 250.
fn column_pdf() -> Vec<u8> {
    use lopdf::{Document, Object, Stream, dictionary};
    let mut doc = Document::with_version("1.7");
    let pages_id = doc.new_object_id();
    let font = doc.add_object(dictionary! { "Type" => "Font", "Subtype" => "Type1", "BaseFont" => "Helvetica" });
    let rows = [("Benign", "600", 500), ("Injection", "140", 480), ("Violation", "90", 460)];
    let mut content = String::new();
    for (label, number, y) in rows {
        let x = 250.0 - 5.56 * number.len() as f32;
        content += &format!("BT /F1 10 Tf 1 0 0 1 80 {y} Tm ({label}) Tj ET BT /F1 10 Tf 1 0 0 1 {x} {y} Tm ({number}) Tj ET 0.5 w 74 {} m 260 {} l S\n", y - 8, y - 8);
    }
    let content = doc.add_object(Stream::new(dictionary! {}, content.into_bytes()));
    let page = doc.add_object(dictionary! {
        "Type" => "Page", "Parent" => pages_id, "Contents" => content,
        "Resources" => dictionary! { "Font" => dictionary! { "F1" => font } },
        "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
    });
    doc.objects.insert(pages_id, Object::Dictionary(dictionary! { "Type" => "Pages", "Kids" => vec![page.into()], "Count" => 1 }));
    let catalog = doc.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages_id });
    doc.trailer.set("Root", catalog);
    let mut out = Vec::new();
    doc.save_to(&mut out).unwrap();
    out
}

fn column_section(lib: &Lib, fonts: &mut Fonts) {
    let src = column_pdf();
    let doc = Doc::load(lib, src.clone()).unwrap();
    let before = extract::extract_page(&doc, 0, fonts).unwrap();
    let find = |text: &PageText, t: &str| text.paragraphs.iter().find(|p| p.text == t).unwrap_or_else(|| panic!("no cell {t:?}")).clone();
    // Each cell is a paragraph of its own; the numbers share a right edge, the labels a left one.
    for n in ["600", "140", "90"] {
        assert_eq!(find(&before, n).align, Align::Right, "{n}");
    }
    for l in ["Benign", "Injection", "Violation"] {
        assert_eq!(find(&before, l).align, Align::Left, "{l}");
    }
    let cell = find(&before, "90");
    let right = cell.bounds.x + cell.bounds.width;

    // The cell as the app edits it: its own width as the box, lines never wrapped.
    let mut block = block_from(&cell, "1290");
    block.width = Some(cell.bounds.width);
    block.no_wrap = true;
    block.origin = None;
    let mut docs = HashMap::new();
    docs.insert(1, Doc::load(lib, src).unwrap());
    let edits = PageEdits { removed_objects: cell.object_indices.clone(), blocks: vec![block.clone()], ..Default::default() };
    let page = OutputPage { doc_id: 1, page_index: 0, rotation: 0, edits: Some(edits) };
    let saved = edit::save(lib, &docs, &[page], None, false, fonts, &Default::default()).unwrap();
    assert!(saved.warnings.is_empty(), "{:?}", saved.warnings);
    let after = extract::extract_page(&Doc::load(lib, saved.bytes).unwrap(), 0, fonts).unwrap();
    let edited = find(&after, "1290");
    // Twice as wide, and it grew to the left: the right edge is where it was.
    assert!(edited.bounds.width > 1.8 * cell.bounds.width, "{:?}", edited.bounds);
    assert!((edited.bounds.x + edited.bounds.width - right).abs() < 0.3, "{:?} vs {right}", edited.bounds);
    assert_eq!(edited.align, Align::Right);

    // The same block that wraps breaks the number over lines, as a paragraph would.
    let scratch = Doc::new_empty(lib).unwrap();
    let wrapped = TextBlock { no_wrap: false, ..block.clone() };
    let mut w = Writer::new(&scratch, fonts);
    let lines = |b: &TextBlock, w: &mut Writer| w.measure_lines(&b.text, &b.font, b.size, b.wrap_width(), 0.0, 1.0, &[]).unwrap().len();
    assert_eq!(lines(&block, &mut w), 1);
    assert!(lines(&wrapped, &mut w) > 1);
}

const KEPT_LINES: [&str; 4] = ["Alpha beta gamma delta", "epsilon zeta eta theta", "iota kappa lambda mu", "nu xi omicron pi"];

/// One Letter page with a four-line paragraph, 14 points from line to line, a word
/// of the second line in bold.
fn kept_lines_pdf() -> Vec<u8> {
    kept_lines_pdf_in("")
}

/// `kept_lines_pdf`, its text drawn under `clip` (operators that set one).
fn kept_lines_pdf_in(clip: &str) -> Vec<u8> {
    use lopdf::{Document, Object, Stream, dictionary};
    let mut doc = Document::with_version("1.7");
    let pages_id = doc.new_object_id();
    let font = doc.add_object(dictionary! { "Type" => "Font", "Subtype" => "Type1", "BaseFont" => "Helvetica" });
    let bold = doc.add_object(dictionary! { "Type" => "Font", "Subtype" => "Type1", "BaseFont" => "Helvetica-Bold" });
    let [a, _, c, d] = KEPT_LINES;
    let content = format!(
        "q {clip} BT /F1 12 Tf 72 700 Td ({a}) Tj 0 -14 Td (epsilon ) Tj /F2 12 Tf (zeta) Tj /F1 12 Tf ( eta theta) Tj 0 -14 Td ({c}) Tj 0 -14 Td ({d}) Tj ET Q"
    );
    let content = doc.add_object(Stream::new(dictionary! {}, content.into_bytes()));
    let page = doc.add_object(dictionary! {
        "Type" => "Page", "Parent" => pages_id, "Contents" => content,
        "Resources" => dictionary! { "Font" => dictionary! { "F1" => font, "F2" => bold } },
        "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
    });
    doc.objects.insert(pages_id, Object::Dictionary(dictionary! { "Type" => "Pages", "Kids" => vec![page.into()], "Count" => 1 }));
    let catalog = doc.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages_id });
    doc.trailer.set("Root", catalog);
    let mut out = Vec::new();
    doc.save_to(&mut out).unwrap();
    out
}

/// The text block the app makes of a paragraph when it is typed into, with `text`.
fn block_from(p: &Paragraph, text: &str) -> TextBlock {
    let mut b = TextBlock {
        id: "para".into(),
        x: p.bounds.x,
        baseline: p.first_baseline,
        width: Some(p.bounds.width + 6.0),
        text: p.text.clone(),
        font: p.font.clone(),
        size: p.size,
        color: p.color,
        line_height: p.line_height,
        align: p.align,
        indent: p.indent,
        h_scale: p.h_scale,
        continues: false,
        source: None,
        math: Vec::new(),
        origin: None,
        no_wrap: false,
    };
    b.origin = Some(Origin {
        text: p.text.clone(),
        lines: p.lines.clone(),
        x: b.x,
        baseline: b.baseline,
        width: b.width,
        font: b.font.clone(),
        size: b.size,
        color: b.color,
        line_height: b.line_height,
        align: b.align,
        indent: b.indent,
        h_scale: b.h_scale,
    });
    b.text = text.into();
    b
}

fn kept_lines_section(lib: &Lib, fonts: &mut Fonts) {
    let src = kept_lines_pdf();
    let doc = Doc::load(lib, src.clone()).unwrap();
    let before = extract::extract_page(&doc, 0, fonts).unwrap();
    assert_eq!(before.paragraphs.len(), 1, "{:?}", before.paragraphs.iter().map(|p| &p.text).collect::<Vec<_>>());
    let para = &before.paragraphs[0];
    let [a, b, c, d] = KEPT_LINES;
    assert_eq!(para.text, KEPT_LINES.join(" "));
    // The paragraph lists its lines: where each starts in its text, and its objects.
    let starts: Vec<u32> = para.lines.iter().map(|l| l.start).collect();
    assert_eq!(starts, [0, 23, 46, 67]);
    let objects: Vec<&[u32]> = para.lines.iter().map(|l| l.objects.as_slice()).collect();
    assert_eq!(objects, [&[0u32][..], &[1, 2, 3], &[4], &[5]]);
    assert!(para.mixed_styles, "the bold word makes it mixed");

    let mut docs = HashMap::new();
    docs.insert(1, Doc::load(lib, src.clone()).unwrap());
    let save = |block: TextBlock, fonts: &mut Fonts| {
        let edits = PageEdits { removed_objects: para.object_indices.clone(), blocks: vec![block], ..Default::default() };
        let view = edit::render(lib, &doc, 0, 612, ImageFormat::Png, 0, Some(&edits), None, fonts, &Default::default()).unwrap();
        let page = OutputPage { doc_id: 1, page_index: 0, rotation: 0, edits: Some(edits) };
        let saved = edit::save(lib, &docs, &[page], None, false, fonts, &Default::default()).unwrap();
        assert!(saved.warnings.is_empty(), "{:?}", saved.warnings);
        let content = String::from_utf8_lossy(&page_content(&saved.bytes)).into_owned();
        let out = Doc::load(lib, saved.bytes).unwrap();
        // What the page view shows is what the saved file shows.
        let png = edit::render(lib, &out, 0, 612, ImageFormat::Png, 0, None, None, fonts, &Default::default()).unwrap();
        assert_eq!(ink_box(&view), ink_box(&png));
        let text = extract::extract_page(&out, 0, fonts).unwrap();
        (content, text)
    };
    // Whether a line of the file is still in the content as the file wrote it; the
    // second line is three runs, the middle one in bold.
    let drawn = |content: &str, line: &str| {
        if line == KEPT_LINES[1] {
            // A run that is removed while a later one starts where it ends is hidden, not cut.
            ["(epsilon ) Tj", "(zeta) Tj", "( eta theta) Tj"].iter().all(|run| content.contains(run)) && !content.contains("3 Tr (epsilon ) Tj")
        } else {
            content.contains(&format!("({line}) Tj"))
        }
    };
    let baselines = |p: &Paragraph| p.lines.iter().map(|l| l.baseline).collect::<Vec<f32>>();
    let near = |got: &[f32], want: &[f32]| got.len() == want.len() && got.iter().zip(want).all(|(g, w)| (g - w).abs() < 0.05);
    let was = baselines(para);

    // A word changed in the third line: the first two lines stay, the last comes back
    // to its line start and stays, and only the third is drawn again.
    let (content, text) = save(block_from(para, &format!("{a} {b} iota KAPPA lambda mu {d}")), fonts);
    assert!(drawn(&content, a) && drawn(&content, b) && drawn(&content, d), "{content}");
    assert!(!drawn(&content, c), "the changed line is gone: {content}");
    // The bold word is still bold: its line was never drawn again.
    assert!(content.contains("/F2 12 Tf (zeta) Tj /F1 12 Tf"), "{content}");
    assert_eq!(text.paragraphs.len(), 1);
    assert_eq!(text.paragraphs[0].text, format!("{a} {b} iota KAPPA lambda mu {d}"));
    assert!(near(&baselines(&text.paragraphs[0]), &was), "{:?}", baselines(&text.paragraphs[0]));

    // A line's worth of text typed at the start of the third line: the two lines
    // after it stay as they were drawn, one line further down.
    let (content, text) = save(block_from(para, &format!("{a} {b} {a} {c} {d}")), fonts);
    assert!(KEPT_LINES.iter().all(|l| drawn(&content, l)), "{content}");
    let p = &text.paragraphs[0];
    assert_eq!(p.text, format!("{a} {b} {a} {c} {d}"));
    assert!(near(&baselines(p), &[was[0], was[1], was[2], was[2] + 14.0, was[3] + 14.0]), "{:?}", baselines(p));

    // The second line cut: the lines after it move up, and nothing is drawn.
    let (content, text) = save(block_from(para, &format!("{a} {c} {d}")), fonts);
    assert!(drawn(&content, a) && drawn(&content, c) && drawn(&content, d) && !drawn(&content, b), "{content}");
    assert!(!content.contains("FXF"), "no new text is drawn: {content}");
    assert_eq!(text.paragraphs[0].text, format!("{a} {c} {d}"));
    assert!(near(&baselines(&text.paragraphs[0]), &was[..3]), "{:?}", baselines(&text.paragraphs[0]));

    // Text added at the end: every line but the last stays.
    let (content, text) = save(block_from(para, &format!("{} and more", para.text)), fonts);
    assert!(drawn(&content, a) && drawn(&content, b) && drawn(&content, c) && !drawn(&content, d), "{content}");
    assert!(text.paragraphs[0].text.ends_with("omicron pi and more"));

    // Dragged after a change in the last line: the kept lines go with the block.
    let mut dragged = block_from(para, &format!("{a} {b} {c} nu xi OMICRON pi"));
    dragged.x += 30.0;
    dragged.baseline += 20.0;
    let (content, text) = save(dragged, fonts);
    assert!(drawn(&content, a) && drawn(&content, b) && drawn(&content, c), "{content}");
    let p = &text.paragraphs[0];
    assert!((p.bounds.x - (para.bounds.x + 30.0)).abs() < 0.05, "{:?}", p.bounds);
    assert!(near(&baselines(p), &was.iter().map(|y| y + 20.0).collect::<Vec<_>>()), "{:?}", baselines(p));

    // Another size: no line of the file can stand for a line of the block.
    let mut larger = block_from(para, &format!("{a} {b} {c} nu xi OMICRON pi"));
    larger.size = 13.0;
    let (content, _) = save(larger, fonts);
    assert!(KEPT_LINES.iter().all(|l| !drawn(&content, l)), "{content}");

    // A kept line that cannot be moved where the content is: the paragraph sits under
    // a clip that ends just below it, and a new line pushes its last lines out of
    // it. The page is not handed to PDFium for that: the paragraph is drawn whole.
    {
        let clipped = kept_lines_pdf_in("60 650 400 70 re W n");
        let doc = Doc::load(lib, clipped.clone()).unwrap();
        let para = extract::extract_page(&doc, 0, fonts).unwrap().paragraphs.remove(0);
        let mut docs = HashMap::new();
        docs.insert(1, doc);
        let longer = block_from(&para, &format!("{a} {b} {a} {c} {d}"));
        let edits = PageEdits { removed_objects: para.object_indices.clone(), blocks: vec![longer], ..Default::default() };
        let page = OutputPage { doc_id: 1, page_index: 0, rotation: 0, edits: Some(edits) };
        let saved = edit::save(lib, &docs, &[page], None, false, fonts, &Default::default()).unwrap();
        assert!(saved.warnings.is_empty(), "not rebuilt by PDFium: {:?}", saved.warnings);
        let content = String::from_utf8_lossy(&page_content(&saved.bytes)).into_owned();
        assert!(KEPT_LINES.iter().all(|l| !drawn(&content, l)), "{content}");
        let text = extract::extract_page(&Doc::load(lib, saved.bytes).unwrap(), 0, fonts).unwrap();
        assert_eq!(text.paragraphs[0].text, format!("{a} {b} {a} {c} {d}"));
        assert_eq!(text.paragraphs[0].lines.len(), 5);
    }

    // Lines the edits do not remove, or name twice, are not kept: drawn whole.
    let mut twice = block_from(para, &format!("{a} {b} {c} nu xi OMICRON pi"));
    twice.origin.as_mut().unwrap().lines[1].objects = vec![0];
    let (content, _) = save(twice, fonts);
    assert!(KEPT_LINES.iter().all(|l| !drawn(&content, l)), "{content}");
}

/// One Letter page: two runs on one line under a page-sized clip (the second starts
/// where the first ends), a picture, and a blue rectangle.
fn move_pdf() -> Vec<u8> {
    use lopdf::{Document, Object, Stream, dictionary};
    let mut doc = Document::with_version("1.7");
    let pages_id = doc.new_object_id();
    let image = doc.add_object(Stream::new(
        dictionary! { "Type" => "XObject", "Subtype" => "Image", "Width" => 2, "Height" => 1, "ColorSpace" => "DeviceGray", "BitsPerComponent" => 8 },
        vec![0, 0],
    ));
    let font = doc.add_object(dictionary! { "Type" => "Font", "Subtype" => "Type1", "BaseFont" => "Helvetica" });
    let content = b"q 0 0 612 792 re W n BT /F1 12 Tf 72 700 Td (First) Tj ( second) Tj ET Q q 40 0 0 20 100 500 cm /Im1 Do Q 0 0 1 rg 300 300 50 20 re f".to_vec();
    let content = doc.add_object(Stream::new(dictionary! {}, content));
    let page = doc.add_object(dictionary! {
        "Type" => "Page", "Parent" => pages_id, "Contents" => content,
        "Resources" => dictionary! { "XObject" => dictionary! { "Im1" => image }, "Font" => dictionary! { "F1" => font } },
        "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
    });
    doc.objects.insert(pages_id, Object::Dictionary(dictionary! { "Type" => "Pages", "Kids" => vec![page.into()], "Count" => 1 }));
    let catalog = doc.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages_id });
    doc.trailer.set("Root", catalog);
    let mut out = Vec::new();
    doc.save_to(&mut out).unwrap();
    out
}

fn move_section(lib: &Lib, fonts: &mut Fonts) {
    let src = move_pdf();
    let doc = Doc::load(lib, src.clone()).unwrap();
    let before = extract::extract_page(&doc, 0, fonts).unwrap();
    let line = before.paragraphs.iter().find(|p| p.text.starts_with("First")).unwrap();
    assert_eq!((line.text.as_str(), line.object_indices.as_slice()), ("First second", [0u32, 1].as_slice()));
    let picture = before.images[0].clone();
    let mv = |indices: &[u32], dx: f32, dy: f32| ObjectMove { indices: indices.to_vec(), dx, dy };
    let mut docs = HashMap::new();
    docs.insert(1, Doc::load(lib, src.clone()).unwrap());
    let save = |e: &PageEdits, fonts: &mut Fonts| {
        let page = OutputPage { doc_id: 1, page_index: 0, rotation: 0, edits: Some(e.clone()) };
        edit::save(lib, &docs, &[page], None, false, fonts, &Default::default()).unwrap()
    };
    let blue = |p: [u8; 3]| p[2] > 200 && p[0] < 60;
    let white = |p: [u8; 3]| p.iter().all(|&c| c > 240);
    let dark = |p: [u8; 3]| p.iter().all(|&c| c < 80);

    // The first run goes up 20 pt (display space: y grows downwards), the picture
    // right and down, the rectangle (object 3) right and down. A removed object
    // named by a move is still removed; a second move of an object does nothing.
    let edits = PageEdits {
        moved_objects: vec![mv(&[0], 0.0, -20.0), mv(&[picture.object_index, 3], 100.0, 50.0), mv(&[0], 300.0, 300.0), mv(&[99], 1.0, 1.0)],
        ..Default::default()
    };
    let check = |png: &[u8], what: &str| {
        // The rectangle was at (300..350, 472..492) as shown, the picture at (100..140, 272..292).
        assert!(blue(pixel(png, 425, 532)) && white(pixel(png, 325, 482)), "{what}: the rectangle moved");
        assert!(dark(pixel(png, 220, 332)) && white(pixel(png, 120, 282)), "{what}: the picture moved");
    };
    let view = edit::render(lib, &doc, 0, 612, ImageFormat::Png, 0, Some(&edits), None, fonts, &Default::default()).unwrap();
    check(&view, "render");

    let saved = save(&edits, fonts);
    assert!(saved.warnings.is_empty(), "{:?}", saved.warnings);
    // Nothing is drawn again: the operators are the ones the file had.
    let content = String::from_utf8_lossy(&page_content(&saved.bytes)).into_owned();
    assert!(content.contains("(First) Tj") && content.contains("( second) Tj") && content.contains("/Im1 Do"), "{content}");
    let out = Doc::load(lib, saved.bytes).unwrap();
    let after = extract::extract_page(&out, 0, fonts).unwrap();
    let first = after.paragraphs.iter().find(|p| p.text == "First").expect("the moved run is a line of its own");
    let second = after.paragraphs.iter().find(|p| p.text == "second").unwrap();
    assert!((first.bounds.x - line.bounds.x).abs() < 0.05 && (first.first_baseline - (line.first_baseline - 20.0)).abs() < 0.05, "{first:?}");
    // The run after it starts where the first one ended before it moved.
    let end = line.bounds.x + line.bounds.width;
    assert!((second.bounds.x + second.bounds.width - end).abs() < 0.05 && (second.first_baseline - line.first_baseline).abs() < 0.05, "{second:?}");
    let moved = &after.images[0].bounds;
    assert!((moved.x - (picture.bounds.x + 100.0)).abs() < 0.05 && (moved.y - (picture.bounds.y + 50.0)).abs() < 0.05, "{moved:?}");
    let png = edit::render(lib, &out, 0, 612, ImageFormat::Png, 0, None, None, fonts, &Default::default()).unwrap();
    check(&png, "save");
    // The render of the edits and the saved file agree on where the ink is.
    assert_eq!(ink_box(&view), ink_box(&png));

    // A saved move can be moved again: the file's own Ts and TJ pair with PDFium's objects.
    let mut again = HashMap::new();
    again.insert(1, out);
    let back = PageEdits { moved_objects: vec![mv(&first.object_indices, 0.0, 20.0)], ..Default::default() };
    let page = OutputPage { doc_id: 1, page_index: 0, rotation: 0, edits: Some(back) };
    let restored = edit::save(lib, &again, &[page], None, false, fonts, &Default::default()).unwrap();
    assert!(restored.warnings.is_empty(), "{:?}", restored.warnings);
    let restored = extract::extract_page(&Doc::load(lib, restored.bytes).unwrap(), 0, fonts).unwrap();
    let whole = restored.paragraphs.iter().find(|p| p.text == "First second").expect("back on its line");
    assert!((whole.bounds.x - line.bounds.x).abs() < 0.05 && (whole.bounds.width - line.bounds.width).abs() < 0.05, "{whole:?}");

    // Moved and removed: gone. Text moved out of its clip: the page is rebuilt by
    // PDFium, which moves the clip with it, so the text still shows.
    let gone = save(&PageEdits { removed_objects: vec![0], moved_objects: vec![mv(&[0], 5.0, 5.0)], ..Default::default() }, fonts);
    let texts = extract::extract_page(&Doc::load(lib, gone.bytes).unwrap(), 0, fonts).unwrap();
    assert!(texts.paragraphs.iter().all(|p| !p.text.contains("First")));
    let out_of_clip = save(&PageEdits { moved_objects: vec![mv(&[0, 1], -100.0, 0.0)], ..Default::default() }, fonts);
    assert_eq!(out_of_clip.warnings.len(), 1, "{:?}", out_of_clip.warnings);
    let texts = extract::extract_page(&Doc::load(lib, out_of_clip.bytes).unwrap(), 0, fonts).unwrap();
    let shifted = texts.paragraphs.iter().find(|p| p.text.contains("second")).unwrap();
    assert!((shifted.bounds.x + shifted.bounds.width - (end - 100.0)).abs() < 0.5, "{shifted:?}");

    // On a turned page the distance is as the reader sees it.
    let turned = PageEdits { moved_objects: vec![mv(&[3], 40.0, 0.0)], ..Default::default() };
    let png = edit::render(lib, &doc, 0, 792, ImageFormat::Png, 90, Some(&turned), None, fonts, &Default::default()).unwrap();
    let plain = edit::render(lib, &doc, 0, 792, ImageFormat::Png, 90, None, None, fonts, &Default::default()).unwrap();
    assert_ne!(ink_box(&png), ink_box(&plain));
}

fn inline_math_section(lib: &Lib, fonts: &mut Fonts) {
    // A box one em wide and 0.6 high, its baseline 0.5 down from its top.
    let boxed = |latex: &str, width: f32| InlineMath {
        latex: latex.into(),
        width,
        height: 0.6,
        baseline: 0.5,
        cmds: vec![0.0, 0.0, 0.0, 1.0, width, 0.0, 1.0, width, 0.6, 1.0, 0.0, 0.6, 3.0],
    };
    let size = |latex: &str, width: f32| InlineSize { latex: latex.into(), width };
    let scratch = Doc::new_empty(lib).unwrap();
    let mut w = Writer::new(&scratch, fonts);
    fn width(w: &mut Writer, text: &str, math: &[InlineSize]) -> f32 {
        w.measure_lines(text, &helvetica(), 12.0, None, 0.0, 1.0, math).unwrap()[0].width
    }

    // Measured: the text around it, and the mathematics as wide as it is drawn.
    let around = width(&mut w, "a  b", &[]);
    assert!((width(&mut w, "a $x_t$ b", &[size("x_t", 1.0)]) - (around + 12.0)).abs() < 0.01);
    assert!((width(&mut w, "a $x_t$ b", &[size("x_t", 5.0)]) - (around + 60.0)).abs() < 0.01);
    // Without its size, or with another's, it is the text it is.
    let typed = width(&mut w, "a $x_t$ b", &[]);
    assert!(typed > around + 12.0);
    assert_eq!(width(&mut w, "a $x_t$ b", &[size("y", 5.0)]), typed);

    // A line never breaks inside one, and line starts count the text as typed.
    let text = "aaaa $a + b + c$ zz";
    let lines = w.measure_lines(text, &helvetica(), 12.0, Some(60.0), 0.0, 1.0, &[size("a + b + c", 4.0)]).unwrap();
    assert_eq!(edit::line_starts_in_chars(text, &lines), [0, 5, 17]);

    // "Value " with its space, which a line's own width leaves out at its end.
    let before = width(&mut w, "Value a", &[]) - width(&mut w, "a", &[]);
    drop(w);

    // Drawn and saved: the text in runs around it, and the mathematics as an
    // equation with its LaTeX, in the block's size, its baseline on the line's.
    let blank = {
        let doc = Doc::new_empty(lib).unwrap();
        drop(doc.new_page(612.0, 792.0).unwrap());
        doc.save().unwrap()
    };
    let block = TextBlock { math: vec![boxed("x_t", 1.0)], ..block("m", 72.0, 300.0, None, "Value $x_t$ and $nope$ end") };
    let mut docs = HashMap::new();
    docs.insert(1, Doc::load(lib, blank).unwrap());
    let page = OutputPage { doc_id: 1, page_index: 0, rotation: 0, edits: Some(PageEdits { blocks: vec![block], ..Default::default() }) };
    let saved = edit::save(lib, &docs, &[page], None, false, fonts, &Default::default()).unwrap().bytes;
    let read = extract::extract_page(&Doc::load(lib, saved).unwrap(), 0, fonts).unwrap();
    assert_eq!(read.equations.len(), 1, "{:?}", read.equations);
    let eq = &read.equations[0];
    assert_eq!((eq.latex.as_str(), eq.size, eq.rebuilt), ("x_t", 12.0, false));
    let r = &eq.bounds;
    assert!((r.x - (72.0 + before)).abs() < 0.05 && (r.y - (300.0 - 6.0)).abs() < 0.05, "{r:?}");
    assert!((r.width - 12.0).abs() < 0.05 && (r.height - 7.2).abs() < 0.05, "{r:?}");
    let texts: Vec<&str> = read.paragraphs.iter().map(|p| p.text.as_str()).collect();
    assert!(texts.iter().any(|t| t.contains("and $nope$ end")), "the LaTeX with no outlines is text: {texts:?}");
    assert!(texts.iter().all(|t| !t.contains("x_t")), "{texts:?}");
}

/// One column of a table with its borders stroked as lines (a cell of one line, a
/// cell of two, a cell of one, every line 12 pt under the last), and under it a
/// paragraph of two lines.
fn table_pdf() -> Vec<u8> {
    let text = |y: u32, t: &str| format!("BT /F1 10 Tf 1 0 0 1 80 {y} Tm ({t}) Tj ET");
    let rule = |y: u32| format!("0.5 w 74 {y} m 260 {y} l S");
    let content = [
        rule(712),
        text(700, "Roles"),
        rule(696),
        text(688, "Student contexts and"),
        text(676, "their enrolled classes"),
        rule(672),
        text(664, "Row filters"),
        rule(660),
        "0.5 w 74 660 m 74 712 l S 260 660 m 260 712 l S".to_string(),
        text(600, "A paragraph of two lines"),
        text(588, "stays one paragraph."),
    ]
    .join("\n");
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R >>".to_string(),
        "<< /Type /Pages /Kids [4 0 R] /Count 1 >>".to_string(),
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".to_string(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents 5 0 R >>".to_string(),
        format!("<< /Length {} >>\nstream\n{content}\nendstream", content.len() + 1),
    ];
    let mut pdf = b"%PDF-1.7\n".to_vec();
    let mut offsets = Vec::new();
    for (i, o) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        pdf.extend(format!("{} 0 obj\n{o}\nendobj\n", i + 1).into_bytes());
    }
    let xref = pdf.len();
    pdf.extend(format!("xref\n0 {}\n0000000000 65535 f \n", objects.len() + 1).into_bytes());
    for off in offsets {
        pdf.extend(format!("{off:010} 00000 n \n").into_bytes());
    }
    pdf.extend(format!("trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n", objects.len() + 1).into_bytes());
    pdf
}

fn table_section(lib: &Lib, fonts: &mut Fonts) {
    let doc = Doc::load(lib, table_pdf()).unwrap();
    let text = extract::extract_page(&doc, 0, fonts).unwrap();
    let read: Vec<&str> = text.paragraphs.iter().map(|p| p.text.as_str()).collect();
    assert_eq!(
        read,
        ["Roles", "Student contexts and their enrolled classes", "Row filters", "A paragraph of two lines stays one paragraph."],
        "each cell is its own paragraph"
    );
}

/// Cambria Math, cut out of its collection, when it is installed (Windows).
fn cambria_math() -> Option<Vec<u8>> {
    let windir = std::env::var_os("WINDIR")?;
    let data = std::fs::read(PathBuf::from(windir).join("Fonts").join("cambria.ttc")).ok()?;
    let faces = ttf_parser::fonts_in_collection(&data)?;
    (0..faces).find_map(|i| {
        let face = ttf_parser::Face::parse(&data, i).ok()?;
        let family = face.names().into_iter().find(|n| n.name_id == ttf_parser::name_id::FULL_NAME && n.is_unicode())?.to_string()?;
        (family == "Cambria Math").then(|| novapdf_engine::fonts::face_file(&data, i)).flatten()
    })
}

/// A page laid out as Word sets ST-EX = 1/|B_ST| ∑_{i∈B_ST} EX_i: Times for the
/// name, every other character a glyph of Cambria Math (`codes`: font size, x, y,
/// glyph id), the fraction's bar a filled rectangle. The ToUnicode map has only
/// `mapped`. Prose above, and a prose line with 𝑥 and a script-size t in it.
fn word_equation_pdf(math: &[u8], codes: &[(f32, f32, f32, u16)], bar: [f32; 4], mapped: &[(u16, char)], inline: &[(f32, f32, f32, u16)]) -> Vec<u8> {
    use lopdf::{Document, Object, Stream, dictionary};
    let mut doc = Document::with_version("1.7");
    let pages_id = doc.new_object_id();
    let times = doc.add_object(dictionary! { "Type" => "Font", "Subtype" => "Type1", "BaseFont" => "Times-Roman", "Encoding" => "WinAnsiEncoding" });
    let file = doc.add_object(Stream::new(dictionary! { "Length1" => math.len() as i64 }, math.to_vec()));
    let descriptor = doc.add_object(dictionary! {
        "Type" => "FontDescriptor", "FontName" => "ABCDEF+CambriaMath", "Flags" => 4,
        "FontBBox" => vec![(-1475).into(), (-2463).into(), 3000.into(), 3000.into()], "ItalicAngle" => 0,
        "Ascent" => 950, "Descent" => (-222), "CapHeight" => 667, "StemV" => 80, "FontFile2" => file,
    });
    let cid = doc.add_object(dictionary! {
        "Type" => "Font", "Subtype" => "CIDFontType2", "BaseFont" => "ABCDEF+CambriaMath",
        "CIDSystemInfo" => dictionary! { "Registry" => Object::string_literal("Adobe"), "Ordering" => Object::string_literal("Identity"), "Supplement" => 0 },
        "FontDescriptor" => descriptor, "CIDToGIDMap" => "Identity", "DW" => 1000,
    });
    let mut cmap = String::from("/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def /CMapName /Adobe-Identity-UCS def /CMapType 2 def 1 begincodespacerange <0000> <FFFF> endcodespacerange\n");
    cmap += &format!("{} beginbfchar\n", mapped.len());
    for (g, c) in mapped {
        let units: String = c.encode_utf16(&mut [0; 2]).iter().map(|u| format!("{u:04X}")).collect();
        cmap += &format!("<{g:04X}> <{units}>\n");
    }
    cmap += "endbfchar endcmap CMapName currentdict /CMap defineresource pop end end";
    let to_unicode = doc.add_object(Stream::new(dictionary! {}, cmap.into_bytes()));
    let math_font = doc.add_object(dictionary! {
        "Type" => "Font", "Subtype" => "Type0", "BaseFont" => "ABCDEF+CambriaMath", "Encoding" => "Identity-H",
        "DescendantFonts" => vec![cid.into()], "ToUnicode" => to_unicode,
    });
    let mut content = String::from("BT /F1 10 Tf 72 700 Td (Accuracy is the share of benign requests whose results match the reference:) Tj ET\n");
    content += "BT /F1 10 Tf 200 650 Td (ST-EX) Tj ET\n";
    for (size, x, y, g) in codes {
        content += &format!("BT /F2 {size} Tf 1 0 0 1 {x} {y} Tm <{g:04X}> Tj ET\n");
    }
    content += &format!("{} {} {} {} re f\n", bar[0], bar[1], bar[2], bar[3]);
    content += "BT /F1 10 Tf 72 600 Td (Here ) Tj ET\n";
    for (size, x, y, g) in inline {
        content += &format!("BT /F2 {size} Tf 1 0 0 1 {x} {y} Tm <{g:04X}> Tj ET\n");
    }
    content += "BT /F1 10 Tf 110 600 Td ( is inline mathematics in a line of prose.) Tj ET\n";
    let content = doc.add_object(Stream::new(dictionary! {}, content.into_bytes()));
    let page = doc.add_object(dictionary! {
        "Type" => "Page", "Parent" => pages_id, "Contents" => content,
        "Resources" => dictionary! { "Font" => dictionary! { "F1" => times, "F2" => math_font } },
        "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
    });
    doc.objects.insert(pages_id, Object::Dictionary(dictionary! { "Type" => "Pages", "Kids" => vec![page.into()], "Count" => 1 }));
    let catalog = doc.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages_id });
    doc.trailer.set("Root", catalog);
    let mut out = Vec::new();
    doc.save_to(&mut out).unwrap();
    out
}

fn word_equation_section(lib: &Lib, fonts: &mut Fonts) {
    let Some(math) = cambria_math() else {
        eprintln!("word equations: Cambria Math is not installed, skipped");
        return;
    };
    let face = ttf_parser::Face::parse(&math, 0).unwrap();
    let em = f32::from(face.units_per_em());
    let map = fonts.glyph_chars("Cambria Math").expect("Cambria Math's glyph map");
    let gid = |c: char| face.glyph_index(c).unwrap().0;
    // A form of `c` other than its own glyph: the script size of a letter, the
    // tallest size of an operator.
    let variant = |c: char| {
        let own = gid(c);
        let mut forms: Vec<u16> = map.iter().filter(|&(&g, &m)| m == c && g != own).map(|(&g, _)| g).collect();
        forms.sort_by_key(|&g| std::cmp::Reverse(face.glyph_bounding_box(ttf_parser::GlyphId(g)).map_or(0, |b| b.height())));
        forms.into_iter().next().expect("a variant")
    };
    let advance = |g: u16, size: f32| f32::from(face.glyph_hor_advance(ttf_parser::GlyphId(g)).unwrap_or(0)) * size / em;

    let mut codes: Vec<(f32, f32, f32, u16)> = Vec::new();
    let run = |x: &mut f32, y: f32, size: f32, glyphs: &[u16], codes: &mut Vec<(f32, f32, f32, u16)>| {
        for &g in glyphs {
            codes.push((size, *x, y, g));
            *x += advance(g, size);
        }
    };
    let (s_script, t_script) = (variant('𝑆'), variant('𝑇'));
    let mut x = 232.0;
    run(&mut x, 650.0, 10.0, &[gid('=')], &mut codes);
    // The fraction: the denominator laid out, the numerator centred over it.
    let start = x + 3.0;
    let mut dx = start;
    run(&mut dx, 643.7, 10.0, &[gid('|'), gid('𝐵')], &mut codes);
    run(&mut dx, 641.3, 7.0, &[s_script, t_script], &mut codes);
    run(&mut dx, 643.7, 10.0, &[gid('|')], &mut codes);
    let width = dx - start;
    let mut nx = start + (width - advance(gid('1'), 10.0)) / 2.0;
    run(&mut nx, 657.6, 10.0, &[gid('1')], &mut codes);
    let bar = [start - 1.0, 653.0, width + 2.0, 0.6];
    // The display ∑ with its limits under it, then EX_i.
    let sum = variant('∑');
    let sum_x = dx + 4.0;
    let sum_w = advance(sum, 10.0);
    let bottom = 650.0 + f32::from(face.glyph_bounding_box(ttf_parser::GlyphId(sum)).unwrap().y_min) * 10.0 / em;
    let limit = [gid('𝑖'), gid('∈'), gid('𝐵')];
    let limit_w: f32 = limit.iter().map(|&g| advance(g, 7.0)).sum::<f32>() + advance(s_script, 6.0) + advance(t_script, 6.0);
    let mut sx = sum_x;
    run(&mut sx, 650.0, 10.0, &[sum], &mut codes);
    let mut lx = sum_x + (sum_w - limit_w) / 2.0;
    run(&mut lx, bottom - 6.5, 7.0, &limit, &mut codes);
    run(&mut lx, bottom - 8.0, 6.0, &[s_script, t_script], &mut codes);
    let mut ex = sx.max(lx) + 1.0;
    run(&mut ex, 650.0, 10.0, &[gid('𝐸'), gid('𝑋')], &mut codes);
    run(&mut ex, 648.0, 7.0, &[gid('𝑖')], &mut codes);

    let t_script_small = variant('𝑡');
    let inline = [(10.0, 96.0, 600.0, gid('𝑥')), (7.0, 101.5, 598.2, t_script_small)];
    let mapped: Vec<(u16, char)> = ['=', '1', '|', '𝐵', '𝑖', '∈', '𝐸', '𝑋', '𝑥'].into_iter().map(|c| (gid(c), c)).collect();
    let pdf = word_equation_pdf(&math, &codes, bar, &mapped, &inline);

    let doc = Doc::load(lib, pdf).unwrap();
    let read = extract::extract_page(&doc, 0, fonts).unwrap();
    let rebuilt: Vec<_> = read.equations.iter().filter(|e| e.rebuilt).collect();
    assert_eq!(rebuilt.len(), 1, "one equation, got {:?}", read.equations.iter().map(|e| &e.latex).collect::<Vec<_>>());
    let eq = rebuilt[0];
    assert_eq!(eq.latex, "\\text{ST-EX} = \\frac{1}{|B_{ST}|} \\sum_{i \\in B_{ST}} EX_i");
    assert!((eq.baseline.unwrap() - (792.0 - 650.0)).abs() < 0.5, "baseline {:?}", eq.baseline);
    assert!((eq.size - 10.0).abs() < 0.01);
    // Every object it is drawn with: the name, each glyph, and the bar.
    assert_eq!(eq.object_indices.len(), 1 + codes.len() + 1);
    // The prose stays prose, and nothing of the equation is in it. The inline 𝑥 and
    // its subscript (a script-size glyph, read as 𝑡 and not as its glyph number)
    // are LaTeX between dollars in the line they sit in.
    let texts: Vec<&str> = read.paragraphs.iter().map(|p| p.text.as_str()).collect();
    assert!(texts.iter().any(|t| t.starts_with("Accuracy is the share")), "{texts:?}");
    assert!(read.paragraphs.iter().all(|p| p.object_indices.iter().all(|o| !eq.object_indices.contains(o))));
    let inline_text = texts.iter().find(|t| t.starts_with("Here")).expect("the inline line");
    assert_eq!(*inline_text, "Here $x_t$ is inline mathematics in a line of prose.");

    // Replacing it: its objects go, a new equation is drawn, and the prose stays.
    let mut docs = HashMap::new();
    docs.insert(1, Doc::load(lib, doc.save().unwrap()).unwrap());
    let edits = PageEdits {
        removed_objects: eq.object_indices.clone(),
        equations: vec![equation("q1", "\\frac{1}{|B|}", eq.bounds.x, eq.bounds.y)],
        ..Default::default()
    };
    let page = OutputPage { doc_id: 1, page_index: 0, rotation: 0, edits: Some(edits) };
    let saved = edit::save(lib, &docs, &[page], None, false, fonts, &Default::default()).unwrap().bytes;
    let out = Doc::load(lib, saved).unwrap();
    let again = extract::extract_page(&out, 0, fonts).unwrap();
    assert!(again.equations.iter().all(|e| !e.rebuilt), "{:?}", again.equations);
    assert_eq!(again.equations.len(), 1);
    assert_eq!(again.equations[0].latex, "\\frac{1}{|B|}");
    assert!(again.paragraphs.iter().any(|p| p.text.starts_with("Accuracy is the share")));
}

/// An equation of two parts in a 3 x 2 em box that overlap (overlapping parts must
/// not cancel out).
fn equation(id: &str, latex: &str, x: f32, y: f32) -> Equation {
    Equation {
        id: id.into(),
        latex: latex.into(),
        x,
        y,
        size: 20.0,
        color: [0, 0, 0],
        width: 3.0,
        height: 2.0,
        // A block (0..2, 0..1), then a triangle (1..3, 0.5..2) wound the other way,
        // overlapping it.
        cmds: vec![
            0.0, 0.0, 0.0, 1.0, 2.0, 0.0, 1.0, 2.0, 1.0, 1.0, 0.0, 1.0, 3.0, //
            4.0, 0.0, 1.0, 0.5, 1.0, 2.0, 2.0, 1.0, 3.0, 0.5, 3.0,
        ],
    }
}

fn equation_section(lib: &Lib, fonts: &mut Fonts) {
    let latex = r"\frac{a}{b} + \text{café} % 100%";
    let blank = {
        let doc = Doc::new_empty(lib).unwrap();
        drop(doc.new_page(612.0, 792.0).unwrap());
        doc.save().unwrap()
    };
    let save_one = |src: Vec<u8>, edits: PageEdits, fonts: &mut Fonts| {
        let mut docs = HashMap::new();
        docs.insert(1, Doc::load(lib, src).unwrap());
        let page = OutputPage { doc_id: 1, page_index: 0, rotation: 0, edits: Some(edits) };
        edit::save(lib, &docs, &[page], None, false, fonts, &Default::default()).unwrap().bytes
    };

    // Drawn in a render: ink in its box (100..160, 100..140), and the overlap of its
    // two parts is filled.
    let doc = Doc::load(lib, blank.clone()).unwrap();
    let edits = PageEdits { equations: vec![equation("e1", latex, 100.0, 100.0)], ..Default::default() };
    let png = edit::render(lib, &doc, 0, 612, ImageFormat::Png, 0, Some(&edits), None, fonts, &Default::default()).unwrap();
    let (x0, y0, x1, y1, _, _) = ink_box(&png);
    assert!((99..=101).contains(&x0) && (99..=101).contains(&y0) && (158..=161).contains(&x1) && (138..=141).contains(&y1), "{:?}", (x0, y0, x1, y1));
    let dark = |p: [u8; 3]| p.iter().all(|&c| c < 80);
    assert!(dark(pixel(&png, 132, 115)), "where the parts overlap {:?}", pixel(&png, 132, 115));

    // Saved, it reads back with its LaTeX, size, colour and box.
    let saved = save_one(blank.clone(), edits, fonts);
    let out = Doc::load(lib, saved.clone()).unwrap();
    let text = extract::extract_page(&out, 0, fonts).unwrap();
    assert_eq!(text.equations.len(), 1, "{:?}", text.equations);
    let eq = &text.equations[0];
    assert_eq!(eq.latex, latex);
    assert_eq!((eq.size, eq.color, eq.object_indices.len()), (20.0, [0, 0, 0], 2));
    let r = &eq.bounds;
    assert!((r.x - 100.0).abs() < 0.01 && (r.y - 100.0).abs() < 0.01 && (r.width - 60.0).abs() < 0.01 && (r.height - 40.0).abs() < 0.01, "{r:?}");
    assert!(text.paragraphs.is_empty() && text.loose.is_empty() && text.images.is_empty());

    // Edited: its parts removed and the new one drawn; one equation remains.
    let edited = save_one(
        saved.clone(),
        PageEdits { removed_objects: eq.object_indices.clone(), equations: vec![equation("e2", "x^2", 100.0, 100.0)], ..Default::default() },
        fonts,
    );
    let after = extract::extract_page(&Doc::load(lib, edited).unwrap(), 0, fonts).unwrap();
    assert_eq!(after.equations.iter().map(|e| e.latex.as_str()).collect::<Vec<_>>(), ["x^2"]);

    // On a page turned with /Rotate, the box comes back in display space too.
    let turned = {
        let doc = Doc::new_empty(lib).unwrap();
        let page = doc.new_page(612.0, 792.0).unwrap();
        page.set_rotation(1);
        drop(page);
        doc.save().unwrap()
    };
    let saved = save_one(turned, PageEdits { equations: vec![equation("t", "y", 50.0, 70.0)], ..Default::default() }, fonts);
    let eq = extract::extract_page(&Doc::load(lib, saved).unwrap(), 0, fonts).unwrap().equations.remove(0);
    assert!((eq.bounds.x - 50.0).abs() < 0.01 && (eq.bounds.y - 70.0).abs() < 0.01 && (eq.bounds.width - 60.0).abs() < 0.01, "{:?}", eq.bounds);
}

/// A page with a grey picture in a 200 x 100 box at (100, 500), and black text drawn
/// over it, so drawing order shows.
fn picture_pdf() -> Vec<u8> {
    use lopdf::{Document, Object, Stream, dictionary};
    let mut doc = Document::with_version("1.7");
    let pages_id = doc.new_object_id();
    let image = doc.add_object(Stream::new(
        dictionary! { "Type" => "XObject", "Subtype" => "Image", "Width" => 2, "Height" => 1, "ColorSpace" => "DeviceGray", "BitsPerComponent" => 8 },
        vec![128, 128],
    ));
    let font = doc.add_object(dictionary! { "Type" => "Font", "Subtype" => "Type1", "BaseFont" => "Helvetica" });
    let content = b"BT /F1 12 Tf 72 700 Td (Above the picture) Tj ET q 200 0 0 100 100 500 cm /Im1 Do Q BT /F1 30 Tf 180 540 Td (TOP) Tj ET".to_vec();
    let content = doc.add_object(Stream::new(dictionary! {}, content));
    let page = doc.add_object(dictionary! {
        "Type" => "Page", "Parent" => pages_id, "Contents" => content,
        "Resources" => dictionary! { "XObject" => dictionary! { "Im1" => image }, "Font" => dictionary! { "F1" => font } },
        "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
    });
    doc.objects.insert(pages_id, Object::Dictionary(dictionary! { "Type" => "Pages", "Kids" => vec![page.into()], "Count" => 1 }));
    let catalog = doc.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages_id });
    doc.trailer.set("Root", catalog);
    let mut out = Vec::new();
    doc.save_to(&mut out).unwrap();
    out
}

/// A `w` x `h` PNG of one colour; `alpha` 0 makes its left half see-through.
fn png_of(w: u32, h: u32, rgb: [u8; 3], clear_left: bool) -> Vec<u8> {
    use image::ImageEncoder;
    let img = image::RgbaImage::from_fn(w, h, |x, _| image::Rgba([rgb[0], rgb[1], rgb[2], if clear_left && x < w / 2 { 0 } else { 255 }]));
    let mut out = Vec::new();
    image::codecs::png::PngEncoder::new(&mut out).write_image(img.as_raw(), w, h, image::ExtendedColorType::Rgba8).unwrap();
    out
}

fn pixel(png: &[u8], x: u32, y: u32) -> [u8; 3] {
    let img = image::load_from_memory(png).unwrap().to_rgb8();
    img.get_pixel(x, y).0
}

fn picture_section(lib: &Lib, fonts: &mut Fonts) {
    let src = picture_pdf();
    let doc = Doc::load(lib, src.clone()).unwrap();
    let text = extract::extract_page(&doc, 0, fonts).unwrap();
    assert_eq!(text.images.len(), 1);
    let info = &text.images[0];
    let r = &info.bounds;
    assert!((r.x - 100.0).abs() < 0.5 && (r.y - 192.0).abs() < 0.5 && (r.width - 200.0).abs() < 0.5 && (r.height - 100.0).abs() < 0.5, "{r:?}");
    assert!(!info.rotated);
    let index = info.object_index;

    let mut store = Store::default();
    store.load(1, png_of(100, 100, [255, 0, 0], false)).unwrap();
    store.load(2, png_of(100, 100, [0, 0, 255], true)).unwrap();
    let pictures: Pictures = store.pick(&[1, 2]).unwrap();
    let edits = |image: u32| PageEdits { replaced_images: vec![ImageReplace { index, image }], ..Default::default() };
    let red = |p: [u8; 3]| p[0] > 200 && p[1] < 60 && p[2] < 60;
    let white = |p: [u8; 3]| p.iter().all(|&c| c > 240);
    let dark = |p: [u8; 3]| p.iter().all(|&c| c < 80);
    // The box is (100..300, 192..292) on the page as shown; a square picture fits
    // in its middle third: (150..250).
    let check = |png: &[u8], what: &str| {
        assert!(red(pixel(png, 160, 280)), "{what}: the new picture is drawn {:?}", pixel(png, 160, 280));
        assert!(white(pixel(png, 120, 242)) && white(pixel(png, 280, 242)), "{what}: fitted inside, the box's sides are empty");
        // "TOP" at (180, 540) is drawn over the picture: still on top.
        let (x0, y0, x1, y1) = (180, 222, 240, 252);
        let png_img = image::load_from_memory(png).unwrap().to_rgb8();
        let any_dark = (x0..x1).any(|x| (y0..y1).any(|y| dark(png_img.get_pixel(x, y).0)));
        assert!(any_dark, "{what}: text drawn after the picture stays on top");
    };

    // A render swaps it in place.
    let view = edit::render(lib, &doc, 0, 612, ImageFormat::Png, 0, Some(&edits(1)), None, fonts, &pictures).unwrap();
    check(&view, "render");
    // Without the picture loaded the request fails, it does not draw the old one.
    assert!(edit::render(lib, &doc, 0, 612, ImageFormat::Png, 0, Some(&edits(1)), None, fonts, &Default::default()).is_err());

    // A save swaps only the operator: the rest of the content stays as it was.
    let mut docs = HashMap::new();
    docs.insert(1, Doc::load(lib, src.clone()).unwrap());
    let save = |e: PageEdits, fonts: &mut Fonts| {
        let page = OutputPage { doc_id: 1, page_index: 0, rotation: 0, edits: Some(e) };
        edit::save(lib, &docs, &[page], None, false, fonts, &pictures).unwrap()
    };
    let saved = save(edits(1), fonts);
    assert!(saved.warnings.is_empty(), "{:?}", saved.warnings);
    let content = String::from_utf8_lossy(&page_content(&saved.bytes)).into_owned();
    assert!(content.contains("(Above the picture) Tj ET q 200 0 0 100 100 500 cm q 0.5 0 0 1 0.25 0 cm /NQImg0 Do Q Q BT /F1 30 Tf"), "{content}");
    let out = Doc::load(lib, saved.bytes.clone()).unwrap();
    assert_eq!(extract::extract_page(&out, 0, fonts).unwrap().images.len(), 1, "still one picture, in the same place");
    check(&edit::render(lib, &out, 0, 612, ImageFormat::Png, 0, None, None, fonts, &Default::default()).unwrap(), "save");
    // The old picture is gone from the file.
    let old_left = lopdf::Document::load_mem(&saved.bytes).unwrap().objects.values().filter_map(|o| o.as_stream().ok()).any(|s| s.content == [128, 128]);
    assert!(!old_left, "the replaced picture is pruned");

    // A picture with transparency: saved with a soft mask; its clear half shows the page.
    let clear = save(edits(2), fonts);
    let png = edit::render(lib, &Doc::load(lib, clear.bytes.clone()).unwrap(), 0, 612, ImageFormat::Png, 0, None, None, fonts, &Default::default()).unwrap();
    let blue = |p: [u8; 3]| p[2] > 200 && p[0] < 60;
    assert!(blue(pixel(&png, 230, 200)), "the opaque half {:?}", pixel(&png, 230, 200));
    assert!(white(pixel(&png, 170, 200)), "the clear half {:?}", pixel(&png, 170, 200));
    let view = edit::render(lib, &doc, 0, 612, ImageFormat::Png, 0, Some(&edits(2)), None, fonts, &pictures).unwrap();
    assert!(blue(pixel(&view, 230, 200)) && white(pixel(&view, 170, 200)), "render matches the save");

    // Deleting it: a removed object, as for text.
    let gone = save(PageEdits { removed_objects: vec![index], ..Default::default() }, fonts);
    let out = Doc::load(lib, gone.bytes).unwrap();
    assert!(extract::extract_page(&out, 0, fonts).unwrap().images.is_empty());
}

/// Type0 (composite) fonts in a PDF: one per embedded TrueType font NovaQuire wrote.
fn type0_fonts(pdf: &[u8]) -> usize {
    let d = lopdf::Document::load_mem(pdf).unwrap();
    d.objects
        .values()
        .filter_map(|o| o.as_dict().ok())
        .filter(|f| f.get(b"Subtype").and_then(lopdf::Object::as_name).ok() == Some(b"Type0".as_slice()))
        .count()
}

fn source_font_section(lib: &Lib, fonts: &mut Fonts) {
    // A file whose paragraph is in an embedded font cut down to the glyphs it uses.
    let text = "Xin chào Việt Nam, tiếng Việt có dấu và nhiều chữ";
    let blank = {
        let doc = Doc::new_empty(lib).unwrap();
        drop(doc.new_page(612.0, 792.0).unwrap());
        doc.save().unwrap()
    };
    let save_one = |src: Vec<u8>, edits: PageEdits, fonts: &mut Fonts| {
        let mut docs = HashMap::new();
        docs.insert(1, Doc::load(lib, src).unwrap());
        let page = OutputPage { doc_id: 1, page_index: 0, rotation: 0, edits: Some(edits) };
        edit::save(lib, &docs, &[page], None, false, fonts, &Default::default()).unwrap().bytes
    };
    let original = save_one(blank.clone(), PageEdits { blocks: vec![block("o", 72.0, 100.0, Some(400.0), text)], ..Default::default() }, fonts);
    assert_eq!(type0_fonts(&original), 1);
    let doc = Doc::load(lib, original.clone()).unwrap();
    let para = extract::extract_page(&doc, 0, fonts).unwrap().paragraphs[0].clone();
    let object = para.source_object.expect("a paragraph in one font names its source object");
    assert_eq!(para.h_scale, 1.0, "measured in its own font, the paragraph needs no scaling");

    let edit_to = |new_text: &str, font: FontSpec, fonts: &mut Fonts| {
        let b = TextBlock {
            font,
            source: Some(SourceFont { object, font: para.font.clone() }),
            ..block("s", para.bounds.x, para.first_baseline, Some(para.bounds.width), new_text)
        };
        let edits = PageEdits { removed_objects: para.object_indices.clone(), blocks: vec![b], ..Default::default() };
        save_one(original.clone(), edits, fonts)
    };
    let read = |pdf: &[u8], fonts: &mut Fonts| {
        let d = Doc::load(lib, pdf.to_vec()).unwrap();
        extract::extract_page(&d, 0, fonts).unwrap().paragraphs.iter().map(|p| p.text.clone()).collect::<Vec<_>>().join(" | ")
    };

    // Characters the subset has: the file's font is used, nothing new is embedded.
    let kept = edit_to("Việt Nam có nhiều chữ và dấu", para.font.clone(), fonts);
    assert_eq!(type0_fonts(&kept), 1, "the paragraph's own font is reused");
    assert_eq!(read(&kept, fonts), "Việt Nam có nhiều chữ và dấu");
    let png = edit::render(lib, &Doc::load(lib, kept.clone()).unwrap(), 0, 612, ImageFormat::Png, 0, None, None, fonts, &Default::default()).unwrap();
    let (x0, _, x1, _, _, _) = ink_box(&png);
    assert!(x1 > x0 + 100, "the reused font draws its glyphs");

    // Characters the subset lacks (Q, Z): only they go to another font, so nothing
    // goes missing and the rest keeps the file's font. Q and Z are in a standard
    // font, which is not embedded: the file's font is still the only one in it.
    let fallback = edit_to("Việt Nam QZ", para.font.clone(), fonts);
    assert_eq!(type0_fonts(&fallback), 1, "the file's font still draws the rest");
    assert_eq!(read(&fallback, fonts), "Việt Nam QZ");
    let content = String::from_utf8_lossy(&page_content(&fallback)).into_owned();
    // The removed original's font operator is still there, and then one for each part.
    assert_eq!(content.matches(" Tf").count(), 3, "two fonts draw the line: {content}");
    assert!(content.contains("[<515A>] TJ"), "Q and Z are a run of their own: {content}");

    // The font changed in the app: the font it names now.
    let bold = edit_to("Việt Nam", FontSpec { bold: true, ..para.font.clone() }, fonts);
    assert_eq!(type0_fonts(&bold), 2);

    // A source that is not a text object, or out of range, is ignored.
    for object in [u32::MAX, 10_000] {
        let b = TextBlock { source: Some(SourceFont { object, font: para.font.clone() }), ..block("x", 72.0, 300.0, None, "Việt") };
        let saved = save_one(original.clone(), PageEdits { blocks: vec![b], ..Default::default() }, fonts);
        assert_eq!(type0_fonts(&saved), 2);
    }

    // Fonts of a kind in a PDF: "Type1" are the standard ones, never embedded.
    let fonts_of = |pdf: &[u8], kind: &[u8]| {
        let d = lopdf::Document::load_mem(pdf).unwrap();
        d.objects.values().filter_map(|o| o.as_dict().ok()).filter(|f| f.get(b"Subtype").and_then(lopdf::Object::as_name).ok() == Some(kind)).count()
    };

    // The same font embedded twice, each copy cut down to other glyphs: a second
    // paragraph is added in a second save. A character the first copy lacks is
    // taken from the second, before any other font is asked.
    {
        let twice = save_one(original.clone(), PageEdits { blocks: vec![block("t", 72.0, 300.0, Some(400.0), "bước qua ngõ")], ..Default::default() }, fonts);
        assert_eq!(type0_fonts(&twice), 2, "two copies of the font");
        let d = Doc::load(lib, twice.clone()).unwrap();
        let first = extract::extract_page(&d, 0, fonts).unwrap().paragraphs.into_iter().find(|p| p.text.starts_with("Xin")).unwrap();
        let object = first.source_object.unwrap();
        // "q" and "b" are only in the second paragraph's copy.
        let b = TextBlock {
            font: first.font.clone(),
            source: Some(SourceFont { object, font: first.font.clone() }),
            ..block("s", first.bounds.x, first.first_baseline, Some(first.bounds.width), "Xin chào qb")
        };
        let edits = PageEdits { removed_objects: first.object_indices.clone(), blocks: vec![b], ..Default::default() };
        let borrowed = save_one(twice, edits, fonts);
        assert_eq!(type0_fonts(&borrowed), 2, "no third copy is embedded");
        assert_eq!(fonts_of(&borrowed, b"Type1"), 0, "and no standard font stands in");
        assert!(read(&borrowed, fonts).contains("Xin chào qb"), "{}", read(&borrowed, fonts));
    }

    // A font with no space (TeX's fonts have none: each word is set in its place).
    // Here a font whose encoding has a bullet where its spaces are. Typing a space keeps the
    // font: the words are drawn one by one, a third of an em apart.
    {
        use lopdf::{Document, Object, Stream, dictionary};
        let mut pdf = Document::with_version("1.7");
        let pages_id = pdf.new_object_id();
        let font = pdf.add_object(dictionary! {
            "Type" => "Font", "Subtype" => "Type1", "BaseFont" => "Helvetica",
            "Encoding" => dictionary! { "Type" => "Encoding", "BaseEncoding" => "WinAnsiEncoding", "Differences" => vec![32.into(), Object::Name(b"bullet".to_vec()), 160.into(), Object::Name(b"bullet".to_vec())] },
        });
        let content = pdf.add_object(Stream::new(dictionary! {}, b"BT /F1 12 Tf 72 700 Td (Solidtext) Tj ET".to_vec()));
        let page = pdf.add_object(dictionary! {
            "Type" => "Page", "Parent" => pages_id, "Contents" => content,
            "Resources" => dictionary! { "Font" => dictionary! { "F1" => font } },
            "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
        });
        pdf.objects.insert(pages_id, Object::Dictionary(dictionary! { "Type" => "Pages", "Kids" => vec![page.into()], "Count" => 1 }));
        let catalog = pdf.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages_id });
        pdf.trailer.set("Root", catalog);
        let mut solid = Vec::new();
        pdf.save_to(&mut solid).unwrap();

        let d = Doc::load(lib, solid.clone()).unwrap();
        let para = extract::extract_page(&d, 0, fonts).unwrap().paragraphs[0].clone();
        let object = para.source_object.unwrap();
        let b = TextBlock {
            font: para.font.clone(),
            source: Some(SourceFont { object, font: para.font.clone() }),
            ..block("s", para.bounds.x, para.first_baseline, None, "So lid text")
        };
        let edits = PageEdits { removed_objects: para.object_indices.clone(), blocks: vec![b], ..Default::default() };
        let spaced = save_one(solid, edits, fonts);
        assert_eq!((type0_fonts(&spaced), fonts_of(&spaced, b"Type1")), (0, 1), "the file's font, and no other");
        assert_eq!(read(&spaced, fonts), "So lid text");
        // Each word is a run of its own, set where it goes: 4 pt (a third of 12) apart.
        let content = String::from_utf8_lossy(&page_content(&spaced)).into_owned();
        let starts: Vec<f32> = ["So", "lid", "text"].iter().map(|w| written_run(&content, w).1).collect();
        assert!(starts[0] == 72.0 && starts[1] > starts[0] + 12.0 && starts[2] > starts[1] + 12.0, "{starts:?} in {content}");
    }

    // Layout measures in the font that is drawn: the same line breaks as the original.
    let scratch = Doc::new_empty(lib).unwrap();
    scratch.import_pages(&doc, &[0]).unwrap();
    let page = scratch.page(0).unwrap();
    let src = SourceFont { object, font: para.font.clone() };
    let mut w = Writer::new(&scratch, fonts);
    let own = w.measure_lines_from(&page, &src, text, &para.font, para.size, Some(400.0), 0.0, 1.0, &[]).unwrap();
    assert_eq!(own.len(), 1, "fits on its line, as on the page");
    let narrow = w.measure_lines_from(&page, &src, text, &para.font, para.size, Some(para.bounds.width * 0.6), 0.0, 1.0, &[]).unwrap();
    assert_eq!(narrow.len(), 2);
    // A character it lacks: measured with the installed font, as it is drawn.
    let missing = w.measure_lines_from(&page, &src, "QZ", &para.font, para.size, None, 0.0, 1.0, &[]).unwrap();
    let installed = w.measure_lines("QZ", &para.font, para.size, None, 0.0, 1.0, &[]).unwrap();
    assert_eq!(missing[0].width, installed[0].width);
    // The reply says which: kept, or not and which characters the font lacks.
    let (lines, used) = w.measure_from(&page, &src, text, &para.font, para.size, None, 0.0, 1.0, &[]).unwrap();
    assert_eq!((lines.len(), used.kept, used.missing.as_str()), (1, true, ""));
    let (_, used) = w.measure_from(&page, &src, "QZ Q", &para.font, para.size, None, 0.0, 1.0, &[]).unwrap();
    assert!(!used.kept && !used.missing.is_empty() && used.missing.chars().all(|c| "QZ".contains(c)), "{used:?}");
    // Another font asked for than the paragraph's: not kept, and no character to blame.
    let other = FontSpec { bold: !para.font.bold, ..para.font.clone() };
    let (_, used) = w.measure_from(&page, &src, text, &other, para.size, None, 0.0, 1.0, &[]).unwrap();
    assert_eq!((used.kept, used.missing.as_str()), (false, ""));
}

fn cjk_section(lib: &Lib, fonts: &mut Fonts) {
    let cases = [
        ("SimSun", "中文编辑测试：这一段文字没有空格，应该在字符之间换行。第二句也一样。"),
        ("MS Gothic", "日本語の編集テストです。この段落はスペースなしで折り返します。"),
        ("Malgun Gothic", "한국어 편집 테스트입니다. 이 문단은 줄 바꿈이 됩니다."),
    ];
    for (family, text) in cases {
        if !fonts.has_family(family) {
            eprintln!("cjk: {family} is not installed, skipped");
            continue;
        }
        let source = {
            let doc = Doc::new_empty(lib).unwrap();
            drop(doc.new_page(612.0, 792.0).unwrap());
            doc.save().unwrap()
        };
        let mut docs = HashMap::new();
        docs.insert(1, Doc::load(lib, source).unwrap());
        let b = TextBlock {
            font: FontSpec { family: family.into(), bold: false, italic: false },
            align: Align::Justify,
            ..block("c", 72.0, 100.0, Some(150.0), text)
        };
        let edits = PageEdits { blocks: vec![b], ..Default::default() };
        let page = OutputPage { doc_id: 1, page_index: 0, rotation: 0, edits: Some(edits) };
        let saved = edit::save(lib, &docs, &[page], None, false, fonts, &Default::default()).unwrap().bytes;
        assert!(saved.len() < 1_000_000, "{family}: the embedded face is subset ({} bytes)", saved.len());

        let out = Doc::load(lib, saved).unwrap();
        let read = extract::extract_page(&out, 0, fonts).unwrap();
        assert_eq!(read.paragraphs.len(), 1, "{family}: one paragraph, got {:?}", read.paragraphs.iter().map(|p| &p.text).collect::<Vec<_>>());
        let p = &read.paragraphs[0];
        assert!(p.line_count >= 3, "{family}: wrapped into lines ({})", p.line_count);
        assert_eq!(p.text, text, "{family}: reads back the same");
        assert_eq!(p.font.family, family, "{family}: shown with its own font");
        // Drawn: there is ink where the text is (Helvetica would draw nothing).
        let png = edit::render(lib, &out, 0, 612, ImageFormat::Png, 0, None, None, fonts, &Default::default()).unwrap();
        let (x0, y0, x1, y1, _, _) = ink_box(&png);
        assert!(x0 < x1 && y0 < y1 && x1 - x0 > 100, "{family}: no glyphs drawn");

        // Editing it again: a fix that only reorders characters the file has keeps
        // its subset font; a character it lacks brings in the installed font.
        let saved_again = |new_text: &str, fonts: &mut Fonts| {
            let mut docs = HashMap::new();
            docs.insert(1, Doc::load(lib, out.save().unwrap()).unwrap());
            let b = TextBlock {
                font: p.font.clone(),
                source: Some(SourceFont { object: p.source_object.unwrap(), font: p.font.clone() }),
                ..block("d", p.bounds.x, p.first_baseline, Some(p.bounds.width), new_text)
            };
            let edits = PageEdits { removed_objects: p.object_indices.clone(), blocks: vec![b], ..Default::default() };
            let page = OutputPage { doc_id: 1, page_index: 0, rotation: 0, edits: Some(edits) };
            edit::save(lib, &docs, &[page], None, false, fonts, &Default::default()).unwrap().bytes
        };
        let reordered: String = text.chars().rev().collect();
        assert_eq!(type0_fonts(&saved_again(&reordered, fonts)), 1, "{family}: its own font is kept");
        // A character no longer in the file's subset (each script's own word for "end").
        let extra = match family { "SimSun" => "完", "MS Gothic" => "終", _ => "끝" };
        assert!(!text.contains(extra));
        let more = saved_again(&format!("{text}{extra}"), fonts);
        assert_eq!(type0_fonts(&more), 2, "{family}: a new character needs the installed font");
        let d = Doc::load(lib, more).unwrap();
        assert_eq!(extract::extract_page(&d, 0, fonts).unwrap().paragraphs[0].text, format!("{text}{extra}"));
    }
}


/// Three Letter pages of untagged text. Page 1: a light-grey 80 pt "SAMPLE COPY" at
/// 45°, body text, a 40 pt label turned 90°, a 10 pt header at 45°, and a 30%
/// see-through 72 pt "DRAFT DRAFT". Page 2: the diagonal again in other case and
/// spacing, body text, and invisible (OCR) diagonal text. Page 3: body text, a
/// diagonal "ONE OFF" too short to count alone, and the see-through text again.
fn untagged_watermark_pdf() -> Vec<u8> {
    let diag = |size: u32, text: &str| format!("q 0.9 g BT /F1 {size} Tf 0.7071 0.7071 -0.7071 0.7071 120 150 Tm ({text}) Tj ET Q");
    let body = "BT /F1 12 Tf 1 0 0 1 72 700 Tm (Body text stays) Tj ET";
    let draft = "q /GS1 gs BT /F1 72 Tf 1 0 0 1 40 400 Tm (DRAFT DRAFT) Tj ET Q";
    let pages = [
        [
            diag(80, "SAMPLE COPY"),
            body.into(),
            "BT /F1 40 Tf 0 1 -1 0 300 100 Tm (Column label running up the page) Tj ET".into(),
            "BT /F1 10 Tf 0.7071 0.7071 -0.7071 0.7071 400 400 Tm (Q1 total) Tj ET".into(),
            draft.into(),
        ]
        .join("\n"),
        [diag(80, "Sample  copy"), body.into(), "BT 3 Tr /F1 80 Tf 0.7071 0.7071 -0.7071 0.7071 120 150 Tm (HIDDEN OCR LAYER) Tj ET".into()]
            .join("\n"),
        [body.into(), diag(80, "ONE OFF"), draft.into()].join("\n"),
    ];
    let mut objects = vec![
        "<< /Type /Catalog /Pages 2 0 R >>".to_string(),
        "<< /Type /Pages /Kids [5 0 R 6 0 R 7 0 R] /Count 3 >>".to_string(),
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".to_string(),
        "<< /Type /ExtGState /ca 0.3 /CA 0.3 >>".to_string(),
    ];
    for i in 0..3 {
        objects.push(format!(
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] \
             /Resources << /Font << /F1 3 0 R >> /ExtGState << /GS1 4 0 R >> >> /Contents {} 0 R >>",
            8 + i
        ));
    }
    for content in &pages {
        objects.push(format!("<< /Length {} >>\nstream\n{content}\nendstream", content.len() + 1));
    }
    let mut pdf = b"%PDF-1.7\n".to_vec();
    let mut offsets = Vec::new();
    for (i, o) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        pdf.extend(format!("{} 0 obj\n{o}\nendobj\n", i + 1).into_bytes());
    }
    let xref = pdf.len();
    pdf.extend(format!("xref\n0 {}\n0000000000 65535 f \n", objects.len() + 1).into_bytes());
    for off in offsets {
        pdf.extend(format!("{off:010} 00000 n \n").into_bytes());
    }
    pdf.extend(format!("trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n", objects.len() + 1).into_bytes());
    pdf
}

/// A page with body text, two watermarks tagged with the name /Subtype /Watermark (one
/// inline, one through /Properties inherited from the page tree) and a header artifact.
fn spec_watermark_pdf() -> Vec<u8> {
    let content = "BT /F1 12 Tf 1 0 0 1 72 700 Tm (Body text) Tj ET                    /Artifact << /Type /Pagination /Subtype /Watermark >> BDC                    BT /F1 60 Tf 1 0 0 1 150 400 Tm (DRAFT) Tj ET EMC                    /Artifact /WM BDC BT /F1 60 Tf 1 0 0 1 150 200 Tm (SPEC) Tj ET EMC                    /Artifact /HD BDC BT /F1 10 Tf 1 0 0 1 72 760 Tm (Running header) Tj ET EMC";
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R >>".to_string(),
        "<< /Type /Pages /Kids [3 0 R] /Count 1 /Resources << /Font << /F1 4 0 R >>          /Properties << /WM << /Type /Pagination /Subtype /Watermark >> /HD << /Type /Pagination /Subtype /Header >> >> >> >>"
            .to_string(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 5 0 R >>".to_string(),
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".to_string(),
        format!("<< /Length {} >>
stream
{content}
endstream", content.len() + 1),
    ];
    let mut pdf = b"%PDF-1.7
".to_vec();
    let mut offsets = Vec::new();
    for (i, o) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        pdf.extend(format!("{} 0 obj
{o}
endobj
", i + 1).into_bytes());
    }
    let xref = pdf.len();
    pdf.extend(format!("xref
0 {}
0000000000 65535 f 
", objects.len() + 1).into_bytes());
    for off in offsets {
        pdf.extend(format!("{off:010} 00000 n 
").into_bytes());
    }
    pdf.extend(format!("trailer
<< /Size {} /Root 1 0 R >>
startxref
{xref}
%%EOF
", objects.len() + 1).into_bytes());
    pdf
}

/// A Letter page with a dark 1000-pixel-square picture drawn 2 inches wide at (72, 500).
fn image_pdf() -> Vec<u8> {
    use lopdf::{Document, Object, Stream, dictionary};
    let mut doc = Document::with_version("1.7");
    let pages_id = doc.new_object_id();
    let mut seed = 7u32;
    let pixels: Vec<u8> = (0..1000 * 1000 * 3)
        .map(|_| {
            seed = seed.wrapping_mul(1_103_515_245).wrapping_add(12_345);
            ((seed >> 16) & 0x3f) as u8
        })
        .collect();
    let image = doc.add_object(Stream::new(
        dictionary! {
            "Type" => "XObject", "Subtype" => "Image", "Width" => 1000, "Height" => 1000,
            "ColorSpace" => "DeviceRGB", "BitsPerComponent" => 8,
        },
        pixels,
    ));
    let content = doc.add_object(Stream::new(dictionary! {}, b"q 144 0 0 144 72 500 cm /Im1 Do Q".to_vec()));
    let page = doc.add_object(dictionary! {
        "Type" => "Page", "Parent" => pages_id, "Contents" => content,
        "Resources" => dictionary! { "XObject" => dictionary! { "Im1" => image } },
        "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
    });
    doc.objects.insert(pages_id, Object::Dictionary(dictionary! { "Type" => "Pages", "Kids" => vec![page.into()], "Count" => 1 }));
    let catalog = doc.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages_id });
    doc.trailer.set("Root", catalog);
    let mut out = Vec::new();
    doc.save_to(&mut out).unwrap();
    out
}

/// Three pages (the third with a CropBox offset from its MediaBox) and an outline:
/// a nested entry, a GoTo action with a closed child, a URI action, and an entry
/// whose `/Next` loops back to the first.
fn outline_pdf() -> Vec<u8> {
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R /Outlines 6 0 R >>".to_string(),
        "<< /Type /Pages /Kids [3 0 R 4 0 R 5 0 R] /Count 3 >>".to_string(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>".to_string(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>".to_string(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /CropBox [100 50 512 742] >>".to_string(),
        "<< /Type /Outlines /First 7 0 R /Last 10 0 R /Count 4 >>".to_string(),
        // 7
        "<< /Title (Intro) /Parent 6 0 R /Next 8 0 R /First 11 0 R /Last 11 0 R /Count 1 \
         /Dest [3 0 R /XYZ 0 700 0] >>"
            .to_string(),
        // 8
        "<< /Title (Action) /Parent 6 0 R /Prev 7 0 R /Next 9 0 R /First 12 0 R /Last 12 0 R /Count -1 \
         /A << /S /GoTo /D [5 0 R /XYZ null 600 null] >> >>"
            .to_string(),
        // 9
        "<< /Title (Web) /Parent 6 0 R /Prev 8 0 R /Next 10 0 R /A << /S /URI /URI (https://example.com) >> >>"
            .to_string(),
        // 10
        "<< /Title (Loop) /Parent 6 0 R /Prev 9 0 R /Next 7 0 R >>".to_string(),
        // 11: a PDF escape for CR LF inside the title.
        r"<< /Title (Back\r\nground) /Parent 7 0 R /Dest [4 0 R /Fit] >>".to_string(),
        // 12
        "<< /Title (Hidden child) /Parent 8 0 R /Dest [3 0 R /XYZ 0 900 0] >>".to_string(),
    ];
    let mut pdf = b"%PDF-1.7\n".to_vec();
    let mut offsets = Vec::new();
    for (i, o) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        pdf.extend(format!("{} 0 obj\n{o}\nendobj\n", i + 1).into_bytes());
    }
    let xref = pdf.len();
    pdf.extend(format!("xref\n0 {}\n0000000000 65535 f \n", objects.len() + 1).into_bytes());
    for off in offsets {
        pdf.extend(format!("{off:010} 00000 n \n").into_bytes());
    }
    pdf.extend(format!("trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n", objects.len() + 1).into_bytes());
    pdf
}

/// Decoded content of page 1.
fn page_content(pdf: &[u8]) -> Vec<u8> {
    let doc = lopdf::Document::load_mem(pdf).unwrap();
    doc.get_page_content(doc.get_pages()[&1])
}

/// Each annotation dictionary on page 1, printed as PDF-like text.
fn annot_dicts(pdf: &[u8]) -> Vec<String> {
    use lopdf::Object;
    let doc = lopdf::Document::load_mem(pdf).unwrap();
    let page = doc.get_dictionary(doc.get_pages()[&1]).unwrap();
    let Ok(annots) = page.get(b"Annots") else { return Vec::new() };
    fn show(o: &Object) -> String {
        match o {
            Object::Name(n) => format!("/{}", String::from_utf8_lossy(n)),
            Object::String(s, _) => {
                let text = if s.starts_with(&[0xFE, 0xFF]) {
                    let units: Vec<u16> = s[2..].chunks(2).map(|c| u16::from_be_bytes([c[0], *c.get(1).unwrap_or(&0)])).collect();
                    String::from_utf16_lossy(&units)
                } else {
                    String::from_utf8_lossy(s).into_owned()
                };
                format!("({text})")
            }
            Object::Integer(i) => i.to_string(),
            Object::Real(r) => r.to_string(),
            Object::Reference(r) => format!("{} 0 R", r.0),
            Object::Array(a) => format!("[{}]", a.iter().map(show).collect::<Vec<_>>().join(" ")),
            Object::Dictionary(d) => {
                let items: Vec<String> = d.iter().map(|(k, v)| format!("/{} {}", String::from_utf8_lossy(k), show(v))).collect();
                format!("<< {} >>", items.join(" "))
            }
            other => format!("{other:?}"),
        }
    }
    doc.dereference(annots)
        .unwrap()
        .1
        .as_array()
        .unwrap()
        .iter()
        .map(|a| show(doc.dereference(a).unwrap().1))
        .collect()
}

/// A one-page PDF with a CropBox offset from the MediaBox, one line of text and
/// comments: a note with rich text, its popup, a reply, a highlight and a hidden note.
fn comment_pdf() -> Vec<u8> {
    let content = "BT /F1 24 Tf 150 600 Td (Hello) Tj ET";
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R >>".to_string(),
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_string(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /CropBox [100 50 512 742] \
         /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R \
         /Annots [6 0 R 7 0 R 8 0 R 9 0 R 10 0 R] >>"
            .to_string(),
        format!("<< /Length {} >>\nstream\n{content}\nendstream", content.len()),
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".to_string(),
        "<< /Type /Annot /Subtype /Text /Rect [150 650 170 670] /Contents (old) /RC (<p>old</p>) \
         /T (Ann) /M (D:20240101000000Z) /NM (n1) /Popup 7 0 R >>"
            .to_string(),
        "<< /Type /Annot /Subtype /Popup /Rect [200 600 400 700] /Parent 6 0 R >>".to_string(),
        "<< /Type /Annot /Subtype /Text /Rect [150 650 170 670] /Contents (reply) /IRT 6 0 R >>".to_string(),
        "<< /Type /Annot /Subtype /Highlight /Rect [150 595 230 625] \
         /QuadPoints [150 625 230 625 150 595 230 595] /C [1 1 0] /Contents (hl) >>"
            .to_string(),
        "<< /Type /Annot /Subtype /Text /F 2 /Rect [300 300 320 320] /Contents (hidden) >>".to_string(),
    ];
    let mut pdf = b"%PDF-1.7\n".to_vec();
    let mut offsets = Vec::new();
    for (i, o) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        pdf.extend(format!("{} 0 obj\n{o}\nendobj\n", i + 1).into_bytes());
    }
    let xref = pdf.len();
    pdf.extend(format!("xref\n0 {}\n0000000000 65535 f \n", objects.len() + 1).into_bytes());
    for off in offsets {
        pdf.extend(format!("{off:010} 00000 n \n").into_bytes());
    }
    pdf.extend(format!("trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n", objects.len() + 1).into_bytes());
    pdf
}

/// A one-page PDF turned 90° in the file (/Rotate 90), with three drawings: a blue
/// one with an appearance stream drawn in its own form space at half opacity, a red
/// one without an appearance stream or /Border, and one with 50 001 points.
fn ink_pdf() -> Vec<u8> {
    let ap = "0 0 1 RG 4 w 5 10 m 95 10 l S";
    let huge = "15 15 ".repeat(50_001);
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R >>".to_string(),
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_string(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 600] /Rotate 90 /Annots [4 0 R 5 0 R 7 0 R] >>".to_string(),
        "<< /Type /Annot /Subtype /Ink /Rect [50 50 150 70] /InkList [[55 60 145 60]] /Border [0 0 4] \
         /C [0 0 1] /CA 0.5 /F 4 /AP << /N 6 0 R >> >>"
            .to_string(),
        "<< /Type /Annot /Subtype /Ink /Rect [200 300 300 320] /InkList [[205 310 295 310]] /C [1 0 0] /F 4 >>".to_string(),
        format!("<< /Type /XObject /Subtype /Form /BBox [0 0 100 20] /Length {} >>\nstream\n{ap}\nendstream", ap.len()),
        format!("<< /Type /Annot /Subtype /Ink /Rect [10 10 20 20] /InkList [[{huge}]] /C [0 0 0] /F 4 >>"),
    ];
    let mut pdf = b"%PDF-1.7\n".to_vec();
    let mut offsets = Vec::new();
    for (i, o) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        pdf.extend(format!("{} 0 obj\n{o}\nendobj\n", i + 1).into_bytes());
    }
    let xref = pdf.len();
    pdf.extend(format!("xref\n0 {}\n0000000000 65535 f \n", objects.len() + 1).into_bytes());
    for off in offsets {
        pdf.extend(format!("{off:010} 00000 n \n").into_bytes());
    }
    pdf.extend(format!("trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n", objects.len() + 1).into_bytes());
    pdf
}

/// Subtype (and action type, for links) of each annotation on page 1, in order.
fn annots_of(pdf: &[u8]) -> Vec<String> {
    use lopdf::Object;
    let doc = lopdf::Document::load_mem(pdf).unwrap();
    let page = doc.get_dictionary(doc.get_pages()[&1]).unwrap();
    let Ok(annots) = page.get(b"Annots") else { return Vec::new() };
    let name = |o: &Object| String::from_utf8_lossy(o.as_name().unwrap()).into_owned();
    doc.dereference(annots)
        .unwrap()
        .1
        .as_array()
        .unwrap()
        .iter()
        .map(|a| {
            let d = doc.dereference(a).unwrap().1.as_dict().unwrap();
            let sub = name(d.get(b"Subtype").unwrap());
            let Ok(action) = d.get(b"A") else { return sub };
            let action = doc.dereference(action).unwrap().1.as_dict().unwrap();
            let kind = name(action.get(b"S").unwrap());
            match action.get(b"URI") {
                Ok(uri) => format!("{sub}/{kind}:{}", String::from_utf8_lossy(uri.as_str().unwrap())),
                Err(_) => format!("{sub}/{kind}"),
            }
        })
        .collect()
}

/// A one-page PDF carrying one annotation of each kind the sanitizer cares about.
fn annotated_pdf() -> Vec<u8> {
    let annots = [
        "/Subtype /Link /A << /S /JavaScript /JS (app.alert) >>",
        "/Subtype /Link /A << /S /URI /URI (javascript:void0) >>",
        "/Subtype /Link /A << /S /URI /URI (https://example.com) >>",
        "/Subtype /Link /A << /S /GoTo /D [3 0 R /Fit] >>",
        "/Subtype /Link /A << /S /Launch /F (calc.exe) >>",
        "/Subtype /FileAttachment /FS << /Type /Filespec /F (a.txt) >>",
        "/Subtype /Watermark",
        "/Subtype /Text /Contents (note)",
    ];
    let refs: Vec<String> = (0..annots.len()).map(|i| format!("{} 0 R", 4 + i)).collect();
    let mut objects = vec![
        "<< /Type /Catalog /Pages 2 0 R >>".to_string(),
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_string(),
        format!("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Annots [{}] >>", refs.join(" ")),
    ];
    for (i, a) in annots.iter().enumerate() {
        let y = 700 - 40 * i;
        objects.push(format!("<< /Type /Annot {a} /Rect [72 {y} 172 {}] >>", y + 20));
    }
    let mut pdf = b"%PDF-1.7\n".to_vec();
    let mut offsets = Vec::new();
    for (i, o) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        pdf.extend(format!("{} 0 obj\n{o}\nendobj\n", i + 1).into_bytes());
    }
    let xref = pdf.len();
    pdf.extend(format!("xref\n0 {}\n0000000000 65535 f \n", objects.len() + 1).into_bytes());
    for off in offsets {
        pdf.extend(format!("{off:010} 00000 n \n").into_bytes());
    }
    pdf.extend(format!("trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n", objects.len() + 1).into_bytes());
    pdf
}

/// A one-page PDF whose single text block spans two content streams.
fn split_stream_pdf() -> Vec<u8> {
    let s1 = "BT /F1 12 Tf 1 0 0 1 72 700 Tm (Line one here) Tj";
    let s2 = "0 -40 Td (Line two here) Tj 0 -40 Td [(Line)-900(three)-900(spaced)] TJ ET";
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R >>".to_string(),
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_string(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents [5 0 R 6 0 R] >>".to_string(),
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".to_string(),
        format!("<< /Length {} >>
stream
{s1}
endstream", s1.len() + 1),
        format!("<< /Length {} >>
stream
{s2}
endstream", s2.len() + 1),
    ];
    let mut pdf = b"%PDF-1.7
".to_vec();
    let mut offsets = Vec::new();
    for (i, o) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        pdf.extend(format!("{} 0 obj
{o}
endobj
", i + 1).into_bytes());
    }
    let xref = pdf.len();
    pdf.extend(format!("xref
0 {}
0000000000 65535 f 
", objects.len() + 1).into_bytes());
    for off in offsets {
        pdf.extend(format!("{off:010} 00000 n 
").into_bytes());
    }
    pdf.extend(format!("trailer
<< /Size {} /Root 1 0 R >>
startxref
{xref}
%%EOF
", objects.len() + 1).into_bytes());
    pdf
}

/// One Letter page with a comment and a form: a text field under a parent (`form.name`,
/// with a script on it), a text field whose widget is a separate object (`city`), a
/// radio group (`sex`: M, F), a check box (`agree`) and a dropdown (`country`).
/// Annotation 0 is the comment, so no field index is its place among the fields.
fn form_pdf() -> Vec<u8> {
    let on = "0 0 14 14 re f";
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R /AcroForm 3 0 R >>".to_string(),
        "<< /Type /Pages /Kids [4 0 R] /Count 1 >>".to_string(),
        "<< /Fields [5 0 R 6 0 R 9 0 R 12 0 R 13 0 R] /DA (/Helv 12 Tf 0 g) \
         /DR << /Font << /Helv 14 0 R >> >> >>"
            .to_string(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] \
         /Annots [17 0 R 7 0 R 8 0 R 10 0 R 11 0 R 12 0 R 13 0 R] >>"
            .to_string(),
        // 5
        "<< /T (form) /Kids [7 0 R] >>".to_string(),
        "<< /T (city) /FT /Tx /V (Hanoi) /DA (/Helv 12 Tf 0 g) /Kids [8 0 R] >>".to_string(),
        // 7
        "<< /Type /Annot /Subtype /Widget /Parent 5 0 R /T (name) /FT /Tx /V (Old) /MaxLen 40 \
         /DA (/Helv 12 Tf 0 g) /Rect [100 700 300 720] /P 4 0 R \
         /AA << /K << /S /JavaScript /JS (app.alert\\(1\\)) >> >> >>"
            .to_string(),
        "<< /Type /Annot /Subtype /Widget /Parent 6 0 R /Rect [100 660 300 680] /P 4 0 R >>".to_string(),
        // 9
        "<< /T (sex) /FT /Btn /Ff 32768 /V /Off /Kids [10 0 R 11 0 R] >>".to_string(),
        "<< /Type /Annot /Subtype /Widget /Parent 9 0 R /Rect [100 620 114 634] /AS /Off \
         /AP << /N << /M 15 0 R /Off 16 0 R >> >> >>"
            .to_string(),
        "<< /Type /Annot /Subtype /Widget /Parent 9 0 R /Rect [130 620 144 634] /AS /Off \
         /AP << /N << /F 15 0 R /Off 16 0 R >> >> >>"
            .to_string(),
        // 12
        "<< /Type /Annot /Subtype /Widget /T (agree) /FT /Btn /V /Off /AS /Off /Rect [100 580 114 594] \
         /AP << /N << /Yes 15 0 R /Off 16 0 R >> >> >>"
            .to_string(),
        "<< /Type /Annot /Subtype /Widget /T (country) /FT /Ch /Ff 131072 /Opt [(Vietnam) (Japan) (Denmark)] \
         /V (Vietnam) /DA (/Helv 12 Tf 0 g) /Rect [100 540 300 560] >>"
            .to_string(),
        // 14
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>".to_string(),
        format!("<< /Type /XObject /Subtype /Form /BBox [0 0 14 14] /Length {} >>\nstream\n{on}\nendstream", on.len()),
        "<< /Type /XObject /Subtype /Form /BBox [0 0 14 14] /Length 0 >>\nstream\n\nendstream".to_string(),
        // 17
        "<< /Type /Annot /Subtype /Text /Rect [500 700 520 720] /Contents (hi) >>".to_string(),
    ];
    let mut pdf = b"%PDF-1.7\n".to_vec();
    let mut offsets = Vec::new();
    for (i, o) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        pdf.extend(format!("{} 0 obj\n{o}\nendobj\n", i + 1).into_bytes());
    }
    let xref = pdf.len();
    pdf.extend(format!("xref\n0 {}\n0000000000 65535 f \n", objects.len() + 1).into_bytes());
    for off in offsets {
        pdf.extend(format!("{off:010} 00000 n \n").into_bytes());
    }
    pdf.extend(format!("trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n", objects.len() + 1).into_bytes());
    pdf
}
