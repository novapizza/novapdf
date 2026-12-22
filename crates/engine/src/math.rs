//! Equations in a page's text, from Word (Cambria Math) or LaTeX (Computer Modern
//! and friends). A PDF draws an equation as characters placed one by one: a
//! fraction's parts above and below a bar, limits under a ∑, scripts raised or
//! lowered and set smaller. Read as a paragraph that comes out as a jumble on one
//! line, so equations are told apart from prose here (`find`), and their LaTeX is
//! rebuilt from where each character sits (`rebuild`) for the Equation editor to
//! open. The LaTeX is a best guess: the user checks it against the page before it
//! replaces the original.

use std::collections::HashMap;

use super::extract::{Line, TextObj, broken_on_purpose};

/// Nesting deeper than this (fractions in fractions…) is read as plain characters.
const MAX_DEPTH: u32 = 12;
/// Most lines `find` looks at, and most of them with mathematics: its joins compare
/// lines pairwise. A page past either is left as paragraphs.
const MAX_FIND_LINES: usize = 5_000;
const MAX_MATH_LINES: usize = 1_000;
/// Most glyphs one equation is rebuilt from: `build` compares glyphs pairwise.
pub const MAX_EQUATION_GLYPHS: usize = 1_500;
/// Most big operators on one level whose limits are looked for.
const MAX_OPERATORS: usize = 64;
/// Scripts are set smaller than what they belong to: 0.7 of it in TeX and Word,
/// and Word's second level (a limit's subscript) 0.85.
const SMALL: f32 = 0.9;

/// Whether a font draws mathematics: OpenType math fonts (Cambria Math, STIX Two
/// Math, Latin Modern Math…) and TeX's math fonts.
pub fn is_math_font(name: &str) -> bool {
    let lower = strip_subset(name).to_ascii_lowercase();
    const TEX: [&str; 28] = [
        "cmmi", "cmsy", "cmex", "cmbsy", "msam", "msbm", "eufm", "eusm", "rsfs", "esint", "stmary", "wasy", "txmi",
        "txsy", "txex", "pxmi", "pxsy", "pxex", "ntxmi", "ntxsy", "ntxex", "lmmi", "lmsy", "lmex", "mtmi", "mtsy",
        "mtex", "zxmi",
    ];
    lower.contains("math") || TEX.iter().any(|p| lower.starts_with(p))
}

/// Whether a math font's plain ASCII letters are italic (TeX's math italic). In an
/// OpenType math font they are upright: italic letters have their own code points.
fn ascii_italic(name: &str) -> bool {
    let lower = strip_subset(name).to_ascii_lowercase();
    ["cmmi", "lmmi", "txmi", "pxmi", "ntxmi", "mtmi", "zxmi"].iter().any(|p| lower.starts_with(p))
        || lower.contains("mathitalic")
        || lower.contains("italic")
}

fn strip_subset(name: &str) -> &str {
    match name.split_once('+') {
        Some((tag, rest)) if tag.len() == 6 && tag.chars().all(|c| c.is_ascii_uppercase()) => rest,
        _ => name,
    }
}

/// How a glyph's letters read: prose (a text font), upright or italic math.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Style {
    Text,
    Upright,
    Italic,
}

/// The style of letters in a font, inside an equation.
pub fn style_of(font_name: &str, font_italic: bool) -> Style {
    if is_math_font(font_name) {
        if ascii_italic(font_name) { Style::Italic } else { Style::Upright }
    } else if font_italic {
        Style::Italic
    } else {
        Style::Text
    }
}

/// One character of an equation, in display space (y down).
#[derive(Clone, Debug, PartialEq)]
pub struct Glyph {
    pub ch: char,
    pub style: Style,
    /// Tight box.
    pub x0: f32,
    pub y0: f32,
    pub x1: f32,
    pub y1: f32,
    pub baseline: f32,
    pub size: f32,
}

/// A thin horizontal rule drawn as a path object: a fraction bar or a radical's bar.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Bar {
    /// The path object's index on the page.
    pub index: u32,
    pub x0: f32,
    pub y0: f32,
    pub x1: f32,
    pub y1: f32,
}

impl Bar {
    fn mid(&self) -> f32 {
        (self.y0 + self.y1) / 2.0
    }
    fn width(&self) -> f32 {
        self.x1 - self.x0
    }
}

/// Whether a path object's box (display space) is a rule an equation might draw.
pub fn is_bar(x0: f32, y0: f32, x1: f32, y1: f32) -> bool {
    let (w, h) = (x1 - x0, y1 - y0);
    w.is_finite() && h.is_finite() && h <= 1.6 && w >= 3.0 && w >= 4.0 * h
}

// ---------- telling equations from prose ----------

/// How many of a text object's characters are mathematics, and how many are prose.
fn char_counts(t: &TextObj) -> (usize, usize) {
    let chars = t.text.chars().filter(|c| !c.is_whitespace());
    if is_math_font(&t.font_name) {
        return (chars.count(), 0);
    }
    chars.fold((0, 0), |(m, p), c| if is_math_char(c) { (m + 1, p) } else { (m, p + 1) })
}

/// Whether a math font may draw this character: Latin, Greek, punctuation,
/// letterlike symbols, arrows, operators and shapes, and the math alphabets. A
/// glyph number read as a character lands elsewhere (Tamil, Ethiopic, Arabic…).
pub fn in_math_font(c: char) -> bool {
    matches!(c, '\0'..='\u{058F}' | '\u{1D00}'..='\u{1DFF}' | '\u{1E00}'..='\u{1FFF}' | '\u{2000}'..='\u{2BFF}' | '\u{1D400}'..='\u{1D7FF}')
}

/// Characters only mathematics uses: math letters and operators.
fn is_math_char(c: char) -> bool {
    matches!(c, '\u{1D400}'..='\u{1D7FF}' | '\u{2200}'..='\u{22FF}' | '\u{27E8}' | '\u{27E9}' | '\u{2A00}'..='\u{2AFF}')
}

