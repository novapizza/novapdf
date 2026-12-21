//! Unit tests for `worker/content.rs`. Kept in their own file so coverage reports can exclude test code.

use super::*;

fn text(x: f32, y: f32) -> ObjDesc {
    ObjDesc { kind: ObjKind::Text, origin: Some((x, y)), bounds: None }
}
fn run(content: &str, objects: &[ObjDesc], remove: &[u32]) -> String {
    String::from_utf8(remove_objects(content.as_bytes(), objects, remove).unwrap()).unwrap()
}

#[test]
fn removes_a_line_and_keeps_the_rest_byte_for_byte() {
    let c = "BT /F1 12 Tf 1 0 0 1 72 700 Tm [(Hel)20(lo)] TJ 0 -14 Td (World) Tj ET";
    let out = run(c, &[text(72.0, 700.0), text(72.0, 686.0)], &[0]);
    assert_eq!(out, "BT /F1 12 Tf 1 0 0 1 72 700 Tm  0 -14 Td (World) Tj ET");
}

#[test]
fn text_split_across_streams_keeps_relative_positions() {
    // Stream 1 ends inside BT; stream 2 continues with a relative move.
    let c = "BT 1 0 0 1 100 500 Tm (one) Tj\n0 -12 Td (two) Tj 0 -12 Td (three) Tj ET";
    let out = run(c, &[text(100.0, 500.0), text(100.0, 488.0), text(100.0, 476.0)], &[0]);
    assert!(out.contains("0 -12 Td (two) Tj 0 -12 Td (three) Tj"));
    assert!(!out.contains("(one)"));
}

#[test]
fn uses_the_ctm_for_positions() {
    let c = "q 1 0 0 1 50 60 cm BT 1 0 0 1 10 20 Tm (a) Tj ET Q BT 1 0 0 1 10 20 Tm (b) Tj ET";
    let out = run(c, &[text(60.0, 80.0), text(10.0, 20.0)], &[1]);
    assert!(out.contains("(a) Tj") && !out.contains("(b)"));
}

#[test]
fn swaps_an_inline_picture_and_keeps_the_rest() {
    let c = "q 20 0 0 10 5 5 cm BI /W 1 /H 1 /CS /G /BPC 8 ID \x7f EI Q (x) Tj";
    let objects = [ObjDesc { kind: ObjKind::Image, origin: None, bounds: None }];
    let out = rewrite_objects(c.as_bytes(), &objects, &[], &[(0, b"q /New Do Q".to_vec())], &[]).unwrap();
    assert_eq!(String::from_utf8(out).unwrap(), "q 20 0 0 10 5 5 cm q /New Do Q Q (x) Tj");
    // Replacing and removing the same picture is refused.
    assert!(rewrite_objects(c.as_bytes(), &objects, &[0], &[(0, b"x".to_vec())], &[]).is_err());
    // Nothing to do: the content as it was.
    assert_eq!(rewrite_objects(c.as_bytes(), &objects, &[], &[], &[]).unwrap(), c.as_bytes());
}

fn mv(index: u32, dx: f32, dy: f32) -> Move {
    Move { index, dx, dy }
}
fn moved_by(content: &str, objects: &[ObjDesc], moves: &[Move]) -> Result<String, String> {
    rewrite_objects(content.as_bytes(), objects, &[], &[], moves).map(|b| String::from_utf8(b).unwrap())
}
fn at(kind: ObjKind, bounds: [f32; 4]) -> ObjDesc {
    ObjDesc { kind, origin: None, bounds: Some(bounds) }
}

#[test]
fn moves_a_run_and_leaves_the_runs_after_it_where_they_were() {
    // 12 pt text: 6 pt along the line is half an em (-500), 3 pt up is the rise.
    let c = "BT /F1 12 Tf 1 0 0 1 72 700 Tm (A) Tj (B) Tj ET";
    let objs = [text(72.0, 700.0), ObjDesc { kind: ObjKind::Text, origin: None, bounds: None }];
    let out = moved_by(c, &objs, &[mv(0, 6.0, 3.0)]).unwrap();
    assert_eq!(out, "BT /F1 12 Tf 1 0 0 1 72 700 Tm [-500] TJ 3 Ts (A) Tj [500] TJ 0 Ts (B) Tj ET");
    // A run that starts where another ended is moved the same way: no matrix needed.
    let out = moved_by(c, &objs, &[mv(1, -12.0, 0.0)]).unwrap();
    assert_eq!(out, "BT /F1 12 Tf 1 0 0 1 72 700 Tm (A) Tj [1000] TJ 0 Ts (B) Tj [-1000] TJ 0 Ts ET");
}

