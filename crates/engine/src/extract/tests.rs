//! Unit tests for `worker/extract.rs`. Kept in their own file so coverage reports can exclude test code.

use super::*;

/// An upright Helvetica run: `width` wide, glyph box from 0.75·size above the
/// baseline to 0.25·size below it.
fn run(index: u32, text: &str, ox: f32, baseline: f32, width: f32, size: f32) -> TextObj {
    TextObj {
        index,
        text: text.into(),
        ox,
        baseline,
        x0: ox,
        y0: baseline - 0.75 * size,
        x1: ox + width,
        y1: baseline + 0.25 * size,
        size,
        upright: true,
        invisible: false,
        transparent: false,
        watermark_mark: false,
        font_name: "Helvetica".into(),
        font_spec: FontSpec { family: "Helvetica".into(), bold: false, italic: false },
        font_flags: 0,
        color: [0, 0, 0],
    }
}

/// One run per line, all 12 pt, given as (text, x0, x1, baseline).
fn lines_of(spec: &[(&str, f32, f32, f32)]) -> Vec<TextObj> {
    spec.iter()
        .enumerate()
        .map(|(i, &(t, x0, x1, base))| run(i as u32, t, x0, base, x1 - x0, 12.0))
        .collect()
}

fn texts(lines: &[Line]) -> Vec<&str> {
    lines.iter().map(|l| l.text.as_str()).collect()
}

fn paragraphs(items: &[TextObj]) -> (Vec<Line>, Vec<Vec<usize>>) {
    let lines = build_lines(items, &[]);
    let groups = group_paragraphs(&lines, items, &[]);
    (lines, groups)
}

/// A thin horizontal rule from `x0` to `x1` at `y`.
fn rule(x0: f32, x1: f32, y: f32) -> Bar {
    Bar { index: 0, x0, y0: y - 0.25, x1, y1: y + 0.25 }
}

/// Builds the single paragraph the items form (asserts there is exactly one).
fn paragraph(items: &[TextObj]) -> Paragraph {
    let (lines, groups) = paragraphs(items);
    assert_eq!(groups.len(), 1, "expected one paragraph, got {groups:?}");
    let mut fonts = Fonts::new();
    make_paragraph(0, &groups[0], &lines, items, &mut fonts).0
}

// ---------- normalize_text / collapse_spaces ----------

#[test]
fn normalize_maps_odd_whitespace_to_spaces() {
    assert_eq!(normalize_text("a\u{A0}b\u{2003}c\u{202F}d\u{205F}e\u{3000}f"), "a b c d e f");
    assert_eq!(normalize_text("a\tb\rc\nd"), "a b c d");
    assert_eq!(normalize_text("\u{2000}\u{200A}"), "  ");
}

#[test]
fn normalize_drops_invisible_and_control_characters() {
    assert_eq!(normalize_text("zero\u{200B}width\u{FEFF}"), "zerowidth");
    assert_eq!(normalize_text("a\u{0}b\u{7}c\u{1B}d\u{7F}e\u{85}f"), "abcdef");
    assert_eq!(normalize_text("\u{FFFE}\u{FFFF}x"), "x");
}

#[test]
fn normalize_keeps_ordinary_text() {
    let s = "Xin ch\u{E0}o Vi\u{1EC7}t Nam \u{2014} \u{65E5}\u{672C} \u{1F600}";
    assert_eq!(normalize_text(s), s);
    assert_eq!(normalize_text(""), "");
}

#[test]
fn collapse_spaces_merges_runs_of_spaces_only() {
    assert_eq!(collapse_spaces("a  b   c"), "a b c");
    assert_eq!(collapse_spaces("  lead"), " lead");
    assert_eq!(collapse_spaces("tab\t\tkept"), "tab\t\tkept");
    assert_eq!(collapse_spaces(""), "");
}

// ---------- build_lines ----------

#[test]
fn no_items_no_lines() {
    assert!(build_lines(&[], &[]).is_empty());
}

#[test]
fn runs_on_a_baseline_join_in_x_order() {
    // Given right-to-left on purpose.
    let items = [run(0, "world", 110.0, 100.0, 30.0, 12.0), run(1, "Hello", 72.0, 100.0, 30.0, 12.0)];
    let lines = build_lines(&items, &[]);
    assert_eq!(texts(&lines), ["Hello world"]);
    let l = &lines[0];
    assert_eq!(l.items, [1, 0]);
    assert_eq!((l.x0, l.x1), (72.0, 140.0));
    assert_eq!((l.top, l.bottom), (91.0, 103.0));
    assert_eq!((l.baseline, l.size), (100.0, 12.0));
    assert!(!l.mixed);
}

#[test]
fn small_gaps_do_not_insert_spaces() {
    // 0.5 pt is kerning, not a word gap (threshold 0.18 em).
    let items = [run(0, "Hel", 72.0, 100.0, 20.0, 12.0), run(1, "lo", 92.5, 100.0, 10.0, 12.0)];
    assert_eq!(texts(&build_lines(&items, &[])), ["Hello"]);
    // A run that already carries the space does not get a second one.
    let items = [run(0, "Hello ", 72.0, 100.0, 30.0, 12.0), run(1, "world", 110.0, 100.0, 30.0, 12.0)];
    assert_eq!(texts(&build_lines(&items, &[])), ["Hello world"]);
    let items = [run(0, "Hello", 72.0, 100.0, 30.0, 12.0), run(1, "  world  ", 110.0, 100.0, 30.0, 12.0)];
    assert_eq!(texts(&build_lines(&items, &[])), ["Hello world"]);
}

