//! Unit tests for `worker/edit.rs`. Kept in their own file so coverage reports can exclude test code.

use super::*;

fn mono(s: &str) -> f32 {
    s.chars().count() as f32
}

#[test]
fn wraps_between_words() {
    let lines = layout("the quick brown fox", Some(10.0), 0.0, &mut mono);
    let texts: Vec<_> = lines.iter().map(|l| l.text.as_str()).collect();
    assert_eq!(texts, ["the quick", "brown fox"]);
}

#[test]
fn keeps_hard_breaks_and_splits_long_words() {
    let lines = layout("ab\nabcdefghij", Some(4.0), 0.0, &mut mono);
    let texts: Vec<_> = lines.iter().map(|l| l.text.as_str()).collect();
    assert_eq!(texts, ["ab", "abcd", "efgh", "ij"]);
}

#[test]
fn records_line_starts() {
    let text = "the quick brown fox\nab abcdefghij";
    let lines = layout(text, Some(10.0), 0.0, &mut mono);
    let texts: Vec<_> = lines.iter().map(|l| l.text.as_str()).collect();
    assert_eq!(texts, ["the quick", "brown fox", "ab", "abcdefghij"]);
    for l in &lines {
        assert!(text[l.start..].starts_with(&l.text), "{:?} at {}", l.text, l.start);
    }
    let lines = layout("abcdefghij", Some(4.0), 0.0, &mut mono);
    let starts: Vec<_> = lines.iter().map(|l| l.start).collect();
    assert_eq!(starts, [0, 4, 8]);
}

#[test]
fn line_starts_count_characters() {
    let text = "ééé ééé";
    let lines = layout(text, Some(3.0), 0.0, &mut mono);
    assert_eq!(line_starts_in_chars(text, &lines), [0, 4]);
}

#[test]
fn first_line_indent_narrows_each_paragraph() {
    let lines = layout("aa bb cc\naa bb cc", Some(8.0), 3.0, &mut mono);
    let texts: Vec<_> = lines.iter().map(|l| l.text.as_str()).collect();
    assert_eq!(texts, ["aa bb", "cc", "aa bb", "cc"]);
}

#[test]
fn no_wrap_without_width() {
    let lines = layout("a very long line", None, 0.0, &mut mono);
    assert_eq!(lines.len(), 1);
    assert_eq!(lines[0].width, 16.0);
}

#[test]
fn render_size_is_bounded() {
    assert_eq!(render_size(612.0, 792.0, 100_000).0, MAX_RENDER_WIDTH);
    let (_, h) = render_size(10.0, 100_000.0, 4000);
    assert!(h <= MAX_RENDER_HEIGHT);
}

mod more_tests {
    use super::super::*;

    /// Every character is one unit wide.
    fn mono(s: &str) -> f32 {
        s.chars().count() as f32
    }

    fn lay(text: &str, wrap: Option<f32>, indent: f32) -> (Vec<String>, Vec<usize>) {
        let lines = layout(text, wrap, indent, &mut mono);
        (lines.iter().map(|l| l.text.clone()).collect(), lines.iter().map(|l| l.start).collect())
    }

    // ---------- layout ----------

    #[test]
    fn empty_text_is_one_empty_line() {
        for wrap in [None, Some(10.0)] {
            let lines = layout("", wrap, 0.0, &mut mono);
            assert_eq!(lines, [LaidLine { text: String::new(), width: 0.0, start: 0 }]);
        }
    }

    #[test]
    fn blank_lines_and_trailing_spaces() {
        assert_eq!(lay("a\n\nb", None, 0.0), (vec!["a".into(), "".into(), "b".into()], vec![0, 2, 3]));
        let lines = layout("abc   ", None, 0.0, &mut mono);
        assert_eq!((lines[0].text.as_str(), lines[0].width), ("abc", 3.0));
        assert_eq!(lay("x\n", Some(5.0), 0.0).0, ["x", ""]);
    }

    #[test]
    fn exact_fit_does_not_wrap() {
        assert_eq!(lay("ab cd", Some(5.0), 0.0).0, ["ab cd"]);
        assert_eq!(lay("ab cd", Some(4.9), 0.0).0, ["ab", "cd"]);
    }