/// Groups of lines that draw a display equation (indices into `lines`). A line is
/// a candidate when it is mostly mathematics, or a short line with a relation or
/// operator ("PrefixPass_s = ∏…") that is not set like a line of a paragraph.
/// Candidates join when they overlap or one holds the other's scripts, limits or
/// fraction parts; a short line beside a group ("ST-EX =", split off at a gap)
/// joins it. A group beside a line of prose (a raised `final` in "…scope and 𝑞")
/// is inline mathematics and stays with its paragraph.
pub fn find(lines: &[Line], items: &[TextObj], bars: &[Bar]) -> Vec<Vec<usize>> {
    let n = lines.len();
    if n > MAX_FIND_LINES {
        return Vec::new();
    }
    let counts: Vec<(usize, usize)> = lines
        .iter()
        .map(|l| l.items.iter().map(|&i| char_counts(&items[i])).fold((0, 0), |(m, p), (a, b)| (m + a, p + b)))
        .collect();
    // A line of a paragraph: a line of prose sits a line above or below it, level
    // with it on the left, or on the right when a first line is indented. However
    // much mathematics such a line has ("For each request 𝑖, 𝐷 ∈ {ALLOW, DENY,
    // ERROR} denotes…"), it is a sentence.
    let wordy = |j: usize| counts[j].1 > counts[j].0 && counts[j].1 > MAX_LABEL_CHARS;
    let in_paragraph = |i: usize| {
        let l = &lines[i];
        // Where the lines that start level with this one end: the right edge of
        // the text it is set in.
        let right = lines
            .iter()
            .filter(|o| (o.x0 - l.x0).abs() <= 2.0 && (o.baseline - l.baseline).abs() <= 8.0 * l.size)
            .map(|o| o.x1)
            .fold(l.x1, f32::max);
        (0..n).any(|j| {
            let o = &lines[j];
            let d = (o.baseline - l.baseline).abs();
            let level = (o.x0 - l.x0).abs() <= 2.0 || ((o.x1 - l.x1).abs() <= 3.0 && (o.x0 - l.x0).abs() <= 4.0 * l.size);
            let (upper, lower) = if o.baseline < l.baseline { (o, l) } else { (l, o) };
            j != i && wordy(j) && level && d >= 0.8 * l.size && d <= 1.6 * l.size && !broken_on_purpose(upper, lower, right)
        })
    };
    if counts.iter().filter(|c| c.0 > 0).count() > MAX_MATH_LINES {
        return Vec::new();
    }
    let candidate: Vec<bool> = (0..n)
        .map(|i| {
            let (m, p) = counts[i];
            m > 0 && p <= MAX_FORMULA_PROSE && (p <= m || relational(&lines[i].text)) && !in_paragraph(i)
        })
        .collect();
    let prose = |i: usize| !candidate[i] && counts[i].1 > MAX_LABEL_CHARS;

    let mut parent: Vec<usize> = (0..n).collect();
    fn root(parent: &mut [usize], mut i: usize) -> usize {
        while parent[i] != i {
            parent[i] = parent[parent[i]];
            i = parent[i];
        }
        i
    }
    fn join(parent: &mut [usize], a: usize, b: usize) {
        let (ra, rb) = (root(parent, a), root(parent, b));
        parent[ra] = rb;
    }
    for a in 0..n {
        for b in a + 1..n {
            if candidate[a] && candidate[b] && joins(&lines[a], &lines[b], bars) {
                join(&mut parent, a, b);
            }
        }
    }
    let groups = |parent: &mut Vec<usize>, members: &dyn Fn(usize) -> bool| -> Vec<Vec<usize>> {
        let mut by_root: HashMap<usize, Vec<usize>> = HashMap::new();
        for i in (0..n).filter(|&i| members(i)) {
            by_root.entry(root(parent, i)).or_default().push(i);
        }
        let mut gs: Vec<Vec<usize>> = by_root.into_values().collect();
        gs.sort_unstable();
        gs
    };
    let bounds = |g: &[usize]| {
        g.iter().fold((f32::MAX, f32::MAX, f32::MIN, f32::MIN, 0f32), |(x0, y0, x1, y1, s), &i| {
            let l = &lines[i];
            (x0.min(l.x0), y0.min(l.top), x1.max(l.x1), y1.max(l.bottom), s.max(l.size))
        })
    };

    // Lines beside a group, level with it: a label joins it (and every other group
    // it is beside); prose makes it inline.
    let first = groups(&mut parent, &|i| candidate[i]);
    let mut inline = vec![false; n];
    let mut label = vec![false; n];
    for i in (0..n).filter(|&i| !candidate[i]) {
        let l = &lines[i];
        let near: Vec<&Vec<usize>> = first
            .iter()
            .filter(|g| {
                let (x0, y0, x1, y1, s) = bounds(g);
                let overlap = l.bottom.min(y1) - l.top.max(y0);
                let h = (l.bottom - l.top).min(y1 - y0).max(0.1);
                overlap > 0.3 * h && (l.x0 - x1).max(x0 - l.x1) < 1.5 * s
            })
            .collect();
        for g in near {
            if prose(i) {
                inline[g[0]] = true;
            } else {
                label[i] = true;
                join(&mut parent, i, g[0]);
            }
        }
    }
    let mut gs = groups(&mut parent, &|i| candidate[i] || label[i]);

    // Groups side by side in one band are one equation: a name and its fraction
    // ("ASR(A) =" beside a numerator and denominator), split at the gap between.
    let mut merged = true;
    while merged {
        merged = false;
        'pairs: for a in 0..gs.len() {
            for b in a + 1..gs.len() {
                let (ax0, ay0, ax1, ay1, asz) = bounds(&gs[a]);
                let (bx0, by0, bx1, by1, bsz) = bounds(&gs[b]);
                let overlap = ay1.min(by1) - ay0.max(by0);
                let h = (ay1 - ay0).min(by1 - by0).max(0.1);
                let gap = ax0.max(bx0) - ax1.min(bx1);
                if overlap > 0.6 * h && gap > 0.0 && gap <= 2.5 * asz.max(bsz) {
                    let g = gs.remove(b);
                    gs[a].extend(g);
                    merged = true;
                    break 'pairs;
                }
            }
        }
    }

    let mut out: Vec<Vec<usize>> = gs
        .into_iter()
        .filter(|g| {
            let (m, p) = g.iter().fold((0, 0), |(m, p), &i| (m + counts[i].0, p + counts[i].1));
            // Something only mathematics writes: a line number "4:" is not an equation.
            let sign = g.iter().any(|&i| lines[i].items.iter().any(|&k| has_sign(&items[k])));
            // A long name is not a sentence: "𝐶 ← BuildResourceContract(𝑍, 𝑃, 𝑟)".
            let words: usize = g.iter().map(|&i| prose_words(&lines[i], items)).sum();
            // A formula does not start with a relation: "= ValidPolicyRefs(𝑍, 𝑟, 𝑃)" is
            // the second line of one whose first line is prose.
            let first = g.iter().copied().min_by(|&a, &b| lines[a].baseline.total_cmp(&lines[b].baseline).then(lines[a].x0.total_cmp(&lines[b].x0)));
            let carried = first.and_then(|i| lines[i].text.chars().next()).is_some_and(|c| matches!(symbol(c), Some((_, Kind::Rel | Kind::Bin))));
            !g.iter().any(|&i| inline[i]) && m >= 2 && (p <= m.max(MAX_LABEL_CHARS) || words <= MAX_NAMES) && sign && !carried
        })
        .collect();
    for g in &mut out {
        g.sort_unstable();
    }
    out.sort_unstable();
    out
}

/// Most words of prose a formula has when its prose outweighs its mathematics: the
/// names of what it calls or defines.
const MAX_NAMES: usize = 2;

/// How many words of prose a line has: words drawn in a text font, with a letter.
fn prose_words(line: &Line, items: &[TextObj]) -> usize {
    line.items
        .iter()
        .filter(|&&i| !is_math_font(&items[i].font_name))
        .map(|&i| items[i].text.split_whitespace().filter(|w| w.chars().any(|c| c.is_alphabetic() && !is_math_char(c))).count())
        .sum()
}

/// Whether text has a relation or an operator: what makes a short line a formula.
fn relational(text: &str) -> bool {
    text.chars().any(|c| big_op(c).is_some() || matches!(symbol(c), Some((_, Kind::Rel))) && c != ':')
}

/// Whether a text object has mathematics beyond digits and punctuation.
pub fn has_sign(t: &TextObj) -> bool {
    let math = is_math_font(&t.font_name);
    t.text.chars().any(|c| if math { c.is_alphabetic() || !c.is_ascii() && !c.is_whitespace() } else { is_math_char(c) })
}

