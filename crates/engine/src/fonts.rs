//! Font selection for new and edited text.
//!
//! Fonts embedded in the source PDF are not reused: they are often subsets (missing
//! the glyphs a user types) or in formats PDFium cannot re-embed. Instead, a
//! standard-14 font (Helvetica / Times / Courier) is used when the family matches and
//! every character is in WinAnsi, so nothing is embedded. Otherwise an installed
//! TrueType font that covers every character is embedded (PDFium embeds the whole
//! file; `subset.rs` cuts it down to the glyphs used when saving). Only system font
//! files are ever handed to PDFium's font loader.

use std::collections::HashMap;
use std::sync::Arc;

use crate::protocol::FontSpec;

const MAX_FONT_FILE_BYTES: usize = 64 * 1024 * 1024;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum StdFamily {
    Helvetica,
    Times,
    Courier,
}

impl StdFamily {
    pub fn display_name(self) -> &'static str {
        match self {
            StdFamily::Helvetica => "Helvetica",
            StdFamily::Times => "Times",
            StdFamily::Courier => "Courier",
        }
    }

    pub fn pdf_name(self, bold: bool, italic: bool) -> &'static str {
        match (self, bold, italic) {
            (StdFamily::Helvetica, false, false) => "Helvetica",
            (StdFamily::Helvetica, true, false) => "Helvetica-Bold",
            (StdFamily::Helvetica, false, true) => "Helvetica-Oblique",
            (StdFamily::Helvetica, true, true) => "Helvetica-BoldOblique",
            (StdFamily::Times, false, false) => "Times-Roman",
            (StdFamily::Times, true, false) => "Times-Bold",
            (StdFamily::Times, false, true) => "Times-Italic",
            (StdFamily::Times, true, true) => "Times-BoldItalic",
            (StdFamily::Courier, false, false) => "Courier",
            (StdFamily::Courier, true, false) => "Courier-Bold",
            (StdFamily::Courier, false, true) => "Courier-Oblique",
            (StdFamily::Courier, true, true) => "Courier-BoldOblique",
        }
    }

    /// Installed families that look the same (used when the text needs embedding).
    /// Noto last: the web version ships it (a browser has no installed fonts).
    fn system_equivalents(self) -> &'static [&'static str] {
        match self {
            StdFamily::Helvetica => &["Arial", "Helvetica", "Liberation Sans", "Arimo", "DejaVu Sans", "Noto Sans"],
            StdFamily::Times => &["Times New Roman", "Times", "Liberation Serif", "Tinos", "DejaVu Serif", "Noto Serif"],
            StdFamily::Courier => &["Courier New", "Courier", "Liberation Mono", "Cousine", "DejaVu Sans Mono", "Noto Sans Mono"],
        }
    }
}

fn squash(s: &str) -> String {
    s.chars().filter(|c| c.is_alphanumeric()).collect::<String>().to_lowercase()
}

pub fn std_family_for(name: &str) -> Option<StdFamily> {
    match squash(name).as_str() {
        "helvetica" | "helv" | "arial" | "arialmt" | "liberationsans" | "arimo" => {
            Some(StdFamily::Helvetica)
        }
        "times" | "timesroman" | "timesnewroman" | "timesnewromanps" | "timesnewromanpsmt"
        | "liberationserif" | "tinos" => Some(StdFamily::Times),
        "courier" | "couriernew" | "couriernewpsmt" | "liberationmono" | "cousine" => {
            Some(StdFamily::Courier)
        }
        _ => None,
    }
}

/// True when every character can be written with a standard font's WinAnsi encoding.
pub fn is_win_ansi(text: &str) -> bool {
    const CP1252_EXTRA: &str = "€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ";
    text.chars().all(|c| {
        matches!(c, '\n' | '\r' | '\t' | ' '..='~' | '\u{A0}'..='\u{FF}') || CP1252_EXTRA.contains(c)
    })
}

