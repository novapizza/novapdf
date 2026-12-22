//! Byte-level removal of objects from a page content stream.
//!
//! Why not let PDFium do it: removing an object makes PDFium rewrite the whole content
//! stream that held it, and its writer drops per-glyph spacing (`TJ` offsets, `Tw`),
//! which ruins justified text. Worse, many PDFs (Word's export among them) split one
//! text block across several streams, with later streams positioning text relative to
//! where the earlier one stopped; rewriting one stream then shifts every stream after it.
//!
//! So instead we edit the decoded content bytes directly: find the operators that
//! produced the objects to remove and splice out exactly those, leaving every other
//! byte unchanged.
//!
//! Matching uses PDFium's own object list: PDFium creates top-level objects in the
//! order of their painting operators, so we walk the operators, pair each PDFium object
//! with the next operator of the same kind, and for text also require the same origin.
//! If the two cannot be paired, nothing is changed and an error is returned.

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ObjKind {
    Text,
    Path,
    Image,
    Shading,
    Form,
}

/// What PDFium reports for one top-level page object.
#[derive(Clone, Debug)]
pub struct ObjDesc {
    pub kind: ObjKind,
    /// Text objects: origin of the first glyph in page space (the matrix's e, f).
    pub origin: Option<(f32, f32)>,
    /// Bounds in page space (left, bottom, right, top), to tell whether a moved
    /// object stays inside the clip it is drawn under.
    pub bounds: Option<[f32; 4]>,
}

// ---------- tokenizer ----------

#[derive(Clone, Debug)]
enum Operand {
    Num(f32),
    /// A string; `true` when it holds no bytes.
    Str(bool),
    Arr(Vec<Operand>),
    Other,
}

struct Op {
    /// Start of the first operand (or of the operator when it has none).
    start: usize,
    /// Start of the operator keyword.
    op_start: usize,
    end: usize,
    name: Vec<u8>,
    operands: Vec<Operand>,
    operand_spans: Vec<(usize, usize)>,
}

fn is_ws(c: u8) -> bool {
    matches!(c, b' ' | b'\t' | b'\r' | b'\n' | b'\x0c' | b'\0')
}

fn is_delim(c: u8) -> bool {
    matches!(c, b'(' | b')' | b'<' | b'>' | b'[' | b']' | b'{' | b'}' | b'/' | b'%')
}

struct Lexer<'a> {
    s: &'a [u8],
    i: usize,
}

enum Tok {
    Operand(Operand),
    ArrEnd,
    DictEnd,
    Keyword(usize, usize),
}

impl<'a> Lexer<'a> {
    fn skip_ws(&mut self) {
        while self.i < self.s.len() {
            let c = self.s[self.i];
            if is_ws(c) {
                self.i += 1;
            } else if c == b'%' {
                while self.i < self.s.len() && !matches!(self.s[self.i], b'\r' | b'\n') {
                    self.i += 1;
                }
            } else {
                break;
            }
        }
    }

    fn literal_string(&mut self) -> Result<bool, String> {
        // At '('.
        self.i += 1;
        let start = self.i;
        let mut depth = 1;
        while self.i < self.s.len() {
            match self.s[self.i] {
                b'\\' => self.i += 2,
                b'(' => {
                    depth += 1;
                    self.i += 1;
                }
                b')' => {
                    depth -= 1;
                    self.i += 1;
                    if depth == 0 {
                        return Ok(self.i - 1 == start);
                    }
                }
                _ => self.i += 1,
            }
        }
        Err("Unterminated string in page content".into())
    }

    fn next(&mut self) -> Result<Option<(usize, Tok)>, String> {
        self.skip_ws();
        if self.i >= self.s.len() {
            return Ok(None);
        }
        let start = self.i;
        let c = self.s[self.i];
        let tok = match c {
            b'(' => Tok::Operand(Operand::Str(self.literal_string()?)),
            b'<' if self.s.get(self.i + 1) == Some(&b'<') => {
                self.i += 2;
                let mut depth = 1;
                loop {
                    match self.next()? {
                        None => return Err("Unterminated dictionary in page content".into()),
                        Some((_, Tok::DictEnd)) => {
                            depth -= 1;
                            if depth == 0 {
                                break;
                            }
                        }
                        Some(_) => {}
                    }
                }
                Tok::Operand(Operand::Other)
            }
            b'<' => {
                self.i += 1;
                let mut empty = true;
                while self.i < self.s.len() && self.s[self.i] != b'>' {
                    if !is_ws(self.s[self.i]) {
                        empty = false;
                    }
                    self.i += 1;
                }
                self.i += 1;
                Tok::Operand(Operand::Str(empty))
            }
            b'>' if self.s.get(self.i + 1) == Some(&b'>') => {
                self.i += 2;
                Tok::DictEnd
            }
            b'[' => {
                self.i += 1;
                let mut items = Vec::new();
                loop {
                    match self.next()? {
                        None => return Err("Unterminated array in page content".into()),
                        Some((_, Tok::ArrEnd)) => break,
                        Some((_, Tok::Operand(o))) => items.push(o),
                        Some(_) => items.push(Operand::Other),
                    }
                }
                Tok::Operand(Operand::Arr(items))
            }
            b']' => {
                self.i += 1;
                Tok::ArrEnd
            }
            b'/' => {
                self.i += 1;
                while self.i < self.s.len() && !is_ws(self.s[self.i]) && !is_delim(self.s[self.i]) {
                    self.i += 1;
                }
                Tok::Operand(Operand::Other)
            }
            _ => {
                while self.i < self.s.len() && !is_ws(self.s[self.i]) && !is_delim(self.s[self.i]) {
                    self.i += 1;
                }
                if self.i == start {
                    // A stray delimiter such as ')' or '}': skip it.
                    self.i += 1;
                    return self.next();
                }
                let word = &self.s[start..self.i];
                if let Some(n) = std::str::from_utf8(word).ok().and_then(|w| w.parse::<f32>().ok()) {
                    Tok::Operand(Operand::Num(n))
                } else if matches!(word, b"true" | b"false" | b"null") {
                    Tok::Operand(Operand::Other)
                } else {
                    Tok::Keyword(start, self.i)
                }
            }
        };
        Ok(Some((start, tok)))
    }