#[test]
fn a_moved_run_follows_its_matrix_scale_and_rise() {
    // Text twice as large through the matrix, 50% wide, already raised by 2.
    let c = "BT /F1 10 Tf 50 Tz 2 Ts 2 0 0 2 10 20 Tm (x) Tj ET";
    let out = moved_by(c, &[text(10.0, 24.0)], &[mv(0, 10.0, -4.0)]).unwrap();
    assert_eq!(out, "BT /F1 10 Tf 50 Tz 2 Ts 2 0 0 2 10 20 Tm [-1000] TJ 0 Ts (x) Tj [1000] TJ 2 Ts ET");
    // Turned a quarter: along the line is up the page.
    let c = "BT /F1 10 Tf 0 1 -1 0 100 100 Tm (x) Tj ET";
    let out = moved_by(c, &[text(100.0, 100.0)], &[mv(0, 0.0, 5.0)]).unwrap();
    assert_eq!(out, "BT /F1 10 Tf 0 1 -1 0 100 100 Tm [-500] TJ 0 Ts (x) Tj [500] TJ 0 Ts ET");
    // The state q saved comes back: the second run is 20 pt again.
    let c = "BT /F1 20 Tf q /F1 10 Tf Q 1 0 0 1 0 0 Tm (x) Tj ET";
    let out = moved_by(c, &[text(0.0, 0.0)], &[mv(0, 10.0, 0.0)]).unwrap();
    assert!(out.contains("[-500] TJ 0 Ts (x) Tj"));
}

#[test]
fn quote_operators_move_to_their_line_before_the_run_is_moved() {
    let c = "BT /F1 10 Tf 14 TL 1 0 0 1 72 700 Tm (a) ' 1 2 (b) \" ET";
    let objs = [text(72.0, 686.0), text(72.0, 672.0)];
    let out = moved_by(c, &objs, &[mv(0, 10.0, 0.0), mv(1, 0.0, 1.0)]).unwrap();
    assert_eq!(
        out,
        "BT /F1 10 Tf 14 TL 1 0 0 1 72 700 Tm T* [-1000] TJ 0 Ts (a) Tj [1000] TJ 0 Ts 1 Tw 2 Tc T* [0] TJ 1 Ts (b) Tj [0] TJ 0 Ts ET"
    );
}

#[test]
fn text_that_cannot_be_moved_in_place_is_refused() {
    // No font size seen, and a matrix that flattens the text.
    assert!(moved_by("BT 1 0 0 1 0 0 Tm (x) Tj ET", &[text(0.0, 0.0)], &[mv(0, 1.0, 0.0)]).is_err());
    assert!(moved_by("BT /F1 10 Tf 0 0 0 0 5 5 Tm (x) Tj ET", &[text(5.0, 5.0)], &[mv(0, 1.0, 0.0)]).is_err());
}

#[test]
fn moves_paths_and_pictures_inside_q_and_keeps_the_rest() {
    let path = ObjDesc { kind: ObjKind::Path, origin: None, bounds: None };
    let image = ObjDesc { kind: ObjKind::Image, origin: None, bounds: None };
    let c = "1 w 0 0 m 10 0 l S q 2 0 0 2 0 0 cm /Im1 Do Q sh";
    let objs = [path.clone(), image.clone(), ObjDesc { kind: ObjKind::Shading, origin: None, bounds: None }];
    // The path from its first operator; the picture by half the distance, inside
    // the doubling it is drawn under.
    let out = moved_by(c, &objs, &[mv(0, 5.0, -2.5), mv(1, 4.0, 2.0), mv(2, 1.0, 1.0)]).unwrap();
    assert_eq!(
        out,
        "1 w q 1 0 0 1 5 -2.5 cm 0 0 m 10 0 l S Q q 2 0 0 2 0 0 cm q 1 0 0 1 2 1 cm /Im1 Do Q Q q 1 0 0 1 1 1 cm sh Q"
    );
    // A path that also sets the clip cannot be wrapped: what follows needs the clip.
    assert!(moved_by("0 0 10 10 re W f", &[path.clone()], &[mv(0, 1.0, 0.0)]).is_err());
    // A flattened space has no way back.
    assert!(moved_by("q 0 0 0 0 0 0 cm /Im1 Do Q", &[image], &[mv(0, 1.0, 0.0)]).is_err());
}

#[test]
fn a_removed_object_is_not_moved_and_only_the_first_move_counts() {
    let c = "BT /F1 10 Tf 1 0 0 1 0 0 Tm (a) Tj ET /Im1 Do";
    let objs = [text(0.0, 0.0), ObjDesc { kind: ObjKind::Image, origin: None, bounds: None }];
    let out = rewrite_objects(c.as_bytes(), &objs, &[0], &[], &[mv(0, 5.0, 0.0), mv(1, 1.0, 0.0), mv(1, 9.0, 9.0), mv(7, 1.0, 1.0)]).unwrap();
    assert_eq!(String::from_utf8(out).unwrap(), "BT /F1 10 Tf 1 0 0 1 0 0 Tm  ET q 1 0 0 1 1 0 cm /Im1 Do Q");
    // A move by nothing changes nothing.
    assert_eq!(moved_by(c, &objs, &[mv(1, 0.0, 0.0)]).unwrap(), c);
}

