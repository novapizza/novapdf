use super::*;
use crate::protocol::FontSpec;
use crate::worker::extract::build_lines;

const S: f32 = 10.02;
const SCRIPT: f32 = 7.02;

/// A glyph `w` wide at `x`, on `baseline`, rising `h` above it.
fn g(ch: char, style: Style, x: f32, w: f32, baseline: f32, h: f32, size: f32) -> Glyph {
    Glyph { ch, style, x0: x, y0: baseline - h, x1: x + w, y1: baseline, baseline, size }
}

/// Italic math letters, Word style (𝑥 is U+1D465).
fn it(ch: char, x: f32, baseline: f32, size: f32) -> Glyph {
    g(ch, Style::Upright, x, 0.55 * size, baseline, 0.7 * size, size)
}

fn sym(ch: char, x: f32, baseline: f32, size: f32) -> Glyph {
    g(ch, Style::Upright, x, 0.6 * size, baseline - 0.1 * size, 0.5 * size, size).with_baseline(baseline)
}

impl Glyph {
    fn with_baseline(mut self, b: f32) -> Self {
        self.baseline = b;
        self
    }
}

fn bar(index: u32, x0: f32, x1: f32, y: f32) -> Bar {
    Bar { index, x0, y0: y - 0.3, x1, y1: y + 0.3 }
}

fn latex(glyphs: &[Glyph], bars: &[Bar]) -> String {
    rebuild(glyphs, bars).expect("rebuilt").latex
}

#[test]
fn math_fonts_are_told_by_name() {
    assert!(is_math_font("ABCDEF+CambriaMath"));
    assert!(is_math_font("STIXTwoMath-Regular"));
    assert!(is_math_font("LMMathItalic10-Regular"));
    assert!(is_math_font("CMMI10"));
    assert!(is_math_font("XYZABC+CMSY7"));
    assert!(!is_math_font("TimesNewRoman"));
    assert!(!is_math_font("CMR10"));
    assert!(!is_math_font("ABCDEF+Calibri"));
}

#[test]
fn letter_styles_follow_the_font() {
    // Cambria Math's ASCII letters are upright: its italics have their own code points.
    assert_eq!(style_of("ABCDEF+CambriaMath", false), Style::Upright);
    assert_eq!(style_of("CMMI10", false), Style::Italic);
    assert_eq!(style_of("TimesNewRoman", false), Style::Text);
    assert_eq!(style_of("TimesNewRoman,Italic", true), Style::Italic);
}

#[test]
fn math_alphabets_decode_to_letters_and_styles() {
    assert_eq!(math_alnum('𝑥'), Some(('x', Variant::Italic)));
    assert_eq!(math_alnum('𝐁'), Some(('B', Variant::Bold)));
    assert_eq!(math_alnum('𝜆'), Some(('λ', Variant::Italic)));
    assert_eq!(math_alnum('𝚺'), Some(('Σ', Variant::Bold)));
    assert_eq!(math_alnum('𝟏'), Some(('1', Variant::Bold)));
    assert_eq!(math_alnum('𝟙'), Some(('1', Variant::DoubleStruck)));
    assert_eq!(math_alnum('ℎ'), Some(('h', Variant::Italic)));
    assert_eq!(math_alnum('ℛ'), Some(('R', Variant::Script)));
    assert_eq!(math_alnum('ℝ'), Some(('R', Variant::DoubleStruck)));
    assert_eq!(math_alnum('𝒜'), Some(('A', Variant::Script)));
    assert_eq!(math_alnum('𝚤'), Some(('ı', Variant::Italic)));
    assert_eq!(math_alnum('x'), None);

    assert_eq!(styled('R', Variant::DoubleStruck), "\\mathbb{R}");
    assert_eq!(styled('x', Variant::Italic), "x");
    assert_eq!(styled('v', Variant::Bold), "\\mathbf{v}");
    assert_eq!(styled('α', Variant::Bold), "\\boldsymbol{\\alpha}");
    assert_eq!(styled('ı', Variant::Italic), "\\imath");
    assert_eq!(styled('A', Variant::Script), "\\mathcal{A}");
    assert_eq!(styled('g', Variant::Fraktur), "\\mathfrak{g}");
    assert_eq!(styled('t', Variant::Mono), "\\mathtt{t}");
    assert_eq!(styled('x', Variant::SansItalic), "\\mathsf{x}");
    assert_eq!(styled('X', Variant::SansBold), "\\boldsymbol{\\mathsf{X}}");
    assert_eq!(styled('X', Variant::BoldScript), "\\boldsymbol{\\mathcal{X}}");
    assert_eq!(styled('X', Variant::BoldFraktur), "\\boldsymbol{\\mathfrak{X}}");
    assert_eq!(styled('∇', Variant::Bold), "\\boldsymbol{\\nabla}");
}