    /// After `ID`: skip the inline image data up to and including `EI`.
    fn skip_inline_image(&mut self) -> Result<(), String> {
        self.i += 1; // the single whitespace after ID
        while self.i + 1 < self.s.len() {
            let at_ei = &self.s[self.i..self.i + 2] == b"EI"
                && self.i > 0
                && is_ws(self.s[self.i - 1])
                && self.s.get(self.i + 2).is_none_or(|&c| is_ws(c));
            if at_ei {
                self.i += 2;
                return Ok(());
            }
            self.i += 1;
        }
        Err("Unterminated inline image in page content".into())
    }
}

fn tokenize(s: &[u8]) -> Result<Vec<Op>, String> {
    let mut lx = Lexer { s, i: 0 };
    let mut ops = Vec::new();
    let mut operands = Vec::new();
    let mut spans = Vec::new();
    while let Some((start, tok)) = lx.next()? {
        match tok {
            Tok::Operand(o) => {
                operands.push(o);
                spans.push((start, lx.i));
            }
            Tok::ArrEnd | Tok::DictEnd => {}
            Tok::Keyword(a, b) => {
                let name = s[a..b].to_vec();
                let op_start = spans.first().map_or(a, |sp| sp.0);
                if name == b"BI" {
                    // Inline image: BI <dict entries> ID <data> EI is one object.
                    loop {
                        match lx.next()? {
                            None => return Err("Unterminated inline image in page content".into()),
                            Some((ka, Tok::Keyword(_, kb))) if &s[ka..kb] == b"ID" => break,
                            Some(_) => {}
                        }
                    }
                    lx.skip_inline_image()?;
                }
                ops.push(Op {
                    start: op_start,
                    op_start: a,
                    end: lx.i,
                    name,
                    operands: std::mem::take(&mut operands),
                    operand_spans: std::mem::take(&mut spans),
                });
            }
        }
    }
    Ok(ops)
}

// ---------- interpretation ----------

pub(super) type M = [f32; 6];
pub(super) const IDENTITY: M = [1.0, 0.0, 0.0, 1.0, 0.0, 0.0];

/// `a` then `b`.
pub(super) fn mul(a: &M, b: &M) -> M {
    [
        a[0] * b[0] + a[1] * b[2],
        a[0] * b[1] + a[1] * b[3],
        a[2] * b[0] + a[3] * b[2],
        a[2] * b[1] + a[3] * b[3],
        a[4] * b[0] + a[5] * b[2] + b[4],
        a[4] * b[1] + a[5] * b[3] + b[5],
    ]
}