/// Best guess at the intended font from what the PDF says about it.
pub fn guess_from_pdf(base_name: &str, weight: i32, italic_angle: i32, flags: i32) -> FontSpec {
    // Drop a subset tag like "ABCDEF+".
    let name = match base_name.split_once('+') {
        Some((tag, rest)) if tag.len() == 6 && tag.chars().all(|c| c.is_ascii_uppercase()) => rest,
        _ => base_name,
    };
    // "Arial-BoldMT", "SimSun,Bold": the part after the separator is a style. In
    // "MS-Mincho" it is part of the family name.
    let joined;
    let (family_part, style_part) = match name.find(['-', ',']) {
        Some(i) if name[i..].starts_with(',') || is_style_name(&name[i + 1..]) => (&name[..i], name[i + 1..].to_lowercase()),
        Some(_) => {
            joined = name.replace('-', " ");
            (joined.as_str(), String::new())
        }
        None => (name, String::new()),
    };
    let lower = family_part.to_lowercase();
    let style_says_bold = ["bold", "black", "heavy", "semibold", "demi"]
        .iter()
        .any(|k| style_part.contains(k) || lower.ends_with(k));
    let bold = style_says_bold || weight >= 600;
    let italic = style_part.contains("italic")
        || style_part.contains("oblique")
        || lower.ends_with("italic")
        || italic_angle != 0
        || flags & 64 != 0;

    let mut fam = family_part.to_string();
    for suffix in ["PSMT", "MT", "PS", "LTStd", "Std", "Pro", "Bold", "Italic"] {
        if fam.len() > suffix.len() + 2 && fam.ends_with(suffix) {
            fam.truncate(fam.len() - suffix.len());
        }
    }
    let family = spaced(&fam);
    let family = if family.trim().is_empty() {
        let fallback = if flags & 1 != 0 {
            StdFamily::Courier
        } else if flags & 2 != 0 {
            StdFamily::Times
        } else {
            StdFamily::Helvetica
        };
        fallback.display_name().to_string()
    } else {
        family
    };
    FontSpec { family, bold, italic }
}

/// Whether the part of a PostScript name after a `-` names a style ("BoldItalicMT",
/// "Roman", "W3", "55") rather than more of the family ("Mincho" in "MS-Mincho").
fn is_style_name(s: &str) -> bool {
    const WORDS: [&str; 20] = [
        "bold", "italic", "oblique", "regular", "roman", "book", "medium", "light", "black", "heavy", "demi", "thin",
        "condensed", "narrow", "normal", "plain", "semi", "extra", "ultra", "slanted",
    ];
    let lower = s.to_lowercase();
    if lower.is_empty() || lower.chars().all(|c| c.is_ascii_digit()) {
        return true;
    }
    // Japanese weights: "W3", "W6".
    let mut chars = lower.chars();
    if chars.next() == Some('w') && chars.next().is_some_and(|c| c.is_ascii_digit()) {
        return true;
    }
    WORDS.iter().any(|w| lower.contains(w)) || matches!(lower.as_str(), "it" | "bd" | "md" | "lt" | "mt" | "ps" | "psmt")
}

/// "TimesNewRoman" → "Times New Roman".
fn spaced(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 4);
    let mut prev: Option<char> = None;
    for c in s.chars() {
        if let Some(p) = prev
            && c.is_uppercase()
            && p.is_lowercase()
        {
            out.push(' ');
        }
        out.push(c);
        prev = Some(c);
    }
    out.trim().to_string()
}

pub enum FontSource {
    Standard(&'static str),
    TrueType { key: String, data: Arc<Vec<u8>> },
}

pub struct Fonts {
    db: Option<fontdb::Database>,
    data: HashMap<fontdb::ID, Option<Arc<Vec<u8>>>>,
    glyph_maps: HashMap<String, Option<Arc<HashMap<u16, char>>>>,
}

impl Default for Fonts {
    fn default() -> Self {
        Self::new()
    }
}

impl Fonts {
    pub fn new() -> Self {
        Self { db: None, data: HashMap::new(), glyph_maps: HashMap::new() }
    }

    fn db(&mut self) -> &fontdb::Database {
        self.db.get_or_insert_with(|| {
            let mut db = fontdb::Database::new();
            db.load_system_fonts();
            db
        })
    }

    /// Adds a font file to the installed fonts, as if it were installed. A browser has
    /// none, so the web version hands the engine the fonts it ships.
    pub fn add_font(&mut self, data: Vec<u8>) {
        self.db();
        if let Some(db) = self.db.as_mut() {
            db.load_font_data(data);
        }
    }

    pub fn has_family(&mut self, family: &str) -> bool {
        let want = squash(family);
        self.db()
            .faces()
            .any(|f| f.families.iter().any(|(n, _)| squash(n) == want))
    }