#[test]
fn a_replaced_picture_is_moved_as_the_new_picture() {
    let c = "q 20 0 0 10 5 5 cm /Im1 Do Q";
    let objs = [ObjDesc { kind: ObjKind::Image, origin: None, bounds: None }];
    let out = rewrite_objects(c.as_bytes(), &objs, &[], &[(0, b"q /New Do Q".to_vec())], &[mv(0, 20.0, 10.0)]).unwrap();
    assert_eq!(String::from_utf8(out).unwrap(), "q 20 0 0 10 5 5 cm q 1 0 0 1 1 1 cm q /New Do Q Q Q");
}

#[test]
fn a_move_must_stay_inside_the_clip() {
    // A page-sized clip, as Word writes around each paragraph.
    let c = "q 0 0 600 800 re W* n BT /F1 10 Tf 1 0 0 1 100 100 Tm (x) Tj ET Q";
    let obj = ObjDesc { kind: ObjKind::Text, origin: Some((100.0, 100.0)), bounds: Some([100.0, 98.0, 130.0, 110.0]) };
    assert!(moved_by(c, &[obj.clone()], &[mv(0, 50.0, 50.0)]).is_ok());
    assert!(moved_by(c, &[obj.clone()], &[mv(0, 480.0, 0.0)]).is_err());
    // Without bounds there is no telling.
    assert!(moved_by(c, &[text(100.0, 100.0)], &[mv(0, 1.0, 0.0)]).is_err());
    // After Q the clip is gone.
    let c = "q 0 0 10 10 re W n Q /Im1 Do";
    assert!(moved_by(c, &[at(ObjKind::Image, [0.0, 0.0, 50.0, 50.0])], &[mv(0, 500.0, 0.0)]).is_ok());
    // Two clips: the area common to both. A closed rectangle is still one.
    let c = "0 0 100 100 re h W n 50 50 100 100 re W n /Im1 Do";
    let im = at(ObjKind::Image, [60.0, 60.0, 70.0, 70.0]);
    assert!(moved_by(c, &[im.clone()], &[mv(0, 20.0, 20.0)]).is_ok());
    assert!(moved_by(c, &[im.clone()], &[mv(0, 40.0, 0.0)]).is_err());
    assert!(moved_by(c, &[im.clone()], &[mv(0, -20.0, 0.0)]).is_err());
    // A clip that is not an upright rectangle: a shape, a turned one, two rectangles.
    for clip in ["0 0 m 100 0 l 50 100 l h W n", "q 0.7 0.7 -0.7 0.7 0 0 cm 0 0 100 100 re W n", "0 0 9 9 re 0 0 100 100 re W n"] {
        assert!(moved_by(&format!("{clip} /Im1 Do"), &[im.clone()], &[mv(0, 1.0, 0.0)]).is_err(), "{clip}");
    }
    // A quarter turn keeps a rectangle upright.
    let c = "q 0 1 -1 0 100 0 cm 0 0 100 100 re W n /Im1 Do Q";
    assert!(moved_by(c, &[im], &[mv(0, 5.0, 5.0)]).is_ok());
}

#[test]
fn the_rise_is_part_of_a_run_origin() {
    // PDFium reports a raised run at its raised origin; it must still pair.
    let c = "BT /F1 10 Tf 1 0 0 1 10 20 Tm 5 Ts (x) Tj ET";
    assert_eq!(run(c, &[text(10.0, 25.0)], &[0]), "BT /F1 10 Tf 1 0 0 1 10 20 Tm 5 Ts  ET");
    assert!(remove_objects(c.as_bytes(), &[text(10.0, 20.0)], &[0]).is_err());
}

#[test]
fn hides_a_run_that_a_later_run_depends_on() {
    let c = "BT 1 0 0 1 72 700 Tm (A) Tj (B) Tj ET";
    let out = run(c, &[text(72.0, 700.0), ObjDesc { kind: ObjKind::Text, origin: None, bounds: None }], &[0]);
    assert_eq!(out, "BT 1 0 0 1 72 700 Tm 3 Tr (A) Tj 0 Tr (B) Tj ET");
}