fn nums(op: &Op) -> Vec<f32> {
    op.operands
        .iter()
        .filter_map(|o| if let Operand::Num(n) = o { Some(*n) } else { None })
        .collect()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum EventKind {
    Text,
    Path,
    XObject,
    InlineImage,
    Shading,
}

struct Event {
    kind: EventKind,
    op: usize,
    origin: Option<(f32, f32)>,
    /// Text render mode in effect (to restore after hiding a run).
    render_mode: i32,
    /// The first operator of the object: where a path's construction starts.
    first: usize,
    /// The transformation in effect, and for text the text matrix (its translation
    /// is only right while the origin is known), font size, horizontal scale and rise.
    ctm: M,
    tm: M,
    font_size: f32,
    h_scale: f32,
    rise: f32,
    /// The clip the object is drawn under.
    clip: Clip,
    /// A path that also sets the clip (`W`): it cannot be wrapped in `q … Q`.
    clips: bool,
}

/// The clip in effect, as far as moving an object needs to know it.
#[derive(Debug, Clone, Copy, PartialEq)]
enum Clip {
    None,
    /// An upright rectangle in page space: (left, bottom, right, top).
    Rect([f32; 4]),
    /// Any other shape.
    Complex,
}

impl Clip {
    fn and(self, other: Clip) -> Clip {
        match (self, other) {
            (Clip::None, c) | (c, Clip::None) => c,
            (Clip::Rect(a), Clip::Rect(b)) => Clip::Rect([a[0].max(b[0]), a[1].max(b[1]), a[2].min(b[2]), a[3].min(b[3])]),
            _ => Clip::Complex,
        }
    }

    /// Whether `bounds`, moved by (dx, dy), is still drawn whole under this clip.
    fn holds(self, bounds: Option<[f32; 4]>, dx: f32, dy: f32) -> bool {
        const SLACK: f32 = 0.5;
        match (self, bounds) {
            (Clip::None, _) => true,
            (Clip::Rect(c), Some(b)) => {
                b[0] + dx >= c[0] - SLACK && b[1] + dy >= c[1] - SLACK && b[2] + dx <= c[2] + SLACK && b[3] + dy <= c[3] + SLACK
            }
            _ => false,
        }
    }
}

/// The graphics state `q` saves, as far as it is followed here.
#[derive(Clone, Copy)]
struct Gs {
    ctm: M,
    render_mode: i32,
    font_size: f32,
    h_scale: f32,
    rise: f32,
    clip: Clip,
}

/// `x y w h re` under `ctm` as an upright rectangle in page space; `None` when the
/// transformation turns or skews it.
fn upright_rect(n: &[f32], ctm: &M) -> Option<[f32; 4]> {
    let upright = (ctm[1].abs() < 1e-6 && ctm[2].abs() < 1e-6) || (ctm[0].abs() < 1e-6 && ctm[3].abs() < 1e-6);
    if n.len() != 4 || !upright {
        return None;
    }
    let at = |x: f32, y: f32| (ctm[0] * x + ctm[2] * y + ctm[4], ctm[1] * x + ctm[3] * y + ctm[5]);
    let (x0, y0) = at(n[0], n[1]);
    let (x1, y1) = at(n[0] + n[2], n[1] + n[3]);
    Some([x0.min(x1), y0.min(y1), x0.max(x1), y0.max(y1)])
}

fn shows_text(op: &Op) -> bool {
    let has_text = |o: &Operand| match o {
        Operand::Str(empty) => !empty,
        Operand::Arr(items) => items.iter().any(|i| matches!(i, Operand::Str(false))),
        _ => false,
    };
    op.operands.last().is_some_and(has_text)
}

fn interpret(ops: &[Op]) -> Vec<Event> {
    let mut events = Vec::new();
    let mut gs = Gs { ctm: IDENTITY, render_mode: 0, font_size: 0.0, h_scale: 1.0, rise: 0.0, clip: Clip::None };
    let mut stack: Vec<Gs> = Vec::new();
    let (mut tm, mut tlm) = (IDENTITY, IDENTITY);
    let mut leading = 0.0f32;
    let mut known = true;
    // The path under construction: its first operator, the rectangle it is while it
    // is one `re` and nothing else, and whether it becomes the clip (`W`).
    let mut path: Option<usize> = None;
    let mut path_rect: Option<[f32; 4]> = None;
    let mut path_clips = false;

    for (k, op) in ops.iter().enumerate() {
        let n = nums(op);
        let next_line = |tm: &mut M, tlm: &mut M, tx: f32, ty: f32| {
            *tlm = mul(&[1.0, 0.0, 0.0, 1.0, tx, ty], tlm);
            *tm = *tlm;
        };
        let event = |kind: EventKind, origin: Option<(f32, f32)>, first: usize, clips: bool, gs: &Gs, tm: &M| Event {
            kind,
            op: k,
            origin,
            render_mode: gs.render_mode,
            first,
            ctm: gs.ctm,
            tm: *tm,
            font_size: gs.font_size,
            h_scale: gs.h_scale,
            rise: gs.rise,
            clip: gs.clip,
            clips,
        };
        match op.name.as_slice() {
            b"q" => stack.push(gs),
            b"Q" => {
                if let Some(saved) = stack.pop() {
                    gs = saved;
                }
            }
            b"cm" if n.len() == 6 => gs.ctm = mul(&[n[0], n[1], n[2], n[3], n[4], n[5]], &gs.ctm),
            b"BT" => {
                tm = IDENTITY;
                tlm = IDENTITY;
                known = true;
            }
            b"Tm" if n.len() == 6 => {
                tm = [n[0], n[1], n[2], n[3], n[4], n[5]];
                tlm = tm;
                known = true;
            }
            b"Td" if n.len() == 2 => {
                next_line(&mut tm, &mut tlm, n[0], n[1]);
                known = true;
            }
            b"TD" if n.len() == 2 => {
                leading = -n[1];
                next_line(&mut tm, &mut tlm, n[0], n[1]);
                known = true;
            }
            b"T*" => {
                next_line(&mut tm, &mut tlm, 0.0, -leading);
                known = true;
            }
            b"TL" if n.len() == 1 => leading = n[0],
            b"Tr" if n.len() == 1 => gs.render_mode = n[0] as i32,
            b"Tf" if n.len() == 1 => gs.font_size = n[0],
            b"Tz" if n.len() == 1 => gs.h_scale = n[0] / 100.0,
            b"Ts" if n.len() == 1 => gs.rise = n[0],
            b"Tj" | b"TJ" | b"'" | b"\"" => {
                if op.name != b"Tj" && op.name != b"TJ" {
                    next_line(&mut tm, &mut tlm, 0.0, -leading);
                    known = true;
                }
                if shows_text(op) {
                    // PDFium reports the first glyph's origin with the rise in it.
                    let origin = known.then(|| {
                        let m = mul(&[1.0, 0.0, 0.0, 1.0, 0.0, gs.rise], &mul(&tm, &gs.ctm));
                        (m[4], m[5])
                    });
                    events.push(event(EventKind::Text, origin, k, false, &gs, &tm));
                }
                // The glyph advance is unknown here, so later runs on this line are too.
                known = false;
            }
            b"m" | b"l" | b"c" | b"v" | b"y" | b"h" | b"re" => {
                let rect = if op.name == b"re" && path.is_none() { upright_rect(&n, &gs.ctm) } else { None };
                // Closing a rectangle leaves it the rectangle it was.
                path_rect = if op.name == b"h" && path_rect.is_some() { path_rect } else { rect };
                path.get_or_insert(k);
            }
            b"W" | b"W*" => path_clips = path.is_some(),
            b"S" | b"s" | b"f" | b"F" | b"f*" | b"B" | b"B*" | b"b" | b"b*" | b"n" => {
                if let Some(first) = path {
                    if op.name != b"n" {
                        events.push(event(EventKind::Path, None, first, path_clips, &gs, &tm));
                    }
                    if path_clips {
                        gs.clip = gs.clip.and(path_rect.map_or(Clip::Complex, Clip::Rect));
                    }
                }
                path = None;
                path_rect = None;
                path_clips = false;
            }
            b"Do" => events.push(event(EventKind::XObject, None, k, false, &gs, &tm)),
            b"BI" => events.push(event(EventKind::InlineImage, None, k, false, &gs, &tm)),
            b"sh" => events.push(event(EventKind::Shading, None, k, false, &gs, &tm)),
            _ => {}
        }
    }
    events
}

fn compatible(d: &ObjDesc, e: &Event) -> bool {
    let kind_ok = match d.kind {
        ObjKind::Text => e.kind == EventKind::Text,
        ObjKind::Path => e.kind == EventKind::Path,
        ObjKind::Image => matches!(e.kind, EventKind::XObject | EventKind::InlineImage),
        ObjKind::Form => e.kind == EventKind::XObject,
        ObjKind::Shading => e.kind == EventKind::Shading,
    };
    if !kind_ok {
        return false;
    }
    match (d.origin, e.origin) {
        (Some((dx, dy)), Some((ex, ey))) => {
            let tol = 0.6 + 0.001 * dx.abs().max(dy.abs());
            (dx - ex).abs() <= tol && (dy - ey).abs() <= tol
        }
        _ => true,
    }
}

/// Pairs PDFium's objects with painting events, in order: `map[i]` is the event of
/// object `i`.
fn pair(objects: &[ObjDesc], events: &[Event]) -> Result<Vec<usize>, String> {
    let mut map: Vec<usize> = Vec::with_capacity(objects.len());
    let mut ev = 0;
    for d in objects {
        loop {
            let Some(e) = events.get(ev) else {
                return Err("The page content could not be matched to its objects.".into());
            };
            ev += 1;
            if compatible(d, e) {
                map.push(ev - 1);
                break;
            }
        }
    }
    Ok(map)
}

/// Removes the objects with the given indices (into `objects`, PDFium's top-level
/// object list for this page) from the decoded page content.
pub fn remove_objects(content: &[u8], objects: &[ObjDesc], remove: &[u32]) -> Result<Vec<u8>, String> {
    rewrite_objects(content, objects, remove, &[], &[])
}

/// An object of the page moved by a distance in page space.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Move {
    /// Index of the object (into the page's `ObjDesc` list).
    pub index: u32,
    pub dx: f32,
    pub dy: f32,
}