    #[test]
    fn runs_of_spaces_at_a_break_are_dropped() {
        let (texts, starts) = lay("aa   bb", Some(2.0), 0.0);
        assert_eq!(texts, ["aa", "bb"]);
        assert_eq!(starts, [0, 5]);
    }

    #[test]
    fn long_word_after_a_short_one() {
        let (texts, starts) = lay("ab cdefgh", Some(4.0), 0.0);
        assert_eq!(texts, ["ab", "cdef", "gh"]);
        assert_eq!(starts, [0, 3, 7]);
    }

    #[test]
    fn splits_multibyte_words_on_character_boundaries() {
        let text = "\u{E9}\u{E9}\u{E9}\u{E9}\u{E9}";
        let lines = layout(text, Some(2.0), 0.0, &mut mono);
        let starts: Vec<usize> = lines.iter().map(|l| l.start).collect();
        assert_eq!(starts, [0, 4, 8], "byte offsets");
        assert_eq!(line_starts_in_chars(text, &lines), [0, 2, 4]);

        let emoji = "\u{1F600}\u{1F600}\u{1F600}";
        let lines = layout(emoji, Some(1.0), 0.0, &mut mono);
        assert_eq!(lines.len(), 3);
        assert_eq!(line_starts_in_chars(emoji, &lines), [0, 1, 2]);
    }

    #[test]
    fn line_starts_count_characters_across_words_and_newlines() {
        // CJK: three bytes per character.
        let text = "\u{65E5}\u{672C} \u{8A9E}\u{5B66}\n\u{6587}";
        let lines = layout(text, Some(2.0), 0.0, &mut mono);
        assert_eq!(lines.len(), 3);
        assert_eq!(line_starts_in_chars(text, &lines), [0, 3, 6]);
        assert!(line_starts_in_chars(text, &[]).is_empty());
    }

    #[test]
    fn indent_wider_than_the_box_still_terminates() {
        let (texts, starts) = lay("abc def", Some(4.0), 10.0);
        assert_eq!(texts, ["a", "bc", "def"]);
        assert_eq!(starts, [0, 1, 4]);
    }

    #[test]
    fn negative_indent_widens_the_first_line() {
        // A hanging indent: the first line may be wider than the rest.
        assert_eq!(lay("aaa bbb ccc", Some(5.0), -3.0).0, ["aaa bbb", "ccc"]);
    }

    #[test]
    fn layout_invariants_hold_for_many_widths() {
        let text = "The  quick brown fox\njumps over\n\n the lazy dog. Supercalifragilistic word, Vi\u{1EC7}t Nam \u{65E5}\u{672C}\u{8A9E}.";
        let non_space: String = text.chars().filter(|c| !c.is_whitespace()).collect();
        for indent in [0.0, 3.0, -2.0] {
            for w in 1..=30 {
                let lines = layout(text, Some(w as f32), indent, &mut mono);
                let mut prev = 0;
                for (i, l) in lines.iter().enumerate() {
                    assert!(l.start >= prev, "w={w}: starts go backwards at line {i}");
                    assert!(text.is_char_boundary(l.start), "w={w}: start inside a character");
                    assert!(text[l.start..].starts_with(&l.text), "w={w}: {:?} not at {}", l.text, l.start);
                    assert_eq!(l.width, mono(&l.text));
                    prev = l.start;
                }
                // No character is lost or duplicated.
                let joined: String = lines.iter().flat_map(|l| l.text.chars()).filter(|c| !c.is_whitespace()).collect();
                assert_eq!(joined, non_space, "w={w} indent={indent}");
                // Every line fits unless it is a single character.
                for (i, l) in lines.iter().enumerate() {
                    let limit = if starts_paragraph(text, &lines, i) { w as f32 - indent } else { w as f32 };
                    assert!(l.width <= limit.max(1.0), "w={w} indent={indent}: {:?} too wide", l.text);
                }
                let chars = line_starts_in_chars(text, &lines);
                assert_eq!(chars.len(), lines.len());
            }
        }
    }

    #[test]
    fn starts_paragraph_after_newlines_only() {
        let text = "aa bb\ncc";
        let lines = layout(text, Some(2.0), 0.0, &mut mono);
        assert_eq!(lines.iter().map(|l| l.text.as_str()).collect::<Vec<_>>(), ["aa", "bb", "cc"]);
        assert!(starts_paragraph(text, &lines, 0));
        assert!(!starts_paragraph(text, &lines, 1), "a wrapped line");
        assert!(starts_paragraph(text, &lines, 2), "after an explicit newline");
    }