    /// The installed family whose name matches `family`, ignoring case and spacing
    /// ("Microsoft Ya Hei" finds "Microsoft YaHei").
    fn installed_name(&mut self, family: &str) -> Option<String> {
        let want = squash(family);
        if want.is_empty() {
            return None;
        }
        self.db()
            .faces()
            .flat_map(|f| f.families.iter())
            .find(|(n, _)| squash(n) == want)
            .map(|(n, _)| n.clone())
    }

    /// The family name the app will show and use for an edited paragraph. `text` is
    /// the paragraph's text: CJK text whose font is not installed gets an installed
    /// font for its script, not Helvetica.
    pub fn resolve_display(&mut self, spec: &FontSpec, flags: i32, text: &str) -> FontSpec {
        if let Some(std) = std_family_for(&spec.family) {
            return FontSpec { family: std.display_name().into(), ..spec.clone() };
        }
        if let Some(name) = self.installed_name(&spec.family) {
            return FontSpec { family: name, ..spec.clone() };
        }
        if let Some(script) = cjk_script(text, &spec.family) {
            let serif = serif_hint(&spec.family);
            let mut families = script.families(serif).iter().chain(script.families(!serif));
            if let Some(name) = families.find_map(|f| self.installed_name(f)) {
                return FontSpec { family: name, ..spec.clone() };
            }
        }
        // The font is not here: one of the same kind stands in. Its name says more
        // than its flags, which subsets often leave at "symbolic" and nothing else.
        let fallback = kind_from_name(&spec.family).unwrap_or(if flags & 1 != 0 {
            StdFamily::Courier
        } else if flags & 2 != 0 {
            StdFamily::Times
        } else {
            StdFamily::Helvetica
        });
        let (bold, italic) = tex_style(&spec.family);
        FontSpec { family: fallback.display_name().into(), bold: spec.bold || bold, italic: spec.italic || italic }
    }

    /// Picks the font to write `text` with.
    pub fn source_for(&mut self, spec: &FontSpec, text: &str) -> Result<FontSource, String> {
        let std = std_family_for(&spec.family);
        if let Some(std) = std
            && is_win_ansi(text)
        {
            return Ok(FontSource::Standard(std.pdf_name(spec.bold, spec.italic)));
        }

        let mut candidates: Vec<&str> = vec![spec.family.as_str()];
        if let Some(std) = std {
            candidates.extend_from_slice(std.system_equivalents());
        }
        // Chinese, Japanese and Korean text: the script's own fonts first, so that
        // Japanese is not drawn with Chinese glyph shapes; then any CJK font.
        if let Some(script) = cjk_script(text, &spec.family) {
            let serif = serif_hint(&spec.family);
            for s in std::iter::once(script).chain(Cjk::ALL.into_iter().filter(|&s| s != script)) {
                candidates.extend_from_slice(s.families(serif));
                candidates.extend_from_slice(s.families(!serif));
            }
        }
        candidates.extend_from_slice(&[
            "Arial",
            "Segoe UI",
            "Tahoma",
            "Liberation Sans",
            "DejaVu Sans",
            "Noto Sans",
            "Arial Unicode MS",
        ]);

        // The first font with every character. Failing that, the one with the most,
        // so that only the few characters no installed font has go missing (Korean
        // text with a rare Han character), rather than all of them.
        let wanted = text.chars().filter(|c| !c.is_whitespace() && !c.is_control()).count();
        let mut best: Option<(usize, fontdb::ID, Arc<Vec<u8>>)> = None;
        for family in candidates {
            let Some((id, data)) = self.load_face(family, spec.bold, spec.italic) else { continue };
            let n = covered(&data, text);
            if n == wanted {
                return Ok(FontSource::TrueType { key: format!("{id:?}"), data });
            }
            if n > 0 && best.as_ref().is_none_or(|b| n > b.0) {
                best = Some((n, id, data));
            }
        }
        // A standard font has the WinAnsi characters: better when the text is mostly that.
        let std_has = text.chars().filter(|c| !c.is_whitespace() && !c.is_control() && is_win_ansi(&c.to_string())).count();
        if let Some((n, id, data)) = best
            && n > std_has
        {
            return Ok(FontSource::TrueType { key: format!("{id:?}"), data });
        }
        Ok(FontSource::Standard(
            std.unwrap_or(StdFamily::Helvetica).pdf_name(spec.bold, spec.italic),
        ))
    }

