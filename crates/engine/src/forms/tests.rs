//! Tests for the parts that need no PDFium: reading a field tree and rebuilding it
//! with lopdf. Listing, filling and drawing are tested in tests/pipeline.rs.

use super::*;

/// A PDF made of the given objects, numbered from 1; object 1 is the catalog.
fn pdf(objects: &[&str]) -> Vec<u8> {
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

const CATALOG: &str = "<< /Type /Catalog /Pages 2 0 R /AcroForm 3 0 R >>";
const PAGES: &str = "<< /Type /Pages /Kids [4 0 R] /Count 1 >>";

/// A source: a text field under two parents (`a.b.c`), a signature, a widget whose
/// parents loop, an annotation that is no field, and a check box under a parent.
fn source() -> Vec<u8> {
    pdf(&[
        CATALOG,
        PAGES,
        "<< /Fields [10 0 R 6 0 R 13 0 R] /DA (/F1 9 Tf) /Q 1 /DR << /Font << /F1 14 0 R >> >> >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Annots [5 0 R 6 0 R 7 0 R 8 0 R 12 0 R] >>",
        // 5
        "<< /Subtype /Widget /T (c) /FT /Tx /V (old) /Parent 9 0 R /Rect [0 0 10 10] >>",
        "<< /Subtype /Widget /T (sig) /FT /Sig /Rect [20 0 30 10] >>",
        "<< /Subtype /Widget /FT /Tx /Parent 11 0 R /Rect [40 0 50 10] >>",
        "<< /Subtype /Link /Rect [60 0 70 10] >>",
        // 9
        "<< /T (b) /Parent 10 0 R /Kids [5 0 R] /AA << /K 4 0 R >> >>",
        "<< /T (a) /Kids [9 0 R] /P 4 0 R >>",
        "<< /T (loop) /Parent 11 0 R >>",
        // 12
        "<< /Subtype /Widget /Parent 13 0 R /AS /On /Rect [80 0 90 10] >>",
        "<< /T (box) /FT /Btn /V /Off /Kids [12 0 R] >>",
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Page 4 0 R >>",
    ])
}

/// A save as PDFium writes it: the widgets copied without their parents, each tagged.
fn tagged(extra: &str) -> Vec<u8> {
    let annots = format!("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Annots [4 0 R 5 0 R 6 0 R 7 0 R 8 0 R {extra}] >>");
    pdf(&[
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        &annots,
        "<< /Subtype /Widget /T (c) /FT /Tx /V (new) /Parent 99 0 R /Rect [0 0 10 10] /NQSrc (0:0) /AA << /K 3 0 R >> /A << /S /URI /URI (https://u.example) >> >>",
        "<< /Subtype /Widget /T (sig) /FT /Sig /Rect [20 0 30 10] /NQSrc (0:1) >>",
        "<< /Subtype /Widget /FT /Tx /Rect [40 0 50 10] /NQSrc (0:2) >>",
        "<< /Subtype /Link /Rect [60 0 70 10] /NQSrc (0:3) >>",
        // 8
        "<< /Subtype /Widget /AS /On /Rect [80 0 90 10] /NQSrc (0:4) /A << /S /JavaScript /JS (x) >> >>",
        // Tags that lead nowhere: moved, no such annotation, no such page, not a tag.
        "<< /Subtype /Widget /T (c) /FT /Tx /Rect [1 1 11 11] /NQSrc (0:0) >>",
        "<< /Subtype /Widget /Rect [0 0 1 1] /NQSrc (0:77) >>",
        "<< /Subtype /Widget /Rect [0 0 1 1] /NQSrc (9:0) >>",
        "<< /Subtype /Widget /Rect [0 0 1 1] /NQSrc (junk) >>",
        "<< /Subtype /Widget /Rect [0 0 1 1] /NQSrc (a:b) >>",
    ])
}

fn plan(bytes: &[u8]) -> Plan<'_> {
    Plan { pages: vec![(1, 0)], sources: HashMap::from([(1, Source { bytes, password: None })]), values: Vec::new() }
}

fn name(d: &Dictionary) -> String {
    String::from_utf8_lossy(d.get(b"T").and_then(Object::as_str).unwrap_or(b"-")).into_owned()
}