/// Whether two candidate lines belong to one equation.
fn joins(a: &Line, b: &Line, bars: &[Bar]) -> bool {
    let s = a.size.max(b.size);
    let hgap = a.x0.max(b.x0) - a.x1.min(b.x1);
    let overlap = a.bottom.min(b.bottom) - a.top.max(b.top);
    let h = (a.bottom - a.top).min(b.bottom - b.top).max(0.1);
    if overlap > 0.25 * h && hgap <= s {
        return true;
    }
    if hgap > s {
        return false;
    }
    // Scripts (set smaller, near the other's baseline) and limits (just above or
    // below an operator that takes them).
    let (small, full) = if a.size < b.size { (a, b) } else { (b, a) };
    if small.size < SMALL * full.size {
        if (small.baseline - full.baseline).abs() <= 0.6 * full.size {
            return true;
        }
        let below = small.top >= full.bottom - 0.1 * full.size && small.top - full.bottom <= 0.6 * full.size;
        let above = small.bottom <= full.top + 0.1 * full.size && full.top - small.bottom <= 0.6 * full.size;
        if (below || above) && takes_limits(&full.text) {
            return true;
        }
    }
    // A fraction's numerator and denominator, just above and below its bar. The bar
    // is about as wide as they are: a table's border between two rows is wider.
    let (upper, lower) = if a.baseline < b.baseline { (a, b) } else { (b, a) };
    let (left, right) = (a.x0.min(b.x0) - s, a.x1.max(b.x1) + s);
    bars.iter().any(|bar| {
        let mid = bar.mid();
        bar.x0 >= left
            && bar.x1 <= right
            && bar.x0 < upper.x1.min(lower.x1)
            && bar.x1 > upper.x0.max(lower.x0)
            && mid > upper.top
            && mid < lower.bottom
            && mid - upper.bottom <= 0.6 * s
            && lower.top - mid <= 0.6 * s
    })
}

/// Whether a line has something that takes limits under and over it.
fn takes_limits(text: &str) -> bool {
    text.chars().any(|c| big_op(c).is_some()) || ["lim", "max", "min", "sup", "inf"].iter().any(|w| text.contains(w))
}

/// Most prose characters a line beside an equation may have and still be part of
/// it: a name like "ST-EX =" before the equation's own characters.
const MAX_LABEL_CHARS: usize = 12;
/// Most prose characters a line of a formula has ("PrefixPass", "DENY" in a
/// numerator; a name before an equals sign).
const MAX_FORMULA_PROSE: usize = 30;

// ---------- characters ----------

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Kind {
    Ord,
    /// A big operator (∑, ∫): spaced on both sides.
    Op,
    Bin,
    Rel,
    Open,
    Close,
    Punct,
}

/// A character as LaTeX.
struct Tok {
    tex: String,
    kind: Kind,
    /// The character as text, for a run of prose inside an equation (`\text{…}`).
    text: Option<char>,
    /// An upright letter of a math font, for a run like `\mathrm{max}`.
    roman: bool,
}

fn tok(tex: impl Into<String>, kind: Kind) -> Tok {
    Tok { tex: tex.into(), kind, text: None, roman: false }
}