    /// Which character each glyph of an installed font draws, for reading text
    /// whose file maps glyphs to no character: Word embeds Cambria Math so, and its
    /// equations' script-size letters and stretched brackets read as glyph numbers.
    /// Cached per family; `None` when the family is not installed.
    pub fn glyph_chars(&mut self, family: &str) -> Option<Arc<HashMap<u16, char>>> {
        if let Some(map) = self.glyph_maps.get(family) {
            return map.clone();
        }
        let map = self.installed_name(family).and_then(|name| {
            let query = fontdb::Query {
                families: &[fontdb::Family::Name(&name)],
                weight: fontdb::Weight::NORMAL,
                stretch: fontdb::Stretch::Normal,
                style: fontdb::Style::Normal,
            };
            let id = self.db().query(&query)?;
            self.db()
                .with_face_data(id, |data, index| ttf_parser::Face::parse(data, index).ok().map(|face| Arc::new(glyph_map(&face))))
                .flatten()
        });
        self.glyph_maps.insert(family.to_string(), map.clone());
        map
    }

    fn load_face(&mut self, family: &str, bold: bool, italic: bool) -> Option<(fontdb::ID, Arc<Vec<u8>>)> {
        let family = self.installed_name(family)?;
        let query = fontdb::Query {
            families: &[fontdb::Family::Name(&family)],
            weight: if bold { fontdb::Weight::BOLD } else { fontdb::Weight::NORMAL },
            stretch: fontdb::Stretch::Normal,
            style: if italic { fontdb::Style::Italic } else { fontdb::Style::Normal },
        };
        let id = self.db().query(&query)?;
        if let Some(cached) = self.data.get(&id) {
            return cached.clone().map(|d| (id, d));
        }
        let loaded = self
            .db()
            .with_face_data(id, |data, index| face_file(data, index).filter(|f| embeddable(f)).map(Arc::new))
            .flatten();
        self.data.insert(id, loaded.clone());
        loaded.map(|d| (id, d))
    }
}

/// Face `index` of a font file as a standalone font file. A collection (`.ttc`, how
/// most CJK system fonts ship) is cut down to that face: its table directory, and a
/// copy of each table it uses. `None` if the file is malformed, the face does not
/// exist, or the result would be over `MAX_FONT_FILE_BYTES`.
pub fn face_file(data: &[u8], index: u32) -> Option<Vec<u8>> {
    if data.get(..4)? != b"ttcf" {
        return (index == 0 && data.len() <= MAX_FONT_FILE_BYTES).then(|| data.to_vec());
    }
    let u32_at = |at: usize| data.get(at..at + 4).map(|b| u32::from_be_bytes([b[0], b[1], b[2], b[3]]));
    let u16_at = |at: usize| data.get(at..at + 2).map(|b| u16::from_be_bytes([b[0], b[1]]));
    if index >= u32_at(8)? {
        return None;
    }
    let dir = u32_at(12 + 4 * index as usize)? as usize;
    let tables = u16_at(dir.checked_add(4)?)? as usize;
    let header_len = 12 + 16 * tables;
    let records = data.get(dir..dir.checked_add(header_len)?)?;

    let mut out = records[..12].to_vec();
    let mut body: Vec<u8> = Vec::new();
    for k in 0..tables {
        let rec = &records[12 + 16 * k..28 + 16 * k];
        let offset = u32::from_be_bytes([rec[8], rec[9], rec[10], rec[11]]) as usize;
        let len = u32::from_be_bytes([rec[12], rec[13], rec[14], rec[15]]) as usize;
        let table = data.get(offset..offset.checked_add(len)?)?;
        if header_len + body.len() + len > MAX_FONT_FILE_BYTES {
            return None;
        }
        out.extend_from_slice(&rec[..8]); // tag, checksum
        out.extend_from_slice(&((header_len + body.len()) as u32).to_be_bytes());
        out.extend_from_slice(&(len as u32).to_be_bytes());
        body.extend_from_slice(table);
        body.resize(body.len().next_multiple_of(4), 0);
    }
    out.extend_from_slice(&body);
    Some(out)
}

/// Most glyphs a glyph map holds (a font has at most 65 536).
const MAX_GLYPH_MAP: usize = 65_536;

/// Which character each glyph of a font draws: the glyphs its character map
/// names, then the forms its single and alternate substitutions make of those
/// (script sizes, `ssty`), then its MATH size variants (big operators, stretched
/// brackets), each drawing its source's character.
pub(crate) fn glyph_map(face: &ttf_parser::Face) -> HashMap<u16, char> {
    use ttf_parser::GlyphId;
    use ttf_parser::gsub::{SingleSubstitution, SubstitutionSubtable};

    let mut map: HashMap<u16, char> = HashMap::new();
    if let Some(cmap) = face.tables().cmap {
        for sub in cmap.subtables {
            if !sub.is_unicode() {
                continue;
            }
            let mut found: Vec<(u16, char)> = Vec::new();
            sub.codepoints(|cp| {
                if let (Some(c), Some(g)) = (char::from_u32(cp), sub.glyph_index(cp)) {
                    found.push((g.0, c));
                }
            });
            // A glyph several characters map to reads as the lowest of them.
            found.sort_unstable();
            for (g, c) in found {
                map.entry(g).or_insert(c);
            }
        }
    }

    let gsub = face.tables().gsub;
    let variants = face.tables().math.and_then(|m| m.variants);
    let mut queue: Vec<u16> = map.keys().copied().collect();
    queue.sort_unstable();
    let mut at = 0;
    while at < queue.len() && map.len() < MAX_GLYPH_MAP {
        let g = GlyphId(queue[at]);
        at += 1;
        let c = map[&g.0];
        let mut made: Vec<GlyphId> = Vec::new();
        if let Some(gsub) = gsub {
            for lookup in gsub.lookups {
                for k in 0..lookup.subtables.len() {
                    match lookup.subtables.get::<SubstitutionSubtable>(k) {
                        Some(SubstitutionSubtable::Single(SingleSubstitution::Format1 { coverage, delta })) => {
                            if coverage.contains(g) {
                                made.push(GlyphId((i32::from(g.0) + i32::from(delta)) as u16));
                            }
                        }
                        Some(SubstitutionSubtable::Single(SingleSubstitution::Format2 { coverage, substitutes })) => {
                            if let Some(v) = coverage.get(g).and_then(|ix| substitutes.get(ix)) {
                                made.push(v);
                            }
                        }
                        Some(SubstitutionSubtable::Alternate(alt)) => {
                            if let Some(set) = alt.coverage.get(g).and_then(|ix| alt.alternate_sets.get(ix)) {
                                made.extend(set.alternates);
                            }
                        }
                        _ => {}
                    }
                }
            }
        }
        if let Some(v) = variants {
            for constructions in [v.vertical_constructions, v.horizontal_constructions] {
                if let Some(construction) = constructions.get(g) {
                    made.extend(construction.variants.into_iter().map(|v| v.variant_glyph));
                }
            }
        }
        for v in made {
            if let std::collections::hash_map::Entry::Vacant(e) = map.entry(v.0) {
                e.insert(c);
                queue.push(v.0);
            }
        }
    }
    map
}

/// The CJK writing systems, each with its own fonts: the same character is drawn
/// differently in Japanese and Chinese fonts.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Cjk {
    Japanese,
    Korean,
    SimplifiedChinese,
    TraditionalChinese,
}