#[test]
fn wide_gaps_split_columns() {
    // Gap of 1.2 em (14.4 pt) or more starts a new line segment.
    let items = [run(0, "Left", 72.0, 100.0, 30.0, 12.0), run(1, "Right", 117.0, 100.0, 30.0, 12.0)];
    assert_eq!(texts(&build_lines(&items, &[])), ["Left", "Right"]);
    let items = [run(0, "Left", 72.0, 100.0, 30.0, 12.0), run(1, "Right", 116.0, 100.0, 30.0, 12.0)];
    assert_eq!(texts(&build_lines(&items, &[])), ["Left Right"]);
}

#[test]
fn baseline_tolerance_is_three_tenths_of_an_em() {
    let items = [run(0, "a", 72.0, 100.0, 6.0, 12.0), run(1, "b", 80.0, 103.0, 6.0, 12.0)];
    assert_eq!(build_lines(&items, &[]).len(), 1);
    let items = [run(0, "a", 72.0, 100.0, 6.0, 12.0), run(1, "b", 80.0, 104.0, 6.0, 12.0)];
    let lines = build_lines(&items, &[]);
    assert_eq!(texts(&lines), ["a", "b"]);
    // Lines come out top to bottom regardless of input order.
    let items = [run(0, "low", 72.0, 300.0, 20.0, 12.0), run(1, "high", 72.0, 100.0, 20.0, 12.0)];
    assert_eq!(texts(&build_lines(&items, &[])), ["high", "low"]);
}

// ---------- scripts ----------

/// A 7 pt script `width` wide at `x`, its baseline `lowered` under a 10 pt line's at 100.
fn script(index: u32, text: &str, x: f32, lowered: f32, width: f32) -> TextObj {
    run(index, text, x, 100.0 + lowered, width, 7.0)
}

#[test]
fn scripts_stay_on_their_line() {
    // "q" with a subscript lowered past the row's tolerance and a raised "final"
    // drawn as two runs, then more of the line.
    let items = [
        run(0, "SQL q", 72.0, 100.0, 30.0, 10.0),
        script(1, "t", 102.0, 2.5, 3.0),
        script(2, "f", 102.3, -5.0, 3.0),
        script(3, "inal", 105.3, -5.0, 12.0),
        run(4, ", answer", 118.0, 100.0, 40.0, 10.0),
    ];
    let lines = build_lines(&items, &[]);
    assert_eq!(texts(&lines), ["SQL qtfinal, answer"]);
    // The line keeps its own size, baseline and height.
    let l = &lines[0];
    assert_eq!((l.size, l.baseline, l.style), (10.0, 100.0, 0));
    assert_eq!((l.top, l.bottom), (92.5, 102.5));
    assert!(l.mixed);
}

#[test]
fn a_script_of_several_runs_on_two_rows_is_one_script() {
    // "l" with the subscript "(⌈0.95n⌉)": its first run shares the row, the rest
    // sit a little lower and carry on from it, one after the other.
    let items = [
        run(0, "l", 72.0, 100.0, 3.0, 10.0),
        script(1, "(", 75.0, 1.5, 3.0),
        script(2, "0.95n", 78.2, 2.4, 16.0),
        script(3, ")", 94.4, 2.4, 3.0),
    ];
    assert_eq!(texts(&build_lines(&items, &[])), ["l(0.95n)"]);
}

#[test]
fn what_is_not_a_script_keeps_its_row() {
    // A limit under an operator sits lower than a subscript does.
    let items = [run(0, "S", 72.0, 100.0, 8.0, 10.0), script(1, "i=1", 72.5, 11.0, 7.0)];
    assert_eq!(texts(&build_lines(&items, &[])), ["S", "i=1"]);
    // Small text that starts well after the larger text is not its script.
    let items = [run(0, "Body", 72.0, 100.0, 30.0, 10.0), script(1, "note", 110.0, -5.0, 14.0)];
    assert_eq!(texts(&build_lines(&items, &[])), ["note", "Body"]);
    // Nor is text of the line's own size on the next line.
    let items = [run(0, "one", 72.0, 100.0, 30.0, 10.0), run(1, "two", 72.0, 104.0, 30.0, 10.0)];
    assert_eq!(build_lines(&items, &[]).len(), 2);
}

// ---------- mathematics in a line ----------

const MATH_FONT: &str = "ABCDEF+CambriaMath";

/// A run in a math font, and one glyph per character of it, each `w` wide.
fn math_run(index: u32, text: &str, x: f32, baseline: f32, size: f32, w: f32) -> (TextObj, Vec<Glyph>) {
    let n = text.chars().count() as f32;
    let mut t = run(index, text, x, baseline, w * n, size);
    t.font_name = MATH_FONT.into();
    let glyphs = text
        .chars()
        .enumerate()
        .map(|(k, ch)| {
            let x0 = x + w * k as f32;
            Glyph { ch, style: math::Style::Upright, x0, y0: baseline - 0.7 * size, x1: x0 + 0.9 * w, y1: baseline, baseline, size }
        })
        .collect();
    (t, glyphs)
}