/// A number as content operators take it: plain decimals, never an exponent.
fn num(v: f32) -> String {
    let s = format!("{v:.5}");
    let s = s.trim_end_matches('0').trim_end_matches('.');
    if s.is_empty() || s == "-0" { "0".into() } else { s.into() }
}

/// (dx, dy) in page space as a distance in the space `m` maps to the page; `None`
/// when `m` flattens that space.
fn into_space(m: &M, dx: f32, dy: f32) -> Option<(f32, f32)> {
    let det = m[0] * m[3] - m[1] * m[2];
    (det.is_finite() && det.abs() > 1e-9).then(|| ((dx * m[3] - dy * m[2]) / det, (dy * m[0] - dx * m[1]) / det))
}

/// The operators that draw `event`'s object (`body`, as it will be written) moved by
/// (dx, dy) in page space, with everything after them where it was.
///
/// Anything but text is wrapped in `q cm … Q`. Text cannot be: `q` is not allowed
/// inside a text object, and the text matrix is often not known (a run that starts
/// where the one before it ended). So a run is moved along its line by a `TJ`
/// adjustment and across it by the text rise, and both are undone after it, which
/// leaves the runs that follow exactly where they were.
fn moved(ops: &[Op], event: &Event, content: &[u8], body: Option<&[u8]>, dx: f32, dy: f32) -> Result<(usize, usize, Vec<u8>), String> {
    let unmovable = || "A moved object could not be moved in the page content.".to_string();
    let op = &ops[event.op];
    if event.kind != EventKind::Text {
        if event.clips {
            return Err(unmovable());
        }
        let (tx, ty) = into_space(&event.ctm, dx, dy).ok_or_else(unmovable)?;
        let start = ops[event.first].start;
        let mut v = format!("q 1 0 0 1 {} {} cm ", num(tx), num(ty)).into_bytes();
        v.extend_from_slice(body.unwrap_or(&content[start..op.end]));
        v.extend_from_slice(b" Q");
        return Ok((start, op.end, v));
    }
    let scale = event.font_size * event.h_scale;
    let (along, across) = into_space(&mul(&event.tm, &event.ctm), dx, dy).ok_or_else(unmovable)?;
    if !scale.is_finite() || scale.abs() < 1e-6 {
        return Err(unmovable());
    }
    let adjust = -along * 1000.0 / scale;
    let span = |k: usize| op.operand_spans.get(k).map(|&(a, b)| &content[a..b]).ok_or_else(unmovable);
    let mut v = Vec::new();
    // ' and " move to the next line first; that must happen before the run is moved.
    let show: Vec<u8> = match op.name.as_slice() {
        b"'" => {
            v.extend_from_slice(b"T* ");
            [span(0)?, b" Tj"].concat()
        }
        b"\"" => {
            v.extend_from_slice(&[span(0)?, b" Tw ", span(1)?, b" Tc T* "].concat());
            [span(2)?, b" Tj"].concat()
        }
        _ => content[op.start..op.end].to_vec(),
    };
    v.extend(format!("[{}] TJ {} Ts ", num(adjust), num(event.rise + across)).into_bytes());
    v.extend(show);
    v.extend(format!(" [{}] TJ {} Ts", num(-adjust), num(event.rise)).into_bytes());
    Ok((op.start, op.end, v))
}