#[test]
fn swaps_a_run_a_later_run_depends_on_for_its_gap_when_both_places_are_known() {
    // "A" is 8 pt wide at 12 pt: two thirds of an em. "B" starts where it ends.
    let c = "BT /F1 12 Tf 1 0 0 1 72 700 Tm (A) Tj (B) Tj ET";
    let out = run(c, &[text(72.0, 700.0), text(80.0, 700.0)], &[0]);
    assert_eq!(out, "BT /F1 12 Tf 1 0 0 1 72 700 Tm [-666.66669] TJ (B) Tj ET");
    // Under a scaled matrix and a horizontal scale: 16 pt on the page are 8 in text space, at 50%.
    let c = "BT /F1 10 Tf 50 Tz 2 0 0 2 10 20 Tm (A) Tj (B) Tj ET";
    let out = run(c, &[text(10.0, 20.0), text(26.0, 20.0)], &[0]);
    assert_eq!(out, "BT /F1 10 Tf 50 Tz 2 0 0 2 10 20 Tm [-1600] TJ (B) Tj ET");
    // ' and " keep their line move before the gap.
    let c = "BT /F1 10 Tf 14 TL 1 0 0 1 72 700 Tm (a) ' (b) Tj 1 2 (c) \" (d) Tj ET";
    let objs = [text(72.0, 686.0), text(77.0, 686.0), text(72.0, 672.0), text(82.0, 672.0)];
    let out = run(c, &objs, &[0, 2]);
    assert_eq!(out, "BT /F1 10 Tf 14 TL 1 0 0 1 72 700 Tm T* [-500] TJ (b) Tj 1 Tw 2 Tc T* [-1000] TJ (d) Tj ET");
    // No font size seen: nothing to make a gap of, so the run is hidden.
    let c = "BT 1 0 0 1 72 700 Tm (A) Tj (B) Tj ET";
    assert_eq!(run(c, &[text(72.0, 700.0), text(80.0, 700.0)], &[0]), "BT 1 0 0 1 72 700 Tm 3 Tr (A) Tj 0 Tr (B) Tj ET");
}

#[test]
fn keeps_line_moves_of_quote_operators() {
    let c = "BT 14 TL 1 0 0 1 72 700 Tm (a) Tj (b) ' 1 2 (c) \" ET";
    let objs = [text(72.0, 700.0), text(72.0, 686.0), text(72.0, 672.0)];
    let out = run(c, &objs, &[1, 2]);
    assert_eq!(out, "BT 14 TL 1 0 0 1 72 700 Tm (a) Tj T* 1 Tw 2 Tc T* ET");
}

#[test]
fn paths_images_and_shadings() {
    let c = "0 0 10 10 re f /Im1 Do 5 5 m 6 6 l S /Sh1 sh BI /W 1 /H 1 ID \x01EI\x02 EI Q";
    let objs = [
        ObjDesc { kind: ObjKind::Path, origin: None, bounds: None },
        ObjDesc { kind: ObjKind::Image, origin: None, bounds: None },
        ObjDesc { kind: ObjKind::Path, origin: None, bounds: None },
        ObjDesc { kind: ObjKind::Shading, origin: None, bounds: None },
        ObjDesc { kind: ObjKind::Image, origin: None, bounds: None },
    ];
    let out = run(c, &objs, &[0, 1, 3, 4]);
    assert_eq!(out, "0 0 10 10 re n  5 5 m 6 6 l S   Q");
}

#[test]
fn refuses_when_objects_do_not_match() {
    let c = "BT 1 0 0 1 72 700 Tm (A) Tj ET";
    assert!(remove_objects(c.as_bytes(), &[text(300.0, 300.0)], &[0]).is_err());
}

#[test]
fn strings_with_parens_escapes_and_hex() {
    let c = r"BT 1 0 0 1 1 1 Tm (a\)b(c)) Tj 1 0 0 1 1 2 Tm <0041> Tj 1 0 0 1 1 3 Tm () Tj ET";
    let out = run(c, &[text(1.0, 1.0), text(1.0, 2.0)], &[0, 1]);
    assert_eq!(out, "BT 1 0 0 1 1 1 Tm  1 0 0 1 1 2 Tm  1 0 0 1 1 3 Tm () Tj ET");
}

mod removal_tests {
    use super::super::*;

    /// A minimal PDF with one page per entry; each page's content is split into the
    /// given streams.
    fn pdf(pages: &[&[&str]]) -> Vec<u8> {
        let n = pages.len();
        let mut objects: Vec<String> = Vec::new();
        objects.push("<< /Type /Catalog /Pages 2 0 R >>".into());
        let kids: Vec<String> = (0..n).map(|i| format!("{} 0 R", 3 + i)).collect();
        objects.push(format!("<< /Type /Pages /Kids [{}] /Count {n} >>", kids.join(" ")));
        let font_id = 3 + n;
        let mut next = font_id + 1;
        let mut streams = Vec::new();
        for streams_of_page in pages {
            let ids: Vec<String> = (0..streams_of_page.len()).map(|k| format!("{} 0 R", next + k)).collect();
            next += streams_of_page.len();
            objects.push(format!(
                "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 {font_id} 0 R >> >> /Contents [{}] >>",
                ids.join(" ")
            ));
            streams.extend(streams_of_page.iter().map(|s| s.to_string()));
        }
        objects.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".into());
        for s in streams {
            objects.push(format!("<< /Length {} >>\nstream\n{s}\nendstream", s.len() + 1));
        }
        let mut out = b"%PDF-1.7\n".to_vec();
        let mut offsets = Vec::new();
        for (i, o) in objects.iter().enumerate() {
            offsets.push(out.len());
            out.extend(format!("{} 0 obj\n{o}\nendobj\n", i + 1).into_bytes());
        }
        let xref = out.len();
        out.extend(format!("xref\n0 {}\n0000000000 65535 f \n", objects.len() + 1).into_bytes());
        for off in offsets {
            out.extend(format!("{off:010} 00000 n \n").into_bytes());
        }
        out.extend(format!("trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n", objects.len() + 1).into_bytes());
        out
    }