/// The lines of `parts` (prose runs have no glyphs) with their mathematics found.
fn with_math(parts: Vec<(TextObj, Vec<Glyph>)>, budget: &mut usize) -> Vec<Line> {
    let glyphs: HashMap<usize, Vec<Glyph>> = parts.iter().enumerate().filter(|(_, p)| !p.1.is_empty()).map(|(i, p)| (i, p.1.clone())).collect();
    let items: Vec<TextObj> = parts.into_iter().map(|p| p.0).collect();
    let mut lines = build_lines(&items, &[]);
    inline_math(&mut lines, &items, &glyphs, &[], budget);
    lines
}

#[test]
fn mathematics_in_a_line_is_latex_between_dollars() {
    // "and 𝑥_t, then 𝑃." : a letter with its subscript, and one before a full stop.
    let parts = vec![
        (run(0, "and ", 72.0, 100.0, 20.0, 10.0), vec![]),
        math_run(1, "𝑥", 92.0, 100.0, 10.0, 5.0),
        math_run(2, "𝑡", 97.0, 102.0, 7.0, 3.0),
        math_run(3, ", ", 100.0, 100.0, 10.0, 2.5),
        (run(4, "then ", 105.0, 100.0, 22.0, 10.0), vec![]),
        math_run(5, "𝑃.", 127.0, 100.0, 10.0, 5.0),
    ];
    let lines = with_math(parts, &mut 1000);
    assert_eq!(lines.len(), 1);
    assert_eq!(lines[0].source.as_deref(), Some("and $x_t$, then $P$."));
    // The line's own text is still its characters: lines are grouped by it.
    assert_eq!(lines[0].text, "and 𝑥𝑡, then 𝑃.");
}

#[test]
fn what_does_not_read_as_mathematics_stays_as_its_characters() {
    // Words set in a math font, and digits and punctuation in one.
    let words = with_math(vec![math_run(0, "For each request", 72.0, 100.0, 10.0, 5.0)], &mut 1000);
    assert_eq!(words[0].source, None);
    let number = with_math(vec![math_run(0, "12 :", 72.0, 100.0, 10.0, 5.0), (run(1, " step", 92.0, 100.0, 30.0, 10.0), vec![])], &mut 1000);
    assert_eq!(number[0].source, None);
    // A line of prose is not looked at.
    assert_eq!(with_math(vec![(run(0, "prose", 72.0, 100.0, 30.0, 10.0), vec![])], &mut 1000)[0].source, None);
    // Past the page's budget of glyphs, and with no glyphs read, nothing is rebuilt.
    let letter = || vec![(run(0, "so ", 72.0, 100.0, 15.0, 10.0), vec![]), math_run(1, "𝑥", 87.0, 100.0, 10.0, 5.0)];
    assert_eq!(with_math(letter(), &mut 0)[0].source, None);
    let mut unread = letter();
    unread[1].1.clear();
    assert_eq!(with_math(unread, &mut 1000)[0].source, None);
    let mut budget = 1000;
    assert_eq!(with_math(letter(), &mut budget)[0].source.as_deref(), Some("so $x$"));
    assert_eq!(budget, 999);
}

#[test]
fn a_paragraph_carries_its_mathematics_and_is_not_measured_by_it() {
    let parts = vec![
        (run(0, "a first line that is long, with ", 72.0, 100.0, 200.0, 10.0), vec![]),
        math_run(1, "𝑥", 272.0, 100.0, 10.0, 5.0),
        (run(2, "and a second line of prose", 72.0, 112.0, 180.0, 10.0), vec![]),
    ];
    let glyphs: HashMap<usize, Vec<Glyph>> = HashMap::from([(1, parts[1].1.clone())]);
    let items: Vec<TextObj> = parts.into_iter().map(|p| p.0).collect();
    let mut lines = build_lines(&items, &[]);
    inline_math(&mut lines, &items, &glyphs, &[], &mut 1000);
    let groups = group_paragraphs(&lines, &items, &[]);
    assert_eq!(groups.len(), 1);
    let (para, widths) = make_paragraph(0, &groups[0], &lines, &items, &mut Fonts::new());
    assert_eq!(para.text, "a first line that is long, with $x$ and a second line of prose");
    assert!(para.mixed_styles);
    // The line with mathematics has no text to measure; the other has its own.
    assert_eq!(widths.iter().map(|w| w.0.as_str()).collect::<Vec<_>>(), ["", "and a second line of prose"]);
}

#[test]
fn dominant_style_covers_most_characters() {
    let items = [run(0, "Hi", 72.0, 100.0, 12.0, 12.0), run(1, "much longer text", 86.0, 100.0, 60.0, 8.0)];
    let lines = build_lines(&items, &[]);
    assert_eq!(lines.len(), 1);
    let l = &lines[0];
    assert_eq!(l.style, 1);
    assert_eq!(l.size, 8.0);
    assert!(l.mixed);
}

#[test]
fn near_identical_styles_are_not_mixed() {
    let mut b = run(1, "world", 110.0, 100.0, 30.0, 12.5);
    b.color = [20, 20, 20];
    let items = [run(0, "Hello", 72.0, 100.0, 30.0, 12.0), b];
    assert!(!build_lines(&items, &[])[0].mixed);
    let mut c = run(1, "world", 110.0, 100.0, 30.0, 12.0);
    c.color = [200, 0, 0];
    let items = [run(0, "Hello", 72.0, 100.0, 30.0, 12.0), c];
    assert!(build_lines(&items, &[])[0].mixed, "red word in black text");
    let mut d = run(1, "world", 110.0, 100.0, 30.0, 12.0);
    d.font_name = "Helvetica-Bold".into();
    let items = [run(0, "Hello", 72.0, 100.0, 30.0, 12.0), d];
    assert!(build_lines(&items, &[])[0].mixed, "bold word");
}