/// The LaTeX for one character in a style. Characters LaTeX cannot draw come out as `?`.
fn char_tok(c: char, style: Style) -> Tok {
    if c.is_ascii_alphabetic() {
        return match style {
            Style::Text => Tok { tex: c.to_string(), kind: Kind::Ord, text: Some(c), roman: false },
            Style::Upright => Tok { tex: format!("\\mathrm{{{c}}}"), kind: Kind::Ord, text: None, roman: true },
            Style::Italic => tok(c.to_string(), Kind::Ord),
        };
    }
    if c.is_ascii_digit() {
        return Tok { tex: c.to_string(), kind: Kind::Ord, text: (style == Style::Text).then_some(c), roman: false };
    }
    if let Some((base, variant)) = math_alnum(c) {
        return tok(styled(base, variant), Kind::Ord);
    }
    if let Some((base, cmd)) = precomposed(c) {
        // Word's ŷ is a variable: italic, whatever the font's plain letters are.
        let inner = char_tok(base, Style::Italic);
        return tok(format!("{cmd}{{{}}}", inner.tex), Kind::Ord);
    }
    if let Some(tex) = greek(c) {
        return tok(tex, Kind::Ord);
    }
    let mut t = match symbol(c) {
        Some((tex, kind)) => tok(tex, kind),
        None => tok("?", Kind::Ord),
    };
    // Prose punctuation joins a run of prose ("ST-EX").
    if style == Style::Text && matches!(c, '-' | '\'' | '.' | ',' | ':' | ';' | '/' | '(' | ')') {
        t.text = Some(c);
    }
    t
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Variant {
    Bold,
    Italic,
    BoldItalic,
    Script,
    BoldScript,
    Fraktur,
    DoubleStruck,
    BoldFraktur,
    Sans,
    SansBold,
    SansItalic,
    SansBoldItalic,
    Mono,
}

const LATIN_VARIANTS: [Variant; 13] = [
    Variant::Bold,
    Variant::Italic,
    Variant::BoldItalic,
    Variant::Script,
    Variant::BoldScript,
    Variant::Fraktur,
    Variant::DoubleStruck,
    Variant::BoldFraktur,
    Variant::Sans,
    Variant::SansBold,
    Variant::SansItalic,
    Variant::SansBoldItalic,
    Variant::Mono,
];
const GREEK_VARIANTS: [Variant; 5] =
    [Variant::Bold, Variant::Italic, Variant::BoldItalic, Variant::SansBold, Variant::SansBoldItalic];
const DIGIT_VARIANTS: [Variant; 5] = [Variant::Bold, Variant::DoubleStruck, Variant::Sans, Variant::SansBold, Variant::Mono];
/// The order of the Greek math alphabets (U+1D6A8 on).
const GREEK_ORDER: &str = "ΑΒΓΔΕΖΗΘΙΚΛΜΝΞΟΠΡϴΣΤΥΦΧΨΩ∇αβγδεζηθικλμνξοπρςστυφχψω∂ϵϑϰϕϱϖ";

/// A Mathematical Alphanumeric Symbol (𝑥, 𝐁, ℝ…): its plain letter and its style.
fn math_alnum(c: char) -> Option<(char, Variant)> {
    let letterlike = match c {
        'ℎ' => Some(('h', Variant::Italic)),
        'ℬ' => Some(('B', Variant::Script)),
        'ℰ' => Some(('E', Variant::Script)),
        'ℱ' => Some(('F', Variant::Script)),
        'ℋ' => Some(('H', Variant::Script)),
        'ℐ' => Some(('I', Variant::Script)),
        'ℒ' => Some(('L', Variant::Script)),
        'ℳ' => Some(('M', Variant::Script)),
        'ℛ' => Some(('R', Variant::Script)),
        'ℯ' => Some(('e', Variant::Script)),
        'ℊ' => Some(('g', Variant::Script)),
        'ℴ' => Some(('o', Variant::Script)),
        'ℭ' => Some(('C', Variant::Fraktur)),
        'ℌ' => Some(('H', Variant::Fraktur)),
        'ℑ' => Some(('I', Variant::Fraktur)),
        'ℜ' => Some(('R', Variant::Fraktur)),
        'ℨ' => Some(('Z', Variant::Fraktur)),
        'ℂ' => Some(('C', Variant::DoubleStruck)),
        'ℍ' => Some(('H', Variant::DoubleStruck)),
        'ℕ' => Some(('N', Variant::DoubleStruck)),
        'ℙ' => Some(('P', Variant::DoubleStruck)),
        'ℚ' => Some(('Q', Variant::DoubleStruck)),
        'ℝ' => Some(('R', Variant::DoubleStruck)),
        'ℤ' => Some(('Z', Variant::DoubleStruck)),
        _ => None,
    };
    if letterlike.is_some() {
        return letterlike;
    }
    let u = c as u32;
    match u {
        0x1D400..=0x1D6A3 => {
            let k = u - 0x1D400;
            let i = (k % 52) as u8;
            let letter = if i < 26 { b'A' + i } else { b'a' + i - 26 } as char;
            Some((letter, LATIN_VARIANTS[(k / 52) as usize]))
        }
        0x1D6A4 => Some(('ı', Variant::Italic)),
        0x1D6A5 => Some(('ȷ', Variant::Italic)),
        0x1D6A8..=0x1D7C9 => {
            let k = u - 0x1D6A8;
            let letter = GREEK_ORDER.chars().nth((k % 58) as usize)?;
            Some((letter, GREEK_VARIANTS[(k / 58) as usize]))
        }
        0x1D7CE..=0x1D7FF => {
            let k = u - 0x1D7CE;
            Some((char::from(b'0' + (k % 10) as u8), DIGIT_VARIANTS[(k / 10) as usize]))
        }
        _ => None,
    }
}

/// A plain letter, Greek letter or digit in a math alphabet, as LaTeX.
fn styled(base: char, variant: Variant) -> String {
    let inner = match base {
        'ı' => "\\imath".to_string(),
        'ȷ' => "\\jmath".to_string(),
        c if c.is_ascii_alphanumeric() => c.to_string(),
        c => greek(c).or_else(|| symbol(c).map(|(t, _)| t.to_string())).unwrap_or_else(|| "?".into()),
    };
    let greek_letter = !base.is_ascii_alphanumeric();
    match variant {
        Variant::Italic => inner,
        Variant::Bold if greek_letter => format!("\\boldsymbol{{{inner}}}"),
        Variant::Bold => format!("\\mathbf{{{inner}}}"),
        Variant::BoldItalic | Variant::SansBoldItalic => format!("\\boldsymbol{{{inner}}}"),
        Variant::Script => format!("\\mathcal{{{inner}}}"),
        Variant::BoldScript => format!("\\boldsymbol{{\\mathcal{{{inner}}}}}"),
        Variant::Fraktur => format!("\\mathfrak{{{inner}}}"),
        Variant::BoldFraktur => format!("\\boldsymbol{{\\mathfrak{{{inner}}}}}"),
        Variant::DoubleStruck => format!("\\mathbb{{{inner}}}"),
        Variant::Sans | Variant::SansItalic => format!("\\mathsf{{{inner}}}"),
        Variant::SansBold if greek_letter => format!("\\boldsymbol{{{inner}}}"),
        Variant::SansBold => format!("\\boldsymbol{{\\mathsf{{{inner}}}}}"),
        Variant::Mono => format!("\\mathtt{{{inner}}}"),
    }
}

/// A Greek letter as LaTeX. Capitals LaTeX has no command for are Latin letters.
fn greek(c: char) -> Option<String> {
    let name = match c {
        'α' => "alpha",
        'β' => "beta",
        'γ' => "gamma",
        'δ' => "delta",
        'ε' => "varepsilon",
        'ϵ' => "epsilon",
        'ζ' => "zeta",
        'η' => "eta",
        'θ' => "theta",
        'ϑ' => "vartheta",
        'ι' => "iota",
        'κ' => "kappa",
        'ϰ' => "varkappa",
        'λ' => "lambda",
        'μ' => "mu",
        'ν' => "nu",
        'ξ' => "xi",
        'ο' => return Some("o".into()),
        'π' => "pi",
        'ϖ' => "varpi",
        'ρ' => "rho",
        'ϱ' => "varrho",
        'σ' => "sigma",
        'ς' => "varsigma",
        'τ' => "tau",
        'υ' => "upsilon",
        'φ' => "varphi",
        'ϕ' => "phi",
        'χ' => "chi",
        'ψ' => "psi",
        'ω' => "omega",
        'Γ' => "Gamma",
        'Δ' => "Delta",
        'Θ' | 'ϴ' => "Theta",
        'Λ' => "Lambda",
        'Ξ' => "Xi",
        'Π' => "Pi",
        'Σ' => "Sigma",
        'Υ' => "Upsilon",
        'Φ' => "Phi",
        'Ψ' => "Psi",
        'Ω' => "Omega",
        'Α' => return Some("\\mathrm{A}".into()),
        'Β' => return Some("\\mathrm{B}".into()),
        'Ε' => return Some("\\mathrm{E}".into()),
        'Ζ' => return Some("\\mathrm{Z}".into()),
        'Η' => return Some("\\mathrm{H}".into()),
        'Ι' => return Some("\\mathrm{I}".into()),
        'Κ' => return Some("\\mathrm{K}".into()),
        'Μ' => return Some("\\mathrm{M}".into()),
        'Ν' => return Some("\\mathrm{N}".into()),
        'Ο' => return Some("\\mathrm{O}".into()),
        'Ρ' => return Some("\\mathrm{P}".into()),
        'Τ' => return Some("\\mathrm{T}".into()),
        'Χ' => return Some("\\mathrm{X}".into()),
        _ => return None,
    };
    Some(format!("\\{name}"))
}

/// Letters with an accent as one character (ŷ): the letter and the accent.
fn precomposed(c: char) -> Option<(char, &'static str)> {
    const TABLE: [(&str, &str, &str); 9] = [
        ("âêîôûŷĉĝĥĵŝŵẑÂÊÎÔÛŶĈĜĤĴŜŴẐ", "aeiouycghjswzAEIOUYCGHJSWZ", "\\hat"),
        ("ãẽĩõũỹñÃẼĨÕŨỸÑ", "aeiouynAEIOUYN", "\\tilde"),
        ("āēīōūȳĀĒĪŌŪȲ", "aeiouyAEIOUY", "\\bar"),
        ("äëïöüÿẍÄËÏÖÜŸẌ", "aeiouyxAEIOUYX", "\\ddot"),
        ("áéíóúýÁÉÍÓÚÝ", "aeiouyAEIOUY", "\\acute"),
        ("àèìòùỳÀÈÌÒÙỲ", "aeiouyAEIOUY", "\\grave"),
        ("ǎěǐǒǔčřšžǍĚǏǑǓČŘŠŽ", "aeioucrszAEIOUCRSZ", "\\check"),
        ("ȧėȯẋẏżċġḃḋḟḣṁṅṗṙṡṫẇ", "aeoxyzcgbdfhmnprstw", "\\dot"),
        ("ăĕĭŏŭĂĔĬŎŬ", "aeiouAEIOU", "\\breve"),
    ];
    TABLE.iter().find_map(|(accented, plain, cmd)| accented.chars().position(|a| a == c).and_then(|k| plain.chars().nth(k)).map(|p| (p, *cmd)))
}

/// Big operators, which take limits above and below.
fn big_op(c: char) -> Option<&'static str> {
    Some(match c {
        '∑' => "\\sum",
        '∏' => "\\prod",
        '∐' => "\\coprod",
        '∫' => "\\int",
        '∬' => "\\iint",
        '∭' => "\\iiint",
        '∮' => "\\oint",
        '⋃' => "\\bigcup",
        '⋂' => "\\bigcap",
        '⨁' => "\\bigoplus",
        '⨂' => "\\bigotimes",
        '⨀' => "\\bigodot",
        '⋁' => "\\bigvee",
        '⋀' => "\\bigwedge",
        '⨄' => "\\biguplus",
        _ => return None,
    })
}