    fn text(x: f32, y: f32) -> ObjDesc {
        ObjDesc { kind: ObjKind::Text, origin: Some((x, y)), bounds: None }
    }

    fn page_content(bytes: &[u8], page: u32) -> String {
        let doc = lopdf::Document::load_mem(bytes).unwrap();
        let id = doc.get_pages()[&page];
        String::from_utf8(doc.get_page_content(id)).unwrap()
    }

    const S1: &str = "BT /F1 12 Tf 1 0 0 1 72 700 Tm (Line one) Tj";
    const S2: &str = "0 -40 Td (Line two) Tj ET";

    #[test]
    fn removes_text_across_streams_and_drops_old_streams() {
        let src = pdf(&[&[S1, S2]]);
        let removal = PageRemoval { page: 0, objects: vec![text(72.0, 700.0), text(72.0, 660.0)], remove: vec![0], replace: vec![], moves: vec![] };
        let out = apply_removals(&src, &[removal]).unwrap();
        let content = page_content(&out, 1);
        assert!(!content.contains("(Line one)"), "{content}");
        assert!(content.contains("0 -40 Td (Line two) Tj ET"), "{content}");
        // The removed text is gone from the file, not just unreferenced.
        let doc = lopdf::Document::load_mem(&out).unwrap();
        let all: Vec<u8> = doc
            .objects
            .values()
            .filter_map(|o| o.as_stream().ok())
            .flat_map(|s| s.decompressed_content().unwrap_or_else(|_| s.content.clone()))
            .collect();
        assert!(!all.windows(10).any(|w| w == b"(Line one)"));
    }

    #[test]
    fn only_listed_pages_change() {
        let src = pdf(&[&[S1, S2], &["BT /F1 12 Tf 1 0 0 1 72 700 Tm (Keep me) Tj ET"]]);
        let removal = PageRemoval { page: 0, objects: vec![text(72.0, 700.0), text(72.0, 660.0)], remove: vec![1], replace: vec![], moves: vec![] };
        let out = apply_removals(&src, &[removal]).unwrap();
        assert!(page_content(&out, 1).contains("(Line one) Tj"));
        assert!(!page_content(&out, 1).contains("(Line two)"));
        assert!(page_content(&out, 2).contains("(Keep me) Tj"));
    }

    #[test]
    fn unmatched_or_missing_pages_are_reported_and_nothing_changes() {
        let src = pdf(&[&[S1, S2]]);
        let wrong = PageRemoval { page: 0, objects: vec![text(300.0, 300.0)], remove: vec![0], replace: vec![], moves: vec![] };
        let missing = PageRemoval { page: 5, objects: vec![text(72.0, 700.0)], remove: vec![0], replace: vec![], moves: vec![] };
        match apply_removals(&src, &[wrong, missing]) {
            Err(RemovalError::Pages(p)) => assert_eq!(p, [0, 5]),
            other => panic!("expected page failures, got {:?}", other.map(|b| b.len())),
        }
    }

    fn picture() -> ObjDesc {
        ObjDesc { kind: ObjKind::Image, origin: None, bounds: None }
    }

    fn replacement(index: u32, smask: bool) -> Replacement {
        let image = lopdf::Stream::new(lopdf::dictionary! { "Subtype" => "Image", "Width" => 1, "Height" => 1 }, vec![1, 2, 3]);
        let smask = smask.then(|| lopdf::Stream::new(lopdf::dictionary! { "Subtype" => "Image" }, vec![9]));
        Replacement { index, cm: [1.0, 0.0, 0.0, 0.5, 0.0, 0.25], image, smask }
    }