#[test]
fn trailing_spaces_are_trimmed_and_inner_ones_collapsed() {
    let items = [run(0, "a  b   ", 72.0, 100.0, 30.0, 12.0)];
    assert_eq!(texts(&build_lines(&items, &[])), ["a b"]);
}

// ---------- group_paragraphs ----------

#[test]
fn evenly_spaced_aligned_lines_form_one_paragraph() {
    let items = lines_of(&[
        ("one", 72.0, 372.0, 100.0),
        ("two", 72.0, 372.0, 114.0),
        ("three", 72.0, 200.0, 128.0),
    ]);
    let (_, groups) = paragraphs(&items);
    assert_eq!(groups, [vec![0, 1, 2]]);
}

#[test]
fn a_larger_gap_starts_a_new_paragraph() {
    let items = lines_of(&[
        ("one", 72.0, 372.0, 100.0),
        ("two", 72.0, 372.0, 114.0),
        ("next", 72.0, 372.0, 144.0),
    ]);
    let (_, groups) = paragraphs(&items);
    assert_eq!(groups, [vec![0, 1], vec![2]]);
    // After a single line, 1.6 em is the most that still joins.
    let items = lines_of(&[("title", 72.0, 372.0, 100.0), ("body", 72.0, 372.0, 120.0)]);
    assert_eq!(paragraphs(&items).1.len(), 2);
    let items = lines_of(&[("title", 72.0, 372.0, 100.0), ("body", 72.0, 372.0, 119.0)]);
    assert_eq!(paragraphs(&items).1.len(), 1);
}

#[test]
fn uneven_spacing_breaks_the_paragraph() {
    // Spacing set to 14 by the first pair; 20 later differs by more than 0.2 em.
    let items = lines_of(&[
        ("one", 72.0, 372.0, 100.0),
        ("two", 72.0, 372.0, 114.0),
        ("far", 72.0, 372.0, 134.0),
    ]);
    assert_eq!(paragraphs(&items).1, [vec![0, 1], vec![2]]);
}

#[test]
fn different_styles_do_not_join() {
    let mut items = lines_of(&[("heading", 72.0, 372.0, 100.0), ("body", 72.0, 372.0, 114.0)]);
    items[0].font_name = "Helvetica-Bold".into();
    assert_eq!(paragraphs(&items).1.len(), 2);
}

#[test]
fn columns_stay_separate() {
    let items = lines_of(&[
        ("L1", 72.0, 272.0, 100.0),
        ("R1", 320.0, 520.0, 100.0),
        ("L2", 72.0, 272.0, 114.0),
        ("R2", 320.0, 520.0, 114.0),
    ]);
    let (lines, groups) = paragraphs(&items);
    assert_eq!(groups.len(), 2);
    for g in &groups {
        let t: Vec<&str> = g.iter().map(|&i| lines[i].text.as_str()).collect();
        assert!(t == ["L1", "L2"] || t == ["R1", "R2"], "{t:?}");
    }
}

#[test]
fn a_rule_between_lines_keeps_table_cells_apart() {
    // One column of a table: three cells, the second of two lines, every line as
    // wide as the cell. Borders at 104 and 132 reach past the text on both sides.
    let items = lines_of(&[
        ("Roles", 72.0, 160.0, 100.0),
        ("Student-contexts", 72.0, 160.0, 114.0),
        ("and-more", 72.0, 160.0, 128.0),
        ("Row-filters", 72.0, 160.0, 142.0),
    ]);
    let lines = build_lines(&items, &[]);
    let borders = [rule(66.0, 170.0, 104.0), rule(66.0, 170.0, 132.0)];
    assert_eq!(group_paragraphs(&lines, &items, &borders), [vec![0], vec![1, 2], vec![3]]);
    // Without them the cells read as one paragraph.
    assert_eq!(group_paragraphs(&lines, &items, &[]), [vec![0, 1, 2, 3]]);
    // A rule in another column, or one over the first line, is not between them.
    let elsewhere = [rule(200.0, 300.0, 104.0), rule(66.0, 170.0, 88.0)];
    assert_eq!(group_paragraphs(&lines, &items, &elsewhere), [vec![0, 1, 2, 3]]);
}

#[test]
fn a_break_made_on_purpose_starts_a_paragraph() {
    // Steps of a list: the second line's first word would have fitted on the line
    // above, before where the longest line ends. After the longest line nothing
    // fits, so a short line under it reads as its wrapped end.
    let items = lines_of(&[
        ("pour the water", 72.0, 150.0, 100.0),
        ("stir it for a long while", 72.0, 300.0, 114.0),
        ("serve", 72.0, 100.0, 128.0),
    ]);
    assert_eq!(paragraphs(&items).1, [vec![0], vec![1, 2]]);
    // A sentence wraps where the next word does not fit: "wrapped" is 56 pt wide
    // and the line above ends 28 pt before the edge.
    let items = lines_of(&[
        ("a first line that is full", 72.0, 300.0, 100.0),
        ("and one that is", 72.0, 272.0, 114.0),
        ("wrapped here", 72.0, 168.0, 128.0),
    ]);
    assert_eq!(paragraphs(&items).1, [vec![0, 1, 2]]);
    // A numbered step starts a paragraph however full the line above is.
    let items = lines_of(&[("1: the first step is long", 72.0, 300.0, 100.0), ("2: next", 72.0, 110.0, 114.0)]);
    assert_eq!(paragraphs(&items).1, [vec![0], vec![1]]);
    // Centred lines are not set from a left edge: they stay together.
    let items = lines_of(&[("Short", 172.0, 228.0, 100.0), ("A longer centred line", 100.0, 300.0, 114.0)]);
    assert_eq!(paragraphs(&items).1, [vec![0, 1]]);
}