/// Accents, spacing or combining: drawn above the letter they mark.
fn accent(c: char) -> Option<&'static str> {
    Some(match c {
        '\u{0302}' | 'ˆ' | '^' => "\\hat",
        '\u{0303}' | '˜' | '~' => "\\tilde",
        '\u{0304}' | '¯' => "\\bar",
        '\u{0305}' | '‾' => "\\overline",
        '\u{0307}' | '˙' => "\\dot",
        '\u{0308}' | '¨' => "\\ddot",
        '\u{030C}' | 'ˇ' => "\\check",
        '\u{0306}' | '˘' => "\\breve",
        '\u{0301}' | '´' => "\\acute",
        '\u{0300}' => "\\grave",
        '\u{20D7}' | '\u{20D1}' => "\\vec",
        _ => return None,
    })
}

/// Every other character LaTeX's math mode has a symbol for.
fn symbol(c: char) -> Option<(&'static str, Kind)> {
    use Kind::*;
    if let Some(op) = big_op(c) {
        return Some((op, Op));
    }
    Some(match c {
        '+' => ("+", Bin),
        '-' | '−' | '–' => ("-", Bin),
        '±' => ("\\pm", Bin),
        '∓' => ("\\mp", Bin),
        '×' => ("\\times", Bin),
        '÷' => ("\\div", Bin),
        '·' | '⋅' | '∙' => ("\\cdot", Bin),
        '*' | '∗' => ("*", Bin),
        '∘' => ("\\circ", Bin),
        '•' => ("\\bullet", Bin),
        '⊕' => ("\\oplus", Bin),
        '⊖' => ("\\ominus", Bin),
        '⊗' => ("\\otimes", Bin),
        '⊙' => ("\\odot", Bin),
        '∩' => ("\\cap", Bin),
        '∪' => ("\\cup", Bin),
        '∧' => ("\\land", Bin),
        '∨' => ("\\lor", Bin),
        '∖' => ("\\setminus", Bin),
        '⊎' => ("\\uplus", Bin),
        '=' => ("=", Rel),
        '<' => ("<", Rel),
        '>' => (">", Rel),
        '≤' | '⩽' => ("\\le", Rel),
        '≥' | '⩾' => ("\\ge", Rel),
        '≠' => ("\\ne", Rel),
        '≈' => ("\\approx", Rel),
        '≡' => ("\\equiv", Rel),
        '∼' => ("\\sim", Rel),
        '≃' => ("\\simeq", Rel),
        '≅' => ("\\cong", Rel),
        '∝' => ("\\propto", Rel),
        '≪' => ("\\ll", Rel),
        '≫' => ("\\gg", Rel),
        '≺' => ("\\prec", Rel),
        '≻' => ("\\succ", Rel),
        '⪯' => ("\\preceq", Rel),
        '⪰' => ("\\succeq", Rel),
        '≜' => ("\\triangleq", Rel),
        '≔' => (":=", Rel),
        '∈' | '∊' => ("\\in", Rel),
        '∉' => ("\\notin", Rel),
        '∋' | '∍' => ("\\ni", Rel),
        '⊂' => ("\\subset", Rel),
        '⊃' => ("\\supset", Rel),
        '⊆' => ("\\subseteq", Rel),
        '⊇' => ("\\supseteq", Rel),
        '⊊' => ("\\subsetneq", Rel),
        '⊥' => ("\\perp", Rel),
        '∥' => ("\\parallel", Rel),
        '∣' => ("\\mid", Rel),
        '⊢' => ("\\vdash", Rel),
        '⊨' => ("\\models", Rel),
        '←' => ("\\leftarrow", Rel),
        '→' => ("\\rightarrow", Rel),
        '↔' => ("\\leftrightarrow", Rel),
        '⇐' => ("\\Leftarrow", Rel),
        '⇒' => ("\\Rightarrow", Rel),
        '⇔' => ("\\Leftrightarrow", Rel),
        '↦' => ("\\mapsto", Rel),
        '⟵' => ("\\longleftarrow", Rel),
        '⟶' => ("\\longrightarrow", Rel),
        '⟹' => ("\\Longrightarrow", Rel),
        '⟺' => ("\\Longleftrightarrow", Rel),
        '↑' => ("\\uparrow", Rel),
        '↓' => ("\\downarrow", Rel),
        '(' => ("(", Open),
        ')' => (")", Close),
        '[' => ("[", Open),
        ']' => ("]", Close),
        '{' => ("\\{", Open),
        '}' => ("\\}", Close),
        '⟨' | '〈' => ("\\langle", Open),
        '⟩' | '〉' => ("\\rangle", Close),
        '⌊' => ("\\lfloor", Open),
        '⌋' => ("\\rfloor", Close),
        '⌈' => ("\\lceil", Open),
        '⌉' => ("\\rceil", Close),
        '⟦' => ("[\\![", Open),
        '⟧' => ("]\\!]", Close),
        ',' => (",", Punct),
        ';' => (";", Punct),
        ':' => (":", Punct),
        '.' => (".", Ord),
        '|' => ("|", Ord),
        '‖' => ("\\|", Ord),
        '/' => ("/", Ord),
        '!' => ("!", Close),
        '?' => ("?", Ord),
        '\'' | '′' => ("'", Ord),
        '″' => ("''", Ord),
        '‴' => ("'''", Ord),
        '#' => ("\\#", Ord),
        '%' => ("\\%", Ord),
        '&' => ("\\&", Ord),
        '$' => ("\\$", Ord),
        '_' => ("\\_", Ord),
        '@' => ("@", Ord),
        '\\' => ("\\backslash", Ord),
        '"' => ("''", Ord),
        '∞' => ("\\infty", Ord),
        '∂' => ("\\partial", Ord),
        '∇' => ("\\nabla", Ord),
        '∅' | '⌀' => ("\\emptyset", Ord),
        '∀' => ("\\forall", Ord),
        '∃' => ("\\exists", Ord),
        '∄' => ("\\nexists", Ord),
        '¬' => ("\\neg", Ord),
        '⊤' => ("\\top", Ord),
        '∠' => ("\\angle", Ord),
        '△' => ("\\triangle", Ord),
        'ℓ' => ("\\ell", Ord),
        'ℏ' => ("\\hbar", Ord),
        'ℵ' => ("\\aleph", Ord),
        '℘' => ("\\wp", Ord),
        '°' => ("^\\circ", Ord),
        '…' => ("\\ldots", Ord),
        '⋯' => ("\\cdots", Ord),
        '⋮' => ("\\vdots", Ord),
        '⋱' => ("\\ddots", Ord),
        '∴' => ("\\therefore", Rel),
        '∵' => ("\\because", Rel),
        '√' => ("\\surd", Ord),
        _ => return None,
    })
}

/// Upright letter runs LaTeX writes as operators.
const FUNCTIONS: [&str; 30] = [
    "sin", "cos", "tan", "cot", "sec", "csc", "sinh", "cosh", "tanh", "coth", "arcsin", "arccos", "arctan", "log",
    "ln", "lg", "exp", "lim", "max", "min", "sup", "inf", "det", "arg", "deg", "dim", "ker", "gcd", "hom", "Pr",
];