    #[test]
    fn a_replaced_picture_keeps_its_place_and_the_page_gets_its_own_resources() {
        let page1 = "BT /F1 12 Tf 1 0 0 1 72 700 Tm (Caption) Tj ET q 100 0 0 50 72 600 cm /Im0 Do Q BT 1 0 0 1 72 580 Tm (After) Tj ET";
        let src = pdf(&[&[page1], &["q 10 0 0 10 0 0 cm /Im0 Do Q"]]);
        let objects = vec![text(72.0, 700.0), picture(), text(72.0, 580.0)];
        let removal = PageRemoval { page: 0, objects, remove: vec![], replace: vec![replacement(1, true)], moves: vec![] };
        let out = apply_removals(&src, &[removal]).unwrap();
        let content = page_content(&out, 1);
        assert_eq!(
            content.trim(),
            "BT /F1 12 Tf 1 0 0 1 72 700 Tm (Caption) Tj ET q 100 0 0 50 72 600 cm q 1 0 0 0.5 0 0.25 cm /NQImg0 Do Q Q BT 1 0 0 1 72 580 Tm (After) Tj ET"
        );
        assert_eq!(page_content(&out, 2).trim(), "q 10 0 0 10 0 0 cm /Im0 Do Q", "other pages are untouched");
        let doc = lopdf::Document::load_mem(&out).unwrap();
        let page = doc.get_dictionary(doc.get_pages()[&1]).unwrap();
        let res = page.get(b"Resources").unwrap().as_dict().unwrap();
        assert!(res.get(b"Font").is_ok(), "the page's other resources stay");
        let img_id = res.get(b"XObject").unwrap().as_dict().unwrap().get(b"NQImg0").unwrap().as_reference().unwrap();
        let img = doc.get_object(img_id).unwrap().as_stream().unwrap();
        let mask = img.dict.get(b"SMask").unwrap().as_reference().unwrap();
        assert!(doc.get_object(mask).unwrap().as_stream().is_ok());
    }

    #[test]
    fn new_picture_names_do_not_clash() {
        let mut src = pdf(&[&["q 1 0 0 1 0 0 cm /NQImg0 Do Q q 1 0 0 1 0 0 cm /Im1 Do Q"]]);
        // The page already uses /NQImg0.
        let doc = {
            let mut d = lopdf::Document::load_mem(&src).unwrap();
            let page = d.get_pages()[&1];
            let res = d.get_dictionary_mut(page).unwrap().get_mut(b"Resources").unwrap().as_dict_mut().unwrap();
            res.set("XObject", lopdf::dictionary! { "NQImg0" => lopdf::Object::Null });
            d
        };
        src.clear();
        let mut doc = doc;
        doc.save_to(&mut src).unwrap();
        let removal = PageRemoval { page: 0, objects: vec![picture(), picture()], remove: vec![], replace: vec![replacement(1, false)], moves: vec![] };
        let out = apply_removals(&src, &[removal]).unwrap();
        let content = page_content(&out, 1);
        assert!(content.contains("/NQImg0 Do Q q 1 0 0 1 0 0 cm q 1 0 0 0.5 0 0.25 cm /NQImg1 Do Q Q"), "{content}");
    }

    #[test]
    fn inherited_resources_are_copied_onto_the_page() {
        let mut d = lopdf::Document::load_mem(&pdf(&[&["q 5 0 0 5 0 0 cm /Im0 Do Q"]])).unwrap();
        let page = d.get_pages()[&1];
        let res = d.get_dictionary_mut(page).unwrap().remove(b"Resources").unwrap();
        let parent = d.get_dictionary(page).unwrap().get(b"Parent").unwrap().as_reference().unwrap();
        d.get_dictionary_mut(parent).unwrap().set("Resources", res);
        let mut src = Vec::new();
        d.save_to(&mut src).unwrap();
        let removal = PageRemoval { page: 0, objects: vec![picture()], remove: vec![], replace: vec![replacement(0, false)], moves: vec![] };
        let out = apply_removals(&src, &[removal]).unwrap();
        let doc = lopdf::Document::load_mem(&out).unwrap();
        let res = doc.get_dictionary(doc.get_pages()[&1]).unwrap().get(b"Resources").unwrap().as_dict().unwrap().clone();
        assert!(res.get(b"Font").is_ok() && res.get(b"XObject").unwrap().as_dict().unwrap().has(b"NQImg0"));
    }

    #[test]
    fn a_replacement_that_is_not_a_picture_fails_the_page() {
        let src = pdf(&[&[S1, S2]]);
        let removal = PageRemoval { page: 0, objects: vec![text(72.0, 700.0), text(72.0, 660.0)], remove: vec![], replace: vec![replacement(0, false)], moves: vec![] };
        assert!(matches!(apply_removals(&src, &[removal]), Err(RemovalError::Pages(p)) if p == [0]));
        let removal = PageRemoval { page: 0, objects: vec![text(72.0, 700.0)], remove: vec![], replace: vec![replacement(4, false)], moves: vec![] };
        assert!(matches!(apply_removals(&src, &[removal]), Err(RemovalError::Pages(p)) if p == [0]));
    }

    #[test]
    fn unreadable_documents_are_a_document_error() {
        let removal = PageRemoval { page: 0, objects: vec![], remove: vec![], replace: vec![], moves: vec![] };
        assert!(matches!(
            apply_removals(b"%PDF-1.7\ngarbage", &[removal]),
            Err(RemovalError::Document(_))
        ));
    }

    #[test]
    fn no_removals_still_round_trips() {
        let src = pdf(&[&[S1, S2]]);
        let out = apply_removals(&src, &[]).unwrap();
        assert!(out.starts_with(b"%PDF-"));
        assert!(page_content(&out, 1).contains("(Line one) Tj"));
    }
}

// ---------- xobject_draws ----------