#[test]
fn field_kinds_come_from_pdfium_codes() {
    assert_eq!(kind_of(6), Some(FieldKind::Text));
    assert_eq!(kind_of(2), Some(FieldKind::Checkbox));
    assert_eq!(kind_of(3), Some(FieldKind::Radio));
    assert_eq!(kind_of(4), Some(FieldKind::Combo));
    assert_eq!(kind_of(5), Some(FieldKind::List));
    // Unknown, push buttons, signatures and XFA kinds are not filled in.
    assert!([0, 1, 7, 8, 15, -1].into_iter().all(|c| kind_of(c).is_none()));
    assert_eq!(round2(1.006), 1.01);
}

#[test]
fn restore_rebuilds_the_tree_the_saved_widgets_use() {
    let src = source();
    let mut plan = plan(&src);
    plan.values = vec![
        (0, Value { index: 0, kind: FieldKind::Text, text: Some("Đà Nẵng".into()) }),
        (0, Value { index: 4, kind: FieldKind::Checkbox, text: None }),
        // Skipped: no such widget, no text, and a button whose widget has no state.
        (0, Value { index: 50, kind: FieldKind::Text, text: Some("x".into()) }),
        (3, Value { index: 0, kind: FieldKind::Text, text: Some("x".into()) }),
    ];
    let (bytes, complete) = restore(&tagged(""), &plan).unwrap().unwrap();
    assert!(complete);
    let raw = String::from_utf8_lossy(&bytes);
    assert!(!raw.contains("NQSrc") && !raw.contains("/AA") && !raw.contains("JavaScript"), "{raw}");
    assert!(raw.contains("/URI"), "an action that is not a script stays");

    let d = Document::load_mem(&bytes).unwrap();
    let acro = d.catalog().unwrap().get_deref(b"AcroForm", &d).unwrap().as_dict().unwrap();
    assert_eq!(acro.get(b"DA").unwrap().as_str().unwrap(), b"/F1 9 Tf");
    assert_eq!(acro.get(b"Q").unwrap().as_i64().unwrap(), 1);
    // The font came along; its link to a page did not.
    let font = acro.get_deref(b"DR", &d).unwrap().as_dict().unwrap().get_deref(b"Font", &d).unwrap().as_dict().unwrap();
    let f1 = font.get_deref(b"F1", &d).unwrap().as_dict().unwrap();
    assert!(f1.has(b"BaseFont") && matches!(f1.get(b"Page"), Ok(Object::Null)));

    // Two roots: `a` (over `b`, over the text field) and `box` (over the check box).
    let roots: Vec<&Dictionary> = acro
        .get(b"Fields")
        .unwrap()
        .as_array()
        .unwrap()
        .iter()
        .map(|r| d.get_dictionary(r.as_reference().unwrap()).unwrap())
        .collect();
    assert_eq!(roots.iter().map(|r| name(r)).collect::<Vec<_>>(), ["a", "box"]);
    let kid = |f: &Dictionary| d.get_dictionary(f.get(b"Kids").unwrap().as_array().unwrap()[0].as_reference().unwrap()).unwrap().clone();
    let a = roots[0];
    assert!(!a.has(b"P") && !a.has(b"Parent"));
    let b = kid(a);
    assert_eq!(name(&b), "b");
    assert!(!b.has(b"AA"), "a parent's scripts are not copied");
    let c = kid(&b);
    assert_eq!(name(&c), "c");
    assert_eq!(lopdf::decode_text_string(c.get(b"V").unwrap()).unwrap(), "Đà Nẵng");
    assert_eq!(d.get_dictionary(c.get(b"Parent").unwrap().as_reference().unwrap()).unwrap(), &b);
    // The check box's value is held by its parent: the state its widget is in.
    assert_eq!(roots[1].get(b"V").unwrap().as_name().unwrap(), b"On");
    assert_eq!(roots[1].get(b"Kids").unwrap().as_array().unwrap().len(), 1);
}