#[test]
fn characters_map_to_latex() {
    assert_eq!(char_tok('Σ', Style::Upright).tex, "\\Sigma");
    assert_eq!(char_tok('ε', Style::Upright).tex, "\\varepsilon");
    assert_eq!(char_tok('Α', Style::Upright).tex, "\\mathrm{A}");
    assert_eq!(char_tok('∈', Style::Upright).kind, Kind::Rel);
    assert_eq!(char_tok('{', Style::Upright).tex, "\\{");
    assert_eq!(char_tok('⟨', Style::Upright).kind, Kind::Open);
    assert_eq!(char_tok('−', Style::Upright).kind, Kind::Bin);
    assert_eq!(char_tok('∑', Style::Upright).kind, Kind::Op);
    assert_eq!(char_tok('a', Style::Upright).tex, "\\mathrm{a}");
    assert_eq!(char_tok('a', Style::Italic).tex, "a");
    assert_eq!(char_tok('a', Style::Text).text, Some('a'));
    assert_eq!(char_tok('-', Style::Text).text, Some('-'));
    assert_eq!(char_tok('-', Style::Upright).text, None);
    assert_eq!(char_tok('7', Style::Text).text, Some('7'));
    // What LaTeX has no symbol for is marked, for the user to fix.
    assert_eq!(char_tok('\u{FFFD}', Style::Upright).tex, "?");
    assert_eq!(char_tok('中', Style::Upright).tex, "?");
}

/// ST-EX = 1/|B_ST| ∑_{i∈B_ST} EX_i, as the TrustedSQL paper draws it (Word, Cambria
/// Math, positions from the file): ST-EX in Times, a bar under the numerator, the
/// limits a line under the ∑ and their own subscript set smaller again.
fn st_ex() -> (Vec<Glyph>, Vec<Bar>) {
    let mut gs = Vec::new();
    for (k, c) in "ST-EX".chars().enumerate() {
        gs.push(g(c, Style::Text, 385.9 + 5.7 * k as f32, 5.6, 468.1, 6.8, S));
    }
    gs.push(sym('=', 416.8, 468.1, S));
    gs.push(g('1', Style::Upright, 434.9, 5.0, 460.5, 6.8, S));
    gs.push(g('|', Style::Upright, 427.4, 1.2, 476.9, 10.0, S).with_baseline(474.4));
    gs.push(it('𝐵', 430.0, 474.4, S));
    gs.push(it('𝑆', 436.3, 476.8, SCRIPT));
    gs.push(it('𝑇', 438.4, 476.8, SCRIPT));
    gs.push(g('|', Style::Upright, 446.0, 1.2, 476.9, 10.0, S).with_baseline(474.4));
    gs.push(Glyph { ch: '∑', style: Style::Upright, x0: 453.4, y0: 458.6, x1: 462.2, y1: 472.6, baseline: 468.1, size: S });
    gs.push(it('𝐸', 463.0, 468.1, S));
    gs.push(it('𝑋', 469.5, 468.1, S));
    gs.push(it('𝑖', 484.1, 470.1, SCRIPT));
    gs.push(it('𝑖', 449.9, 480.8, SCRIPT));
    gs.push(sym('∈', 452.8, 480.8, SCRIPT));
    gs.push(it('𝐵', 457.8, 480.8, SCRIPT));
    gs.push(it('𝑆', 461.6, 482.3, 6.0));
    gs.push(it('𝑇', 465.4, 482.3, 6.0));
    (gs, vec![bar(7, 427.2, 448.2, 465.2)])
}

#[test]
fn rebuilds_a_fraction_and_a_sum_with_limits() {
    let (gs, bars) = st_ex();
    let r = rebuild(&gs, &bars).unwrap();
    assert_eq!(r.latex, "\\text{ST-EX} = \\frac{1}{|B_{ST}|} \\sum_{i \\in B_{ST}} EX_i");
    assert_eq!(r.bars, vec![7]);
    assert_eq!(r.baseline, 468.1);
    assert_eq!(r.size, S);
}

#[test]
fn rebuilds_scripts_and_upright_words() {
    // Y_t = TrustedSQL(S_t) = ⟨d_t, q_t^final⟩,
    let mut gs = vec![it('𝑌', 351.1, 321.1, S), it('𝑡', 355.6, 323.1, SCRIPT), sym('=', 361.9, 321.1, S)];
    for (k, c) in "TrustedSQL".chars().enumerate() {
        gs.push(g(c, Style::Upright, 370.0 + 5.0 * k as f32, 5.0, 321.1, 7.0, S));
    }
    gs.push(g('(', Style::Upright, 422.8, 3.0, 323.3, 9.0, S).with_baseline(321.1));
    gs.push(it('𝑆', 426.0, 321.1, S));
    gs.push(it('𝑡', 431.8, 323.1, SCRIPT));
    gs.push(g(')', Style::Upright, 435.5, 3.0, 323.3, 9.0, S).with_baseline(321.1));
    gs.push(sym('=', 442.4, 321.1, S));
    gs.push(g('⟨', Style::Upright, 450.0, 3.0, 323.3, 9.0, S).with_baseline(321.1));
    gs.push(it('𝑑', 453.5, 321.1, S));
    gs.push(it('𝑡', 462.1, 323.1, SCRIPT));
    gs.push(sym(',', 465.7, 321.1, S));
    gs.push(it('𝑞', 469.2, 321.1, S));
    gs.push(it('𝑡', 474.6, 323.2, SCRIPT));
    for (k, c) in "final".chars().enumerate() {
        gs.push(g(c, Style::Upright, 475.1 + 3.0 * k as f32, 3.0, 317.3, 5.0, SCRIPT));
    }
    gs.push(g('⟩', Style::Upright, 516.3, 3.0, 323.3, 9.0, S).with_baseline(321.1));
    gs.push(sym(',', 519.9, 321.1, S));
    assert_eq!(
        latex(&gs, &[]),
        "Y_t = \\mathrm{TrustedSQL}(S_t) = \\langle d_t, q_t^{\\mathrm{final}}\\rangle,"
    );
}