#[test]
fn step_numbers_are_told_from_other_text() {
    for t in ["1: a", "12. b", "3) c", "100:"] {
        assert!(numbered(t), "{t}");
    }
    for t in ["a: b", "1.5 times", "2024: a year", "12 apples", ": x", ""] {
        assert!(!numbered(t), "{t}");
    }
}

#[test]
fn an_underline_does_not_split_a_paragraph() {
    let items = lines_of(&[("one", 72.0, 372.0, 100.0), ("two", 72.0, 372.0, 114.0)]);
    let lines = build_lines(&items, &[]);
    // Under the first line, as wide as its text; and a strike through the second.
    let marks = [rule(72.0, 372.0, 101.5), rule(60.0, 380.0, 110.0)];
    assert_eq!(group_paragraphs(&lines, &items, &marks), [vec![0, 1]]);
}

#[test]
fn indented_first_line_joins_its_paragraph() {
    // Ragged right and not centred: only the first-line-indent rule can join these.
    let items = lines_of(&[("indented", 90.0, 372.0, 100.0), ("body", 72.0, 350.0, 114.0)]);
    assert_eq!(paragraphs(&items).1.len(), 1);
    // Outdented by more than the left tolerance after two lines: a new paragraph.
    let items = lines_of(&[
        ("a", 72.0, 372.0, 100.0),
        ("b", 72.0, 372.0, 114.0),
        ("c", 100.0, 300.0, 128.0),
    ]);
    assert_eq!(paragraphs(&items).1.len(), 2);
}

// ---------- make_paragraph ----------

#[test]
fn justified_paragraph() {
    let p = paragraph(&lines_of(&[
        ("The quick brown", 72.0, 372.0, 100.0),
        ("fox jumps over", 72.0, 372.0, 114.0),
        ("the dog.", 72.0, 200.0, 128.0),
    ]));
    assert_eq!(p.align, Align::Justify);
    assert_eq!(p.text, "The quick brown fox jumps over the dog.");
    assert_eq!(p.object_indices, [0, 1, 2]);
    assert_eq!((p.line_count, p.wrap, p.indent), (3, true, 0.0));
    assert!((p.line_height - 14.0 / 12.0).abs() < 1e-4);
    assert_eq!(p.first_baseline, 100.0);
    assert_eq!((p.bounds.x, p.bounds.width), (72.0, 300.0));
    assert_eq!((p.bounds.y, p.bounds.height), (91.0, 40.0));
    assert_eq!(p.font.family, "Helvetica");
    assert_eq!(p.source_font, "Helvetica");
    assert_eq!((p.size, p.h_scale, p.mixed_styles), (12.0, 1.0, false));
}

#[test]
fn two_line_justify_needs_a_short_last_line() {
    let p = paragraph(&lines_of(&[("aaaa", 72.0, 372.0, 100.0), ("bb", 72.0, 200.0, 114.0)]));
    assert_eq!(p.align, Align::Justify);
    let p = paragraph(&lines_of(&[("aaaa", 72.0, 372.0, 100.0), ("bbbb", 72.0, 372.0, 114.0)]));
    assert_eq!(p.align, Align::Left);
}

#[test]
fn ragged_right_is_left_aligned() {
    let p = paragraph(&lines_of(&[
        ("a", 72.0, 372.0, 100.0),
        ("b", 72.0, 300.0, 114.0),
        ("c", 72.0, 350.0, 128.0),
    ]));
    assert_eq!(p.align, Align::Left);
}

#[test]
fn centered_and_right_aligned() {
    let p = paragraph(&lines_of(&[("wide line", 200.0, 400.0, 100.0), ("short", 250.0, 350.0, 114.0)]));
    assert_eq!(p.align, Align::Center);
    assert_eq!(p.indent, 0.0);
    let p = paragraph(&lines_of(&[("wide line", 200.0, 400.0, 100.0), ("short", 300.0, 400.0, 114.0)]));
    assert_eq!(p.align, Align::Right);
}

#[test]
fn first_line_indent_is_measured() {
    let p = paragraph(&lines_of(&[
        ("Indented", 90.0, 372.0, 100.0),
        ("body", 72.0, 372.0, 114.0),
        ("end", 72.0, 250.0, 128.0),
    ]));
    assert_eq!(p.indent, 18.0);
    assert_eq!(p.align, Align::Justify);
    assert_eq!(p.bounds.x, 72.0);
}

#[test]
fn hyphenated_lines_join_without_a_space() {
    let p = paragraph(&lines_of(&[("an exam-", 72.0, 372.0, 100.0), ("ple here", 72.0, 200.0, 114.0)]));
    assert_eq!(p.text, "an exam-ple here");
}