#[test]
fn restore_shares_parents_and_reports_unreadable_sources() {
    // The same source widget twice in a save (a duplicated page): one parent, two kids.
    let src = source();
    let twice = "14 0 R";
    let mut objects = tagged(twice);
    // Append object 14 by rebuilding: simpler to load, add and save with lopdf.
    let mut d = Document::load_mem(&objects).unwrap();
    let mut extra = Dictionary::new();
    extra.set("Subtype", Object::Name(b"Widget".to_vec()));
    extra.set("AS", Object::Name(b"On".to_vec()));
    extra.set("Rect", Object::Array([80, 0, 90, 10].map(Object::Integer).to_vec()));
    extra.set(TAG, Object::string_literal("0:4"));
    d.objects.insert((14, 0), Object::Dictionary(extra));
    d.max_id = 14;
    objects.clear();
    d.save_to(&mut objects).unwrap();
    let (bytes, _) = restore(&objects, &plan(&src)).unwrap().unwrap();
    let d = Document::load_mem(&bytes).unwrap();
    let boxes: Vec<&Dictionary> = d.objects.values().filter_map(|o| o.as_dict().ok()).filter(|f| name(f) == "box").collect();
    assert_eq!(boxes.len(), 1);
    assert_eq!(boxes[0].get(b"Kids").unwrap().as_array().unwrap().len(), 2);

    // A source that cannot be read, or is too large: the tags go, the form is empty,
    // and the caller is told.
    for bad in [&b"junk"[..], &vec![b' '; MAX_RESTORE_SOURCE + 1]] {
        let (bytes, complete) = restore(&tagged(""), &plan(bad)).unwrap().unwrap();
        assert!(!complete);
        let d = Document::load_mem(&bytes).unwrap();
        let acro = d.catalog().unwrap().get_deref(b"AcroForm", &d).unwrap().as_dict().unwrap();
        assert!(acro.get(b"Fields").unwrap().as_array().unwrap().is_empty());
        assert!(!String::from_utf8_lossy(&bytes).contains("NQSrc"));
    }
    // A save without tags is left alone; one that is not a PDF is an error.
    assert!(restore(&source(), &plan(&src)).unwrap().is_none());
    assert!(restore(b"junk", &plan(&src)).is_err());
    assert!(Plan::default().is_empty() && !plan(&src).is_empty());
}

#[test]
fn parents_stop_at_loops_and_depth() {
    let d = Document::load_mem(&source()).unwrap();
    assert_eq!(parents(&d, (5, 0)), Some(vec![(9, 0), (10, 0)]));
    assert_eq!(parents(&d, (6, 0)), Some(vec![]));
    assert_eq!(parents(&d, (7, 0)), None, "a loop");
    // A parent that is not there, and a chain deeper than the limit.
    let dangling = Document::load_mem(&pdf(&[CATALOG, PAGES, "<< /Parent 50 0 R >>"])).unwrap();
    assert_eq!(parents(&dangling, (3, 0)), None);
    let chain: Vec<String> = (0..MAX_DEPTH + 3).map(|i| format!("<< /Parent {} 0 R >>", i + 2)).collect();
    let mut refs: Vec<&str> = chain.iter().map(String::as_str).collect();
    refs.push("<< >>");
    assert_eq!(parents(&Document::load_mem(&pdf(&refs)).unwrap(), (1, 0)), None);
}

#[test]
fn source_annotations_are_found_by_page_and_index() {
    let d = Document::load_mem(&source()).unwrap();
    let pages: Vec<ObjectId> = d.get_pages().into_values().collect();
    assert_eq!(source_annot(&d, &pages, 0, 1), Some((6, 0)));
    assert_eq!(source_annot(&d, &pages, 0, 9), None);
    assert_eq!(source_annot(&d, &pages, 1, 0), None);
    assert_eq!(source_annot(&d, &pages, -1, 0), None);
    // An annotation written inside the array has no object of its own.
    let inline = pdf(&[CATALOG, PAGES, "<< >>", "<< /Type /Page /Parent 2 0 R /Annots [<< /Subtype /Widget >>] >>"]);
    let d = Document::load_mem(&inline).unwrap();
    let pages: Vec<ObjectId> = d.get_pages().into_values().collect();
    assert_eq!(source_annot(&d, &pages, 0, 0), None);
    // Rects: four numbers, or nothing.
    let rects = pdf(&[CATALOG, PAGES, "<< /Rect [1 2.5 3 4] >>", "<< /Rect [1 2 3] >>", "<< /Rect [1 2 3 (x)] >>", "<< >>"]);
    let d = Document::load_mem(&rects).unwrap();
    let rect = |n| rect_of(&d, d.get_dictionary((n, 0)).unwrap());
    assert_eq!(rect(3), Some([1.0, 2.5, 3.0, 4.0]));
    assert_eq!((rect(4), rect(5), rect(6)), (None, None, None));
}