impl Cjk {
    const ALL: [Cjk; 4] = [Cjk::SimplifiedChinese, Cjk::Japanese, Cjk::TraditionalChinese, Cjk::Korean];

    /// Installed families to try, most common first (Windows, macOS, Linux).
    fn families(self, serif: bool) -> &'static [&'static str] {
        match (self, serif) {
            (Cjk::Japanese, false) => &["Yu Gothic", "Meiryo", "MS Gothic", "MS PGothic", "Hiragino Sans", "Hiragino Kaku Gothic ProN", "Noto Sans JP", "Noto Sans CJK JP", "IPAGothic", "IPAexGothic"],
            (Cjk::Japanese, true) => &["Yu Mincho", "MS Mincho", "MS PMincho", "Hiragino Mincho ProN", "Noto Serif JP", "Noto Serif CJK JP", "IPAMincho", "IPAexMincho"],
            (Cjk::Korean, false) => &["Malgun Gothic", "Gulim", "Dotum", "Apple SD Gothic Neo", "Noto Sans KR", "Noto Sans CJK KR", "NanumGothic"],
            (Cjk::Korean, true) => &["Batang", "Gungsuh", "AppleMyungjo", "Noto Serif KR", "Noto Serif CJK KR", "NanumMyeongjo"],
            (Cjk::SimplifiedChinese, false) => &["Microsoft YaHei", "DengXian", "SimHei", "PingFang SC", "Hiragino Sans GB", "Noto Sans SC", "Noto Sans CJK SC", "WenQuanYi Micro Hei", "WenQuanYi Zen Hei"],
            (Cjk::SimplifiedChinese, true) => &["SimSun", "NSimSun", "Songti SC", "STSong", "Noto Serif SC", "Noto Serif CJK SC", "FangSong", "KaiTi"],
            (Cjk::TraditionalChinese, false) => &["Microsoft JhengHei", "PingFang TC", "Noto Sans TC", "Noto Sans CJK TC"],
            (Cjk::TraditionalChinese, true) => &["PMingLiU", "MingLiU", "Songti TC", "Noto Serif TC", "Noto Serif CJK TC"],
        }
    }
}