#[test]
fn single_line_defaults() {
    let p = paragraph(&lines_of(&[("Alone", 72.0, 150.0, 100.0)]));
    assert_eq!(p.align, Align::Left);
    assert_eq!((p.line_count, p.wrap, p.indent, p.line_height), (1, false, 0.0, 1.2));
}

#[test]
fn mixed_styles_are_reported() {
    let mut items = vec![
        run(0, "Regular text and", 72.0, 100.0, 100.0, 12.0),
        run(1, "bold", 176.0, 100.0, 25.0, 12.0),
    ];
    items[1].font_name = "Helvetica-Bold".into();
    let p = paragraph(&items);
    assert!(p.mixed_styles);
    assert_eq!(p.text, "Regular text and bold");
    assert_eq!(p.source_font, "Helvetica", "dominant style wins");
}

#[test]
fn off_axis_angles_fold_onto_the_nearest_axis() {
    let deg = |a: f32| off_axis_deg(a.to_radians().cos(), a.to_radians().sin());
    for (angle, off) in [(0.0, 0.0), (90.0, 0.0), (180.0, 0.0), (-90.0, 0.0), (45.0, 45.0), (55.3, 34.7), (-30.0, 30.0), (93.0, 3.0)] {
        assert!((deg(angle) - off).abs() < 0.01, "{angle}° → {}", deg(angle));
    }
    // Display space flips y: a run turned up the page has a negative `b`.
    assert!((off_axis_deg(0.569, -0.822) - 34.7).abs() < 0.1);
    assert!(off_axis_deg(f32::NAN, 1.0).is_nan());
}

#[test]
fn watermark_style_is_a_turn_off_the_axes_or_see_through() {
    assert!(watermark_styled(34.7, false));
    assert!(watermark_styled(0.0, true));
    // Upright and opaque, at any size: body text, headings, vertical labels.
    assert!(!watermark_styled(0.0, false));
    assert!(!watermark_styled(WM_AXIS_TOLERANCE_DEG, false));
    assert!(!watermark_styled(f32::NAN, false));
}

#[test]
fn watermark_shape_needs_a_turn_or_see_through_and_size_and_span() {
    // The measured watermark: 50 pt, 35° off the axes, opaque, spanning 0.79.
    assert!(watermark_shaped(34.7, false, 50.0, 0.79));
    // 45° and see-through upright text both count.
    assert!(watermark_shaped(45.0, false, 60.0, 0.5));
    assert!(watermark_shaped(0.0, true, 72.0, 0.6));
    // Upright and opaque: headings, vertical table labels, slight skews.
    assert!(!watermark_shaped(0.0, false, 72.0, 0.9));
    assert!(!watermark_shaped(WM_AXIS_TOLERANCE_DEG, false, 72.0, 0.9));
    // Small or short: rotated table headers, a see-through stamp in a corner.
    assert!(!watermark_shaped(45.0, true, WM_MIN_SIZE - 0.5, 0.9));
    assert!(!watermark_shaped(45.0, true, 72.0, WM_MIN_SPAN - 0.01));
    assert!(!watermark_shaped(f32::NAN, false, 72.0, 0.9));
    assert!(!watermark_shaped(45.0, false, f32::NAN, 0.9));
}

#[test]
fn watermark_keys_ignore_case_and_spacing_and_are_bounded() {
    assert_eq!(watermark_key("  Sample\u{A0}\u{A0}COPY \n"), "sample copy");
    assert_eq!(watermark_key("- Draft -"), watermark_key("-  DRAFT  -"));
    assert_eq!(watermark_key(" \t "), "");
    assert_eq!(watermark_key(&"x ".repeat(500)).chars().count(), MAX_WM_KEY_CHARS);
}

// ---------- CJK ----------

#[test]
fn cjk_runs_join_without_spaces() {
    // A gap between CJK runs is spacing, not a word break.
    let items = vec![run(0, "中文", 0.0, 100.0, 24.0, 12.0), run(1, "文本", 30.0, 100.0, 24.0, 12.0)];
    assert_eq!(texts(&build_lines(&items, &[])), ["中文文本"]);
    // Latin next to CJK keeps the space a gap stands for.
    let items = vec![run(0, "中文", 0.0, 100.0, 24.0, 12.0), run(1, "PDF", 30.0, 100.0, 20.0, 12.0)];
    assert_eq!(texts(&build_lines(&items, &[])), ["中文 PDF"]);
}

#[test]
fn cjk_lines_join_without_spaces() {
    let p = paragraph(&lines_of(&[("第一行的文字", 72.0, 300.0, 100.0), ("第二行", 72.0, 200.0, 114.0)]));
    assert_eq!(p.text, "第一行的文字第二行");
    let p = paragraph(&lines_of(&[("Latin words here", 72.0, 300.0, 100.0), ("and more", 72.0, 200.0, 114.0)]));
    assert_eq!(p.text, "Latin words here and more");
}

#[test]
fn cjk_join_needs_cjk_on_both_sides() {
    assert!(cjk_join("中", "文"));
    assert!(cjk_join("说：", "「好」"));
    assert!(!cjk_join("中", "a"));
    assert!(!cjk_join("a", "文"));
    assert!(!cjk_join("", "文"));
}

// ---------- column_align ----------

mod columns {
    use super::*;