    // ---------- fallback_warnings ----------

    #[test]
    fn fallback_warnings_list_one_based_sorted_pages() {
        assert!(fallback_warnings(&HashSet::new()).is_empty());
        let one = fallback_warnings(&HashSet::from([4]));
        assert_eq!(one, ["NovaQuire rebuilt page 5. Check the layout."]);
        let many = fallback_warnings(&HashSet::from([9, 0, 2]));
        assert_eq!(many, ["NovaQuire rebuilt pages 1, 3, 10. Check the layout."]);
    }

    // ---------- rendering helpers ----------

    #[test]
    fn render_size_keeps_aspect_and_bounds() {
        assert_eq!(render_size(612.0, 792.0, 612), (612, 792));
        assert_eq!(render_size(792.0, 612.0, 792), (792, 612));
        assert_eq!(render_size(612.0, 792.0, 0).0, 16, "minimum width");
        assert_eq!(render_size(612.0, 792.0, -50).0, 16);
        // A degenerate page width falls back to A4 proportions.
        assert_eq!(render_size(0.0, 792.0, 100), (100, 141));
        // Very tall pages are capped in height and narrowed to keep the aspect ratio.
        let (w, h) = render_size(100.0, 10_000.0, 1000);
        assert_eq!((w, h), (60, MAX_RENDER_HEIGHT));
        // Never zero, even for absurd aspect ratios.
        let (w, h) = render_size(1.0, 1e9, 16);
        assert!(w >= 1 && (1..=MAX_RENDER_HEIGHT).contains(&h));
        let (w, h) = render_size(1e9, 1.0, 4000);
        assert_eq!((w, h), (4000, 1));
    }

    #[test]
    fn encode_produces_decodable_images() {
        // 2x1 RGBA: red, then blue. Alpha is dropped.
        let rgba = vec![255, 0, 0, 255, 0, 0, 255, 0];
        let png = encode(rgba, 2, 1, ImageFormat::Png).unwrap();
        assert!(png.starts_with(b"\x89PNG\r\n\x1a\n"));
        let img = image::load_from_memory(&png).unwrap().to_rgb8();
        assert_eq!(img.dimensions(), (2, 1));
        assert_eq!(img.get_pixel(0, 0).0, [255, 0, 0]);
        assert_eq!(img.get_pixel(1, 0).0, [0, 0, 255]);

        let jpeg = encode(vec![128; 4 * 16 * 8], 16, 8, ImageFormat::Jpeg).unwrap();
        assert!(jpeg.starts_with(&[0xFF, 0xD8, 0xFF]));
        assert_eq!(image::load_from_memory(&jpeg).unwrap().width(), 16);
    }

    #[test]
    fn rgba_to_rgb_drops_alpha_in_place() {
        let rgba = vec![1, 2, 3, 9, 4, 5, 6, 9, 7, 8, 9, 9];
        let cap = rgba.capacity();
        let rgb = rgba_to_rgb(rgba);
        assert_eq!(rgb, [1, 2, 3, 4, 5, 6, 7, 8, 9]);
        assert_eq!(rgb.capacity(), cap, "no second buffer is allocated");
        assert!(rgba_to_rgb(Vec::new()).is_empty());
    }
}

// ---------- CJK line breaking ----------

#[test]
fn break_tokens_splits_after_spaces_and_between_cjk_characters() {
    assert_eq!(break_tokens("the quick  fox"), ["the ", "quick  ", "fox"]);
    assert_eq!(break_tokens("中文文本"), ["中", "文", "文", "本"]);
    assert_eq!(break_tokens("中文PDF编辑"), ["中", "文", "PDF", "编", "辑"]);
    assert_eq!(break_tokens(""), [""]);
    assert_eq!(break_tokens("  "), ["  "]);
}

#[test]
fn break_tokens_keeps_closing_marks_off_the_start_of_a_line() {
    // 。 and 」 stay with the character before them; 「 stays with the one after it.
    assert_eq!(break_tokens("字。好"), ["字。", "好"]);
    assert_eq!(break_tokens("说「好」吧"), ["说", "「好」", "吧"]);
    assert_eq!(break_tokens("ちょっと"), ["ちょっ", "と"]);
}