/// Like `remove_objects`, and also swaps the operator that draws each picture in
/// `replace` (its index, and the operators to draw instead), and moves the objects in
/// `moves` (a removed one is gone; the first move of an object counts). Every other
/// byte stays.
pub fn rewrite_objects(
    content: &[u8],
    objects: &[ObjDesc],
    remove: &[u32],
    replace: &[(u32, Vec<u8>)],
    moves: &[Move],
) -> Result<Vec<u8>, String> {
    if remove.is_empty() && replace.is_empty() && moves.is_empty() {
        return Ok(content.to_vec());
    }
    let ops = tokenize(content)?;
    let events = interpret(&ops);
    let map = pair(objects, &events)?;

    // Edits as (start, end, replacement), applied back to front.
    let mut edits: Vec<(usize, usize, Vec<u8>)> = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for &r in remove {
        let Some(&e) = map.get(r as usize) else { continue };
        if !seen.insert(e) {
            continue;
        }
        let event = &events[e];
        let op = &ops[event.op];
        match event.kind {
            EventKind::Text => {
                // How far this run reaches, from where PDFium has it and the run
                // that starts at its end.
                let advance = dependent(&ops, event).and_then(|k| {
                    let next = events.iter().position(|e| e.kind == EventKind::Text && e.op == k)?;
                    let (x0, y0) = objects[r as usize].origin?;
                    let (x1, y1) = objects.get(map.iter().position(|&e| e == next)?)?.origin?;
                    let (along, _) = into_space(&mul(&event.tm, &event.ctm), x1 - x0, y1 - y0)?;
                    let scale = event.font_size * event.h_scale;
                    (scale.is_finite() && scale.abs() > 1e-6).then(|| -along * 1000.0 / scale)
                });
                edits.push(text_removal(&ops, event, content, advance));
            }
            EventKind::Path => edits.push((op.op_start, op.end, b"n".to_vec())),
            EventKind::XObject | EventKind::InlineImage | EventKind::Shading => {
                edits.push((op.start, op.end, Vec::new()))
            }
        }
    }
    for (r, with) in replace {
        let Some(&e) = map.get(*r as usize) else {
            return Err("A replaced picture is not on the page.".into());
        };
        let event = &events[e];
        if !matches!(event.kind, EventKind::XObject | EventKind::InlineImage) || !seen.insert(e) {
            return Err("A replaced picture could not be matched to the page content.".into());
        }
        let op = &ops[event.op];
        edits.push((op.start, op.end, with.clone()));
    }
    let mut moved_events = std::collections::HashSet::new();
    for m in moves {
        let Some(&e) = map.get(m.index as usize) else { continue };
        let event = &events[e];
        let removed = remove.iter().any(|&r| map.get(r as usize) == Some(&e));
        if removed || !moved_events.insert(e) || (m.dx == 0.0 && m.dy == 0.0) {
            continue;
        }
        if !event.clip.holds(objects[m.index as usize].bounds, m.dx, m.dy) {
            return Err("A moved object would leave the area it is drawn in.".into());
        }
        // A replaced picture is moved as the picture it now is.
        let at = edits.iter().position(|ed| ed.0 == ops[event.op].start && ed.1 == ops[event.op].end);
        let body = at.map(|i| edits.swap_remove(i).2);
        edits.push(moved(&ops, event, content, body.as_deref(), m.dx, m.dy)?);
    }
    edits.sort_by_key(|e| std::cmp::Reverse(e.0));
    let mut out = content.to_vec();
    for (start, end, with) in edits {
        out.splice(start..end, with);
    }
    Ok(out)
}

/// The run that starts where `event`'s run ends: a later one on the same line that
/// does not position itself. Its operator's index.
fn dependent(ops: &[Op], event: &Event) -> Option<usize> {
    for (k, next) in ops.iter().enumerate().skip(event.op + 1) {
        match next.name.as_slice() {
            b"ET" | b"Tm" | b"Td" | b"TD" | b"T*" | b"'" | b"\"" => return None,
            b"Tj" | b"TJ" if shows_text(next) => return Some(k),
            _ => {}
        }
    }
    None
}

/// How to remove one text-showing operator without moving any other text.
///
/// A later run on the same line that does not reposition itself starts where this
/// run's glyphs end. `advance` is how far that is, as a `TJ` adjustment, when the
/// two runs' places are known: the run is then swapped for the gap it took up.
/// Without it the run is kept but made invisible (render mode 3), which keeps the
/// advance exactly. (A gap is better: PDFium's text reading takes text drawn where
/// invisible text of the same characters is for a copy of it, and leaves it out.)
fn text_removal(ops: &[Op], event: &Event, content: &[u8], advance: Option<f32>) -> (usize, usize, Vec<u8>) {
    let op = &ops[event.op];
    let bytes = |a: usize, b: usize| content[a..b].to_vec();
    // ' = T* then show; keep the line move.
    // aw ac string " = aw Tw, ac Tc, then '; keep the spacing and the line move.
    let line_move = match op.name.as_slice() {
        b"'" => b"T*".to_vec(),
        b"\"" if op.operand_spans.len() == 3 => {
            let mut v = bytes(op.operand_spans[0].0, op.operand_spans[0].1);
            v.extend(b" Tw ");
            v.extend(bytes(op.operand_spans[1].0, op.operand_spans[1].1));
            v.extend(b" Tc T*");
            v
        }
        _ => Vec::new(),
    };
    if dependent(ops, event).is_none() {
        return (op.start, op.end, line_move);
    }
    match advance {
        Some(n) => {
            let mut v = line_move;
            if !v.is_empty() {
                v.push(b' ');
            }
            v.extend(format!("[{}] TJ", num(n)).into_bytes());
            (op.start, op.end, v)
        }
        None => {
            let mut v = b"3 Tr ".to_vec();
            v.extend(bytes(op.start, op.end));
            v.extend(format!(" {} Tr", event.render_mode).into_bytes());
            (op.start, op.end, v)
        }
    }
}