    /// A one-line paragraph from `x0` to `x1` on the row at `y`.
    fn cell(x0: f32, x1: f32, y: f32) -> Paragraph {
        Paragraph {
            id: 0,
            object_indices: vec![],
            bounds: Rect { x: x0, y, width: x1 - x0, height: 10.0 },
            text: "x".into(),
            font: FontSpec { family: "Helvetica".into(), bold: false, italic: false },
            source_font: "Helvetica".into(),
            size: 10.0,
            color: [0, 0, 0],
            line_height: 1.2,
            first_baseline: y + 8.0,
            align: Align::Left,
            wrap: false,
            line_count: 1,
            indent: 0.0,
            h_scale: 1.0,
            mixed_styles: false,
            source_object: None,
            lines: vec![],
        }
    }

    fn aligned(mut cells: Vec<Paragraph>) -> Vec<Align> {
        column_align(&mut cells);
        cells.iter().map(|c| c.align).collect()
    }

    #[test]
    fn a_column_of_numbers_that_share_a_right_edge_is_right_aligned() {
        // "600", "140", "90", "56", "56": two pairs as wide as each other.
        let got = aligned(vec![cell(380.0, 400.0, 100.0), cell(380.0, 400.0, 120.0), cell(386.7, 400.0, 140.0), cell(386.7, 400.0, 160.0), cell(393.3, 400.0, 180.0)]);
        assert_eq!(got, [Align::Right; 5]);
    }

    #[test]
    fn a_column_that_shares_a_left_edge_or_both_edges_stays_left_aligned() {
        assert_eq!(aligned(vec![cell(72.0, 100.0, 100.0), cell(72.0, 130.0, 120.0), cell(72.0, 90.0, 140.0)]), [Align::Left; 3]);
        // Cells as wide as each other share every edge.
        assert_eq!(aligned(vec![cell(72.0, 100.0, 100.0), cell(72.0, 100.0, 120.0)]), [Align::Left; 2]);
        // A line alone, and lines that share nothing.
        assert_eq!(aligned(vec![cell(72.0, 100.0, 100.0)]), [Align::Left]);
        assert_eq!(aligned(vec![cell(72.0, 100.0, 100.0), cell(80.0, 130.0, 120.0)]), [Align::Left; 2]);
    }

    #[test]
    fn a_column_that_shares_a_centre_is_centred() {
        assert_eq!(aligned(vec![cell(190.0, 210.0, 100.0), cell(180.0, 220.0, 120.0), cell(195.0, 205.0, 140.0)]), [Align::Center; 3]);
    }

    #[test]
    fn only_one_line_paragraphs_of_the_same_size_in_the_same_column_count() {
        // Beside it, not over or under it: another column.
        assert_eq!(aligned(vec![cell(380.0, 400.0, 100.0), cell(300.0, 380.0, 100.0), cell(410.0, 430.0, 100.0)]), [Align::Left; 3]);
        // A heading in larger text ending at the same edge says nothing.
        let mut heading = cell(300.0, 400.0, 60.0);
        heading.size = 16.0;
        assert_eq!(aligned(vec![heading, cell(380.0, 400.0, 100.0)]), [Align::Left; 2]);
        // A paragraph of several lines keeps the alignment its own lines gave it,
        // and is no witness for a cell.
        let mut para = cell(350.0, 400.0, 200.0);
        para.line_count = 3;
        para.align = Align::Justify;
        let got = aligned(vec![para, cell(380.0, 400.0, 100.0)]);
        assert_eq!(got, [Align::Justify, Align::Left]);
    }
}

// ---------- table columns ----------

mod table_columns {
    use super::*;

    /// A thin vertical rule at `x`, from `y0` down to `y1`.
    fn post(x: f32, y0: f32, y1: f32) -> Bar {
        Bar { index: 0, x0: x - 0.25, y0, x1: x + 0.25, y1 }
    }

    /// The characters of `text` set from `x`, each `w` wide, the pen moved on `gap`
    /// more after those in `gaps` (by character index), as `TJ` spaces a row's cells
    /// apart.
    fn chars(text: &str, x: f32, w: f32, gaps: &[usize], gap: f32) -> Vec<CutChar> {
        let mut at = x;
        text.chars()
            .enumerate()
            .map(|(k, ch)| {
                let c = CutChar { ch, x0: at, x1: at + w, ox: at, generated: false };
                at += w + if gaps.contains(&k) { gap } else { 0.0 };
                c
            })
            .collect()
    }

    #[test]
    fn a_post_is_a_thin_vertical_rule() {
        assert!(is_post(100.0, 10.0, 100.5, 40.0));
        assert!(!is_post(100.0, 10.0, 102.0, 40.0), "too wide");
        assert!(!is_post(100.0, 10.0, 100.5, 11.0), "too short");
        assert!(!is_post(10.0, 100.0, 40.0, 100.5), "a horizontal rule");
    }

    #[test]
    fn a_border_cuts_a_run_between_its_characters() {
        // "67,618 records 106,206 records" at 9 pt from x 100 to 260, baseline 130.
        let t = run(76, "67,618 records 106,206 records", 100.0, 130.0, 160.0, 9.0);
        assert_eq!(cuts_through(&t, &[post(180.0, 120.0, 160.0)]), [180.0]);
        // Word draws one rule per cell: two side by side are one border.
        assert_eq!(cuts_through(&t, &[post(180.0, 120.0, 160.0), post(180.4, 120.0, 160.0)]).len(), 1);
        // A border at the run's ends, or one that stops above its line, cuts nothing.
        assert!(cuts_through(&t, &[post(100.5, 120.0, 160.0), post(259.5, 120.0, 160.0)]).is_empty());
        assert!(cuts_through(&t, &[post(180.0, 100.0, 120.0)]).is_empty());
    }