#[test]
fn wraps_cjk_text_without_spaces() {
    let lines = layout("中文文本可以换行。好", Some(4.0), 0.0, &mut mono);
    let texts: Vec<_> = lines.iter().map(|l| l.text.as_str()).collect();
    assert_eq!(texts, ["中文文本", "可以换", "行。好"]);
    // Offsets are byte offsets into the input, so the UI can map them back.
    let text = "中文文本可以换行。好";
    assert_eq!(line_starts_in_chars(text, &lines), [0, 4, 7]);
}

#[test]
fn reads_back_compares_characters_and_spacing() {
    assert!(reads_back("Việt Nam", "Việt Nam"));
    // A font's space may read back as a no-break space.
    assert!(reads_back("Việt Nam", "Việt\u{a0}Nam"));
    assert!(reads_back("中文", "中文"));
    assert!(!reads_back("Việt Nam", "ViệtNam"), "the space is missing");
    assert!(!reads_back("QZ", "Q"), "a character is missing");
    assert!(!reads_back("QZ", "QX"));
    assert!(reads_back("", ""));
}

// ---------- equations ----------

#[test]
fn equation_parts_split_at_the_part_command_only() {
    // A coordinate of 4.0 is a number, not the part command.
    let cmds = [0.0, 4.0, 4.0, 1.0, 1.0, 4.0, 3.0, 4.0, 0.0, 0.0, 0.0, 2.0, 1.0, 1.0, 2.0, 2.0, 3.0, 3.0, 3.0];
    let parts = equation_parts(&cmds);
    assert_eq!(parts.len(), 2);
    assert_eq!(parts[0], vec![(0, &[4.0, 4.0][..]), (1, &[1.0, 4.0][..]), (3, &[][..])]);
    assert_eq!(parts[1][1], (2, &[1.0, 1.0, 2.0, 2.0, 3.0, 3.0][..]));
    // Cut short: what is complete.
    assert_eq!(equation_parts(&[0.0, 1.0, 2.0, 1.0, 5.0])[0], vec![(0, &[1.0, 2.0][..])]);
    assert_eq!(equation_parts(&[]), vec![Vec::new()]);
}

#[test]
fn latex_round_trips_through_its_ascii_form() {
    for latex in [r"\frac{a}{b}", r"x^2 % a comment", "\\text{café} ∑", "", "100%"] {
        let enc = encode_latex(latex);
        assert!(enc.bytes().all(|b| b.is_ascii() && !b.is_ascii_control()), "{enc}");
        assert_eq!(decode_latex(&enc).as_deref(), Some(latex));
    }
    assert_eq!(encode_latex("a%b"), "a%25b");
    assert_eq!(decode_latex("%2"), None);
    assert_eq!(decode_latex("%zz"), None);
    assert_eq!(decode_latex("%FF"), None, "not UTF-8");
}

mod kept_lines {
    use super::*;
    use crate::protocol::{Origin, ParaLine};

    fn mono(s: &str) -> f32 {
        s.chars().count() as f32
    }

    /// A paragraph with lines starting at `starts`, 14 pt apart from baseline 100.
    fn origin(text: &str, starts: &[u32]) -> Origin {
        Origin {
            text: text.into(),
            lines: starts
                .iter()
                .enumerate()
                .map(|(i, &start)| ParaLine { start, baseline: 100.0 + 14.0 * i as f32, objects: vec![i as u32], runs: vec![] })
                .collect(),
            x: 72.0,
            baseline: 100.0,
            width: Some(200.0),
            font: FontSpec { family: "Helvetica".into(), bold: false, italic: false },
            size: 12.0,
            color: [0, 0, 0],
            line_height: 1.2,
            align: Align::Left,
            indent: 0.0,
            h_scale: 1.0,
        }
    }

    fn block_of(o: &Origin) -> TextBlock {
        TextBlock {
            id: "b".into(),
            x: o.x,
            baseline: o.baseline,
            width: o.width,
            text: o.text.clone(),
            font: o.font.clone(),
            size: o.size,
            color: o.color,
            line_height: o.line_height,
            align: o.align,
            indent: o.indent,
            h_scale: o.h_scale,
            continues: false,
            source: None,
            math: Vec::new(),
            origin: Some(o.clone()),
            no_wrap: false,
        }
    }