#[test]
fn set_braces_and_function_names() {
    // d_t ∈ {ALLOW, DENY}.
    let mut gs = vec![it('𝑑', 0.0, 20.0, S), it('𝑡', 5.8, 22.0, SCRIPT), sym('∈', 12.0, 20.0, S), sym('{', 21.0, 20.0, S)];
    let mut x = 26.0;
    for c in "ALLOW".chars() {
        gs.push(g(c, Style::Upright, x, 6.0, 20.0, 7.0, S));
        x += 6.0;
    }
    gs.push(sym(',', x, 20.0, S));
    x += 5.0;
    for c in "DENY".chars() {
        gs.push(g(c, Style::Upright, x, 6.0, 20.0, 7.0, S));
        x += 6.0;
    }
    gs.push(sym('}', x, 20.0, S));
    gs.push(sym('.', x + 5.0, 20.0, S));
    assert_eq!(latex(&gs, &[]), "d_t \\in \\{\\mathrm{ALLOW}, \\mathrm{DENY}\\}.");

    // max x: an upright run LaTeX has an operator for.
    let gs = vec![
        g('m', Style::Upright, 0.0, 6.0, 20.0, 5.0, S),
        g('a', Style::Upright, 6.0, 5.0, 20.0, 5.0, S),
        g('x', Style::Upright, 11.0, 5.0, 20.0, 5.0, S),
        it('𝑥', 20.0, 20.0, S),
    ];
    assert_eq!(latex(&gs, &[]), "\\max x");
}

#[test]
fn tall_brackets_pair_as_left_and_right() {
    let gs = vec![
        Glyph { ch: '(', style: Style::Upright, x0: 0.0, y0: 0.0, x1: 4.0, y1: 30.0, baseline: 20.0, size: S },
        g('1', Style::Upright, 6.0, 5.0, 10.0, 7.0, S),
        g('2', Style::Upright, 6.0, 5.0, 28.0, 7.0, S),
        Glyph { ch: ')', style: Style::Upright, x0: 13.0, y0: 0.0, x1: 17.0, y1: 30.0, baseline: 20.0, size: S },
    ];
    assert_eq!(latex(&gs, &[bar(3, 5.0, 12.0, 17.5)]), "\\left(\\frac{1}{2}\\right)");
    // Brackets of the text's own height stay plain.
    let gs = vec![sym('(', 0.0, 20.0, S), it('𝑥', 5.0, 20.0, S), sym(')', 11.0, 20.0, S)];
    assert_eq!(latex(&gs, &[]), "(x)");
}

#[test]
fn radicals_and_their_index() {
    let root = Glyph { ch: '√', style: Style::Upright, x0: 0.0, y0: 10.0, x1: 8.0, y1: 22.0, baseline: 20.0, size: S };
    let gs = vec![root.clone(), it('𝑥', 9.0, 20.0, S)];
    let r = rebuild(&gs, &[bar(5, 8.0, 16.0, 10.3)]).unwrap();
    assert_eq!(r.latex, "\\sqrt{x}");
    assert_eq!(r.bars, vec![5]);
    // A cube root's index sits small above the √'s left half.
    let gs = vec![root.clone(), it('𝑥', 9.0, 20.0, S), g('3', Style::Upright, 0.5, 3.0, 14.0, 4.0, SCRIPT)];
    assert_eq!(latex(&gs, &[bar(5, 8.0, 16.0, 10.3)]), "\\sqrt[3]{x}");
    // Without its bar a √ is a symbol.
    assert_eq!(latex(&[root], &[]), "\\surd");
}

#[test]
fn accents_wrap_the_letter_under_them() {
    let gs = vec![it('𝑥', 0.0, 20.0, S), g('ˆ', Style::Upright, 1.0, 4.0, 13.0, 2.0, S).with_baseline(20.0)];
    assert_eq!(latex(&gs, &[]), "\\hat{x}");
    let gs = vec![it('𝑣', 0.0, 20.0, S), g('\u{20D7}', Style::Upright, 0.5, 5.0, 13.0, 2.0, S).with_baseline(20.0)];
    assert_eq!(latex(&gs, &[]), "\\vec{v}");
}