// ---------- rebuilding the LaTeX ----------

/// An equation's LaTeX, rebuilt.
#[derive(Debug, PartialEq)]
pub struct Rebuilt {
    pub latex: String,
    /// The bars the LaTeX accounts for (path objects that go with the equation).
    pub bars: Vec<u32>,
    /// The main baseline, in display space.
    pub baseline: f32,
    /// The main font size.
    pub size: f32,
}

/// Rebuilds an equation's LaTeX from its glyphs and the bars near them. `None`
/// when there is nothing to rebuild.
pub fn rebuild(glyphs: &[Glyph], bars: &[Bar]) -> Option<Rebuilt> {
    let gs: Vec<&Glyph> = glyphs.iter().filter(|g| !g.ch.is_whitespace() && g.x1 >= g.x0 && g.y1 >= g.y0).collect();
    if gs.is_empty() || gs.len() > MAX_EQUATION_GLYPHS {
        return None;
    }
    let bs: Vec<&Bar> = bars.iter().collect();
    let mut used = Vec::new();
    let atoms = build(&gs, &bs, &mut used, 0);
    let size = atoms.iter().map(|a| a.size).fold(0.0, f32::max);
    let baseline = main_baseline(&atoms, size);
    let latex = layout(atoms, 0);
    (!latex.is_empty()).then_some(Rebuilt { latex, bars: used, baseline, size })
}

/// Something laid out on one level of an equation: a character, or a fraction, big
/// operator or radical already built from its parts.
#[derive(Clone, Debug)]
struct Atom {
    tex: String,
    kind: Kind,
    text: Option<char>,
    roman: bool,
    x0: f32,
    y0: f32,
    x1: f32,
    y1: f32,
    baseline: f32,
    size: f32,
}

impl Atom {
    fn tall(&self) -> bool {
        self.y1 - self.y0 > 1.6 * self.size
    }
}

fn union<'a>(gs: impl Iterator<Item = &'a Glyph>) -> (f32, f32, f32, f32) {
    gs.fold((f32::MAX, f32::MAX, f32::MIN, f32::MIN), |(x0, y0, x1, y1), g| {
        (x0.min(g.x0), y0.min(g.y0), x1.max(g.x1), y1.max(g.y1))
    })
}

fn center(g: &Glyph) -> (f32, f32) {
    ((g.x0 + g.x1) / 2.0, (g.y0 + g.y1) / 2.0)
}