    // "aaa bbb ccc": three lines, at characters 0, 4 and 8.
    fn three() -> Origin {
        origin("aaa bbb ccc", &[0, 4, 8])
    }

    #[test]
    fn lines_before_the_first_change_are_whole() {
        let o = three();
        // A change in the last line: two lines stay, the rest starts at "ccc".
        let s = split_at_change(&o, "aaa bbb cXc").unwrap();
        assert_eq!((s.lead, s.rest, s.rest_char), (2, 8, 8));
        assert_eq!((s.tail_from, s.longer), (10, 0));
        // Typed right at the start of a line: the line before it is whole.
        assert_eq!(split_at_change(&o, "aaa Xbbb ccc").unwrap().lead, 1);
        // Typed onto the end of a line's last word: that line changed.
        assert_eq!(split_at_change(&o, "aaaX bbb ccc").unwrap().lead, 0);
        // The space between two lines taken out: the first changed too.
        assert_eq!(split_at_change(&o, "aaabbb ccc").unwrap().lead, 0);
    }

    #[test]
    fn the_last_line_is_whole_only_when_nothing_changed() {
        let o = three();
        let same = split_at_change(&o, "aaa bbb ccc").unwrap();
        assert_eq!((same.lead, same.rest, same.tail_from), (3, 11, 11));
        // Text added after the end carries on the last line.
        let more = split_at_change(&o, "aaa bbb ccc ddd").unwrap();
        assert_eq!((more.lead, more.rest_char, more.longer), (2, 8, 4));
        // Text cut off the end.
        assert_eq!(split_at_change(&o, "aaa bbb").unwrap().lead, 1);
        assert_eq!(split_at_change(&o, "aaa bbb ").unwrap().lead, 2);
    }

    #[test]
    fn offsets_are_characters_and_the_rest_is_bytes() {
        let o = origin("ééé bbb", &[0, 4]);
        let s = split_at_change(&o, "ééé bXb").unwrap();
        assert_eq!((s.lead, s.rest_char, s.rest), (1, 4, 7));
        assert_eq!(&"ééé bXb"[s.rest..], "bXb");
    }

    #[test]
    fn line_starts_that_are_no_paragraphs_are_refused() {
        assert!(split_at_change(&origin("abc", &[]), "abc").is_none());
        assert!(split_at_change(&origin("abc def", &[1, 4]), "abc").is_none());
        assert!(split_at_change(&origin("abc def", &[0, 4, 4]), "abc").is_none());
        assert!(split_at_change(&origin("abc def", &[0, 9]), "abc").is_none());
    }

    #[test]
    fn the_tail_is_what_both_texts_end_with_after_the_change() {
        let o = three();
        // The same letter before and after the typed one is counted once.
        let s = split_at_change(&o, "aaa bbbb ccc").unwrap();
        assert_eq!((s.lead, s.tail_from, s.longer), (1, 8, 1));
        // A whole line cut: the tail starts right where the lead ends.
        let cut = split_at_change(&o, "aaa ccc").unwrap();
        assert_eq!((cut.lead, cut.rest_char, cut.tail_from, cut.longer), (1, 4, 4, -4));
    }

    #[test]
    fn text_that_comes_back_to_an_original_line_start_keeps_the_lines_from_there() {
        let o = three();
        // Words added inside the second line, which now takes two lines; the third
        // original line starts where a new line does.
        let typed = "aaa bb XXX b ccc";
        let s = split_at_change(&o, typed).unwrap();
        assert_eq!((s.lead, s.tail_from, s.longer), (1, 11, 5));
        // The rest laid out: lines at characters 4 ("bb"), 7 ("XXX b"), 13 ("ccc").
        assert_eq!(rejoins(&o, &s, &[4, 7, 13]), Some((2, 2)));
        // Broken as "bb XXX b" / "ccc": it meets a line sooner.
        assert_eq!(rejoins(&o, &s, &[4, 13]), Some((1, 2)));
        // "bb" / "XXX b ccc" never meets.
        assert_eq!(rejoins(&o, &s, &[4, 7]), None);
        // A line start in the unchanged end that was no line start before.
        assert_eq!(rejoins(&o, &s, &[4, 12]), None);
        // A line start inside the changed text is no meeting point.
        assert_eq!(rejoins(&o, &s, &[4, 9]), None);
    }