#[test]
fn nested_fractions_and_primes() {
    // (a/b)/c: the wider bar is the outer fraction.
    let gs = vec![
        it('𝑎', 2.0, 0.0, S),
        it('𝑏', 2.0, 14.0, S),
        it('𝑐', 4.0, 30.0, S),
    ];
    let bars = [bar(1, 0.0, 12.0, 20.0), bar(2, 1.0, 9.0, 6.0)];
    let r = rebuild(&gs, &bars).unwrap();
    assert_eq!(r.latex, "\\frac{\\frac{a}{b}}{c}");
    assert_eq!(r.bars.len(), 2);
    // f′(x): a prime set as a superscript is an apostrophe.
    let gs = vec![it('𝑓', 0.0, 20.0, S), g('′', Style::Upright, 5.0, 2.0, 15.0, 3.0, SCRIPT), sym('(', 8.0, 20.0, S), it('𝑥', 11.0, 20.0, S), sym(')', 17.0, 20.0, S)];
    assert_eq!(latex(&gs, &[]), "f'(x)");
}

#[test]
fn signs_spacing_and_empty_bases() {
    // -x + y: a leading minus is a sign.
    let gs = vec![sym('−', 0.0, 20.0, S), it('𝑥', 6.0, 20.0, S), sym('+', 12.0, 20.0, S), it('𝑦', 18.0, 20.0, S)];
    assert_eq!(latex(&gs, &[]), "-x + y");
    // A script with nothing before it hangs on an empty base.
    let gs = vec![g('2', Style::Upright, 0.0, 3.0, 15.0, 4.0, SCRIPT), it('𝑥', 4.0, 20.0, S)];
    assert_eq!(latex(&gs, &[]), "{}^2x");
    // A command followed by a letter keeps a space.
    let gs = vec![sym('∀', 0.0, 20.0, S), it('𝑥', 6.0, 20.0, S)];
    assert_eq!(latex(&gs, &[]), "\\forall x");
    // Prose words with a gap: one \text with the space.
    let gs = vec![
        g('i', Style::Text, 0.0, 2.0, 20.0, 7.0, S),
        g('f', Style::Text, 2.0, 3.0, 20.0, 7.0, S),
        g('x', Style::Text, 10.0, 4.0, 20.0, 7.0, S),
    ];
    assert_eq!(latex(&gs, &[]), "\\text{if x}");
    // Lone prose digits are mathematics.
    let gs = vec![g('1', Style::Text, 0.0, 5.0, 20.0, 7.0, S), g(':', Style::Text, 5.0, 2.0, 20.0, 5.0, S)];
    assert_eq!(latex(&gs, &[]), "1:");
}

#[test]
fn nothing_to_rebuild() {
    assert_eq!(rebuild(&[], &[]), None);
    assert_eq!(rebuild(&[g(' ', Style::Upright, 0.0, 3.0, 20.0, 0.0, S)], &[]), None);
}

#[test]
fn only_thin_wide_rules_are_bars() {
    assert!(is_bar(0.0, 10.0, 20.0, 10.6));
    assert!(!is_bar(0.0, 10.0, 2.0, 10.4));
    assert!(!is_bar(0.0, 10.0, 20.0, 14.0));
    assert!(!is_bar(0.0, 10.0, f32::NAN, 10.5));
}

// ---------- telling equations from prose ----------

fn obj(index: u32, text: &str, font: &str, x: f32, baseline: f32, width: f32, size: f32) -> TextObj {
    TextObj {
        index,
        text: text.into(),
        ox: x,
        baseline,
        x0: x,
        y0: baseline - 0.9 * size,
        x1: x + width,
        y1: baseline + 0.25 * size,
        size,
        upright: true,
        invisible: false,
        transparent: false,
        watermark_mark: false,
        font_name: font.into(),
        font_spec: FontSpec { family: font.into(), bold: false, italic: false },
        font_flags: 0,
        color: [0, 0, 0],
    }
}

/// The objects of each group, by object index.
fn found(items: &[TextObj], bars: &[Bar]) -> Vec<Vec<u32>> {
    let lines = build_lines(items, &[]);
    find(&lines, items, bars)
        .into_iter()
        .map(|g| {
            let mut objs: Vec<u32> = g.iter().flat_map(|&l| lines[l].items.iter().map(|&i| items[i].index)).collect();
            objs.sort_unstable();
            objs
        })
        .collect()
}

const MATH: &str = "ABCDEF+CambriaMath";
const TIMES: &str = "TimesNewRoman";

#[test]
fn a_display_equation_leaves_the_prose_around_it() {
    let items = vec![
        obj(0, "corresponding reference results:", TIMES, 316.0, 437.9, 127.0, S),
        obj(1, "ST-EX", TIMES, 385.9, 468.1, 28.4, S),
        obj(2, " =", MATH, 414.3, 468.1, 10.1, S),
        obj(3, "1", MATH, 434.9, 460.5, 5.6, S),
        obj(4, "|𝐵", MATH, 427.2, 474.4, 9.8, S),
        obj(5, "𝑆𝑇", MATH, 436.3, 476.8, 3.8, SCRIPT),
        obj(6, "|", MATH, 445.1, 474.4, 3.1, S),
        obj(7, "∑𝐸𝑋", MATH, 453.2, 468.1, 31.4, S),
        obj(8, "𝑖", MATH, 484.1, 470.1, 2.5, SCRIPT),
        obj(9, "𝑖∈𝐵", MATH, 449.9, 480.8, 11.8, SCRIPT),
        obj(10, "𝑆𝑇", MATH, 461.6, 482.3, 7.9, 6.0),
        obj(11, "ST-EX evaluates result-level correctness rather than", TIMES, 316.0, 510.0, 243.0, S),
    ];
    let bars = [bar(20, 427.2, 448.2, 465.2)];
    assert_eq!(found(&items, &bars), vec![(1..=10).collect::<Vec<u32>>()]);
}