/// PDFium's description of a page's top-level objects, for `remove_objects`.
pub fn describe_objects(page: &super::pdf::Page) -> Vec<ObjDesc> {
    let b = page.b();
    (0..page.object_count().max(0))
        .map(|i| {
            let obj = page.object(i);
            let kind = match unsafe { b.FPDFPageObj_GetType(obj) } {
                1 => ObjKind::Text,
                2 => ObjKind::Path,
                3 => ObjKind::Image,
                4 => ObjKind::Shading,
                _ => ObjKind::Form,
            };
            let origin = (kind == ObjKind::Text)
                .then(|| super::pdf::obj_matrix(b, obj).map(|m| (m.e, m.f)))
                .flatten();
            ObjDesc { kind, origin, bounds: super::pdf::obj_bounds(b, obj) }
        })
        .collect()
}

// ---------- XObjects a content stream draws ----------

/// One `Do` operator: the XObject's resource name and the transformation in effect when
/// it is drawn. An image fills the unit square of that transformation.
#[derive(Clone, Debug, PartialEq)]
pub struct Draw {
    pub name: Vec<u8>,
    pub ctm: [f32; 6],
}

/// Deepest `q` nesting tracked. Deeper saves are counted, not stored, so a hostile
/// stream of `q`s cannot use much memory.
const MAX_GSTATE_DEPTH: usize = 4096;

/// Every XObject the content draws, in order, with `start` as the initial transformation.
pub fn xobject_draws(content: &[u8], start: &[f32; 6]) -> Result<Vec<Draw>, String> {
    let ops = tokenize(content)?;
    let mut draws = Vec::new();
    let mut ctm = *start;
    let mut stack: Vec<M> = Vec::new();
    let mut untracked = 0usize;
    for op in &ops {
        match op.name.as_slice() {
            b"q" if stack.len() < MAX_GSTATE_DEPTH => stack.push(ctm),
            b"q" => untracked += 1,
            b"Q" if untracked > 0 => untracked -= 1,
            b"Q" => {
                if let Some(c) = stack.pop() {
                    ctm = c;
                }
            }
            b"cm" => {
                let n = nums(op);
                if n.len() == 6 {
                    ctm = mul(&[n[0], n[1], n[2], n[3], n[4], n[5]], &ctm);
                }
            }
            b"Do" => {
                if let (Some(Operand::Other), Some(&(a, b))) = (op.operands.last(), op.operand_spans.last())
                    && let Some(name) = decode_name(&content[a..b])
                {
                    draws.push(Draw { name, ctm });
                }
            }
            _ => {}
        }
    }
    Ok(draws)
}

/// A name token (`/Im#201`) as the bytes of the name (`Im 1`); `None` if it is not a name.
fn decode_name(token: &[u8]) -> Option<Vec<u8>> {
    let body = token.strip_prefix(b"/")?;
    let mut out = Vec::with_capacity(body.len());
    let mut i = 0;
    while i < body.len() {
        let hex = body.get(i + 1..i + 3).and_then(|h| std::str::from_utf8(h).ok()).and_then(|h| u8::from_str_radix(h, 16).ok());
        match (body[i], hex) {
            (b'#', Some(byte)) => {
                out.push(byte);
                i += 3;
            }
            (c, _) => {
                out.push(c);
                i += 1;
            }
        }
    }
    Some(out)
}

// ---------- watermarks tagged with a name ----------
//
// The PDF spec (and Acrobat) tags a watermark as `/Artifact << /Subtype /Watermark >>
// BDC`, the subtype a *name*. PDFium's mark API reads string, integer and blob values
// only: for a name it can tell that /Subtype is a name, but not which. So for those
// pages the marked-content sections are read from the content itself.

/// Deepest marked-content nesting tracked; deeper sections count as not watermarks.
const MAX_MARK_DEPTH: usize = 64;
/// Most entries read from one marked-content dictionary.
const MAX_DICT_TOKENS: usize = 256;

/// The top-level tokens of a dictionary (`<< … >>`), each as its bytes: keys and values
/// alternate.
fn dict_tokens(dict: &[u8]) -> Vec<&[u8]> {
    let Some(inner) = dict.strip_prefix(b"<<").and_then(|d| d.trim_ascii_end().strip_suffix(b">>")) else {
        return Vec::new();
    };
    let mut lx = Lexer { s: inner, i: 0 };
    let mut out = Vec::new();
    while out.len() < MAX_DICT_TOKENS
        && let Ok(Some((start, tok))) = lx.next()
    {
        if matches!(tok, Tok::Operand(_) | Tok::Keyword(..)) {
            out.push(&inner[start..lx.i]);
        }
    }
    out
}

