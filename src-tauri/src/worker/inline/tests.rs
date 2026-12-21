//! Unit tests for `worker/inline.rs`. The cases of `spans` are the ones
//! `src/lib/inlineMath.test.ts` checks the UI's copy of the rule with.

use super::*;

fn latex(text: &str) -> Vec<&str> {
    spans(text).into_iter().map(|s| s.latex).collect()
}

#[test]
fn dollars_around_latex_are_mathematics() {
    assert_eq!(latex("the scope and $q_t^{final}$ is sent"), ["q_t^{final}"]);
    assert_eq!(latex("$x$ and $y_1 + y_2$."), ["x", "y_1 + y_2"]);
    assert_eq!(latex("($a$)"), ["a"]);
    let s = spans("é $x$");
    assert_eq!((s[0].start, s[0].end), (3, 6));
}

#[test]
fn prices_and_lone_dollars_are_text() {
    for t in ["costs $5 and $6", "$ 5$", "$5 $", "a $ b $ c", "$$", "$", "pay $5 or 10$50", "", "one $x\nnext$ line"] {
        assert!(spans(t).is_empty(), "{t}");
    }
    // An escaped dollar neither opens nor closes.
    assert!(spans(r"\$5 and 6$").is_empty());
    assert_eq!(latex(r"$a\$b$"), [r"a\$b"]);
    // An opener with no closer is skipped; a later pair still counts.
    assert_eq!(latex("$5 then $x$"), ["5 then $x"]);
    assert_eq!(latex("$ then $x$"), ["x"]);
}

#[test]
fn a_long_line_of_openers_is_scanned_once() {
    // As long as a block's text may be, every `$` an opener and none a closer:
    // each must not look through the rest of the line again.
    let text = "$a ".repeat(crate::protocol::MAX_TEXT_CHARS / 3);
    let started = std::time::Instant::now();
    assert!(spans(&text).is_empty());
    assert!(started.elapsed() < std::time::Duration::from_secs(2), "{:?}", started.elapsed());
    // The next line is still looked at.
    assert_eq!(latex("$a $b $c\nthen $x$"), ["x"]);
}

#[test]
fn prose_leaves_the_mathematics_out() {
    assert_eq!(prose("and $q_t$ is $x$."), "and  is .");
    assert_eq!(prose("no maths"), "no maths");
}

#[test]
fn prepared_text_has_one_character_for_each_piece_it_was_given() {
    let p = prepare("é $x$ and $y$ end", &["x", "y"]);
    assert_eq!(p.text, "é \u{E000} and \u{E001} end");
    assert_eq!(p.math, [0, 1]);
    // Offsets map back to the original text: after "é " and its "$x$", and at the end.
    assert_eq!(p.original(0), 0);
    assert_eq!(p.original(3), 3);
    assert_eq!(p.original(6), 6);
    assert_eq!(p.original(p.text.len()), "é $x$ and $y$ end".len());
    assert_eq!(&"é $x$ and $y$ end"[p.original(11)..], "$y$ end");
    // Longer LaTeX: what follows its one character is further on in the original.
    let p = prepare("$a+b$ c $d$ e", &["a+b", "d"]);
    assert_eq!(p.text, "\u{E000} c \u{E001} e");
    assert_eq!(&"$a+b$ c $d$ e"[p.original(3)..], " c $d$ e");
    assert_eq!(&"$a+b$ c $d$ e"[p.original(9)..], " e");
}

#[test]
fn a_span_without_its_outlines_stays_text() {
    // The UI could not typeset the first; the second is matched by its LaTeX.
    let p = prepare(r"$\frac{$ and $y$", &["y"]);
    assert_eq!(p.text, "$\\frac{$ and \u{E000}");
    assert_eq!(p.math, [0]);
    // Outlines for LaTeX that is not in the text are not used.
    let p = prepare("$x$", &["z"]);
    assert_eq!((p.text.as_str(), p.math.len()), ("$x$", 0));
    // They are taken in order: the second "x" is not the first piece again.
    assert_eq!(prepare("$x$ $x$", &["x"]).text, "\u{E000} $x$");
    assert_eq!(prepare("plain", &[]).text, "plain");
}

#[test]
fn stand_in_characters_in_the_text_are_not_mathematics() {
    let p = prepare("a\u{E000}b $x$", &["x"]);
    assert_eq!(p.text, "a\u{FFFD}b \u{E000}");
    assert_eq!(stands_for('\u{E000}'), Some(0));
    assert_eq!(stands_for('\u{E03F}'), Some(63));
    assert_eq!(stands_for('\u{E040}'), None);
    assert_eq!(stands_for('a'), None);
}

#[test]
fn only_so_many_pieces_are_mathematics() {
    let text = "$x$ ".repeat(MAX_INLINE + 2);
    let all = vec!["x"; MAX_INLINE + 2];
    let p = prepare(&text, &all);
    assert_eq!(p.math.len(), MAX_INLINE);
    assert!(p.text.trim_end().ends_with("$x$ $x$"));
}

#[test]
fn a_line_is_text_and_mathematics_in_order() {
    assert_eq!(pieces("a \u{E001}, b\u{E000}"), [Piece::Text("a "), Piece::Math(1), Piece::Text(", b"), Piece::Math(0)]);
    assert_eq!(pieces("\u{E000}"), [Piece::Math(0)]);
    assert!(pieces("").is_empty());
    // Text by its characters (1 each here), mathematics by its own width.
    let mut text = |s: &str| s.chars().count() as f32;
    assert_eq!(measure("ab\u{E000}c\u{E001}", &[10.0, 20.0], &mut text), 33.0);
    assert_eq!(measure("\u{E005}", &[10.0], &mut text), 0.0);
}