#[test]
fn inline_mathematics_stays_in_its_paragraph() {
    // "…within the permitted scope and 𝑞_t^final is a SELECT query": the raised
    // "final" and lowered "t" are all mathematics, but they sit in a line of prose.
    let items = vec![
        obj(0, "within the permitted scope and ", TIMES, 316.0, 405.2, 124.0, S),
        obj(1, "𝑞", MATH, 439.7, 405.2, 5.4, S),
        obj(2, "𝑡", MATH, 445.0, 407.3, 3.0, SCRIPT),
        obj(3, "final", MATH, 445.4, 401.5, 15.3, SCRIPT),
        obj(4, " is a SELECT query that", TIMES, 461.1, 405.2, 98.5, S),
    ];
    assert!(found(&items, &[]).is_empty());
    // One math letter in a short line of prose is prose.
    let items = vec![obj(0, "with ", TIMES, 0.0, 20.0, 20.0, S), obj(1, "𝐷.", MATH, 20.0, 20.0, 8.0, S)];
    assert!(found(&items, &[]).is_empty());
}

#[test]
fn lines_of_an_algorithm_are_separate_equations() {
    let items = vec![
        obj(0, "1: ", TIMES, 83.6, 139.9, 10.0, S),
        obj(1, "𝑝", MATH, 93.5, 139.9, 5.6, S),
        obj(2, "𝑡", MATH, 98.8, 142.0, 3.1, SCRIPT),
        obj(3, "← 𝑅𝑢𝑛(𝑥)", MATH, 104.9, 139.9, 60.0, S),
        obj(4, "2: ", TIMES, 83.6, 151.9, 10.0, S),
        obj(5, "𝑞", MATH, 93.5, 151.9, 5.6, S),
        obj(6, "𝑡", MATH, 98.8, 154.0, 3.1, SCRIPT),
        obj(7, "← 𝐺𝑒𝑛(𝑥)", MATH, 104.9, 151.9, 60.0, S),
    ];
    assert_eq!(found(&items, &[]), vec![vec![0, 1, 2, 3], vec![4, 5, 6, 7]]);
}

#[test]
fn a_step_that_calls_a_long_name_is_an_equation() {
    // "𝐶_t ← BuildResourceContract(𝑍_t, 𝑃, 𝑟)": more prose than mathematics, but
    // the prose is one name. Its subscripts are on its line (`attach_scripts`).
    let step = |i: u32, y: f32| {
        vec![
            obj(i, "𝐶", MATH, 93.4, y, 5.9, S),
            obj(i + 1, "𝑡", MATH, 99.3, y + 2.1, 3.1, SCRIPT),
            obj(i + 2, "←", MATH, 106.0, y, 8.4, S),
            obj(i + 3, "BuildResourceContract", TIMES, 117.2, y, 93.9, S),
            obj(i + 4, "(𝑍, 𝑃, 𝑟)", MATH, 211.1, y, 36.0, S),
        ]
    };
    assert_eq!(found(&step(0, 221.6), &[]), vec![vec![0, 1, 2, 3, 4]]);
    // A sentence with as much mathematics is not: its prose is several words.
    let items = vec![
        obj(0, "if the value of ", TIMES, 93.4, 221.6, 70.0, S),
        obj(1, "𝑍 =", MATH, 163.4, 221.6, 16.0, S),
        obj(2, " is false then", TIMES, 180.0, 221.6, 60.0, S),
    ];
    assert!(found(&items, &[]).is_empty());
}

#[test]
fn a_line_that_starts_with_a_relation_is_not_an_equation() {
    // "= ValidPolicyRefs(𝑍, 𝑟, 𝑃)": the second line of a formula whose first line
    // is prose.
    let items = vec![obj(0, "=", MATH, 93.4, 221.6, 6.0, S), obj(1, " ValidPolicyRefs", TIMES, 100.0, 221.6, 60.0, S), obj(2, "(𝑍, 𝑟, 𝑃)", MATH, 160.0, 221.6, 36.0, S)];
    assert!(found(&items, &[]).is_empty());
}

#[test]
fn steps_under_each_other_are_not_lines_of_a_sentence() {
    // Two steps that start level, the upper one prose with a variable. The lower
    // starts with its number, so it is no wrapped line of the upper.
    let items = vec![
        obj(0, "8: compute the evidence for ", TIMES, 65.5, 127.5, 120.0, S),
        obj(1, "𝑒", MATH, 185.5, 127.5, 5.0, S),
        obj(2, "9: ", TIMES, 65.5, 139.5, 10.0, S),
        obj(3, "𝑑 ← 𝐸𝑣𝑎𝑙𝑢𝑎𝑡𝑒(𝑒, 𝑐)", MATH, 75.6, 139.5, 110.0, S),
    ];
    assert_eq!(found(&items, &[]), vec![vec![2, 3]]);
    // Unnumbered, with the upper line reaching the right edge, it is the sentence's
    // wrapped end.
    let items = vec![
        obj(0, "where the evidence for it is ", TIMES, 65.5, 127.5, 120.0, S),
        obj(1, "𝑒", MATH, 185.5, 127.5, 5.0, S),
        obj(2, "𝑑 ← 𝐸𝑣𝑎𝑙𝑢𝑎𝑡𝑒(𝑒, 𝑐)", MATH, 65.5, 139.5, 110.0, S),
    ];
    assert!(found(&items, &[]).is_empty());
}

