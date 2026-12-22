//! Unit tests for `protocol.rs`. Kept in their own file so coverage reports can exclude test code.

use super::*;
use serde_json::json;

fn font() -> FontSpec {
    FontSpec { family: "Helvetica".into(), bold: false, italic: false }
}

fn block() -> TextBlock {
    TextBlock {
        id: "b1".into(),
        x: 72.0,
        baseline: 100.0,
        width: Some(300.0),
        text: "Hello".into(),
        font: font(),
        size: 12.0,
        color: [0, 0, 0],
        line_height: 1.2,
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

fn edits_with(b: TextBlock) -> PageEdits {
    PageEdits { blocks: vec![b], ..Default::default() }
}

fn watermark() -> Watermark {
    Watermark { text: "DRAFT".into(), font: font(), size: 48.0, color: [255, 0, 0], opacity: 0.5, angle: 45.0 }
}

fn layout_args() -> LayoutArgs {
    LayoutArgs { text: "Hello world".into(), font: font(), size: 12.0, width: Some(200.0), indent: 0.0, h_scale: 1.0, source: None, math: Vec::new() }
}

// ---------- PageEdits ----------

#[test]
fn page_edits_is_empty() {
    assert!(PageEdits::default().is_empty());
    assert!(!PageEdits { removed_objects: vec![1], ..Default::default() }.is_empty());
    assert!(!PageEdits { removed_annots: vec![0], ..Default::default() }.is_empty());
    assert!(!edits_with(block()).is_empty());
}

#[test]
fn page_edits_valid_block_passes() {
    assert!(PageEdits::default().validate().is_ok());
    assert!(edits_with(block()).validate().is_ok());
    // Inclusive bounds are accepted.
    let b = TextBlock {
        x: -20_000.0,
        baseline: 20_000.0,
        size: 0.5,
        line_height: 5.0,
        width: Some(1.0),
        indent: -5000.0,
        h_scale: 2.0,
        id: "x".repeat(128),
        text: "a".repeat(MAX_TEXT_CHARS),
        ..block()
    };
    assert!(edits_with(b).validate().is_ok());
    assert!(edits_with(TextBlock { width: None, ..block() }).validate().is_ok());
}

#[test]
fn page_edits_rejects_bad_geometry() {
    let cases: Vec<(&str, TextBlock)> = vec![
        ("x NaN", TextBlock { x: f32::NAN, ..block() }),
        ("x too far", TextBlock { x: 20_000.5, ..block() }),
        ("baseline inf", TextBlock { baseline: f32::INFINITY, ..block() }),
        ("baseline too far", TextBlock { baseline: -20_001.0, ..block() }),
        ("size small", TextBlock { size: 0.49, ..block() }),
        ("size large", TextBlock { size: 1000.1, ..block() }),
        ("size NaN", TextBlock { size: f32::NAN, ..block() }),
        ("line height small", TextBlock { line_height: 0.4, ..block() }),
        ("line height large", TextBlock { line_height: 5.1, ..block() }),
        ("width small", TextBlock { width: Some(0.9), ..block() }),
        ("width large", TextBlock { width: Some(20_001.0), ..block() }),
        ("width NaN", TextBlock { width: Some(f32::NAN), ..block() }),
        ("indent", TextBlock { indent: 5000.1, ..block() }),
        ("indent NaN", TextBlock { indent: f32::NAN, ..block() }),
        ("h_scale small", TextBlock { h_scale: 0.49, ..block() }),
        ("h_scale large", TextBlock { h_scale: 2.01, ..block() }),
        ("long id", TextBlock { id: "x".repeat(129), ..block() }),
    ];
    for (name, b) in cases {
        assert_eq!(edits_with(b).validate(), Err("Text block has invalid geometry".to_string()), "{name}");
    }
}

#[test]
fn page_edits_rejects_long_text_counted_in_chars() {
    let b = TextBlock { text: "a".repeat(MAX_TEXT_CHARS + 1), ..block() };
    assert_eq!(edits_with(b).validate(), Err("Text block is too long".into()));
    // The limit is in characters, not bytes: MAX_TEXT_CHARS two-byte chars pass.
    let b = TextBlock { text: "é".repeat(MAX_TEXT_CHARS), ..block() };
    assert!(edits_with(b).validate().is_ok());
}

#[test]
fn page_edits_rejects_long_font_family() {
    let b = TextBlock { font: FontSpec { family: "F".repeat(257), ..font() }, ..block() };
    assert_eq!(edits_with(b).validate(), Err("Font family name is too long".into()));
    let b = TextBlock { font: FontSpec { family: "F".repeat(256), ..font() }, ..block() };
    assert!(edits_with(b).validate().is_ok());
}

#[test]
fn page_edits_rejects_too_many_blocks_and_indices() {
    let e = PageEdits { blocks: vec![block(); MAX_BLOCKS_PER_PAGE + 1], ..Default::default() };
    assert_eq!(e.validate(), Err("Too many text blocks on one page".into()));
    let e = PageEdits { blocks: vec![block(); MAX_BLOCKS_PER_PAGE], ..Default::default() };
    assert!(e.validate().is_ok());
    let e = PageEdits { removed_objects: vec![0; MAX_INDEX_LIST + 1], ..Default::default() };
    assert_eq!(e.validate(), Err("Too many removed objects".into()));
    let e = PageEdits { removed_annots: vec![0; MAX_INDEX_LIST + 1], ..Default::default() };
    assert_eq!(e.validate(), Err("Too many removed objects".into()));
    let e = PageEdits { removed_objects: vec![0; MAX_INDEX_LIST], ..Default::default() };
    assert!(e.validate().is_ok());
}

#[test]
fn page_edits_checks_every_block() {
    let e = PageEdits { blocks: vec![block(), TextBlock { size: 0.0, ..block() }], ..Default::default() };
    assert!(e.validate().is_err());
}

// ---------- Watermark ----------

#[test]
fn watermark_validate() {
    assert!(watermark().validate().is_ok());
    for w in [
        Watermark { size: 1.0, opacity: 0.0, angle: -360.0, ..watermark() },
        Watermark { size: 1000.0, opacity: 1.0, angle: 360.0, ..watermark() },
        Watermark { text: "é".repeat(500), ..watermark() },
    ] {
        assert!(w.validate().is_ok(), "{w:?}");
    }
    let text_err = Err("Watermark text must be 1–500 characters".to_string());
    assert_eq!(Watermark { text: String::new(), ..watermark() }.validate(), text_err);
    assert_eq!(Watermark { text: " \t\n ".into(), ..watermark() }.validate(), text_err);
    assert_eq!(Watermark { text: "a".repeat(501), ..watermark() }.validate(), text_err);
    let range_err = Err("Watermark settings are out of range".to_string());
    for w in [
        Watermark { size: 0.99, ..watermark() },
        Watermark { size: 1000.1, ..watermark() },
        Watermark { size: f32::NAN, ..watermark() },
        Watermark { opacity: -0.01, ..watermark() },
        Watermark { opacity: 1.01, ..watermark() },
        Watermark { opacity: f32::NAN, ..watermark() },
        Watermark { angle: 360.5, ..watermark() },
        Watermark { angle: f32::NEG_INFINITY, ..watermark() },
    ] {
        assert_eq!(w.validate(), range_err, "{w:?}");
    }
    let w = Watermark { font: FontSpec { family: "F".repeat(300), ..font() }, ..watermark() };
    assert_eq!(w.validate(), Err("Font family name is too long".into()));
}

// ---------- LayoutArgs ----------

#[test]
fn layout_args_validate() {
    assert!(layout_args().validate().is_ok());
    assert!(LayoutArgs { width: None, ..layout_args() }.validate().is_ok());
    assert!(LayoutArgs { text: String::new(), ..layout_args() }.validate().is_ok());
    assert!(LayoutArgs { text: "a\nb".into(), ..layout_args() }.validate().is_ok());

    let text_err = Err("Text is too long or not normalised".to_string());
    assert_eq!(LayoutArgs { text: "a\r\nb".into(), ..layout_args() }.validate(), text_err);
    assert_eq!(LayoutArgs { text: "a\rb".into(), ..layout_args() }.validate(), text_err);
    assert_eq!(LayoutArgs { text: "a".repeat(MAX_TEXT_CHARS + 1), ..layout_args() }.validate(), text_err);
    assert!(LayoutArgs { text: "a".repeat(MAX_TEXT_CHARS), ..layout_args() }.validate().is_ok());

    let range_err = Err("Layout settings are out of range".to_string());
    for a in [
        LayoutArgs { size: 0.4, ..layout_args() },
        LayoutArgs { size: 1001.0, ..layout_args() },
        LayoutArgs { size: f32::NAN, ..layout_args() },
        LayoutArgs { width: Some(0.5), ..layout_args() },
        LayoutArgs { width: Some(f32::INFINITY), ..layout_args() },
        LayoutArgs { indent: -5000.5, ..layout_args() },
        LayoutArgs { indent: f32::NAN, ..layout_args() },
        LayoutArgs { h_scale: 0.4, ..layout_args() },
        LayoutArgs { h_scale: 2.5, ..layout_args() },
    ] {
        assert_eq!(a.validate(), range_err, "{a:?}");
    }
    let a = LayoutArgs { font: FontSpec { family: "F".repeat(257), ..font() }, ..layout_args() };
    assert_eq!(a.validate(), Err("Font family name is too long".into()));
}

fn layout_source(doc_id: DocId, page_index: i32) -> LayoutSource {
    LayoutSource { doc_id, page_index, font: SourceFont { object: 3, font: font() } }
}

#[test]
fn layout_source_validates_and_serializes_flat() {
    assert!(LayoutArgs { source: Some(layout_source(1, 0)), ..layout_args() }.validate().is_ok());
    assert_eq!(
        LayoutArgs { source: Some(layout_source(1, -1)), ..layout_args() }.validate(),
        Err("Layout settings are out of range".into())
    );
    let long = LayoutSource { font: SourceFont { object: 0, font: FontSpec { family: "F".repeat(257), ..font() } }, ..layout_source(1, 0) };
    assert!(LayoutArgs { source: Some(long), ..layout_args() }.validate().is_err());
    // The UI sends { docId, pageIndex, object, font }.
    let v = serde_json::to_value(layout_source(2, 4)).unwrap();
    assert_eq!(v, json!({ "docId": 2, "pageIndex": 4, "object": 3, "font": serde_json::to_value(font()).unwrap() }));
    let back: LayoutArgs = serde_json::from_value(json!({
        "text": "a", "font": font(), "size": 12.0, "width": null,
        "source": { "docId": 2, "pageIndex": 4, "object": 3, "font": font() }
    }))
    .unwrap();
    assert_eq!(back.source, Some(layout_source(2, 4)));
    // Without a source, nothing is sent.
    assert!(serde_json::to_value(layout_args()).unwrap().get("source").is_none());
}

#[test]
fn block_source_font_is_validated() {
    let with = |f: FontSpec| TextBlock { source: Some(SourceFont { object: 1, font: f }), ..block() };
    assert!(edits_with(with(font())).validate().is_ok());
    assert!(edits_with(with(FontSpec { family: "F".repeat(257), ..font() })).validate().is_err());
    let v = serde_json::to_value(with(font())).unwrap();
    assert_eq!(v["source"], json!({ "object": 1, "font": serde_json::to_value(font()).unwrap() }));
    assert!(serde_json::to_value(block()).unwrap().get("source").is_none());
}

// ---------- Request::doc_ids ----------

fn page(doc_id: DocId) -> OutputPage {
    OutputPage { doc_id, page_index: 0, rotation: 0, edits: None }
}

#[test]
fn doc_ids_per_request() {
    assert!(Request::Open { doc_id: 3, password: None, turns: false }.doc_ids().is_empty());
    assert!(Request::OpenShared { doc_id: 3, handle: 1, len: 1, password: None, turns: false }.doc_ids().is_empty());
    assert!(Request::Close { doc_id: 3 }.doc_ids().is_empty());
    assert!(Request::Layout(layout_args()).doc_ids().is_empty());
    // Measured in a page's own font: that document must be loaded.
    assert_eq!(Request::Layout(LayoutArgs { source: Some(layout_source(7, 0)), ..layout_args() }).doc_ids(), [7]);
    let render = Request::Render {
        doc_id: 4,
        page_index: 0,
        width: 100,
        format: ImageFormat::Png,
        rotation: 0,
        edits: None,
        watermark: None,
    };
    assert_eq!(render.doc_ids(), [4]);
    assert_eq!(Request::Extract { doc_id: 5, page_index: 1 }.doc_ids(), [5]);
    assert_eq!(Request::FindWatermarks { doc_id: 6, text: None, first: 0, count: 1 }.doc_ids(), [6]);
    assert_eq!(Request::Annotations { doc_id: 7, first: 0, count: 1 }.doc_ids(), [7]);
    assert_eq!(Request::Fields { doc_id: 7, first: 0, count: 1 }.doc_ids(), [7]);
    assert_eq!(Request::TextChars { doc_id: 8, page_index: 0 }.doc_ids(), [8]);
    assert_eq!(Request::Outline { doc_id: 9 }.doc_ids(), [9]);
}

// ---------- comments ----------

const DATE: &str = "D:20261126093000+07'00'";

fn new_annot(shape: AnnotShape) -> NewAnnot {
    NewAnnot {
        id: "a1".into(),
        shape,
        color: [255, 235, 59],
        opacity: 0.5,
        contents: "Note".into(),
        author: "Me".into(),
        date: DATE.into(),
    }
}

fn note() -> NewAnnot {
    new_annot(AnnotShape::Note { x: 10.0, y: 20.0 })
}

fn rect(x: f32, y: f32, width: f32, height: f32) -> Rect {
    Rect { x, y, width, height }
}

fn ink(strokes: Vec<Vec<Point>>, width: f32) -> NewAnnot {
    new_annot(AnnotShape::Ink { strokes, width })
}

#[test]
fn pdf_dates() {
    for ok in ["D:2026", "D:20261126093000Z", DATE, "D:20261126093000-05'00"] {
        assert!(validate_pdf_date(ok).is_ok(), "{ok}");
    }
    for bad in ["", "D:", "D:20x6", "2026112609", "D:2026 11", "D:2026é", &format!("D:{}", "1".repeat(31))] {
        assert!(validate_pdf_date(bad).is_err(), "{bad}");
    }
}

#[test]
fn new_annotations_validate() {
    assert!(note().validate().is_ok());
    let hl = new_annot(AnnotShape::Highlight { rects: vec![rect(1.0, 2.0, 30.0, 12.0)] });
    assert!(hl.validate().is_ok());
    let pts = vec![Point { x: 1.0, y: 1.0 }, Point { x: 5.0, y: 9.0 }];
    assert!(ink(vec![pts.clone()], 2.0).validate().is_ok());

    let bad = [
        NewAnnot { id: String::new(), ..note() },
        NewAnnot { id: "x".repeat(129), ..note() },
        NewAnnot { contents: "x".repeat(MAX_ANNOT_TEXT + 1), ..note() },
        NewAnnot { author: "x".repeat(257), ..note() },
        NewAnnot { opacity: 0.0, ..note() },
        NewAnnot { opacity: f32::NAN, ..note() },
        NewAnnot { date: "now".into(), ..note() },
        new_annot(AnnotShape::Note { x: f32::INFINITY, y: 0.0 }),
        new_annot(AnnotShape::Note { x: 0.0, y: 30_000.0 }),
        new_annot(AnnotShape::Highlight { rects: vec![] }),
        new_annot(AnnotShape::Highlight { rects: vec![rect(0.0, 0.0, -1.0, 5.0)] }),
        new_annot(AnnotShape::Highlight { rects: vec![rect(0.0, f32::NAN, 1.0, 5.0)] }),
        new_annot(AnnotShape::Highlight { rects: vec![rect(0.0, 0.0, 1.0, 1.0); 2001] }),
        ink(vec![], 2.0),
        ink(vec![vec![]], 2.0),
        ink(vec![pts.clone()], 0.0),
        ink(vec![pts.clone()], 500.0),
        ink(vec![vec![Point { x: f32::NAN, y: 0.0 }]], 2.0),
        ink(vec![vec![Point { x: 0.0, y: 0.0 }]; 501], 2.0),
        ink(vec![vec![Point { x: 0.0, y: 0.0 }; 25_001]; 2], 2.0),
    ];
    for (i, a) in bad.iter().enumerate() {
        assert!(a.validate().is_err(), "case {i}");
    }
}

#[test]
fn page_edits_validate_comments() {
    let with = |annotations: Vec<NewAnnot>, changed: Vec<AnnotChange>| PageEdits {
        annotations,
        changed_annots: changed,
        ..Default::default()
    };
    let change = |contents: String, date: &str| AnnotChange { index: 0, contents: Some(contents), at: None, date: date.into() };
    let moved = |x: f32, y: f32| AnnotChange { index: 0, contents: None, at: Some(Point { x, y }), date: DATE.into() };
    assert!(with(vec![note()], vec![change("new".into(), DATE)]).validate().is_ok());
    // A move alone (text untouched) is fine; a non-finite or far-off position is not.
    assert!(with(vec![], vec![moved(10.0, 20.0)]).validate().is_ok());
    assert!(with(vec![], vec![moved(f32::NAN, 0.0)]).validate().is_err());
    assert!(with(vec![], vec![moved(0.0, 1e9)]).validate().is_err());
    let parsed: AnnotChange = serde_json::from_str(r#"{"index":2,"at":{"x":1,"y":2},"date":"D:2026"}"#).unwrap();
    assert!(parsed.contents.is_none() && parsed.at == Some(Point { x: 1.0, y: 2.0 }));
    assert!(with(vec![NewAnnot { opacity: 2.0, ..note() }], vec![]).validate().is_err());
    assert!(with(vec![], vec![change("x".repeat(MAX_ANNOT_TEXT + 1), DATE)]).validate().is_err());
    assert!(with(vec![], vec![change("new".into(), "bad")]).validate().is_err());
    assert!(with(vec![note(); MAX_ANNOTS_PER_PAGE + 1], vec![]).validate().is_err());
    assert!(with(vec![], vec![change("a".into(), DATE); MAX_ANNOTS_PER_PAGE + 1]).validate().is_err());
    // Either list alone makes the edits non-empty.
    assert!(!with(vec![note()], vec![]).is_empty());
    assert!(!with(vec![], vec![change("a".into(), DATE)]).is_empty());
}

#[test]
fn new_annotations_use_the_ui_json_shape() {
    let v = json!({"id": "n", "kind": "ink", "strokes": [[{"x": 1, "y": 2}]], "width": 3,
                   "color": [1, 2, 3], "date": DATE});
    let a: NewAnnot = serde_json::from_value(v).unwrap();
    assert!(matches!(a.shape, AnnotShape::Ink { width, .. } if width == 3.0));
    assert_eq!((a.opacity, a.contents.as_str()), (1.0, ""), "defaults");
    let back = serde_json::to_value(&a).unwrap();
    assert_eq!(back["kind"], "ink");
    // Edits from older versions of the UI have no comment fields.
    let e: PageEdits = serde_json::from_value(json!({"removedObjects": [1]})).unwrap();
    assert!(e.annotations.is_empty() && e.changed_annots.is_empty());
}

#[test]
fn doc_ids_save_sorted_and_deduplicated() {
    let save = Request::Save {
        pages: vec![page(9), page(2), page(9), page(5), page(2)],
        watermark: None,
        sanitize: true,
        encrypt: None,
        compress: None,
    };
    assert_eq!(save.doc_ids(), [2, 5, 9]);
    let empty = Request::Save { pages: vec![], watermark: None, sanitize: false, encrypt: None, compress: None };
    assert!(empty.doc_ids().is_empty());
}

// ---------- framing (blocking) ----------

#[test]
fn frame_round_trip() {
    let mut buf = Vec::new();
    write_frame(&mut buf, b"{\"op\":\"close\"}", b"\x00\x01payload").unwrap();
    write_frame(&mut buf, b"", b"").unwrap();
    // [u32 LE header length][header][u32 LE payload length][payload]
    assert_eq!(&buf[..4], &14u32.to_le_bytes());
    assert_eq!(&buf[18..22], &9u32.to_le_bytes());
    let mut r = io::Cursor::new(buf);
    let (h, p) = read_frame(&mut r).unwrap();
    assert_eq!(h, b"{\"op\":\"close\"}");
    assert_eq!(p, b"\x00\x01payload");
    let (h, p) = read_frame(&mut r).unwrap();
    assert!(h.is_empty() && p.is_empty());
    // End of stream is an error (the worker treats it as "host closed the pipe").
    assert_eq!(read_frame(&mut r).unwrap_err().kind(), io::ErrorKind::UnexpectedEof);
}

#[test]
fn frame_rejects_oversized_lengths() {
    let mut bytes = (MAX_HEADER_BYTES + 1).to_le_bytes().to_vec();
    bytes.extend_from_slice(b"junk");
    let err = read_frame(&mut io::Cursor::new(bytes)).unwrap_err();
    assert_eq!(err.kind(), io::ErrorKind::InvalidData);

    let mut bytes = 2u32.to_le_bytes().to_vec();
    bytes.extend_from_slice(b"{}");
    bytes.extend_from_slice(&(MAX_PAYLOAD_BYTES + 1).to_le_bytes());
    let err = read_frame(&mut io::Cursor::new(bytes)).unwrap_err();
    assert_eq!(err.kind(), io::ErrorKind::InvalidData);

    let bytes = u32::MAX.to_le_bytes().to_vec();
    assert_eq!(read_frame(&mut io::Cursor::new(bytes)).unwrap_err().kind(), io::ErrorKind::InvalidData);
}

#[test]
fn frame_truncated_is_an_error() {
    let mut buf = Vec::new();
    write_frame(&mut buf, b"header", b"payload").unwrap();
    for cut in [0, 3, 4, 9, 10, 13, buf.len() - 1] {
        let err = read_frame(&mut io::Cursor::new(&buf[..cut])).unwrap_err();
        assert_eq!(err.kind(), io::ErrorKind::UnexpectedEof, "cut at {cut}");
    }
}

// ---------- framing (async) ----------

#[cfg(feature = "host")]
#[tokio::test]
async fn async_frame_round_trip_matches_blocking_format() {
    let mut buf: Vec<u8> = Vec::new();
    async_io::write_frame(&mut buf, b"hdr", b"body").await.unwrap();
    let mut sync_buf = Vec::new();
    write_frame(&mut sync_buf, b"hdr", b"body").unwrap();
    assert_eq!(buf, sync_buf);

    let mut r: &[u8] = &buf;
    let (h, p) = async_io::read_frame(&mut r).await.unwrap();
    assert_eq!(h, b"hdr");
    assert_eq!(p, b"body");
    let err = async_io::read_frame(&mut r).await.unwrap_err();
    assert_eq!(err.kind(), io::ErrorKind::UnexpectedEof);

    // A frame written by the blocking side is read by the async side.
    let mut sync_buf = Vec::new();
    write_frame(&mut sync_buf, b"{}", &[7u8; 1000]).unwrap();
    let mut r: &[u8] = &sync_buf;
    let (h, p) = async_io::read_frame(&mut r).await.unwrap();
    assert_eq!((h.len(), p.len()), (2, 1000));
}

#[cfg(feature = "host")]
#[tokio::test]
async fn async_frame_rejects_oversized_lengths() {
    let bytes = (MAX_HEADER_BYTES + 1).to_le_bytes();
    let mut r: &[u8] = &bytes;
    assert_eq!(async_io::read_frame(&mut r).await.unwrap_err().kind(), io::ErrorKind::InvalidData);

    let mut bytes = 0u32.to_le_bytes().to_vec();
    bytes.extend_from_slice(&(MAX_PAYLOAD_BYTES + 1).to_le_bytes());
    let mut r: &[u8] = &bytes;
    assert_eq!(async_io::read_frame(&mut r).await.unwrap_err().kind(), io::ErrorKind::InvalidData);
}

// ---------- JSON shape (must match src/lib/types.ts) ----------

#[test]
fn text_block_serializes_camel_case() {
    let v = serde_json::to_value(block()).unwrap();
    let obj = v.as_object().unwrap();
    let mut keys: Vec<&str> = obj.keys().map(|k| k.as_str()).collect();
    keys.sort_unstable();
    assert_eq!(
        keys,
        ["align", "baseline", "color", "continues", "font", "hScale", "id", "indent", "lineHeight", "size", "text", "width", "x"]
    );
    assert_eq!(v["align"], "left");
    assert_eq!(v["font"], json!({"family": "Helvetica", "bold": false, "italic": false}));
    assert_eq!(v["color"], json!([0, 0, 0]));
}

#[test]
fn align_and_image_format_are_lowercase() {
    for (a, s) in [(Align::Left, "left"), (Align::Center, "center"), (Align::Right, "right"), (Align::Justify, "justify")] {
        assert_eq!(serde_json::to_value(a).unwrap(), json!(s));
        assert_eq!(serde_json::from_value::<Align>(json!(s)).unwrap(), a);
    }
    assert!(serde_json::from_value::<Align>(json!("Left")).is_err());
    assert_eq!(Align::default(), Align::Left);
    assert_eq!(serde_json::to_value(ImageFormat::Jpeg).unwrap(), json!("jpeg"));
    assert_eq!(serde_json::to_value(ImageFormat::Png).unwrap(), json!("png"));
}

#[test]
fn optional_fields_take_defaults() {
    // TS marks indent / hScale / continues optional; bold / italic default too.
    let b: TextBlock = serde_json::from_value(json!({
        "id": "n1", "x": 1, "baseline": 2, "width": null, "text": "t",
        "font": {"family": "Arial"}, "size": 10, "color": [1, 2, 3], "lineHeight": 1.2
    }))
    .unwrap();
    assert_eq!(b.align, Align::Left);
    assert_eq!(b.indent, 0.0);
    assert_eq!(b.h_scale, 1.0);
    assert!(!b.continues);
    assert!(b.width.is_none());
    assert!(!b.font.bold && !b.font.italic);

    let e: PageEdits = serde_json::from_value(json!({})).unwrap();
    assert!(e.is_empty());
    let e: PageEdits = serde_json::from_value(json!({"removedAnnots": [2]})).unwrap();
    assert!(e.removed_objects.is_empty() && e.blocks.is_empty());
    assert_eq!(e.removed_annots, [2]);

    let p: OutputPage = serde_json::from_value(json!({"docId": 1, "pageIndex": 0})).unwrap();
    assert_eq!(p.rotation, 0);
    assert!(p.edits.is_none());

    let l: LayoutArgs = serde_json::from_value(json!({
        "text": "x", "font": {"family": "Times", "bold": true, "italic": false}, "size": 9, "width": null
    }))
    .unwrap();
    assert_eq!((l.indent, l.h_scale), (0.0, 1.0));

    // A required field missing is an error, not a silent default.
    assert!(serde_json::from_value::<TextBlock>(json!({"id": "n"})).is_err());
    // snake_case keys are not accepted as the camelCase ones.
    let e: PageEdits = serde_json::from_value(json!({"removed_objects": [1]})).unwrap();
    assert!(e.removed_objects.is_empty());
}

#[test]
fn deserializes_page_edits_exactly_as_the_ui_sends_them() {
    // Written as src/lib/types.ts `PageEdits` / `TextBlock` serialise.
    let ui = r#"{
        "removedObjects": [3, 4],
        "removedAnnots": [],
        "blocks": [{
            "id": "p-0-2",
            "x": 72.5,
            "baseline": 120,
            "width": 300,
            "text": "Edited paragraph\nsecond line",
            "font": { "family": "Times New Roman", "bold": true, "italic": false },
            "size": 11,
            "color": [10, 20, 30],
            "lineHeight": 1.15,
            "align": "justify",
            "indent": 18,
            "hScale": 0.94,
            "continues": true
        }]
    }"#;
    let e: PageEdits = serde_json::from_str(ui).unwrap();
    assert_eq!(e.removed_objects, [3, 4]);
    let b = &e.blocks[0];
    assert_eq!(b.id, "p-0-2");
    assert_eq!(b.width, Some(300.0));
    assert_eq!(b.text, "Edited paragraph\nsecond line");
    assert_eq!(b.font, FontSpec { family: "Times New Roman".into(), bold: true, italic: false });
    assert_eq!(b.color, [10, 20, 30]);
    assert_eq!(b.line_height, 1.15);
    assert_eq!(b.align, Align::Justify);
    assert_eq!((b.indent, b.h_scale, b.continues), (18.0, 0.94, true));
    assert!(e.validate().is_ok());
}

#[test]
fn deserializes_watermark_layout_and_pages_as_the_ui_sends_them() {
    let w: Watermark = serde_json::from_str(
        r#"{"text":"CONFIDENTIAL","font":{"family":"Helvetica","bold":false,"italic":false},
            "size":60,"color":[200,0,0],"opacity":0.3,"angle":45}"#,
    )
    .unwrap();
    assert_eq!((w.size, w.opacity, w.angle), (60.0, 0.3, 45.0));
    assert!(w.validate().is_ok());

    // api.ts layoutText: { text, font, size, width, indent, hScale }
    let l: LayoutArgs = serde_json::from_str(
        r#"{"text":"Hello","font":{"family":"Arial","bold":false,"italic":true},
            "size":12,"width":220,"indent":0,"hScale":1}"#,
    )
    .unwrap();
    assert_eq!(l.width, Some(220.0));
    assert!(l.font.italic);
    assert!(l.validate().is_ok());

    // api.ts saveWithDialog pages: { docId, pageIndex, rotation, edits }
    let p: OutputPage =
        serde_json::from_str(r#"{"docId":7,"pageIndex":2,"rotation":270,"edits":null}"#).unwrap();
    assert_eq!((p.doc_id, p.page_index, p.rotation), (7, 2, 270));
    assert!(p.edits.is_none());
}

#[test]
fn results_serialize_with_ts_field_names() {
    let para = Paragraph {
        id: 1,
        object_indices: vec![0, 1],
        bounds: Rect { x: 1.0, y: 2.0, width: 3.0, height: 4.0 },
        text: "t".into(),
        font: font(),
        source_font: "ABCDEF+Helvetica".into(),
        size: 12.0,
        color: [0, 0, 0],
        line_height: 1.2,
        first_baseline: 10.0,
        align: Align::Center,
        wrap: true,
        line_count: 2,
        indent: 0.0,
        h_scale: 1.0,
        mixed_styles: false,
        source_object: Some(0),
        lines: vec![],
    };
    let loose = LooseText {
        object_index: 5,
        bounds: Rect { x: 0.0, y: 0.0, width: 1.0, height: 1.0 },
        text: "w".into(),
        rotated: true,
        transparent: false,
        watermark_mark: true,
    };
    let page = PageText { width: 612.0, height: 792.0, paragraphs: vec![para], loose: vec![loose], images: vec![], equations: vec![] };
    let v = serde_json::to_value(&page).unwrap();
    let p = v["paragraphs"][0].as_object().unwrap();
    let mut keys: Vec<&str> = p.keys().map(|k| k.as_str()).collect();
    keys.sort_unstable();
    assert_eq!(
        keys,
        [
            "align", "bounds", "color", "firstBaseline", "font", "hScale", "id", "indent", "lineCount",
            "lineHeight", "lines", "mixedStyles", "objectIndices", "size", "sourceFont", "sourceObject", "text", "wrap"
        ]
    );
    assert_eq!(v["paragraphs"][0]["align"], "center");
    assert_eq!(v["paragraphs"][0]["bounds"], json!({"x": 1.0, "y": 2.0, "width": 3.0, "height": 4.0}));
    let l = v["loose"][0].as_object().unwrap();
    let mut keys: Vec<&str> = l.keys().map(|k| k.as_str()).collect();
    keys.sort_unstable();
    assert_eq!(keys, ["bounds", "objectIndex", "rotated", "text", "transparent", "watermarkMark"]);

    let scan = WatermarkScan {
        pages: vec![PageWatermarks { page_index: 1, objects: vec![2], text: vec![5], annots: vec![], candidates: vec![] }],
        marked_objects: 1,
        annotations: 0,
        matching_text: 0,
    };
    assert_eq!(
        serde_json::to_value(&scan).unwrap(),
        json!({"pages": [{"pageIndex": 1, "objects": [2], "text": [5], "annots": []}],
               "markedObjects": 1, "annotations": 0, "matchingText": 0})
    );
    // Candidates are left out when there are none, and read as none when absent.
    let page = PageWatermarks {
        page_index: 0,
        candidates: vec![WatermarkCandidate { object: 3, key: "draft".into(), lone: true }],
        ..Default::default()
    };
    assert_eq!(
        serde_json::to_value(&page).unwrap(),
        json!({"pageIndex": 0, "objects": [], "text": [], "annots": [],
               "candidates": [{"object": 3, "key": "draft", "lone": true}]})
    );
    let back: PageWatermarks =
        serde_json::from_value(json!({"pageIndex": 0, "objects": [], "text": [], "annots": []})).unwrap();
    assert!(back.candidates.is_empty());
    let plain = LayoutResult { line_starts: vec![0, 7], line_widths: vec![40.0, 12.5], source_font: None };
    assert_eq!(serde_json::to_value(plain).unwrap(), json!({"lineStarts": [0, 7], "lineWidths": [40.0, 12.5]}));
    let lost = LayoutResult { line_starts: vec![0], line_widths: vec![9.0], source_font: Some(SourceUse { kept: false, missing: "é".into() }) };
    assert_eq!(
        serde_json::to_value(lost).unwrap(),
        json!({"lineStarts": [0], "lineWidths": [9.0], "sourceFont": {"kept": false, "missing": "é"}})
    );
    // A reply from a worker that sends neither still reads.
    let old: LayoutResult = serde_json::from_value(json!({"lineStarts": [0]})).unwrap();
    assert!(old.line_widths.is_empty() && old.source_font.is_none());
    assert_eq!(serde_json::to_value(PageInfo { width: 1.0, height: 2.0, rotation: 0 }).unwrap(), json!({"width": 1.0, "height": 2.0}));
    assert_eq!(
        serde_json::to_value(PageInfo { width: 1.0, height: 2.0, rotation: 90 }).unwrap(),
        json!({"width": 1.0, "height": 2.0, "rotation": 90})
    );
}

#[test]
fn request_tags_use_op_names() {
    let cases = [
        (Request::Open { doc_id: 1, password: None, turns: false }, json!({"op": "open", "docId": 1})),
        (
            Request::Open { doc_id: 1, password: Some("pw".into()), turns: false },
            json!({"op": "open", "docId": 1, "password": "pw"}),
        ),
        (
            Request::Open { doc_id: 1, password: None, turns: true },
            json!({"op": "open", "docId": 1, "turns": true}),
        ),
        (
            Request::OpenShared { doc_id: 1, handle: 0x1a4, len: 4096, password: None, turns: false },
            json!({"op": "openShared", "docId": 1, "handle": 0x1a4, "len": 4096}),
        ),
        (
            Request::OpenShared { doc_id: 1, handle: 0x1a4, len: 4096, password: None, turns: true },
            json!({"op": "openShared", "docId": 1, "handle": 0x1a4, "len": 4096, "turns": true}),
        ),
        (Request::Close { doc_id: 2 }, json!({"op": "close", "docId": 2})),
        (Request::Extract { doc_id: 3, page_index: 4 }, json!({"op": "extract", "docId": 3, "pageIndex": 4})),
        (
            Request::FindWatermarks { doc_id: 5, text: Some("x".into()), first: 20, count: 20 },
            json!({"op": "findWatermarks", "docId": 5, "text": "x", "first": 20, "count": 20}),
        ),
    ];
    for (req, expected) in cases {
        assert_eq!(serde_json::to_value(&req).unwrap(), expected);
        let back: Request = serde_json::from_value(expected.clone()).unwrap();
        assert_eq!(serde_json::to_value(&back).unwrap(), expected);
    }

    let render: Request = serde_json::from_value(json!({
        "op": "render", "docId": 1, "pageIndex": 0, "width": 800, "format": "png",
        "edits": null, "watermark": null
    }))
    .unwrap();
    match render {
        Request::Render { rotation, format: ImageFormat::Png, width: 800, .. } => assert_eq!(rotation, 0),
        other => panic!("{other:?}"),
    }

    let save: Request = serde_json::from_value(json!({
        "op": "save", "pages": [{"docId": 1, "pageIndex": 0}], "watermark": null, "sanitize": true
    }))
    .unwrap();
    assert!(matches!(save, Request::Save { sanitize: true, encrypt: None, compress: None, .. }));

    let save: Request = serde_json::from_value(json!({
        "op": "save", "pages": [], "watermark": null, "sanitize": false, "compress": "balanced"
    }))
    .unwrap();
    assert!(matches!(save, Request::Save { compress: Some(CompressLevel::Balanced), .. }));
    assert_eq!(serde_json::to_value(CompressLevel::Smallest).unwrap(), "smallest");
    assert_eq!(serde_json::to_value(CompressLevel::Lossless).unwrap(), "lossless");
    assert!(serde_json::from_value::<CompressLevel>(json!("tiny")).is_err());

    // Layout is a newtype variant: its fields sit next to the tag.
    let v = serde_json::to_value(Request::Layout(layout_args())).unwrap();
    assert_eq!(v["op"], "layout");
    assert_eq!(v["hScale"], 1.0);
    let back: Request = serde_json::from_value(v).unwrap();
    assert!(matches!(back, Request::Layout(a) if a.text == "Hello world"));

    assert!(serde_json::from_value::<Request>(json!({"op": "Open", "docId": 1})).is_err());
    assert!(serde_json::from_value::<Request>(json!({"op": "delete"})).is_err());
    assert!(serde_json::from_value::<Request>(json!({"docId": 1})).is_err());
}

#[test]
fn response_tag_is_status() {
    let ok = Response::Ok { result: json!([1, 2]) };
    assert_eq!(serde_json::to_value(&ok).unwrap(), json!({"status": "ok", "result": [1, 2]}));
    let err = Response::Err { message: "boom".into() };
    assert_eq!(serde_json::to_value(&err).unwrap(), json!({"status": "err", "message": "boom"}));
    // The worker's hard-coded fallback header must parse as a Response.
    let fallback: Response = serde_json::from_slice(b"{\"status\":\"err\",\"message\":\"encode\"}").unwrap();
    assert!(matches!(fallback, Response::Err { message } if message == "encode"));
}

// ---------- Listed comments ----------

fn listed_ink(strokes: Vec<Vec<Point>>) -> PageAnnots {
    let ink = InkInfo { strokes, width: 2.0, opacity: 1.0 };
    let a = AnnotInfo {
        index: 0,
        subtype: "Ink".into(),
        rect: Rect { x: 0.0, y: 0.0, width: 10.0, height: 10.0 },
        contents: String::new(),
        truncated: false,
        author: String::new(),
        date: String::new(),
        color: None,
        popup: None,
        in_reply_to: None,
        ink: Some(ink),
    };
    PageAnnots { page_index: 0, annots: vec![a], more: 0 }
}

#[test]
fn listed_ink_is_checked() {
    let p = |x: f32, y: f32| Point { x, y };
    let ok = listed_ink(vec![vec![p(1.0, 2.0), p(3.0, 4.0)]]);
    assert!(ok.validate().is_ok());
    // Without strokes (any subtype) nothing is checked beyond the count.
    let mut plain = ok.clone();
    plain.annots[0].ink = None;
    assert!(plain.validate().is_ok());
    assert!(listed_ink(vec![]).validate().is_err());
    assert!(listed_ink(vec![vec![]]).validate().is_err());
    assert!(listed_ink(vec![vec![p(f32::NAN, 0.0)]]).validate().is_err());
    assert!(listed_ink(vec![vec![p(0.0, 1e9)]]).validate().is_err());
    assert!(listed_ink(vec![vec![p(0.0, 0.0)]; MAX_INK_STROKES + 1]).validate().is_err());
    assert!(listed_ink(vec![vec![p(0.0, 0.0); MAX_INK_POINTS + 1]]).validate().is_err());
    let bad_width = |w: f32| {
        let mut x = ok.clone();
        x.annots[0].ink.as_mut().unwrap().width = w;
        x.validate().is_err()
    };
    assert!(bad_width(f32::INFINITY) && bad_width(-1.0) && bad_width(201.0) && !bad_width(0.0));
    let mut see_through = ok.clone();
    see_through.annots[0].ink.as_mut().unwrap().opacity = 1.5;
    assert!(see_through.validate().is_err());
    // Each drawing within its cap, but too many points on the page.
    let mut page = listed_ink(vec![vec![p(0.0, 0.0); MAX_INK_POINTS]]);
    let one = page.annots[0].clone();
    page.annots = vec![one; MAX_PAGE_INK_POINTS / MAX_INK_POINTS + 1];
    assert!(page.validate().is_err());
    let mut crowded = ok.clone();
    crowded.annots = vec![plain.annots[0].clone(); MAX_ANNOTS_PER_PAGE + 1];
    assert!(crowded.validate().is_err());
}

#[test]
fn listed_ink_uses_the_ui_json_shape() {
    let v = serde_json::to_value(listed_ink(vec![vec![Point { x: 1.0, y: 2.0 }]])).unwrap();
    assert_eq!(v["annots"][0]["ink"], json!({ "strokes": [[{ "x": 1.0, "y": 2.0 }]], "width": 2.0, "opacity": 1.0 }));
    assert_eq!(v["annots"][0]["inReplyTo"], json!(null));
    // Comments without strokes leave the field out, and it may be missing on the way in.
    let mut plain = listed_ink(vec![vec![Point { x: 1.0, y: 2.0 }]]);
    plain.annots[0].ink = None;
    let v = serde_json::to_value(&plain).unwrap();
    assert!(v["annots"][0].get("ink").is_none());
    let back: PageAnnots = serde_json::from_value(v).unwrap();
    assert!(back.annots[0].ink.is_none());
}

// ---------- Outline ----------

fn outline_item(depth: u32) -> OutlineItem {
    OutlineItem { title: "Intro".into(), depth, page_index: Some(0), y: Some(10.0), open: true }
}

#[test]
fn outline_validate() {
    let ok = Outline { items: vec![outline_item(0), outline_item(MAX_OUTLINE_DEPTH)], truncated: false };
    assert!(ok.validate().is_ok());
    assert!(Outline::default().validate().is_ok());
    let bad = |it: OutlineItem| Outline { items: vec![it], truncated: false }.validate().is_err();
    assert!(bad(outline_item(MAX_OUTLINE_DEPTH + 1)));
    assert!(bad(OutlineItem { title: "x".repeat(MAX_OUTLINE_TITLE + 1), ..outline_item(0) }));
    assert!(bad(OutlineItem { page_index: Some(-1), ..outline_item(0) }));
    assert!(bad(OutlineItem { y: Some(f32::NAN), ..outline_item(0) }));
    assert!(bad(OutlineItem { y: Some(1e9), ..outline_item(0) }));
    // A title at the limit counts characters, not bytes.
    assert!(!bad(OutlineItem { title: "ệ".repeat(MAX_OUTLINE_TITLE), page_index: None, y: None, ..outline_item(0) }));
    let many = Outline { items: vec![outline_item(0); MAX_OUTLINE_ITEMS + 1], truncated: true };
    assert!(many.validate().is_err());
}

#[test]
fn outline_uses_the_ui_json_shape() {
    let v = serde_json::to_value(Outline { items: vec![outline_item(1)], truncated: true }).unwrap();
    assert_eq!(
        v,
        serde_json::json!({ "items": [{ "title": "Intro", "depth": 1, "pageIndex": 0, "y": 10.0, "open": true }], "truncated": true })
    );
}

// ---------- passwords ----------

#[test]
fn passwords_are_checked() {
    assert!(validate_password("open sesame").is_ok());
    assert!(validate_password(&"x".repeat(MAX_PASSWORD_BYTES)).is_ok());
    assert_eq!(validate_password("").unwrap_err(), "Enter a password");
    assert!(validate_password(&"x".repeat(MAX_PASSWORD_BYTES + 1)).is_err());
    // PDFium reads a C string: a NUL would cut the password short.
    assert!(validate_password("ab\0cd").is_err());
}

#[test]
fn encrypt_settings_are_checked_and_never_printed() {
    let good = Encrypt { password: "pw".into(), key: vec![7; 32] };
    assert!(good.validate().is_ok());
    assert!(Encrypt { password: String::new(), key: vec![7; 32] }.validate().is_err());
    assert_eq!(Encrypt { password: "pw".into(), key: vec![7; 31] }.validate().unwrap_err(), "The encryption key is invalid.");
    assert_eq!(format!("{good:?}"), "Encrypt { .. }");

    // On the wire: the save request carries it only when set.
    let save = Request::Save { pages: vec![], watermark: None, sanitize: true, encrypt: Some(good), compress: None };
    let v = serde_json::to_value(&save).unwrap();
    assert_eq!(v["encrypt"]["password"], "pw");
    assert_eq!(v["encrypt"]["key"].as_array().unwrap().len(), 32);
    let back: Request = serde_json::from_value(v).unwrap();
    assert!(matches!(back, Request::Save { encrypt: Some(_), .. }));
    let plain = serde_json::to_value(Request::Save { pages: vec![], watermark: None, sanitize: true, encrypt: None, compress: None }).unwrap();
    assert!(plain.get("encrypt").is_none());
    assert!(plain.get("compress").is_none());
}

#[test]
fn watermark_scans_are_bounded() {
    let candidate = |key: String| WatermarkCandidate { object: 1, key, lone: false };
    let page = |candidates: Vec<WatermarkCandidate>| PageWatermarks { page_index: 0, candidates, ..Default::default() };
    let scan = |pages: Vec<PageWatermarks>| WatermarkScan { pages, ..Default::default() };
    assert!(scan(vec![]).validate(0).is_ok());
    assert!(scan(vec![page(vec![])]).validate(0).is_err());
    let full = vec![candidate("a".repeat(MAX_WM_KEY_CHARS)); MAX_WM_CANDIDATES];
    assert!(scan(vec![page(full.clone())]).validate(1).is_ok());
    let mut over = full.clone();
    over.push(candidate("a".into()));
    assert!(scan(vec![page(over)]).validate(1).is_err());
    assert!(scan(vec![page(vec![candidate("é".repeat(MAX_WM_KEY_CHARS + 1))])]).validate(1).is_err());
}

#[test]
fn convert_docx_needs_no_document_and_is_a_bare_op() {
    assert!(Request::ConvertDocx.doc_ids().is_empty());
    assert_eq!(serde_json::to_value(Request::ConvertDocx).unwrap(), json!({"op": "convertDocx"}));
}

#[test]
fn converted_checks_the_reply_and_the_pdf() {
    let ok = Converted { missing_fonts: vec!["Calibri".into()] };
    assert!(ok.validate(b"%PDF-1.7 ...").is_ok());
    assert!(ok.validate(b"PK\x03\x04").is_err());
    assert!(ok.validate(&vec![b'%'; MAX_CONVERTED_BYTES + 1]).is_err());
    let mut big = vec![b'x'; MAX_CONVERTED_BYTES + 1];
    big[..5].copy_from_slice(b"%PDF-");
    assert!(ok.validate(&big).is_err());

    let many = Converted { missing_fonts: vec!["F".into(); MAX_MISSING_FONTS + 1] };
    assert!(many.validate(b"%PDF-").is_err());
    let long = Converted { missing_fonts: vec!["é".repeat(MAX_FONT_NAME + 1)] };
    assert!(long.validate(b"%PDF-").is_err());
    let at_limit = Converted { missing_fonts: vec!["é".repeat(MAX_FONT_NAME); MAX_MISSING_FONTS] };
    assert!(at_limit.validate(b"%PDF-").is_ok());
}

// ---------- form fields ----------

fn field_edit() -> FieldEdit {
    FieldEdit { index: 1, text: Some("a".into()), checked: None, selected: None }
}

#[test]
fn field_edits_take_exactly_one_value() {
    field_edit().validate().unwrap();
    FieldEdit { text: None, checked: Some(false), ..field_edit() }.validate().unwrap();
    FieldEdit { text: None, selected: Some(3), ..field_edit() }.validate().unwrap();
    assert!(FieldEdit { text: None, ..field_edit() }.validate().is_err());
    assert!(FieldEdit { checked: Some(true), ..field_edit() }.validate().is_err());
    assert!(FieldEdit { text: Some("a\0b".into()), ..field_edit() }.validate().is_err());
    assert!(FieldEdit { text: Some("é".repeat(MAX_FIELD_TEXT + 1)), ..field_edit() }.validate().is_err());
    FieldEdit { text: Some("é".repeat(MAX_FIELD_TEXT)), ..field_edit() }.validate().unwrap();
    let far = FieldEdit { text: None, selected: Some(MAX_FIELD_OPTIONS as u32), ..field_edit() };
    assert!(far.validate().is_err());
}

#[test]
fn page_edits_check_their_fields() {
    let with = |fields: Vec<FieldEdit>| PageEdits { fields, ..Default::default() };
    let one = with(vec![field_edit()]);
    assert!(!one.is_empty() && one.page_is_unchanged());
    one.validate().unwrap();
    assert!(with(vec![FieldEdit { text: None, ..field_edit() }]).validate().is_err());
    assert!(with(vec![field_edit(); MAX_FIELDS_PER_PAGE + 1]).validate().is_err());
    assert!(!edits_with(block()).page_is_unchanged());
}

#[test]
fn field_edits_use_the_ui_json_shape() {
    let e: PageEdits = serde_json::from_value(json!({
        "removedObjects": [], "removedAnnots": [], "blocks": [],
        "fields": [{"index": 2, "text": "Linh"}, {"index": 3, "checked": true}, {"index": 4, "selected": 1}],
    }))
    .unwrap();
    assert_eq!(e.fields[0], FieldEdit { index: 2, text: Some("Linh".into()), checked: None, selected: None });
    assert_eq!((e.fields[1].checked, e.fields[2].selected), (Some(true), Some(1)));
    assert_eq!(serde_json::to_value(&e.fields[1]).unwrap(), json!({"index": 3, "checked": true}));
    let req = Request::Fields { doc_id: 1, first: 2, count: 3 };
    assert_eq!(serde_json::to_value(req).unwrap(), json!({"op": "fields", "docId": 1, "first": 2, "count": 3}));
}

fn listed_field() -> FieldInfo {
    FieldInfo {
        index: 0,
        kind: FieldKind::Combo,
        name: "country".into(),
        rect: rect(1.0, 2.0, 30.0, 12.0),
        value: String::new(),
        checked: false,
        options: vec!["a".into(), "b".into()],
        selected: Some(1),
        read_only: false,
        multiline: false,
        password: false,
        max_len: None,
        font_size: 0.0,
        align: 0,
    }
}

#[test]
fn listed_fields_are_checked() {
    let page = |f: FieldInfo| PageFields { page_index: 0, fields: vec![f], more: 0 };
    page(listed_field()).validate().unwrap();
    assert_eq!(
        serde_json::to_value(listed_field()).unwrap(),
        json!({"index": 0, "kind": "combo", "name": "country", "rect": {"x": 1.0, "y": 2.0, "width": 30.0, "height": 12.0},
               "value": "", "checked": false, "options": ["a", "b"], "selected": 1, "readOnly": false,
               "multiline": false, "password": false, "maxLen": null, "fontSize": 0.0, "align": 0})
    );
    let bad = [
        FieldInfo { name: "n".repeat(MAX_FIELD_NAME + 1), ..listed_field() },
        FieldInfo { value: "v".repeat(MAX_FIELD_TEXT + 1), ..listed_field() },
        FieldInfo { options: vec![String::new(); MAX_FIELD_OPTIONS + 1], ..listed_field() },
        FieldInfo { options: vec!["o".repeat(MAX_FIELD_NAME + 1)], selected: None, ..listed_field() },
        FieldInfo { selected: Some(2), ..listed_field() },
        FieldInfo { rect: rect(f32::NAN, 0.0, 1.0, 1.0), ..listed_field() },
        FieldInfo { rect: rect(0.0, 1e9, 1.0, 1.0), ..listed_field() },
        FieldInfo { rect: rect(0.0, 0.0, -1.0, 1.0), ..listed_field() },
        FieldInfo { rect: rect(0.0, 0.0, 1.0, f32::INFINITY), ..listed_field() },
        FieldInfo { font_size: -1.0, ..listed_field() },
        FieldInfo { align: 3, ..listed_field() },
    ];
    for f in bad {
        assert!(page(f.clone()).validate().is_err(), "{f:?}");
    }
    let many = PageFields { page_index: 0, fields: vec![listed_field(); MAX_FIELDS_PER_PAGE + 1], more: 0 };
    assert!(many.validate().is_err());
}

// ---------- Equation ----------

fn equation() -> Equation {
    Equation {
        id: "eq1".into(),
        latex: r"\frac{a}{b}".into(),
        x: 72.0,
        y: 100.0,
        size: 12.0,
        color: [0, 0, 0],
        width: 2.0,
        height: 1.5,
        cmds: vec![0.0, 0.0, 0.0, 1.0, 1.0, 0.0, 2.0, 1.0, 1.0, 0.5, 1.5, 0.0, 1.0, 3.0, 4.0, 0.0, 0.0, 0.0, 1.0, 1.0, 1.0, 3.0],
    }
}

#[test]
fn equations_validate() {
    assert!(equation().validate().is_ok());
    let edits = PageEdits { equations: vec![equation()], ..Default::default() };
    assert!(edits.validate().is_ok());
    assert!(!edits.page_is_unchanged());
    let bad = [
        Equation { id: "x".repeat(129), ..equation() },
        Equation { latex: "a".repeat(MAX_LATEX_CHARS + 1), ..equation() },
        Equation { size: 0.5, ..equation() },
        Equation { size: f32::NAN, ..equation() },
        Equation { x: 1e9, ..equation() },
        Equation { width: -1.0, ..equation() },
        Equation { cmds: vec![5.0], ..equation() },
        Equation { cmds: vec![0.0, 1.0], ..equation() },
        Equation { cmds: vec![1.0, f32::INFINITY, 0.0], ..equation() },
        Equation { cmds: vec![1.0, 2000.0, 0.0], ..equation() },
        Equation { cmds: vec![3.0; MAX_EQUATION_NUMBERS + 1], ..equation() },
        Equation { cmds: vec![4.0; MAX_EQUATION_PARTS], ..equation() },
    ];
    for e in bad {
        assert!(e.validate().is_err(), "{:?}", (e.id.len(), e.size, e.cmds.len()));
        assert!(PageEdits { equations: vec![e], ..Default::default() }.validate().is_err());
    }
    let many = PageEdits { equations: vec![equation(); MAX_EQUATIONS_PER_PAGE + 1], ..Default::default() };
    assert_eq!(many.validate(), Err("Too many equations on one page".into()));
    // The UI's names.
    let v = serde_json::to_value(equation()).unwrap();
    assert!(v.get("cmds").is_some() && v.get("latex").is_some() && v.get("width").is_some());
}

#[test]
fn a_block_origin_validates_and_serializes() {
    let origin = || Origin {
        text: "aaa bbb".into(),
        lines: vec![ParaLine { start: 0, baseline: 100.0, objects: vec![3], runs: vec![] }, ParaLine { start: 4, baseline: 114.0, objects: vec![4, 5], runs: vec![] }],
        x: 72.0,
        baseline: 100.0,
        width: Some(200.0),
        font: font(),
        size: 12.0,
        color: [0, 0, 0],
        line_height: 1.2,
        align: Align::Left,
        indent: 0.0,
        h_scale: 1.0,
    };
    let with = |o: Origin| edits_with(TextBlock { origin: Some(o), ..block() });
    assert!(with(origin()).validate().is_ok());
    let bad = [
        Origin { text: "x".repeat(MAX_TEXT_CHARS + 1), ..origin() },
        Origin { lines: vec![ParaLine { start: 0, baseline: 0.0, objects: vec![], runs: vec![] }; MAX_PARA_LINES + 1], ..origin() },
        Origin { lines: vec![ParaLine { start: 0, baseline: 0.0, objects: vec![0; MAX_INDEX_LIST + 1], runs: vec![] }], ..origin() },
        Origin { lines: vec![ParaLine { start: 0, baseline: f32::NAN, objects: vec![], runs: vec![] }], ..origin() },
        Origin { x: f32::INFINITY, ..origin() },
        Origin { baseline: 30_000.0, ..origin() },
        Origin { font: FontSpec { family: "f".repeat(300), ..font() }, ..origin() },
    ];
    for o in bad {
        assert!(with(o).validate().is_err());
    }
    // On the wire: camelCase, left out of a block that has none, and the style's
    // optional parts default when a sender leaves them out.
    let json = serde_json::to_value(TextBlock { origin: Some(origin()), ..block() }).unwrap();
    assert_eq!(json["origin"]["lineHeight"], json!(1.2f32));
    assert_eq!(json["origin"]["lines"][1], json!({"start": 4, "baseline": 114.0, "objects": [4, 5]}));
    assert!(serde_json::to_value(block()).unwrap().get("origin").is_none());
    let short: Origin = serde_json::from_value(json!({
        "text": "a", "lines": [], "x": 1.0, "baseline": 2.0, "width": null,
        "font": {"family": "Helvetica", "bold": false, "italic": false}, "size": 12.0, "color": [0, 0, 0], "lineHeight": 1.2
    }))
    .unwrap();
    assert_eq!((short.align, short.indent, short.h_scale), (Align::Left, 0.0, 1.0));
}

#[test]
fn a_block_that_does_not_wrap_keeps_its_width_as_a_box() {
    let cell = TextBlock { no_wrap: true, ..block() };
    assert_eq!((cell.width, cell.wrap_width()), (Some(300.0), None));
    assert_eq!(block().wrap_width(), Some(300.0));
    assert_eq!(TextBlock { width: None, ..block() }.wrap_width(), None);
    // On the wire: camelCase, and only when it is set.
    assert_eq!(serde_json::to_value(&cell).unwrap()["noWrap"], json!(true));
    assert!(serde_json::to_value(block()).unwrap().get("noWrap").is_none());
}

#[test]
fn moved_objects_validate() {
    let mv = |indices: Vec<u32>, dx: f32, dy: f32| ObjectMove { indices, dx, dy };
    let ok = PageEdits { moved_objects: vec![mv(vec![1, 2], 5.0, -3.0), mv(vec![], 0.0, 0.0)], ..Default::default() };
    assert!(ok.validate().is_ok());
    assert!(!ok.page_is_unchanged() && !ok.is_empty());
    for (dx, dy) in [(f32::NAN, 0.0), (0.0, f32::INFINITY), (30_000.0, 0.0), (0.0, -30_000.0)] {
        assert!(PageEdits { moved_objects: vec![mv(vec![1], dx, dy)], ..Default::default() }.validate().is_err());
    }
    let many = PageEdits { moved_objects: vec![mv(vec![1], 1.0, 1.0); MAX_MOVES_PER_PAGE + 1], ..Default::default() };
    assert!(many.validate().is_err());
    let long = PageEdits { moved_objects: vec![mv(vec![0; MAX_INDEX_LIST + 1], 1.0, 1.0)], ..Default::default() };
    assert!(long.validate().is_err());
    // On the wire: camelCase, and left out when there are none.
    let json = serde_json::to_string(&ok).unwrap();
    assert!(json.contains(r#""movedObjects":[{"indices":[1,2],"dx":5.0,"dy":-3.0}"#), "{json}");
    assert!(!serde_json::to_string(&PageEdits::default()).unwrap().contains(r#""movedObjects""#));
}

#[test]
fn replaced_images_validate() {
    let r = |index, image| ImageReplace { index, image };
    let ok = PageEdits { replaced_images: vec![r(1, 9), r(2, 9)], ..Default::default() };
    assert!(ok.validate().is_ok());
    assert!(!ok.page_is_unchanged());
    let twice = PageEdits { replaced_images: vec![r(1, 9), r(1, 10)], ..Default::default() };
    assert!(twice.validate().is_err());
    let removed = PageEdits { replaced_images: vec![r(1, 9)], removed_objects: vec![1], ..Default::default() };
    assert!(removed.validate().is_err());
    let many = PageEdits { replaced_images: (0..=MAX_REPLACED_IMAGES as u32).map(|i| r(i, 1)).collect(), ..Default::default() };
    assert!(many.validate().is_err());
    // Requests name the pictures they need, each once.
    let edits = Some(PageEdits { replaced_images: vec![r(1, 9), r(2, 4), r(3, 9)], ..Default::default() });
    let render = Request::Render { doc_id: 1, page_index: 0, width: 10, format: ImageFormat::Png, rotation: 0, edits: edits.clone(), watermark: None };
    assert_eq!(render.image_ids(), [4, 9]);
    let save = Request::Save {
        pages: vec![OutputPage { doc_id: 1, page_index: 0, rotation: 0, edits }, OutputPage { doc_id: 1, page_index: 1, rotation: 0, edits: None }],
        watermark: None,
        sanitize: false,
        encrypt: None,
        compress: None,
    };
    assert_eq!(save.image_ids(), [4, 9]);
    assert!(Request::Extract { doc_id: 1, page_index: 0 }.image_ids().is_empty());
    assert!(Request::LoadImage { id: 3 }.doc_ids().is_empty());
}

fn inline(latex: &str) -> InlineMath {
    InlineMath { latex: latex.into(), width: 1.2, height: 0.9, baseline: 0.7, cmds: vec![0.0, 0.0, 0.0, 1.0, 1.0, 0.0, 3.0] }
}

#[test]
fn mathematics_in_a_block_validates() {
    let with = |math: Vec<InlineMath>| edits_with(TextBlock { text: "so $x$ is".into(), math, ..block() });
    assert!(with(vec![inline("x")]).validate().is_ok());
    assert!(with(vec![inline("x"); MAX_INLINE_MATH]).validate().is_ok());
    assert!(with(vec![inline("x"); MAX_INLINE_MATH + 1]).validate().is_err());
    for bad in [
        InlineMath { latex: "x".repeat(MAX_LATEX_CHARS + 1), ..inline("x") },
        InlineMath { width: f32::NAN, ..inline("x") },
        InlineMath { width: 1000.5, ..inline("x") },
        InlineMath { height: -0.1, ..inline("x") },
        InlineMath { baseline: f32::INFINITY, ..inline("x") },
        InlineMath { cmds: vec![9.0], ..inline("x") },
        InlineMath { cmds: vec![1.0, 2.0], ..inline("x") },
        InlineMath { cmds: vec![0.0, 2000.0, 0.0], ..inline("x") },
    ] {
        let e = with(vec![bad.clone()]).validate();
        assert!(e.as_ref().is_err_and(|m| m.starts_with("Mathematics in a text block")), "{bad:?}: {e:?}");
    }
    // The outlines of a page's blocks together are bounded too.
    let big = InlineMath { cmds: [1.0, 0.0, 0.0].repeat(MAX_EQUATION_NUMBERS / 3), ..inline("x") };
    assert!(big.validate().is_ok());
    let blocks = |n: usize| PageEdits { blocks: vec![TextBlock { math: vec![big.clone()], ..block() }; n], ..Default::default() };
    assert!(blocks(MAX_INLINE_NUMBERS / big.cmds.len()).validate().is_ok());
    assert!(blocks(MAX_INLINE_NUMBERS / big.cmds.len() + 1).validate().is_err());

    // On the wire: left out of a block without any, and read back when missing.
    let v = serde_json::to_value(block()).unwrap();
    assert!(v.get("math").is_none());
    let back: TextBlock = serde_json::from_value(v).unwrap();
    assert!(back.math.is_empty());
    let v = serde_json::to_value(TextBlock { math: vec![inline("x")], ..block() }).unwrap();
    assert_eq!(v["math"][0]["latex"], "x");
}

#[test]
fn layout_takes_the_sizes_of_mathematics() {
    let size = |latex: &str, width: f32| InlineSize { latex: latex.into(), width };
    assert!(LayoutArgs { math: vec![size("x", 1.0); MAX_INLINE_MATH], ..layout_args() }.validate().is_ok());
    for bad in [
        vec![size("x", 1.0); MAX_INLINE_MATH + 1],
        vec![size("x", f32::NAN)],
        vec![size("x", -1.0)],
        vec![size(&"x".repeat(MAX_LATEX_CHARS + 1), 1.0)],
    ] {
        assert!(LayoutArgs { math: bad, ..layout_args() }.validate().is_err());
    }
    let v = serde_json::to_value(layout_args()).unwrap();
    assert!(v.get("math").is_none());
}