    #[test]
    fn a_run_cut_at_a_border_is_one_run_per_cell() {
        let text = "67,618 records 106,206 records";
        let t = run(76, text, 100.0, 130.0, 160.0, 9.0);
        // After the space after "records" (index 14) is where the row's gap is.
        let cs = chars(text, 100.0, 4.0, &[14], 36.0);
        let parts = cut_run(&t, &[160.0], &cs).unwrap();
        assert_eq!(parts.iter().map(|p| p.text.as_str()).collect::<Vec<_>>(), ["67,618 records ", "106,206 records"]);
        assert!(parts.iter().all(|p| p.index == 76), "each draws with the object");
        assert_eq!((parts[0].ox, parts[0].x0, parts[0].x1), (100.0, 100.0, 156.0));
        assert_eq!((parts[1].ox, parts[1].x0), (196.0, 196.0));
        assert_eq!(parts[1].baseline, 130.0);
    }

    #[test]
    fn a_run_with_only_spaces_past_a_border_starts_where_its_text_does() {
        // Word's " 27 tables ": the first space is in the cell before.
        let text = " 27 tables";
        let t = run(67, text, 90.0, 130.0, 50.0, 9.0);
        let cs = chars(text, 90.0, 4.0, &[0], 11.0);
        let parts = cut_run(&t, &[104.5], &cs).unwrap();
        assert_eq!(parts.len(), 1);
        assert_eq!((parts[0].text.as_str(), parts[0].ox), ("27 tables", 105.0));
    }

    #[test]
    fn a_space_pdfium_put_in_goes_by_its_origin() {
        let t = run(5, "ab cd", 100.0, 130.0, 60.0, 9.0);
        let mut cs = chars("ab cd", 100.0, 5.0, &[2], 40.0);
        // A generated space has no box: where it starts says which cell it is in.
        cs[2] = CutChar { ch: ' ', x0: 0.0, x1: 0.0, ox: 110.0, generated: true };
        let parts = cut_run(&t, &[130.0], &cs).unwrap();
        assert_eq!(parts.iter().map(|p| p.text.as_str()).collect::<Vec<_>>(), ["ab ", "cd"]);
    }

    #[test]
    fn characters_that_do_not_read_as_the_run_cut_nothing() {
        let t = run(5, "ab cd", 100.0, 130.0, 60.0, 9.0);
        assert!(cut_run(&t, &[130.0], &chars("ab ce", 100.0, 5.0, &[2], 40.0)).is_none());
        assert!(cut_run(&t, &[130.0], &[]).is_none());
    }

    #[test]
    fn runs_with_a_border_between_them_are_two_lines() {
        // Cells packed close: the gap is less than the one that splits a row.
        let items = vec![run(0, "4 records", 100.0, 130.0, 40.0, 9.0), run(1, "383 records", 145.0, 130.0, 50.0, 9.0)];
        assert_eq!(texts(&build_lines(&items, &[])), ["4 records 383 records"]);
        assert_eq!(texts(&build_lines(&items, &[post(142.5, 120.0, 160.0)])), ["4 records", "383 records"]);
        // A border of another row runs past neither.
        assert_eq!(texts(&build_lines(&items, &[post(142.5, 140.0, 180.0)])), ["4 records 383 records"]);
    }

    #[test]
    fn a_row_border_drawn_in_pieces_is_one_rule() {
        let joined = join_rules(&[rule(412.0, 483.0, 98.8), rule(341.0, 411.7, 98.8), rule(270.0, 340.4, 98.9), rule(500.0, 550.0, 98.8)]);
        let spans: Vec<(f32, f32)> = joined.iter().map(|r| (r.x0, r.x1)).collect();
        assert_eq!(spans, [(270.0, 483.0), (500.0, 550.0)], "touching pieces join; a gap keeps them apart");
        // Rules of two rows stay two.
        assert_eq!(join_rules(&[rule(0.0, 10.0, 50.0), rule(10.0, 20.0, 60.0)]).len(), 2);
    }

    #[test]
    fn a_heading_over_a_cell_stays_apart_across_a_border_in_pieces() {
        // "Seed Data" spans the columns; "Learning" is in the second, set a little
        // to its left, so it reads as the second line of an indented paragraph.
        let items = vec![run(0, "Seed Data", 392.5, 94.6, 38.6, 9.0), run(1, "Learning", 358.5, 108.2, 35.5, 9.0)];
        let lines = build_lines(&items, &[]);
        assert_eq!(group_paragraphs(&lines, &items, &[]).len(), 1);
        // The border under the heading, one piece per cell below it.
        let pieces = [rule(340.9, 411.7, 98.85), rule(411.7, 412.1, 98.85), rule(412.1, 483.0, 98.85)];
        assert_eq!(group_paragraphs(&lines, &items, &pieces).len(), 2);
    }

    #[test]
    fn a_paragraph_names_each_object_once() {
        // Two runs of one object, on two lines of one paragraph.
        let items = vec![run(7, "first line of it", 72.0, 100.0, 100.0, 12.0), run(7, "second line", 72.0, 114.0, 70.0, 12.0)];
        let p = paragraph(&items);
        assert_eq!(p.object_indices, [7]);
        assert!(p.lines.iter().all(|l| l.objects == [7]));
    }
}