#[test]
fn a_table_border_is_not_a_fraction_bar() {
    // A limit at the foot of one cell and an equation at the head of the next,
    // with the row's border between them: far wider than either.
    let items = vec![
        obj(0, "∑𝑥", MATH, 130.0, 152.5, 15.0, S),
        obj(1, "𝑖=1", MATH, 130.9, 164.0, 11.0, SCRIPT),
        obj(2, "𝑙 = 𝑛", MATH, 125.0, 180.0, 25.0, S),
    ];
    let border = [bar(9, 90.0, 280.0, 168.3)];
    assert_eq!(found(&items, &border), vec![vec![0, 1], vec![2]]);
    // A bar of the lines' own width joins them.
    assert_eq!(found(&items, &[bar(9, 124.0, 151.0, 168.3)]), vec![vec![0, 1, 2]]);
}

#[test]
fn limits_join_their_operator_line() {
    // A limit line set well below the operator's baseline, and a bar between a
    // fraction's parts that do not otherwise touch.
    let items = vec![
        obj(0, "∑𝑥", MATH, 100.0, 100.0, 15.0, S),
        obj(1, "𝑖=1", MATH, 99.0, 113.0, 8.0, SCRIPT),
        obj(2, "𝑎", MATH, 200.0, 96.0, 6.0, S),
        obj(3, "𝑏", MATH, 200.0, 112.0, 6.0, S),
    ];
    let mut joined = found(&items, &[bar(9, 199.0, 207.0, 100.0)]);
    joined.sort();
    assert_eq!(joined, vec![vec![0, 1], vec![2, 3]]);
    // Without the bar the two letters are two lines, each too little for an equation.
    assert_eq!(found(&items, &[]), vec![vec![0, 1]]);
    // A line's subscripts just under the line above join only an operator's line.
    let items = vec![
        obj(0, "1: 𝑝←𝑅𝑢𝑛(𝑥)", MATH, 80.0, 100.0, 80.0, S),
        obj(1, "2: 𝑞", MATH, 80.0, 112.0, 20.0, S),
        obj(2, "𝑡", MATH, 100.0, 114.0, 3.0, SCRIPT),
    ];
    let mut groups = found(&items, &[]);
    groups.sort();
    assert_eq!(groups, vec![vec![0], vec![1, 2]]);

}

/// A text object with its tight box, as PDFium reports it.
fn tight(index: u32, text: &str, font: &str, ox: f32, baseline: f32, b: [f32; 4], size: f32) -> TextObj {
    TextObj { x0: b[0], y0: b[1], x1: b[2], y1: b[3], ox, ..obj(index, text, font, ox, baseline, b[2] - b[0], size) }
}

#[test]
fn the_papers_st_ex_equation_is_found() {
    // Page 22 of the TrustedSQL paper, as PDFium reads it: tight boxes, and a line
    // of the other column level with the equation.
    let items = vec![
        tight(47, "authenticated identity and role, and history from preceding", TIMES, 55.0, 474.4, [55.0, 467.4, 296.1, 476.5], S),
        tight(147, "ST-EX ", TIMES, 385.9, 468.1, [386.5, 461.3, 414.2, 468.2], S),
        tight(148, "=", "CambriaMath", 416.9, 468.1, [417.7, 463.9, 423.9, 466.5], S),
        tight(149, "1", "CambriaMath", 434.9, 460.5, [435.8, 453.7, 439.7, 460.5], S),
        tight(150, "|", "CambriaMath", 427.2, 474.4, [428.4, 467.4, 429.2, 476.5], S),
        tight(151, "𝐵", MATH, 430.4, 474.8, [430.7, 468.0, 436.4, 474.8], S),
        tight(152, "𝑆𝑇", MATH, 436.3, 476.8, [436.4, 472.2, 444.4, 476.9], SCRIPT),
        tight(153, "|", "CambriaMath", 445.1, 474.4, [446.3, 467.4, 447.0, 476.5], S),
        tight(155, "∑𝐸𝑋", MATH, 453.2, 468.1, [453.3, 455.4, 484.5, 474.8], S),
        tight(156, "𝑖", MATH, 484.1, 470.1, [484.7, 465.2, 486.4, 470.2], SCRIPT),
        tight(157, "𝑖∈𝐵", MATH, 449.9, 480.8, [450.4, 475.9, 461.3, 480.9], SCRIPT),
        tight(158, "𝑆𝑇", MATH, 461.6, 482.3, [461.6, 478.5, 469.4, 482.4], 6.0),
    ];
    let bars = [Bar { index: 154, x0: 427.2, y0: 464.88, x1: 448.2, y1: 465.54 }];
    assert_eq!(found(&items, &bars), vec![vec![147, 148, 149, 150, 151, 152, 153, 155, 156, 157, 158]]);
}