/// Builds one level's atoms: radicals, fractions, big operators with limits and
/// accents from their parts (each part built and laid out on its own), then the
/// characters left.
fn build(gs: &[&Glyph], bars: &[&Bar], used: &mut Vec<u32>, depth: u32) -> Vec<Atom> {
    let size = gs.iter().map(|g| g.size).fold(0.0, f32::max).max(1.0);
    let mut taken = vec![false; gs.len()];
    let mut bar_done = vec![false; bars.len()];
    let mut atoms = Vec::new();

    // A nested part: the glyphs it holds and the bars inside it, built a level down.
    let part = |sel: &[usize], taken: &mut [bool], bar_done: &mut [bool], used: &mut Vec<u32>| -> String {
        // A fraction's bar is a little wider than its parts.
        let (x0, y0, x1, y1) = union(sel.iter().map(|&i| gs[i]));
        let room = 0.3 * size;
        let inner: Vec<usize> = (0..bars.len())
            .filter(|&j| {
                let b = bars[j];
                !bar_done[j] && b.x0 >= x0 - room && b.x1 <= x1 + room && b.y0 >= y0 - 0.5 && b.y1 <= y1 + 0.5
            })
            .collect();
        for &j in &inner {
            bar_done[j] = true;
        }
        for &i in sel {
            taken[i] = true;
        }
        let sub_gs: Vec<&Glyph> = sel.iter().map(|&i| gs[i]).collect();
        let sub_bars: Vec<&Bar> = inner.iter().map(|&j| bars[j]).collect();
        layout(build(&sub_gs, &sub_bars, used, depth + 1), depth + 1)
    };

    if depth < MAX_DEPTH {
        // Radicals: the √ and its bar, over what is under the bar.
        for r in 0..gs.len() {
            let g = gs[r];
            if taken[r] || g.ch != '√' {
                continue;
            }
            let bar = (0..bars.len()).find(|&j| {
                let b = bars[j];
                !bar_done[j] && b.x0 >= g.x1 - 0.6 * size && b.x0 <= g.x1 + 0.3 * size && (b.mid() - g.y0).abs() <= 0.5 * size
            });
            let Some(bj) = bar else { continue };
            let b = bars[bj];
            let under: Vec<usize> = (0..gs.len())
                .filter(|&i| {
                    let (cx, cy) = center(gs[i]);
                    i != r && !taken[i] && cx > b.x0 && cx < b.x1 && cy > b.mid() && gs[i].y1 <= g.y1 + 0.3 * size
                })
                .collect();
            let index: Vec<usize> = (0..gs.len())
                .filter(|&i| {
                    let (cx, cy) = center(gs[i]);
                    i != r && !taken[i] && gs[i].size < SMALL * size && cx < g.x0 + 0.5 * (g.x1 - g.x0) && cx > g.x0 - size && cy < (g.y0 + g.y1) / 2.0 && cy > g.y0 - size
                })
                .collect();
            taken[r] = true;
            bar_done[bj] = true;
            used.push(b.index);
            let (mut x0, mut y0, x1, y1) = (g.x0, g.y0.min(b.y0), b.x1.max(g.x1), g.y1);
            let idx = if index.is_empty() {
                String::new()
            } else {
                let (ix0, iy0, _, _) = union(index.iter().map(|&i| gs[i]));
                x0 = x0.min(ix0);
                y0 = y0.min(iy0);
                format!("[{}]", part(&index, &mut taken, &mut bar_done, used))
            };
            let body = part(&under, &mut taken, &mut bar_done, used);
            atoms.push(Atom { tex: format!("\\sqrt{idx}{{{body}}}"), kind: Kind::Ord, text: None, roman: false, x0, y0, x1, y1, baseline: g.baseline, size: g.size });
        }

        // Fractions: the widest bar first, so a fraction inside another's numerator is
        // built inside it.
        let mut order: Vec<usize> = (0..bars.len()).collect();
        order.sort_by(|&a, &b| bars[b].width().total_cmp(&bars[a].width()));
        for bi in order {
            if bar_done[bi] {
                continue;
            }
            let b = bars[bi];
            let mid = b.mid();
            let under_bar = |g: &Glyph| {
                let cx = (g.x0 + g.x1) / 2.0;
                cx >= b.x0 - 0.05 * size && cx <= b.x1 + 0.05 * size
            };
            let reach = 3.0 * size;
            let num: Vec<usize> = (0..gs.len())
                .filter(|&i| !taken[i] && under_bar(gs[i]) && gs[i].y1 <= mid + 0.1 * size && gs[i].y1 >= mid - reach)
                .collect();
            let den: Vec<usize> = (0..gs.len())
                .filter(|&i| !taken[i] && under_bar(gs[i]) && gs[i].y0 >= mid - 0.1 * size && gs[i].y0 <= mid + reach)
                .collect();
            if num.is_empty() || den.is_empty() {
                continue;
            }
            bar_done[bi] = true;
            used.push(b.index);
            let (nx0, ny0, nx1, _) = union(num.iter().map(|&i| gs[i]));
            let (dx0, _, dx1, dy1) = union(den.iter().map(|&i| gs[i]));
            let n = part(&num, &mut taken, &mut bar_done, used);
            let d = part(&den, &mut taken, &mut bar_done, used);
            let fsize = num.iter().chain(&den).map(|&i| gs[i].size).fold(0.0, f32::max);
            atoms.push(Atom {
                tex: format!("\\frac{{{n}}}{{{d}}}"),
                kind: Kind::Ord,
                text: None,
                roman: false,
                x0: b.x0.min(nx0).min(dx0),
                y0: ny0,
                x1: b.x1.max(nx1).max(dx1),
                y1: dy1,
                // The bar sits on the math axis, about a quarter em above the baseline.
                baseline: mid + 0.25 * fsize,
                size: fsize,
            });
        }

        // Big operators with limits under and over them. Each glyph's limits belong
        // to the operator nearest it (∏'s beside ∑'s), worked out once.
        let ops: Vec<usize> = (0..gs.len()).filter(|&i| !taken[i] && big_op(gs[i].ch).is_some()).take(MAX_OPERATORS).collect();
        let owner: Vec<Option<usize>> = (0..gs.len())
            .map(|i| {
                let cx = center(gs[i]).0;
                ops.iter().copied().filter(|&p| p != i).min_by(|&a, &b| (cx - center(gs[a]).0).abs().total_cmp(&(cx - center(gs[b]).0).abs()))
            })
            .collect();
        for &o in &ops {
            let g = gs[o];
            let Some(op) = big_op(g.ch) else { continue };
            if taken[o] {
                continue;
            }
            let near = |i: usize| {
                let (cx, _) = center(gs[i]);
                i != o && cx >= g.x0 - 0.6 * size && cx <= g.x1 + 0.6 * size
            };
            let not_mine: Vec<bool> = (0..gs.len()).map(|i| taken[i] || owner[i] != Some(o)).collect();
            let below = grow(gs, &not_mine, (0..gs.len()).filter(|&i| !not_mine[i] && near(i) && center(gs[i]).1 > g.y1 && gs[i].y0 <= g.y1 + 1.5 * size).collect(), size);
            let above = grow(gs, &not_mine, (0..gs.len()).filter(|&i| !not_mine[i] && near(i) && center(gs[i]).1 < g.y0 && gs[i].y1 >= g.y0 - 1.5 * size).collect(), size);
            if below.is_empty() && above.is_empty() {
                continue;
            }
            taken[o] = true;
            let (mut x0, mut y0, mut x1, mut y1) = (g.x0, g.y0, g.x1, g.y1);
            for &i in below.iter().chain(&above) {
                x0 = x0.min(gs[i].x0);
                y0 = y0.min(gs[i].y0);
                x1 = x1.max(gs[i].x1);
                y1 = y1.max(gs[i].y1);
            }
            let mut tex = op.to_string();
            if !below.is_empty() {
                tex += &format!("_{}", group(&part(&below, &mut taken, &mut bar_done, used)));
            }
            if !above.is_empty() {
                tex += &format!("^{}", group(&part(&above, &mut taken, &mut bar_done, used)));
            }
            atoms.push(Atom { tex, kind: Kind::Op, text: None, roman: false, x0, y0, x1, y1, baseline: g.baseline, size: g.size });
        }
    }

    // Accents: over the letter below them.
    let mut accents: HashMap<usize, Vec<&'static str>> = HashMap::new();
    for a in 0..gs.len() {
        let Some(cmd) = accent(gs[a].ch) else { continue };
        if taken[a] {
            continue;
        }
        let (ax, ay) = center(gs[a]);
        let base = (0..gs.len())
            .filter(|&i| {
                let g = gs[i];
                i != a && !taken[i] && accent(g.ch).is_none() && ax >= g.x0 - 0.15 * size && ax <= g.x1 + 0.15 * size && ay < g.y0 + 0.3 * (g.y1 - g.y0)
            })
            .min_by(|&i, &j| (center(gs[i]).0 - ax).abs().total_cmp(&(center(gs[j]).0 - ax).abs()));
        if let Some(i) = base {
            taken[a] = true;
            accents.entry(i).or_default().push(cmd);
        }
    }

    for (i, g) in gs.iter().enumerate() {
        if taken[i] {
            continue;
        }
        let mut t = char_tok(g.ch, g.style);
        if let Some(cmds) = accents.get(&i) {
            for cmd in cmds {
                t.tex = format!("{cmd}{{{}}}", t.tex);
            }
            t.text = None;
            t.roman = false;
        }
        atoms.push(Atom { tex: t.tex, kind: t.kind, text: t.text, roman: t.roman, x0: g.x0, y0: g.y0, x1: g.x1, y1: g.y1, baseline: g.baseline, size: g.size });
    }
    atoms
}

/// Glyphs next to `seeds` on the same line, so a limit wider than its operator is
/// read whole (`i∈B` under a ∑).
fn grow(gs: &[&Glyph], taken: &[bool], seeds: Vec<usize>, size: f32) -> Vec<usize> {
    let mut sel = seeds;
    loop {
        let Some(&first) = sel.first() else { return sel };
        let line = gs[first].baseline;
        let (x0, _, x1, _) = union(sel.iter().map(|&i| gs[i]));
        let more: Vec<usize> = (0..gs.len())
            .filter(|&i| {
                let g = gs[i];
                !taken[i] && !sel.contains(&i) && (g.baseline - line).abs() <= 0.6 * g.size.max(1.0) && g.x0 - x1 <= 0.5 * size && x0 - g.x1 <= 0.5 * size
            })
            .collect();
        if more.is_empty() {
            return sel;
        }
        sel.extend(more);
    }
}

/// The main baseline of a level: the one most full-size atoms sit on.
fn main_baseline(atoms: &[Atom], size: f32) -> f32 {
    let full: Vec<&Atom> = atoms.iter().filter(|a| a.size >= SMALL * size).collect();
    let tol = 0.15 * size;
    let mut best = (0usize, f32::MAX, 0.0f32);
    for a in &full {
        let n = full.iter().filter(|b| (b.baseline - a.baseline).abs() <= tol).count();
        if n > best.0 || (n == best.0 && a.x0 < best.1) {
            best = (n, a.x0, a.baseline);
        }
    }
    best.2
}

/// An atom on the main baseline, with the scripts that follow it.
struct Node {
    atom: Atom,
    sub: Vec<Atom>,
    sup: Vec<Atom>,
}

