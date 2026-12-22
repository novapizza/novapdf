//! Mathematics inside a paragraph: `$…$` in a text block's text. The UI typesets
//! each one (MathJax) and sends its size and outlines with the block
//! (`TextBlock.math`); here the text is prepared for layout, each `$…$` that has
//! its outlines becoming one character of a private range, as wide as the
//! mathematics, that a line never breaks inside. One the UI sent no outlines for
//! (LaTeX with a mistake in it) stays as the text it is.
//!
//! `spans` is the rule for what `$…$` is mathematics. `src/lib/inlineMath.ts` has
//! the same rule; the two are matched up by the LaTeX itself, so where they ever
//! disagree the text is drawn as typed, never with another span's outlines.

/// Most `$…$` drawn as mathematics in one block; the rest stay as text.
pub const MAX_INLINE: usize = 64;
/// The characters that stand for mathematics in prepared text: the first, and one
/// past the last.
const FIRST: u32 = 0xE000;
const END: u32 = FIRST + MAX_INLINE as u32;

/// A `$…$` in text: where it is in bytes, dollars included, and the LaTeX between.
#[derive(Debug, PartialEq, Clone, Copy)]
pub struct Span<'a> {
    pub start: usize,
    pub end: usize,
    pub latex: &'a str,
}

/// The `$…$` of a text. One opens at a `$` followed by something other than a space
/// or another `$`, and closes at the next `$` on the line that follows something
/// other than a space or a backslash and is not followed by a digit: "$5 and $6" is
/// two prices, and `\$` is a dollar sign, in text and in LaTeX.
pub fn spans(text: &str) -> Vec<Span<'_>> {
    let chars: Vec<(usize, char)> = text.char_indices().collect();
    let mut out = Vec::new();
    let mut i = 0;
    while i < chars.len() {
        let (start, c) = chars[i];
        let escaped = i > 0 && chars[i - 1].1 == '\\';
        let opens = c == '$' && !escaped && chars.get(i + 1).is_some_and(|&(_, n)| !n.is_whitespace() && n != '$');
        if !opens {
            i += 1;
            continue;
        }
        let close = (i + 2..chars.len()).take_while(|&j| chars[j - 1].1 != '\n').find(|&j| {
            let before = chars[j - 1].1;
            chars[j].1 == '$' && !before.is_whitespace() && before != '\\' && !chars.get(j + 1).is_some_and(|&(_, n)| n.is_ascii_digit())
        });
        match close {
            Some(j) => {
                out.push(Span { start, end: chars[j].0 + 1, latex: &text[start + 1..chars[j].0] });
                i = j + 1;
            }
            // What closes does not depend on what opened: with no closer for this
            // `$` on its line there is none for a later one either, so the rest of
            // the line is skipped and the scan stays linear in the text.
            None => i = (i + 1..chars.len()).find(|&k| chars[k].1 == '\n').map_or(chars.len(), |k| k + 1),
        }
    }
    out
}

/// The text without its `$…$`: what a font must have the characters of.
pub fn prose(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut at = 0;
    for s in spans(text) {
        out.push_str(&text[at..s.start]);
        at = s.end;
    }
    out.push_str(&text[at..]);
    out
}

/// Which piece of mathematics a character of prepared text stands for.
pub fn stands_for(c: char) -> Option<usize> {
    let u = c as u32;
    (FIRST..END).contains(&u).then(|| (u - FIRST) as usize)
}

/// Text ready for layout.
#[derive(Debug, PartialEq)]
pub struct Prepared {
    /// The text, each `$…$` drawn as mathematics replaced by one character.
    pub text: String,
    /// For each of those characters in order: which of the block's mathematics it is.
    pub math: Vec<usize>,
    /// Where each sits in `text`, and how many bytes of the original it replaced.
    places: Vec<(usize, usize)>,
}

impl Prepared {
    /// Where in the original text each `$…$` drawn as mathematics is: its start
    /// and length, in bytes.
    pub fn spans(&self) -> impl Iterator<Item = (usize, usize)> + '_ {
        let mut shift = 0;
        self.places.iter().map(move |&(pos, len)| {
            let start = pos + shift;
            shift += len - FIRST_LEN;
            (start, len)
        })
    }

    /// A byte offset in the original text, from one in the prepared text (at a
    /// character boundary, as line starts are).
    pub fn original(&self, at: usize) -> usize {
        self.places.iter().take_while(|&&(pos, _)| pos < at).fold(at, |o, &(_, len)| o + len - FIRST_LEN)
    }
}

/// How many bytes a stand-in character takes (U+E000 on: three in UTF-8).
const FIRST_LEN: usize = 3;

/// Prepares text for layout. `latex`: the LaTeX of each piece of mathematics sent
/// with the block, in the order they are in the text. A `$…$` is taken for the next
/// of them only when its LaTeX is that piece's; any other stays text.
pub fn prepare(text: &str, latex: &[&str]) -> Prepared {
    let mut out = Prepared { text: String::with_capacity(text.len()), math: Vec::new(), places: Vec::new() };
    // A stand-in character already in the text would be taken for mathematics.
    let plain = |out: &mut String, s: &str| out.extend(s.chars().map(|c| if stands_for(c).is_some() { '\u{FFFD}' } else { c }));
    let mut next = 0;
    let mut at = 0;
    for s in spans(text) {
        if out.math.len() == MAX_INLINE {
            break;
        }
        let Some(k) = latex[next..].iter().position(|l| *l == s.latex).map(|d| next + d) else { continue };
        plain(&mut out.text, &text[at..s.start]);
        out.places.push((out.text.len(), s.end - s.start));
        out.text.push(char::from_u32(FIRST + out.math.len() as u32).unwrap_or('\u{FFFD}'));
        out.math.push(k);
        next = k + 1;
        at = s.end;
    }
    plain(&mut out.text, &text[at..]);
    out
}

/// A piece of a line of prepared text.
#[derive(Debug, PartialEq)]
pub enum Piece<'a> {
    Text(&'a str),
    /// The nth stand-in character of the block.
    Math(usize),
}

/// A line of prepared text as runs of text and mathematics, in order.
pub fn pieces(line: &str) -> Vec<Piece<'_>> {
    let mut out = Vec::new();
    let mut at = 0;
    for (i, c) in line.char_indices() {
        if let Some(n) = stands_for(c) {
            if at < i {
                out.push(Piece::Text(&line[at..i]));
            }
            out.push(Piece::Math(n));
            at = i + c.len_utf8();
        }
    }
    if at < line.len() {
        out.push(Piece::Text(&line[at..]));
    }
    out
}

/// The width of prepared text: its text measured by `text`, and each piece of
/// mathematics as wide as `widths` says (by stand-in character).
pub fn measure(s: &str, widths: &[f32], text: &mut dyn FnMut(&str) -> f32) -> f32 {
    pieces(s)
        .into_iter()
        .map(|p| match p {
            Piece::Text(t) => text(t),
            Piece::Math(n) => widths.get(n).copied().unwrap_or(0.0),
        })
        .sum()
}

#[cfg(test)]
mod tests;