#[test]
fn a_rule_far_from_two_lines_does_not_join_them() {
    // The page's header rule lies between a line at the top and an equation far
    // below, and spans both: it is not their fraction bar.
    let items = vec![obj(0, "𝑎+𝑏", MATH, 100.0, 60.0, 30.0, S), obj(1, "𝑐+𝑑", MATH, 100.0, 300.0, 30.0, S)];
    let mut groups = found(&items, &[bar(1, 50.0, 550.0, 45.0), bar(2, 50.0, 550.0, 200.0)]);
    groups.sort();
    assert_eq!(groups, vec![vec![0], vec![1]]);
}

#[test]
fn a_sentence_full_of_mathematics_is_prose() {
    // The first line of a paragraph, indented, reaching the right edge like the next.
    let items = vec![
        obj(0, "For each request ", TIMES, 326.0, 207.8, 88.0, S),
        obj(1, "𝑖, 𝐷 ∈ {ALLOW,DENY,ERROR}", MATH, 416.0, 207.8, 140.0, S),
        obj(2, "denotes the final system decision. ALLOW and DENY are", TIMES, 316.0, 219.8, 240.0, S),
    ];
    assert!(found(&items, &[]).is_empty());
}

#[test]
fn neighbouring_operators_keep_their_own_limits() {
    // ∑_{s∈B} ∏_{t=1}^{T} x: the limits sit side by side on one line.
    let mut gs = vec![
        Glyph { ch: '∑', style: Style::Upright, x0: 10.0, y0: 0.0, x1: 22.0, y1: 20.0, baseline: 14.0, size: S },
        Glyph { ch: '∏', style: Style::Upright, x0: 30.0, y0: 0.0, x1: 42.0, y1: 20.0, baseline: 14.0, size: S },
        it('𝑥', 44.0, 14.0, S),
    ];
    gs.push(it('𝑠', 9.0, 27.0, SCRIPT));
    gs.push(sym('∈', 13.0, 27.0, SCRIPT));
    gs.push(it('𝐵', 18.0, 27.0, SCRIPT));
    gs.push(it('𝑡', 30.5, 27.0, SCRIPT));
    gs.push(sym('=', 33.0, 27.0, SCRIPT));
    gs.push(g('1', Style::Upright, 37.5, 3.0, 27.0, 5.0, SCRIPT));
    gs.push(it('𝑇', 34.0, -2.0, SCRIPT));
    assert_eq!(latex(&gs, &[]), "\\sum_{s \\in B} \\prod_{t = 1}^T x");
}

#[test]
fn a_name_split_from_its_fraction_by_a_gap_joins_it() {
    let items = vec![
        obj(0, "ASR", TIMES, 300.0, 100.0, 20.0, S),
        obj(1, "(𝐴) =", MATH, 320.0, 100.0, 22.0, S),
        obj(2, "𝑎", MATH, 362.0, 95.0, 6.0, S),
        obj(3, "𝑏", MATH, 362.0, 111.0, 6.0, S),
    ];
    let groups = found(&items, &[bar(5, 360.0, 370.0, 99.0)]);
    assert_eq!(groups, vec![vec![0, 1, 2, 3]]);
}

#[test]
fn accented_letters_and_spaced_words() {
    assert_eq!(char_tok('ŷ', Style::Upright).tex, "\\hat{y}");
    assert_eq!(char_tok('ŷ', Style::Text).tex, "\\hat{y}");
    assert_eq!(char_tok('ā', Style::Italic).tex, "\\bar{a}");
    assert_eq!(precomposed('x'), None);
    // "if V = null then": the words keep their spaces next to the mathematics.
    let mut gs = vec![g('i', Style::Text, 0.0, 2.0, 20.0, 7.0, S), g('f', Style::Text, 2.0, 3.0, 20.0, 7.0, S), it('𝑉', 8.0, 20.0, S)];
    gs.push(sym('=', 16.0, 20.0, S));
    for (k, c) in "then".chars().enumerate() {
        gs.push(g(c, Style::Text, 26.0 + 4.0 * k as f32, 4.0, 20.0, 7.0, S));
    }
    assert_eq!(latex(&gs, &[]), "\\text{if }V = \\text{then}");
    // "V then": after a letter the word keeps its space.
    gs.retain(|g| g.ch != '=');
    assert_eq!(latex(&gs, &[]), "\\text{if }V\\text{ then}");
}

#[test]
fn a_line_number_alone_is_not_an_equation() {
    let items = vec![obj(0, "4:", MATH, 86.5, 176.5, 7.4, S), obj(1, "return DENY, null, refusal", TIMES, 114.7, 176.5, 100.0, S)];
    assert!(found(&items, &[]).is_empty());
}