/// A /Subtype value that names a watermark: the name `/Watermark`, or the string
/// `(Watermark)` that NovaQuire writes (PDFium cannot write names).
fn is_watermark_subtype(value: &[u8]) -> bool {
    value == b"(Watermark)" || decode_name(value).as_deref() == Some(b"Watermark".as_slice())
}

/// Whether an inline marked-content dictionary has `/Subtype /Watermark`.
fn dict_is_watermark(dict: &[u8]) -> bool {
    dict_tokens(dict)
        .chunks(2)
        .any(|kv| kv.len() == 2 && decode_name(kv[0]).as_deref() == Some(b"Subtype".as_slice()) && is_watermark_subtype(kv[1]))
}

/// For each operator, whether it is inside a watermark section: `/Watermark` marked
/// content, or `/Artifact` whose properties have `/Subtype /Watermark`, given inline or
/// as a name in the page's /Properties (`named` lists those that are watermarks).
fn watermark_sections(ops: &[Op], content: &[u8], named: &std::collections::HashSet<Vec<u8>>) -> Vec<bool> {
    let mut stack: Vec<bool> = Vec::new();
    let mut untracked = 0usize;
    let mut out = Vec::with_capacity(ops.len());
    for op in ops {
        match op.name.as_slice() {
            b"BMC" | b"BDC" => {
                let token = |k: usize| op.operand_spans.get(k).map(|&(a, b)| &content[a..b]);
                let watermark = match token(0).and_then(decode_name).as_deref() {
                    Some(b"Watermark") => true,
                    Some(b"Artifact") if op.name == b"BDC" => token(1).is_some_and(|props| {
                        if props.starts_with(b"<<") {
                            dict_is_watermark(props)
                        } else {
                            decode_name(props).is_some_and(|n| named.contains(&n))
                        }
                    }),
                    _ => false,
                };
                if stack.len() < MAX_MARK_DEPTH {
                    stack.push(watermark);
                } else {
                    untracked += 1;
                }
            }
            b"EMC" => {
                if untracked > 0 {
                    untracked -= 1;
                } else {
                    stack.pop();
                }
            }
            _ => {}
        }
        out.push(stack.contains(&true));
    }
    out
}

/// Names in a page's /Properties whose dictionary has `/Subtype /Watermark`.
fn named_watermarks(doc: &lopdf::Document, page_id: lopdf::ObjectId) -> std::collections::HashSet<Vec<u8>> {
    use lopdf::{Dictionary, Object};
    let dict = |o: &Object| -> Option<Dictionary> {
        match o {
            Object::Reference(id) => doc.get_dictionary(*id).ok().cloned(),
            Object::Dictionary(d) => Some(d.clone()),
            _ => None,
        }
    };
    let watermark = |d: &Dictionary| match d.get(b"Subtype") {
        Ok(Object::Name(n)) => n == b"Watermark",
        Ok(Object::String(s, _)) => s == b"Watermark",
        _ => false,
    };
    let props = doc
        .get_dictionary(page_id)
        .ok()
        .and_then(|p| p.get(b"Resources").ok().and_then(dict))
        .and_then(|r| r.get(b"Properties").ok().and_then(dict));
    props
        .map(|p| p.iter().filter(|(_, v)| dict(v).is_some_and(|d| watermark(&d))).map(|(k, _)| k.clone()).collect())
        .unwrap_or_default()
}

/// Which of PDFium's top-level objects (`objects`) are inside a watermark section of
/// the first page of `pdf`. `pdf` is a one-page copy of the page written by PDFium, so
/// it is never encrypted.
pub fn watermark_objects(pdf: &[u8], objects: &[ObjDesc]) -> Result<Vec<bool>, String> {
    use lopdf::{Document, LoadOptions};
    let options = LoadOptions { max_decompressed_size: Some(MAX_PAGE_CONTENT), strict: false, ..Default::default() };
    let doc = Document::load_mem_with_options(pdf, options).map_err(|e| e.to_string())?;
    let &page_id = doc.get_pages().get(&1).ok_or("The page copy has no page")?;
    let content = page_content(&doc, page_id).ok_or("The page content could not be read")?;
    let ops = tokenize(&content)?;
    let events = interpret(&ops);
    let map = pair(objects, &events)?;
    let inside = watermark_sections(&ops, &content, &named_watermarks(&doc, page_id));
    Ok(map.iter().map(|&e| inside[events[e].op]).collect())
}

// ---------- applying removals to a saved document ----------

/// Objects to remove, and pictures to replace, on one page of a saved document.
pub struct PageRemoval {
    /// Zero-based page index in the saved document.
    pub page: usize,
    /// PDFium's top-level objects of the original page, in order.
    pub objects: Vec<ObjDesc>,
    pub remove: Vec<u32>,
    pub replace: Vec<Replacement>,
    pub moves: Vec<Move>,
}

/// A picture of the page drawn instead of another. The operator that drew the old one
/// becomes `q cm /Name Do Q`: in the old one's place in the drawing order, under the
/// same transformation and clipping, with `cm` fitting it inside the old box.
pub struct Replacement {
    /// Index of the old image object (into `PageRemoval::objects`).
    pub index: u32,
    pub cm: [f32; 6],
    pub image: lopdf::Stream,
    /// Its transparency, when it has any.
    pub smask: Option<lopdf::Stream>,
}

/// Deepest /Parent chain followed to find a page's inherited /Resources.
const MAX_PAGE_TREE_DEPTH: usize = 64;