    #[test]
    fn a_cut_line_brings_the_lines_after_it_up() {
        let o = three();
        let s = split_at_change(&o, "aaa ccc").unwrap();
        // The rest ("ccc") starts where the original third line did: nothing is
        // drawn, and that line moves up to the second's place.
        assert_eq!(rejoins(&o, &s, &[4]), Some((0, 2)));
        // Nothing changed at all: there is no rest to come back.
        let same = split_at_change(&o, "aaa bbb ccc").unwrap();
        assert_eq!(rejoins(&o, &same, &[]), None);
    }

    #[test]
    fn a_meeting_point_before_the_lead_or_before_the_text_is_none() {
        let o = three();
        // Much shorter text: an offset that would fall before the original's start.
        let s = Split { same: 0, lead: 1, rest: 0, rest_char: 0, tail_from: 0, longer: 9, old: vec![] };
        assert_eq!(rejoins(&o, &s, &[4]), None);
        // It lands on a line that is already part of the lead.
        let s = Split { same: 0, lead: 2, rest: 0, rest_char: 0, tail_from: 0, longer: 0, old: vec![] };
        assert_eq!(rejoins(&o, &s, &[4]), None);
        assert_eq!(rejoins(&o, &s, &[8]), Some((0, 2)));
    }

    /// `old_chars` for two texts, as the old text's characters ("." for none).
    fn styled_as(old: &str, new: &str) -> String {
        let o = origin(old, &[0]);
        let s = split_at_change(&o, new).unwrap();
        let chars: Vec<char> = old.chars().collect();
        (0..new.chars().count()).map(|c| s.was(c).map_or('.', |k| chars[k])).collect()
    }

    #[test]
    fn unchanged_characters_are_themselves_and_typed_ones_go_with_the_one_before_or_what_they_replace() {
        // Nothing changed.
        assert_eq!(styled_as("abc", "abc"), "abc");
        // Typed in the middle: like the character before.
        assert_eq!(styled_as("abcd", "abXYcd"), "abbbcd");
        // Typed at the very start: like the first character after.
        assert_eq!(styled_as("abc", "XYabc"), "aaabc");
        // Typed at the end.
        assert_eq!(styled_as("abc", "abcXY"), "abccc");
        // Cut.
        assert_eq!(styled_as("abcdef", "abef"), "abef");
        // Two changes apart, each typed over a letter: each stands for the one it
        // replaced, and what is between them is still itself.
        assert_eq!(styled_as("one two three", "onX two thrXe"), "one two three");
        // A word swapped for another: the letters they share stay, the rest stand for
        // the ones cut where they were typed.
        assert_eq!(styled_as("a red b", "a blue b"), "a rrre b");
        // A superscript typed over ("Author²," to "Author³,") is still the superscript.
        assert_eq!(styled_as("Author2, and", "Author3, and"), "Author2, and");
        // One for one, the last cut one for any more; fewer take the first ones.
        assert_eq!(styled_as("x ABC y", "x 12345 y"), "x ABCCC y");
        assert_eq!(styled_as("x ABC y", "x 1 y"), "x A y");
        // A space cut with a word is not what the word typed in its place stands for.
        assert_eq!(styled_as("ab cd", "abX"), "abc");
        // A word typed after a space takes the look of the text after it.
        assert_eq!(styled_as("ab cd", "ab XY cd"), "ab ccccd");
        // Everything typed over: it stands for what it replaced.
        assert_eq!(styled_as("abc", "XYZ"), "abc");
        assert_eq!(styled_as("abc", ""), "");
    }