#[test]
fn copies_are_bounded_and_never_reach_pages() {
    let src = Document::load_mem(&pdf(&[
        CATALOG,
        PAGES,
        // 3: refers to itself, a page, the catalog, a stream, and a missing object.
        "<< /Self 3 0 R /Page 4 0 R /Root 1 0 R /Tree 2 0 R /S 5 0 R /Gone 70 0 R /Parent 3 0 R /N [1 (s) /n] >>",
        "<< /Type /Page /Parent 2 0 R >>",
        "<< /Length 3 /Up 3 0 R >>\nstream\nabc\nendstream",
    ]))
    .unwrap();
    let mut out = Document::with_version("1.7");
    let mut c = Copier::new(&src);
    let copied = c.copy(&mut out, &Object::Reference((3, 0)), 0);
    let d = out.get_dictionary(copied.as_reference().unwrap()).unwrap();
    assert_eq!(d.get(b"Self").unwrap(), &copied, "a loop is copied once");
    for key in [&b"Page"[..], b"Root", b"Tree", b"Gone"] {
        assert!(matches!(d.get(key), Ok(Object::Null)), "{}", String::from_utf8_lossy(key));
    }
    assert!(!d.has(b"Parent"));
    assert_eq!(d.get(b"N").unwrap().as_array().unwrap().len(), 3);
    let stream = out.get_object(d.get(b"S").unwrap().as_reference().unwrap()).unwrap().as_stream().unwrap();
    assert_eq!(stream.content, b"abc");
    assert_eq!(stream.dict.get(b"Up").unwrap(), &copied);

    // Past the budgets, and past the depth limit, a copy is `null`.
    let mut full = Copier::new(&src);
    full.objects = MAX_COPIED_OBJECTS;
    assert!(matches!(full.copy(&mut out, &Object::Reference((3, 0)), 0), Object::Null));
    let mut heavy = Copier::new(&src);
    heavy.bytes = MAX_COPIED_BYTES;
    let big = heavy.copy(&mut out, &Object::Reference((5, 0)), 0);
    assert!(matches!(out.get_object(big.as_reference().unwrap()), Ok(Object::Null)));
    assert!(matches!(Copier::new(&src).copy(&mut out, &Object::Integer(1), MAX_DEPTH + 1), Object::Null));
}

#[test]
fn encrypted_sources_need_their_password() {
    let locked = super::super::encrypt::encrypt(&source(), "pw", &[3u8; 32]).unwrap();
    assert!(load(&locked, Some("pw")).is_ok());
    assert!(load(&locked, Some("wrong")).is_err());
    assert!(load(&locked, None).is_err());
}

#[test]
fn only_plain_links_survive_as_widget_actions() {
    let d = Document::load_mem(&pdf(&[
        CATALOG,
        PAGES,
        "<< /S /GoTo /D [2 0 R /Fit] >>",
        "<< /S /URI /URI (https://example.com) >>",
        "<< /S /URI /URI (  MAILTO:a@b.c) >>",
        // 6..: not allowed
        "<< /S /URI /URI (file:///c:/x) >>",
        "<< /S /JavaScript /JS (x) >>",
        "<< /S /Launch /F (cmd.exe) >>",
        "<< /S /SubmitForm /F (https://x) >>",
        "<< /S /GoTo /D [2 0 R /Fit] /Next 7 0 R >>",
        "<< /S 12 0 R >>",
        "/JavaScript",
        "<< /S /URI >>",
        "(not a dict)",
    ]))
    .unwrap();
    let ok = |n: u32| safe_action(&d, &Object::Reference((n, 0)));
    assert!(ok(3) && ok(4) && ok(5));
    for n in 6..=14 {
        assert!(!ok(n), "object {n}");
    }
    assert!(!safe_action(&d, &Object::Reference((99, 0))));
}

#[test]
fn restore_drops_every_unsafe_widget_action() {
    let src = source();
    let save = pdf(&[
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Annots [4 0 R 5 0 R 6 0 R] >>",
        "<< /Subtype /Widget /T (c) /FT /Tx /Rect [0 0 10 10] /NQSrc (0:0) /A 7 0 R >>",
        "<< /Subtype /Widget /Rect [80 0 90 10] /NQSrc (0:4) /A << /S /Launch /F (x) >> >>",
        "<< /Subtype /Widget /FT /Tx /Rect [40 0 50 10] /NQSrc (0:2) /A << /S /URI /URI (https://ok.example) >> >>",
        "<< /S /GoTo /D [3 0 R /Fit] /Next << /S /JavaScript /JS (x) >> >>",
    ]);
    let (bytes, _) = restore(&save, &plan(&src)).unwrap().unwrap();
    let raw = String::from_utf8_lossy(&bytes);
    assert!(!raw.contains("/Launch") && !raw.contains("JavaScript"), "{raw}");
    assert!(raw.contains("https://ok.example"));
}