/// A page's resources (its own, or inherited from the page tree), as a dictionary of
/// its own to change, and the names its /XObject dictionary already uses.
fn own_resources(doc: &lopdf::Document, page_id: lopdf::ObjectId) -> (lopdf::Dictionary, lopdf::Dictionary) {
    use lopdf::{Dictionary, Object};
    let resolve = |o: &Object| -> Option<Dictionary> {
        match o {
            Object::Reference(id) => doc.get_dictionary(*id).ok().cloned(),
            Object::Dictionary(d) => Some(d.clone()),
            _ => None,
        }
    };
    let mut node = page_id;
    let mut resources = Dictionary::new();
    for _ in 0..MAX_PAGE_TREE_DEPTH {
        let Ok(dict) = doc.get_dictionary(node) else { break };
        if let Some(r) = dict.get(b"Resources").ok().and_then(resolve) {
            resources = r;
            break;
        }
        match dict.get(b"Parent") {
            Ok(Object::Reference(parent)) => node = *parent,
            _ => break,
        }
    }
    let xobjects = resources.get(b"XObject").ok().and_then(resolve).unwrap_or_default();
    (resources, xobjects)
}

#[derive(Debug)]
pub enum RemovalError {
    /// These pages could not be matched; nothing was changed.
    Pages(Vec<usize>),
    /// The document itself could not be processed.
    Document(String),
}

/// Most decoded content we read for one page.
const MAX_PAGE_CONTENT: usize = 256 * 1024 * 1024;

/// A page's decoded content: its streams concatenated (a newline keeps tokens apart).
/// `None` if a stream cannot be decoded within `MAX_PAGE_CONTENT`, or there is none.
fn page_content(doc: &lopdf::Document, page_id: lopdf::ObjectId) -> Option<Vec<u8>> {
    let mut content = Vec::new();
    for id in doc.get_page_contents(page_id) {
        let remaining = MAX_PAGE_CONTENT.saturating_sub(content.len());
        let data = doc
            .get_object(id)
            .and_then(lopdf::Object::as_stream)
            .and_then(|s| s.decompressed_content_with_limit(remaining))
            .ok()?;
        content.extend_from_slice(&data);
        content.push(b'\n');
    }
    (!content.is_empty()).then_some(content)
}

/// Replaces the content of each listed page with its content minus the removed
/// objects. Old content streams are dropped from the file, so removed text is gone
/// from the saved PDF, not just hidden.
pub fn apply_removals(pdf: &[u8], removals: &[PageRemoval]) -> Result<Vec<u8>, RemovalError> {
    use lopdf::{Dictionary, Document, LoadOptions, Object, Stream};
    let doc_err = |e: lopdf::Error| RemovalError::Document(e.to_string());

    let options = LoadOptions { max_decompressed_size: Some(MAX_PAGE_CONTENT), strict: false, ..Default::default() };
    let mut doc = Document::load_mem_with_options(pdf, options).map_err(doc_err)?;
    let page_ids = doc.get_pages();

    let mut failed = Vec::new();
    let mut rewritten = Vec::new();
    for r in removals {
        let Some(&page_id) = page_ids.get(&(r.page as u32 + 1)) else {
            failed.push(r.page);
            continue;
        };
        // New pictures get names the page's /XObject dictionary does not use yet.
        let (resources, mut xobjects) = own_resources(&doc, page_id);
        let mut names = Vec::new();
        let mut swaps = Vec::new();
        for (k, rep) in r.replace.iter().enumerate() {
            let name = (k..).map(|n| format!("NQImg{n}")).find(|n| !xobjects.has(n.as_bytes())).unwrap();
            xobjects.set(name.as_bytes().to_vec(), Object::Null);
            let [a, b, c, d, e, f] = rep.cm;
            swaps.push((rep.index, format!("q {a} {b} {c} {d} {e} {f} cm /{name} Do Q").into_bytes()));
            names.push(name);
        }
        match page_content(&doc, page_id).map(|c| rewrite_objects(&c, &r.objects, &r.remove, &swaps, &r.moves)) {
            Some(Ok(new)) => rewritten.push((page_id, new, resources, xobjects, names, r)),
            _ => failed.push(r.page),
        }
    }
    if !failed.is_empty() {
        return Err(RemovalError::Pages(failed));
    }

    for (page_id, new, mut resources, mut xobjects, names, r) in rewritten {
        if !r.replace.is_empty() {
            for (name, rep) in names.iter().zip(&r.replace) {
                let mut image = rep.image.clone();
                if let Some(mask) = &rep.smask {
                    let mask_id = doc.add_object(mask.clone());
                    image.dict.set("SMask", Object::Reference(mask_id));
                }
                let id = doc.add_object(image);
                xobjects.set(name.as_bytes().to_vec(), Object::Reference(id));
            }
            // The page gets resources of its own: they may be shared with other pages
            // or inherited, and only this page changes.
            resources.set("XObject", Object::Dictionary(xobjects));
            doc.get_dictionary_mut(page_id).map_err(doc_err)?.set("Resources", Object::Dictionary(resources));
        }
        let mut stream = Stream::new(Dictionary::new(), new);
        let _ = stream.compress();
        let id = doc.add_object(stream);
        doc.get_dictionary_mut(page_id).map_err(doc_err)?.set("Contents", Object::Reference(id));
    }
    // Drop the old content streams (and anything else no longer referenced).
    doc.prune_objects();
    let mut out = Vec::new();
    doc.save_to(&mut out).map_err(|e| RemovalError::Document(e.to_string()))?;
    Ok(out)
}

#[cfg(test)]
mod tests;