    #[test]
    fn texts_too_long_to_match_count_as_typed_between_their_common_ends() {
        let old: Vec<char> = "a".repeat(3000).chars().collect();
        let new: Vec<char> = "b".repeat(3000).chars().collect();
        // 9 million cells: not matched; everything after the common start stands for
        // the character it is in place of.
        let mut o = vec!['x'];
        o.extend(&old);
        let mut n = vec!['x'];
        n.extend(&new);
        let is = old_chars(&o, &n, 1, 0);
        assert!(is.iter().enumerate().all(|(k, i)| *i == Some(k)));
        // Within the limit, repeated characters match in order.
        let is = old_chars(&['a', 'a', 'a'], &['a', 'a'], 0, 0);
        assert_eq!(is, [Some(0), Some(1)]);
    }

    #[test]
    fn only_a_block_with_the_paragraphs_width_and_style_can_keep_its_lines() {
        let o = three();
        let b = block_of(&o);
        assert_eq!(moved_only(&b, &o), Some((0.0, 0.0)));
        // Dragged: the lines go with it.
        assert_eq!(moved_only(&TextBlock { x: 82.0, baseline: 95.5, ..b.clone() }, &o), Some((10.0, -4.5)));
        let changed = [
            TextBlock { size: 11.0, ..b.clone() },
            TextBlock { width: Some(180.0), ..b.clone() },
            TextBlock { width: None, ..b.clone() },
            TextBlock { color: [1, 0, 0], ..b.clone() },
            TextBlock { align: Align::Justify, ..b.clone() },
            TextBlock { line_height: 1.5, ..b.clone() },
            TextBlock { indent: 10.0, ..b.clone() },
            TextBlock { h_scale: 0.95, ..b.clone() },
            TextBlock { font: FontSpec { bold: true, ..o.font.clone() }, ..b.clone() },
        ];
        for c in &changed {
            assert_eq!(moved_only(c, &o), None, "{c:?}");
        }
        // A line that does not wrap, on both sides.
        let single = Origin { width: None, ..o.clone() };
        assert!(moved_only(&TextBlock { width: None, ..b.clone() }, &single).is_some());
        assert!(moved_only(&b, &single).is_none());
    }

    #[test]
    fn text_that_carries_on_has_no_first_line_indent() {
        let texts = |lines: Vec<LaidLine>| lines.into_iter().map(|l| l.text).collect::<Vec<_>>();
        // Indented by 4 in a box of 10: "aaa bbb" does not fit the first line.
        assert_eq!(texts(layout_from("aaa bbb ccc", Some(10.0), 4.0, false, &mut |_, s| mono(s))), ["aaa", "bbb ccc"]);
        assert_eq!(texts(layout_from("aaa bbb ccc", Some(10.0), 4.0, true, &mut |_, s| mono(s))), ["aaa bbb", "ccc"]);
        // A new paragraph inside it is indented as ever.
        assert_eq!(texts(layout_from("aaa bbb\nccc ddd eee", Some(10.0), 4.0, true, &mut |_, s| mono(s))), ["aaa bbb", "ccc", "ddd eee"]);
    }
}

#[test]
fn a_subset_tag_is_not_part_of_a_fonts_name() {
    assert_eq!(base_font_name("ABCDEF+Times-Roman"), "Times-Roman");
    assert_eq!(base_font_name("Times-Roman"), "Times-Roman");
    // Six capitals and a plus, nothing else, make a tag.
    assert_eq!(base_font_name("ABCDE+Times"), "ABCDE+Times");
    assert_eq!(base_font_name("abcdef+Times"), "abcdef+Times");
    assert_eq!(base_font_name("ABCDEF+A+B"), "A+B");
    assert_eq!(base_font_name(""), "");
}

#[test]
fn a_stand_in_font_is_scaled_to_the_originals_letter_height() {
    // The middle ratio of the letters compared.
    // (1.057, 1.06 and 1.101: the middle one.)
    assert_eq!(height_scale(&[(0.74, 0.70), (0.53, 0.50), (0.76, 0.69)]), 0.53 / 0.50);
    // Within 2%: left alone.
    assert_eq!(height_scale(&[(0.70, 0.71), (0.50, 0.50)]), 1.0);
    // Never by more than a tenth either way.
    assert_eq!(height_scale(&[(1.0, 0.5)]), 1.1);
    assert_eq!(height_scale(&[(0.5, 1.0)]), 0.9);
    // Nothing to compare, or letters with no height.
    assert_eq!(height_scale(&[]), 1.0);
    assert_eq!(height_scale(&[(0.0, 0.5), (0.5, 0.0)]), 1.0);
}