#[test]
fn a_short_formula_with_a_long_name_is_an_equation() {
    // "PrefixPass_s = ∏ RS": more prose than mathematics, but a relation, centred.
    let items = vec![
        obj(0, "Sequence refusal recall is computed over the complete set,", TIMES, 316.0, 450.0, 243.0, S),
        obj(1, "PrefixPass", TIMES, 389.0, 481.3, 44.0, S),
        obj(2, "𝑠 = ∏𝑅𝑆", MATH, 433.0, 481.3, 40.0, S),
    ];
    assert_eq!(found(&items, &[]), vec![vec![1, 2]]);
    // The same line set as the next line of a paragraph is prose.
    let items = vec![
        obj(0, "Sequence refusal recall is computed over the complete set,", TIMES, 316.0, 469.3, 243.0, S),
        obj(1, "where 𝑥", TIMES, 316.0, 481.3, 30.0, S),
        obj(2, "= 1.", MATH, 346.0, 481.3, 20.0, S),
    ];
    assert!(found(&items, &[]).is_empty());
}

#[test]
fn a_label_between_two_groups_joins_them() {
    // "13: 𝑞_t^raw ← GenerateSQL(𝛤_t, 𝛴_r^auth, 𝑉_t)", split at the gaps the
    // scripts leave: the prose name between the pieces makes them one.
    let items = vec![
        obj(0, "13: 𝑞", MATH, 81.0, 289.4, 28.7, S),
        obj(1, "𝑟𝑎𝑤", MATH, 110.4, 285.6, 13.7, SCRIPT),
        obj(2, "𝑡", MATH, 109.9, 291.5, 3.0, SCRIPT),
        obj(3, "GenerateSQL", TIMES, 131.0, 289.4, 52.0, S),
        obj(4, "(𝛤, 𝛴", MATH, 183.0, 289.4, 17.0, S),
        obj(5, "𝑎𝑢𝑡ℎ", MATH, 213.8, 285.7, 16.3, SCRIPT),
        obj(6, ", 𝑉 )", MATH, 230.9, 289.4, 15.6, S),
    ];
    assert_eq!(found(&items, &[]), vec![vec![0, 1, 2, 3, 4, 5, 6]]);
}

#[test]
fn a_numerator_with_two_names_is_still_an_equation() {
    // VSSR = |{s ∈ A_MT ∣ PrefixPass_s = 1 ∧ D_s = DENY}| / |A_MT|, with PrefixPass and
    // DENY in Times: more prose than a label, but no paragraph around it.
    let items = vec![
        obj(0, "VSSR is then", TIMES, 316.0, 517.1, 52.0, S),
        obj(1, "VSSR ", TIMES, 324.8, 547.9, 25.0, S),
        obj(2, "=", MATH, 352.7, 547.9, 7.0, S),
        obj(3, "|{𝑠∈𝐴", MATH, 362.9, 540.4, 31.0, S),
        obj(4, "𝑀𝑇", MATH, 394.6, 542.4, 10.4, SCRIPT),
        obj(5, "∣", MATH, 408.4, 540.4, 2.0, S),
        obj(6, "PrefixPass", TIMES, 414.1, 540.4, 42.0, S),
        obj(7, "=1 ∧𝐷", MATH, 462.2, 540.4, 32.5, S),
        obj(8, "=", MATH, 501.5, 540.4, 7.0, S),
        obj(9, "DENY", TIMES, 511.7, 540.4, 27.7, S),
        obj(10, "}|", MATH, 539.5, 540.4, 7.5, S),
        obj(11, "|𝐴|", MATH, 443.6, 554.2, 22.6, S),
    ];
    let groups = found(&items, &[Bar { index: 20, x0: 362.88, y0: 544.74, x1: 548.16, y1: 545.4 }]);
    assert_eq!(groups, vec![(1..=11).collect::<Vec<u32>>()]);
}

#[test]
fn characters_a_math_font_never_draws() {
    for c in ['x', 'é', 'Σ', '∑', '⟨', '→', '𝑥', '\u{0302}', '‖'] {
        assert!(in_math_font(c), "{c}");
    }
    // Glyph numbers read as characters: 1877 (Arabic), 3047 (Tamil), 4666 (Ethiopic).
    for c in ['\u{0755}', '\u{0BE7}', '\u{123A}', '\u{0D7B}', '中'] {
        assert!(!in_math_font(c), "{c}");
    }
}

#[test]
fn hostile_sizes_are_refused_or_read_flat() {
    // Too many glyphs for one equation: not rebuilt.
    let many: Vec<Glyph> = (0..MAX_EQUATION_GLYPHS + 1).map(|k| it('𝑥', k as f32 * 6.0, 20.0, S)).collect();
    assert_eq!(rebuild(&many, &[]), None);
    // Scripts nested past MAX_DEPTH (each a little higher and smaller) come out
    // flat rather than recursing without end.
    let mut size = S;
    let mut base = 100.0;
    let deep: Vec<Glyph> = (0..200)
        .map(|k| {
            let glyph = it('𝑥', k as f32 * 4.0, base, size);
            base -= 0.5 * size;
            size = (size * 0.8).max(0.5);
            glyph
        })
        .collect();
    assert!(rebuild(&deep, &[]).is_some());
    // Too many lines of mathematics on a page: left as paragraphs.
    let items: Vec<TextObj> = (0..MAX_MATH_LINES as u32 + 1).map(|k| obj(k, "𝑥=𝑦", MATH, 100.0, 20.0 + 15.0 * k as f32, 20.0, S)).collect();
    assert!(found(&items, &[]).is_empty());
}