/// Han ideographs (with their extensions and compatibility forms).
fn is_han(c: char) -> bool {
    matches!(c, '\u{2E80}'..='\u{2FDF}' | '\u{3005}' | '\u{3007}' | '\u{3021}'..='\u{3029}' | '\u{3400}'..='\u{4DBF}' | '\u{4E00}'..='\u{9FFF}' | '\u{F900}'..='\u{FAFF}' | '\u{20000}'..='\u{3134F}')
}

fn is_kana(c: char) -> bool {
    matches!(c, '\u{3040}'..='\u{30FF}' | '\u{31F0}'..='\u{31FF}' | '\u{FF66}'..='\u{FF9F}')
}

fn is_hangul(c: char) -> bool {
    matches!(c, '\u{1100}'..='\u{11FF}' | '\u{3130}'..='\u{318F}' | '\u{A960}'..='\u{A97F}' | '\u{AC00}'..='\u{D7AF}' | '\u{D7B0}'..='\u{D7FF}')
}

/// A character of CJK text: ideographs, kana, Hangul, and CJK and full-width
/// punctuation. CJK text has no spaces between words, and a line may break between
/// any two such characters.
pub fn is_cjk(c: char) -> bool {
    is_han(c)
        || is_kana(c)
        || is_hangul(c)
        || matches!(c, '\u{3000}'..='\u{303F}' | '\u{FF00}'..='\u{FFEF}' | '\u{FE30}'..='\u{FE4F}')
}

/// The script of CJK text, or `None` for text without CJK characters. Kana means
/// Japanese and Hangul Korean; Han alone could be any of them, so the original
/// font's name decides, and Simplified Chinese is the default.
pub fn cjk_script(text: &str, source_family: &str) -> Option<Cjk> {
    let (mut han, mut other_cjk) = (false, false);
    for c in text.chars() {
        if is_kana(c) {
            return Some(Cjk::Japanese);
        }
        if is_hangul(c) {
            return Some(Cjk::Korean);
        }
        han |= is_han(c);
        other_cjk |= is_cjk(c);
    }
    if !han && !other_cjk {
        return None;
    }
    let name = squash(source_family);
    let has = |keys: &[&str]| keys.iter().any(|k| name.contains(k));
    Some(if has(&["malgun", "batang", "gulim", "dotum", "gungsuh", "myeongjo", "myungjo", "nanum", "korea", "adobegothic", "hysmyeong", "hygothic", "applesd", "kr"]) {
        Cjk::Korean
    } else if has(&["mincho", "gothic", "meiryo", "yugo", "hiragino", "kozmin", "kozgo", "heisei", "ipa", "jp", "japan"]) {
        Cjk::Japanese
    } else if has(&["mingliu", "jhenghei", "msung", "adobeming", "tc", "hant", "big5"]) {
        Cjk::TraditionalChinese
    } else {
        Cjk::SimplifiedChinese
    })
}