/// Lays out one level: atoms on the main baseline in order, each with the raised
/// and lowered atoms after it as its superscript and subscript.
fn layout(mut atoms: Vec<Atom>, depth: u32) -> String {
    if atoms.is_empty() {
        return String::new();
    }
    atoms.sort_by(|a, b| a.x0.total_cmp(&b.x0));
    // Scripts of scripts this deep are read flat.
    if depth >= MAX_DEPTH {
        return atoms.iter().map(|a| a.tex.as_str()).collect::<Vec<_>>().join(" ");
    }
    let size = atoms.iter().map(|a| a.size).fold(0.0, f32::max);
    let main = main_baseline(&atoms, size);
    let mut nodes: Vec<Node> = Vec::new();
    for a in atoms {
        let off = a.baseline - main;
        // Scripts are set smaller and moved a little; a full-size atom must move further.
        let step = if a.size < SMALL * size { 0.08 * size } else { 0.25 * size };
        if off.abs() <= step {
            nodes.push(Node { atom: a, sub: Vec::new(), sup: Vec::new() });
            continue;
        }
        if nodes.is_empty() {
            let empty = Atom { tex: "{}".into(), kind: Kind::Ord, text: None, roman: false, x0: a.x0, y0: a.y0, x1: a.x0, y1: a.y0, baseline: main, size };
            nodes.push(Node { atom: empty, sub: Vec::new(), sup: Vec::new() });
        }
        let last = nodes.last_mut().unwrap();
        if off < 0.0 { last.sup.push(a) } else { last.sub.push(a) }
    }
    serialize(nodes, size, depth)
}

/// LaTeX output that spaces itself: around relations and binary operators, after
/// punctuation, and wherever a command would run into a letter.
#[derive(Default)]
struct Out {
    s: String,
    prev: Option<Kind>,
}

impl Out {
    fn push(&mut self, tex: &str, kind: Kind) {
        // A binary operator with nothing on its left is a sign ("-x").
        let kind = if kind == Kind::Bin && matches!(self.prev, None | Some(Kind::Bin | Kind::Rel | Kind::Open | Kind::Punct | Kind::Op)) {
            Kind::Ord
        } else {
            kind
        };
        let spaced = matches!(kind, Kind::Rel | Kind::Bin | Kind::Op) || matches!(self.prev, Some(Kind::Rel | Kind::Bin | Kind::Punct | Kind::Op));
        if !self.s.is_empty() && (spaced || runs_into(&self.s, tex)) {
            self.s.push(' ');
        }
        self.s.push_str(tex);
        self.prev = Some(kind);
    }

    /// Scripts, straight after what they belong to.
    fn raw(&mut self, tex: &str) {
        self.s.push_str(tex);
    }
}

/// Whether `next` would join a command at the end of `s` (`\alpha` + `x`).
fn runs_into(s: &str, next: &str) -> bool {
    let word = s.trim_end_matches(|c: char| c.is_ascii_alphabetic());
    word.len() < s.len() && word.ends_with('\\') && next.starts_with(|c: char| c.is_ascii_alphabetic())
}

/// A script or limit: braced unless it is one letter or digit.
fn group(s: &str) -> String {
    if s.chars().count() == 1 && s.chars().all(|c| c.is_ascii_alphanumeric()) { s.to_string() } else { format!("{{{s}}}") }
}

fn scripts(out: &mut Out, sub: Vec<Atom>, sup: Vec<Atom>, depth: u32) {
    if !sub.is_empty() {
        out.raw(&format!("_{}", group(&layout(sub, depth + 1))));
    }
    if !sup.is_empty() {
        let s = layout(sup, depth + 1);
        if !s.is_empty() && s.chars().all(|c| c == '\'') {
            out.raw(&s);
        } else {
            out.raw(&format!("^{}", group(&s)));
        }
    }
}

fn serialize(nodes: Vec<Node>, size: f32, depth: u32) -> String {
    let mut out = Out::default();
    // Tall brackets that pair up become \left … \right.
    let mut pair: Vec<Option<&'static str>> = vec![None; nodes.len()];
    let mut open: Vec<usize> = Vec::new();
    for (i, n) in nodes.iter().enumerate() {
        match n.atom.kind {
            Kind::Open => open.push(i),
            Kind::Close => {
                if let Some(o) = open.pop()
                    && nodes[o].atom.tall()
                    && n.atom.tall()
                {
                    pair[o] = Some("\\left");
                    pair[i] = Some("\\right");
                }
            }
            _ => {}
        }
    }

    let mut nodes: Vec<Option<Node>> = nodes.into_iter().map(Some).collect();
    let mut last_x1: Option<f32> = None;
    let mut i = 0;
    while i < nodes.len() {
        let n = nodes[i].as_ref().unwrap();
        // A run of prose: \text{ST-EX}.
        if n.atom.text.is_some() {
            let mut j = i;
            let mut s = String::new();
            while j < nodes.len() {
                let m = nodes[j].as_ref().unwrap();
                if m.atom.text.is_none() || (j > i && !(nodes[j - 1].as_ref().unwrap().sub.is_empty() && nodes[j - 1].as_ref().unwrap().sup.is_empty())) {
                    break;
                }
                if j > i && m.atom.x0 - nodes[j - 1].as_ref().unwrap().atom.x1 > 0.2 * size {
                    s.push(' ');
                }
                s.push(m.atom.text.unwrap());
                j += 1;
            }
            if j - i >= 2 && s.chars().any(|c| c.is_alphabetic()) {
                // Words keep the spaces that set them off from a letter or bracket
                // beside them (LaTeX spaces relations and operators itself).
                let start = nodes[i].as_ref().unwrap().atom.x0;
                let end = nodes[j - 1].as_ref().unwrap().atom.x1;
                let plain = |k: Kind| matches!(k, Kind::Ord | Kind::Open | Kind::Close);
                let before = last_x1.is_some_and(|x| start - x > 0.2 * size) && out.prev.is_some_and(plain);
                let scripted = { let last = nodes[j - 1].as_ref().unwrap(); !last.sub.is_empty() || !last.sup.is_empty() };
                let after = !scripted && nodes.get(j).and_then(|n| n.as_ref()).is_some_and(|n| n.atom.x0 - end > 0.2 * size && plain(n.atom.kind));
                let (before, after) = (if before { " " } else { "" }, if after { " " } else { "" });
                out.push(&format!("\\text{{{before}{}{after}}}", s.trim()), Kind::Ord);
                let last = nodes[j - 1].take().unwrap();
                last_x1 = Some(last.atom.x1);
                scripts(&mut out, last.sub, last.sup, depth);
                i = j;
                continue;
            }
        }
        // A run of upright letters: \mathrm{TrustedSQL}, \max.
        if n.atom.roman {
            let mut j = i;
            let mut s = String::new();
            while j < nodes.len() {
                let m = nodes[j].as_ref().unwrap();
                if !m.atom.roman || (j > i && (!nodes[j - 1].as_ref().unwrap().sub.is_empty() || !nodes[j - 1].as_ref().unwrap().sup.is_empty() || m.atom.x0 - nodes[j - 1].as_ref().unwrap().atom.x1 > 0.2 * size)) {
                    break;
                }
                // "\mathrm{x}" → "x".
                s.push_str(&m.atom.tex["\\mathrm{".len()..m.atom.tex.len() - 1]);
                j += 1;
            }
            let tex = if FUNCTIONS.contains(&s.as_str()) { format!("\\{s}") } else { format!("\\mathrm{{{s}}}") };
            out.push(&tex, Kind::Ord);
            let last = nodes[j - 1].take().unwrap();
            last_x1 = Some(last.atom.x1);
            scripts(&mut out, last.sub, last.sup, depth);
            i = j;
            continue;
        }
        let n = nodes[i].take().unwrap();
        last_x1 = Some(n.atom.x1);
        let tex = match pair[i] {
            Some(lr) => format!("{lr}{}", n.atom.tex),
            None => n.atom.tex,
        };
        out.push(&tex, n.atom.kind);
        scripts(&mut out, n.sub, n.sup, depth);
        i += 1;
    }
    out.s
}

#[cfg(test)]
mod tests;