const ID: [f32; 6] = [1.0, 0.0, 0.0, 1.0, 0.0, 0.0];

#[test]
fn draws_follow_the_transformation_and_graphics_state() {
    let c = b"q 200 0 0 100 50 60 cm /Im1 Do Q q 2 0 0 2 0 0 cm q 10 0 0 20 0 0 cm /Im#202 Do Q /Fm1 Do Q /Im1 Do";
    let d = xobject_draws(c, &ID).unwrap();
    assert_eq!(d.len(), 4);
    assert_eq!(d[0], Draw { name: b"Im1".to_vec(), ctm: [200.0, 0.0, 0.0, 100.0, 50.0, 60.0] });
    assert_eq!(d[1], Draw { name: b"Im 2".to_vec(), ctm: [20.0, 0.0, 0.0, 40.0, 0.0, 0.0] });
    assert_eq!(d[2].ctm, [2.0, 0.0, 0.0, 2.0, 0.0, 0.0]);
    assert_eq!(d[3].ctm, ID);
}

#[test]
fn draws_start_from_the_given_transformation() {
    let d = xobject_draws(b"10 0 0 10 0 0 cm /X Do", &[3.0, 0.0, 0.0, 3.0, 1.0, 1.0]).unwrap();
    assert_eq!(d[0].ctm, [30.0, 0.0, 0.0, 30.0, 1.0, 1.0]);
}

#[test]
fn draws_ignore_malformed_operators_and_skip_inline_images() {
    // `cm` with too few numbers, `Do` without a name, an unbalanced `Q`, an inline image.
    let c = b"Q 1 2 cm 5 Do BI /W 1 /H 1 /BPC 8 /CS /G ID \x00 EI 2 0 0 2 0 0 cm /A Do";
    let d = xobject_draws(c, &ID).unwrap();
    assert_eq!(d, vec![Draw { name: b"A".to_vec(), ctm: [2.0, 0.0, 0.0, 2.0, 0.0, 0.0] }]);
    assert!(xobject_draws(b"/A Do (unterminated", &ID).is_err());
}

#[test]
fn draws_bound_the_saved_states_but_stay_balanced() {
    let mut c = Vec::new();
    for _ in 0..MAX_GSTATE_DEPTH + 10 {
        c.extend_from_slice(b"q ");
    }
    c.extend_from_slice(b"5 0 0 5 0 0 cm ");
    for _ in 0..MAX_GSTATE_DEPTH + 10 {
        c.extend_from_slice(b"Q ");
    }
    c.extend_from_slice(b"/A Do");
    let d = xobject_draws(&c, &ID).unwrap();
    assert_eq!(d[0].ctm, ID);
}

#[test]
fn names_decode_hex_escapes() {
    assert_eq!(decode_name(b"/A#41#2"), Some(b"AA#2".to_vec()));
    assert_eq!(decode_name(b"/#zz"), Some(b"#zz".to_vec()));
    assert_eq!(decode_name(b"Im1"), None);
}

mod watermark_tests {
    use super::super::*;
    use std::collections::HashSet;

    fn sections(content: &str, named: &[&str]) -> Vec<bool> {
        let ops = tokenize(content.as_bytes()).unwrap();
        let named: HashSet<Vec<u8>> = named.iter().map(|n| n.as_bytes().to_vec()).collect();
        let inside = watermark_sections(&ops, content.as_bytes(), &named);
        // Only the painting operators matter: one flag per Tj.
        ops.iter().zip(inside).filter(|(op, _)| op.name == b"Tj").map(|(_, w)| w).collect()
    }

    #[test]
    fn finds_artifact_watermarks_with_a_name_or_a_string_subtype() {
        let c = "/Artifact << /Type /Pagination /Subtype /Watermark >> BDC BT (a) Tj ET EMC \
                 /Artifact <</Type(Pagination)/Subtype(Watermark)>> BDC BT (b) Tj ET EMC \
                 /Artifact << /Subtype /Header >> BDC BT (c) Tj ET EMC \
                 /Span << /Subtype /Watermark >> BDC BT (d) Tj ET EMC \
                 /Watermark BMC BT (e) Tj ET EMC \
                 /Artifact BMC BT (f) Tj ET EMC BT (g) Tj ET";
        assert_eq!(sections(c, &[]), [true, true, false, false, true, false, false]);
    }

    #[test]
    fn reads_hex_escaped_names_and_skips_nested_values() {
        let c = "/Artifact << /Attached [/Top] /BBox [0 0 1 1] /Sub#74ype /Water#6Dark >> BDC BT (a) Tj ET EMC \
                 /Artifact << /Watermark /Subtype /Subtype /Header >> BDC BT (b) Tj ET EMC";
        assert_eq!(sections(c, &[]), [true, false]);
    }

    #[test]
    fn named_properties_come_from_the_page_resources() {
        let c = "/Artifact /MC0 BDC BT (a) Tj ET EMC /Artifact /MC1 BDC BT (b) Tj ET EMC";
        assert_eq!(sections(c, &["MC0"]), [true, false]);
    }