/// The kind of face a font's name says it is: fixed-width, sans-serif or serif.
/// For choosing what stands in for a font that is not installed. TeX's Computer
/// Modern names are here because most papers are set in them: "cmr" roman,
/// "cmss" sans, "cmtt" typewriter.
fn kind_from_name(family: &str) -> Option<StdFamily> {
    const MONO: &[&str] = &["mono", "courier", "consol", "typewriter", "cmtt", "cmsltt", "menlo", "fixed", "lucidacons", "sourcecode", "inconsolata", "terminal"];
    const SANS: &[&str] = &[
        "sans", "arial", "helvet", "calibri", "verdana", "tahoma", "gothic", "cmss", "nimbussan", "segoe", "roboto", "inter", "lato", "futura", "frutiger",
        "univers", "avenir", "gill", "trebuchet", "myriad", "optima", "franklin", "grotesk", "candara", "corbel",
    ];
    const SERIF: &[&str] = &[
        "times", "roman", "serif", "garamond", "georgia", "cambria", "minion", "palatin", "bookman", "century", "nimbusrom", "charter", "baskerville", "caslon",
        "didot", "bodoni", "utopia", "libertin", "stix", "constantia", "bookantiqua", "cmr", "cmbx", "cmti", "cmsl", "cmcsc", "lmroman", "sfrm", "ptserif",
    ];
    let name = squash(family);
    let has = |words: &[&str]| words.iter().any(|w| name.contains(w));
    if has(MONO) {
        Some(StdFamily::Courier)
    } else if has(SANS) {
        // "sans" is looked for before "serif": "SansSerif" is a sans.
        Some(StdFamily::Helvetica)
    } else if has(SERIF) {
        Some(StdFamily::Times)
    } else {
        None
    }
}

/// The weight and slant in a Computer Modern name, which says them in its own way:
/// "cmbx" is bold extended, "cmti" text italic, "cmsl" slanted, "cmbxti" both.
fn tex_style(family: &str) -> (bool, bool) {
    let name = squash(family);
    let Some(rest) = name.strip_prefix("cm").or_else(|| name.strip_prefix("sf")).or_else(|| name.strip_prefix("lm")) else { return (false, false) };
    let letters: String = rest.chars().take_while(|c| c.is_ascii_alphabetic()).collect();
    (letters.contains("bx") || letters.starts_with('b'), letters.contains("ti") || letters.contains("sl") || letters.ends_with("it"))
}

/// Whether a font name suggests serif (Mincho, Song, Ming, Batang) CJK glyphs.
fn serif_hint(family: &str) -> bool {
    let name = squash(family);
    ["mincho", "song", "sung", "simsun", "ming", "batang", "myeongjo", "myungjo", "serif", "kozmin", "heiseimin", "fangsong", "kaiti", "gungsuh"]
        .iter()
        .any(|k| name.contains(k))
}

/// Whether a font file may be embedded whole in a saved PDF.
///
/// PDFium embeds whole TrueType files only: no collections, no CFF. The font's
/// license must also allow embedding: OS/2 `fsType` "Restricted" forbids it.
/// Preview & Print, Editable and Installable all allow it.
fn embeddable(data: &[u8]) -> bool {
    if data.len() > MAX_FONT_FILE_BYTES || data.len() <= 12 || &data[..4] == b"ttcf" || &data[..4] == b"OTTO" {
        return false;
    }
    let Ok(face) = ttf_parser::Face::parse(data, 0) else {
        return false;
    };
    face.permissions() != Some(ttf_parser::Permissions::Restricted)
}

/// How many of the characters of `text` (spaces and control characters aside) the
/// font has a glyph for; 0 for data that is not a font.
fn covered(data: &[u8], text: &str) -> usize {
    let Ok(face) = ttf_parser::Face::parse(data, 0) else {
        return 0;
    };
    text.chars()
        .filter(|c| !c.is_whitespace() && !c.is_control())
        .filter(|&c| face.glyph_index(c).is_some())
        .count()
}

/// Installed font families for the UI, standard families first.
pub fn list_families() -> Vec<String> {
    let mut db = fontdb::Database::new();
    db.load_system_fonts();
    let mut names: Vec<String> = db
        .faces()
        .filter_map(|f| f.families.first().map(|(n, _)| n.clone()))
        .filter(|n| !n.starts_with('.') && !n.starts_with('@'))
        .collect();
    names.sort_by_key(|n| n.to_lowercase());
    names.dedup();
    let mut out: Vec<String> = ["Helvetica", "Times", "Courier"].map(String::from).to_vec();
    out.extend(
        names
            .into_iter()
            .filter(|n| !matches!(n.as_str(), "Helvetica" | "Times" | "Courier")),
    );
    out
}

#[cfg(test)]
mod tests;