    #[test]
    fn nested_sections_inherit_and_end_at_emc() {
        let c = "/Artifact << /Subtype /Watermark >> BDC /Span << /Lang (en) >> BDC BT (a) Tj ET EMC BT (b) Tj ET EMC \
                 BT (c) Tj ET EMC EMC BT (d) Tj ET";
        assert_eq!(sections(c, &[]), [true, true, false, false]);
    }

    #[test]
    fn deep_nesting_is_bounded_but_stays_balanced() {
        let mut c = String::from("/Watermark BMC ");
        for _ in 0..MAX_MARK_DEPTH + 10 {
            c.push_str("/Span BMC ");
        }
        c.push_str("BT (a) Tj ET ");
        for _ in 0..MAX_MARK_DEPTH + 10 {
            c.push_str("EMC ");
        }
        c.push_str("BT (b) Tj ET EMC BT (c) Tj ET");
        assert_eq!(sections(&c, &[]), [true, true, false]);
    }

    #[test]
    fn malformed_dictionaries_are_not_watermarks() {
        assert!(!dict_is_watermark(b"/Subtype /Watermark"));
        assert!(!dict_is_watermark(b"<< /Subtype"));
        assert!(!dict_is_watermark(b"<< /Subtype >>"));
        assert!(dict_is_watermark(b"<< /Subtype /Watermark >>  "));
    }

    /// A one-page PDF with the given page /Resources entries and content.
    fn pdf(resources: &str, content: &str) -> Vec<u8> {
        let objects = [
            "<< /Type /Catalog /Pages 2 0 R >>".to_string(),
            "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_string(),
            format!("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << {resources} >> /Contents 5 0 R >>"),
            "<< /Subtype /Watermark >>".to_string(),
            format!("<< /Length {} >>\nstream\n{content}\nendstream", content.len() + 1),
        ];
        let mut out = b"%PDF-1.7\n".to_vec();
        let mut offsets = Vec::new();
        for (i, o) in objects.iter().enumerate() {
            offsets.push(out.len());
            out.extend(format!("{} 0 obj\n{o}\nendobj\n", i + 1).into_bytes());
        }
        let xref = out.len();
        out.extend(format!("xref\n0 {}\n0000000000 65535 f \n", objects.len() + 1).into_bytes());
        for off in offsets {
            out.extend(format!("{off:010} 00000 n \n").into_bytes());
        }
        out.extend(format!("trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n", objects.len() + 1).into_bytes());
        out
    }

    fn text(x: f32, y: f32) -> ObjDesc {
        ObjDesc { kind: ObjKind::Text, origin: Some((x, y)), bounds: None }
    }
    const PATH: ObjDesc = ObjDesc { kind: ObjKind::Path, origin: None, bounds: None };

    #[test]
    fn pairs_pdfium_objects_with_their_sections() {
        let props = "/Properties << /W 4 0 R /D << /Subtype (Watermark) >> /H << /Subtype /Header >> /X 9 >>";
        let c = "BT 1 0 0 1 72 700 Tm (Body) Tj ET \
                 /Artifact /W BDC 0 0 10 10 re f BT 1 0 0 1 100 100 Tm (DRAFT) Tj ET EMC \
                 /Artifact /D BDC BT 1 0 0 1 100 200 Tm (D) Tj ET EMC \
                 /Artifact /H BDC BT 1 0 0 1 72 760 Tm (Header) Tj ET EMC \
                 /Artifact << /Subtype /Watermark >> BDC BT 1 0 0 1 100 300 Tm (Inline) Tj ET EMC";
        let objects = [text(72.0, 700.0), PATH, text(100.0, 100.0), text(100.0, 200.0), text(72.0, 760.0), text(100.0, 300.0)];
        assert_eq!(watermark_objects(&pdf(props, c), &objects).unwrap(), [false, true, true, true, false, true]);
    }

    #[test]
    fn properties_may_be_an_indirect_dictionary_or_missing() {
        let c = "/Artifact /W BDC BT 1 0 0 1 100 100 Tm (DRAFT) Tj ET EMC";
        let objects = [text(100.0, 100.0)];
        assert_eq!(watermark_objects(&pdf("/Properties 4 0 R", c), &objects).unwrap(), [false]);
        assert_eq!(watermark_objects(&pdf("", c), &objects).unwrap(), [false]);
    }

    #[test]
    fn errors_when_the_page_cannot_be_read_or_matched() {
        let c = "BT 1 0 0 1 72 700 Tm (Body) Tj ET";
        assert!(watermark_objects(&pdf("", c), &[PATH]).is_err());
        assert!(watermark_objects(&pdf("", ""), &[]).is_ok());
        assert!(watermark_objects(b"not a pdf", &[]).is_err());
        assert!(watermark_objects(&pdf("", "BT (unterminated Tj"), &[]).is_err());
    }
}
