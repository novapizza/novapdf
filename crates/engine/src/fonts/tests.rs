//! Unit tests for `worker/fonts.rs`. Kept in their own file so coverage reports can exclude test code.

use super::*;

#[test]
fn parses_common_pdf_font_names() {
    let f = guess_from_pdf("ABCDEF+TimesNewRomanPS-BoldItalicMT", 400, 0, 0);
    assert_eq!(f.family, "Times New Roman");
    assert!(f.bold && f.italic);
    let f = guess_from_pdf("ArialMT", 400, 0, 0);
    assert_eq!(f.family, "Arial");
    assert!(!f.bold && !f.italic);
    let f = guess_from_pdf("Calibri,Bold", 400, 0, 0);
    assert_eq!(f.family, "Calibri");
    assert!(f.bold);
    assert_eq!(std_family_for("Arial"), Some(StdFamily::Helvetica));
}

#[test]
fn win_ansi_detection() {
    assert!(is_win_ansi("Hello, “world” — café €5"));
    assert!(!is_win_ansi("Xin chào Việt Nam"));
}

mod more_tests {
    use super::super::*;

    fn spec(family: &str, bold: bool, italic: bool) -> FontSpec {
        FontSpec { family: family.into(), bold, italic }
    }

    #[test]
    fn std_family_aliases() {
        for name in ["Helvetica", "helv", "Arial", "ArialMT", "Liberation Sans", "Arimo", "HELVETICA"] {
            assert_eq!(std_family_for(name), Some(StdFamily::Helvetica), "{name}");
        }
        for name in ["Times", "Times-Roman", "Times New Roman", "TimesNewRomanPSMT", "Liberation Serif", "Tinos"] {
            assert_eq!(std_family_for(name), Some(StdFamily::Times), "{name}");
        }
        for name in ["Courier", "Courier New", "CourierNewPSMT", "Liberation Mono", "Cousine"] {
            assert_eq!(std_family_for(name), Some(StdFamily::Courier), "{name}");
        }
        for name in ["", "Calibri", "Arial Black", "Helvetica Neue", "Times Square", "Segoe UI"] {
            assert_eq!(std_family_for(name), None, "{name}");
        }
    }

    #[test]
    fn std_family_names() {
        assert_eq!(StdFamily::Helvetica.display_name(), "Helvetica");
        assert_eq!(StdFamily::Times.display_name(), "Times");
        assert_eq!(StdFamily::Courier.display_name(), "Courier");
        let expected = [
            (StdFamily::Helvetica, ["Helvetica", "Helvetica-Bold", "Helvetica-Oblique", "Helvetica-BoldOblique"]),
            (StdFamily::Times, ["Times-Roman", "Times-Bold", "Times-Italic", "Times-BoldItalic"]),
            (StdFamily::Courier, ["Courier", "Courier-Bold", "Courier-Oblique", "Courier-BoldOblique"]),
        ];
        for (fam, names) in expected {
            assert_eq!(fam.pdf_name(false, false), names[0]);
            assert_eq!(fam.pdf_name(true, false), names[1]);
            assert_eq!(fam.pdf_name(false, true), names[2]);
            assert_eq!(fam.pdf_name(true, true), names[3]);
            // Every standard family's display name maps back to it.
            assert_eq!(std_family_for(fam.display_name()), Some(fam));
        }
    }

    #[test]
    fn win_ansi_boundaries() {
        assert!(is_win_ansi(""));
        assert!(is_win_ansi(" ~\t\r\n"));
        assert!(is_win_ansi("\u{A0}\u{FF}\u{C0}\u{DF}\u{D8}"));
        // The CP1252 extras in 0x80..0x9F: euro, quotes, dashes, trademark, OE, Z caron, Y diaeresis.
        assert!(is_win_ansi("\u{20AC}\u{201A}\u{2026}\u{2018}\u{2019}\u{201C}\u{201D}\u{2013}\u{2014}\u{2122}\u{152}\u{17D}\u{178}"));
        assert!(!is_win_ansi("\u{7F}"), "DEL");
        assert!(!is_win_ansi("\u{80}"), "C1 control, not the euro sign");
        assert!(!is_win_ansi("\u{9F}"));
        assert!(!is_win_ansi("\u{1}"));
        assert!(!is_win_ansi("\u{100}"), "past Latin-1");
        assert!(!is_win_ansi("\u{131}"), "dotless i");
        assert!(!is_win_ansi("\u{65E5}\u{672C}"), "CJK");
        assert!(!is_win_ansi("ok \u{1F600}"), "emoji");
    }

    #[test]
    fn guess_style_from_numbers_and_flags() {
        let f = guess_from_pdf("Calibri", 700, 0, 0);
        assert!(f.bold && !f.italic);
        assert!(!guess_from_pdf("Calibri", 599, 0, 0).bold);
        assert!(guess_from_pdf("Calibri", 600, 0, 0).bold);
        assert!(guess_from_pdf("Calibri", 400, -12, 0).italic);
        assert!(guess_from_pdf("Calibri", 400, 0, 64).italic, "flag bit 7 = italic");
        assert!(!guess_from_pdf("Calibri", 400, 0, 32).italic);
    }

    #[test]
    fn guess_style_from_names() {
        let f = guess_from_pdf("Helvetica-Oblique", 400, 0, 0);
        assert_eq!((f.family.as_str(), f.bold, f.italic), ("Helvetica", false, true));
        let f = guess_from_pdf("Arial-BoldMT", 400, 0, 0);
        assert_eq!((f.family.as_str(), f.bold, f.italic), ("Arial", true, false));
        let f = guess_from_pdf("Arial,BoldItalic", 400, 0, 0);
        assert_eq!((f.family.as_str(), f.bold, f.italic), ("Arial", true, true));
        let f = guess_from_pdf("SegoeUI-Semibold", 400, 0, 0);
        assert_eq!((f.family.as_str(), f.bold), ("Segoe UI", true));
        let f = guess_from_pdf("ArialBold", 400, 0, 0);
        assert_eq!((f.family.as_str(), f.bold), ("Arial", true));
        let f = guess_from_pdf("Times-Roman", 400, 0, 0);
        assert_eq!((f.family.as_str(), f.bold, f.italic), ("Times", false, false));
        let f = guess_from_pdf("MyriadPro-Regular", 400, 0, 0);
        assert_eq!(f.family, "Myriad");
        assert!(guess_from_pdf("Minion-Black", 400, 0, 0).bold);
    }

    #[test]
    fn guess_subset_tags() {
        assert_eq!(guess_from_pdf("ABCDEF+Georgia", 400, 0, 0).family, "Georgia");
        // Only a six-letter upper-case tag is a subset prefix.
        assert_ne!(guess_from_pdf("ABC+Georgia", 400, 0, 0).family, "Georgia");
        assert_ne!(guess_from_pdf("abcdef+Georgia", 400, 0, 0).family, "Georgia");
    }

    #[test]
    fn guess_keeps_short_names_whole() {
        // Suffixes are only stripped from names long enough to keep a family.
        assert_eq!(guess_from_pdf("Pro", 400, 0, 0).family, "Pro");
        assert_eq!(guess_from_pdf("ArialMT", 400, 0, 0).family, "Arial");
    }

    #[test]
    fn guess_falls_back_on_flags_without_a_name() {
        assert_eq!(guess_from_pdf("", 400, 0, 1).family, "Courier", "fixed pitch");
        assert_eq!(guess_from_pdf("", 400, 0, 2).family, "Times", "serif");
        assert_eq!(guess_from_pdf("", 400, 0, 0).family, "Helvetica");
        assert_eq!(guess_from_pdf("ABCDEF+", 400, 0, 2).family, "Times");
        assert_eq!(guess_from_pdf("-Bold", 400, 0, 0).family, "Helvetica");
    }

    #[test]
    fn spaced_splits_camel_case() {
        assert_eq!(spaced("TimesNewRoman"), "Times New Roman");
        assert_eq!(spaced("DejaVuSans"), "Deja Vu Sans");
        assert_eq!(spaced("ABC"), "ABC");
        assert_eq!(spaced("helvetica"), "helvetica");
        assert_eq!(spaced(""), "");
    }

    #[test]
    fn standard_font_for_win_ansi_text_without_loading_system_fonts() {
        let mut fonts = Fonts::new();
        match fonts.source_for(&spec("Arial", true, false), "Caf\u{E9} \u{20AC}5").unwrap() {
            FontSource::Standard(name) => assert_eq!(name, "Helvetica-Bold"),
            FontSource::TrueType { .. } => panic!("expected a standard font"),
        }
        match fonts.source_for(&spec("Times New Roman", false, true), "x").unwrap() {
            FontSource::Standard(name) => assert_eq!(name, "Times-Italic"),
            FontSource::TrueType { .. } => panic!("expected a standard font"),
        }
        assert!(fonts.db.is_none(), "the system font database should stay unloaded");
    }

    #[test]
    fn resolve_display_maps_standard_aliases() {
        let mut fonts = Fonts::new();
        let f = fonts.resolve_display(&spec("ArialMT", true, true), 0, "");
        assert_eq!(f, spec("Helvetica", true, true));
        let f = fonts.resolve_display(&spec("Courier New", false, false), 0, "");
        assert_eq!(f.family, "Courier");
        assert!(fonts.db.is_none());
    }

    #[test]
    fn resolve_display_falls_back_by_flags_for_unknown_fonts() {
        let mut fonts = Fonts::new();
        let unknown = spec("NoSuchFontFamilyXyz", true, false);
        assert_eq!(fonts.resolve_display(&unknown, 1, "").family, "Courier");
        assert_eq!(fonts.resolve_display(&unknown, 2, "").family, "Times");
        assert_eq!(fonts.resolve_display(&unknown, 0, ""), spec("Helvetica", true, false), "style is kept");
        assert!(!fonts.has_family("NoSuchFontFamilyXyz"));
    }

    #[test]
    fn covered_is_zero_for_unparseable_data() {
        assert_eq!(covered(b"not a font", "a"), 0);
        assert_eq!(covered(&[], ""), 0);
    }

    #[test]
    fn source_for_prefers_the_font_with_most_characters() {
        let mut fonts = Fonts::new();
        // Hangul with a Han character few fonts have: a Korean font rather than
        // Helvetica, which has none of it.
        if fonts.has_family("Malgun Gothic") {
            match fonts.source_for(&spec("Malgun Gothic", false, false), "한국어 편집 龘").unwrap() {
                FontSource::TrueType { .. } => {}
                FontSource::Standard(name) => panic!("expected an installed font, got {name}"),
            }
        }
        // Mostly Latin text with one character no font has: the standard font.
        match fonts.source_for(&spec("Helvetica", false, false), "Plain text \u{10FFFD}").unwrap() {
            FontSource::Standard(name) => assert_eq!(name, "Helvetica"),
            FontSource::TrueType { .. } => {}
        }
    }

    /// A minimal TrueType file: the tables ttf-parser requires, plus an OS/2
    /// table with the given `fsType` when `fs_type` is set.
    fn tiny_font(magic: &[u8; 4], fs_type: Option<u16>) -> Vec<u8> {
        let mut head = vec![0u8; 54];
        head[..4].copy_from_slice(&0x0001_0000u32.to_be_bytes());
        head[18..20].copy_from_slice(&1000u16.to_be_bytes()); // unitsPerEm
        let mut hhea = vec![0u8; 36];
        hhea[..4].copy_from_slice(&0x0001_0000u32.to_be_bytes());
        hhea[34..36].copy_from_slice(&1u16.to_be_bytes()); // numberOfHMetrics
        let mut maxp = 0x0000_5000u32.to_be_bytes().to_vec();
        maxp.extend_from_slice(&1u16.to_be_bytes()); // numGlyphs
        let mut tables: Vec<(&[u8; 4], Vec<u8>)> = vec![(b"head", head), (b"hhea", hhea), (b"maxp", maxp)];
        if let Some(fs_type) = fs_type {
            let mut os2 = vec![0u8; 96];
            os2[..2].copy_from_slice(&4u16.to_be_bytes()); // version 4
            os2[8..10].copy_from_slice(&fs_type.to_be_bytes());
            tables.push((b"OS/2", os2));
        }
        tables.sort_by_key(|(tag, _)| **tag);

        let mut out = magic.to_vec();
        out.extend_from_slice(&(tables.len() as u16).to_be_bytes());
        out.extend_from_slice(&[0; 6]); // searchRange, entrySelector, rangeShift
        let mut offset = 12 + 16 * tables.len();
        let mut body = Vec::new();
        for (tag, data) in &tables {
            out.extend_from_slice(*tag);
            out.extend_from_slice(&[0; 4]); // checksum (not checked)
            out.extend_from_slice(&(offset as u32).to_be_bytes());
            out.extend_from_slice(&(data.len() as u32).to_be_bytes());
            body.extend_from_slice(data);
            offset += data.len();
        }
        out.extend_from_slice(&body);
        out
    }

    const TRUETYPE: &[u8; 4] = &[0, 1, 0, 0];

    #[test]
    fn embeddable_honours_the_font_license() {
        // Installable, Editable and Preview & Print all allow embedding in a document.
        assert!(embeddable(&tiny_font(TRUETYPE, Some(0))));
        assert!(embeddable(&tiny_font(TRUETYPE, Some(0x0008))));
        assert!(embeddable(&tiny_font(TRUETYPE, Some(0x0004))));
        // No OS/2 table: no restriction stated.
        assert!(embeddable(&tiny_font(TRUETYPE, None)));
        // Restricted License embedding: must not be embedded.
        assert!(!embeddable(&tiny_font(TRUETYPE, Some(0x0002))));
    }

    #[test]
    fn embeddable_rejects_files_pdfium_cannot_embed() {
        assert!(!embeddable(&tiny_font(b"ttcf", Some(0))));
        assert!(!embeddable(&tiny_font(b"OTTO", Some(0))));
        assert!(!embeddable(b"not a font at all"));
        assert!(!embeddable(&[0, 1, 0, 0]));
    }

    #[test]
    fn guess_keeps_hyphenated_family_names() {
        assert_eq!(guess_from_pdf("MS-Mincho", 400, 0, 0).family, "MS Mincho");
        assert_eq!(guess_from_pdf("ABCDEF+MS-PGothic", 400, 0, 0).family, "MS PGothic");
        let f = guess_from_pdf("ABCDEF+SimSun,Bold", 400, 0, 0);
        // Split like other camel-case names; the installed-font lookup ignores spacing.
        assert_eq!(f.family, "Sim Sun");
        assert!(f.bold);
        assert_eq!(guess_from_pdf("HeiseiMin-W3", 400, 0, 0).family, "Heisei Min");
        assert_eq!(guess_from_pdf("STSong-Light", 400, 0, 0).family, "STSong");
        assert_eq!(guess_from_pdf("Times-Roman", 400, 0, 0).family, "Times");
        assert_eq!(guess_from_pdf("Univers-55", 400, 0, 0).family, "Univers");
    }

    #[test]
    fn style_names() {
        for s in ["Bold", "BoldItalicMT", "Roman", "W3", "55", "", "Light", "it", "PSMT"] {
            assert!(is_style_name(s), "{s}");
        }
        for s in ["Mincho", "PGothic", "Gothic", "Song"] {
            assert!(!is_style_name(s), "{s}");
        }
    }

    #[test]
    fn script_of_cjk_text() {
        assert_eq!(cjk_script("Hello", "SimSun"), None);
        assert_eq!(cjk_script("", ""), None);
        assert_eq!(cjk_script("中文", ""), Some(Cjk::SimplifiedChinese));
        assert_eq!(cjk_script("中文", "SimSun"), Some(Cjk::SimplifiedChinese));
        // Kana and Hangul decide whatever the font.
        assert_eq!(cjk_script("ひらがな", "SimSun"), Some(Cjk::Japanese));
        assert_eq!(cjk_script("한국어", "MS Mincho"), Some(Cjk::Korean));
        // Han alone: the original font's name decides.
        assert_eq!(cjk_script("東京", "MS Mincho"), Some(Cjk::Japanese));
        assert_eq!(cjk_script("東京", "KozMinPr6N"), Some(Cjk::Japanese));
        assert_eq!(cjk_script("漢字", "Malgun Gothic"), Some(Cjk::Korean));
        assert_eq!(cjk_script("繁體", "PMingLiU"), Some(Cjk::TraditionalChinese));
        assert_eq!(cjk_script("繁體", "Microsoft JhengHei"), Some(Cjk::TraditionalChinese));
        // Full-width punctuation alone is CJK too.
        assert_eq!(cjk_script("（）", ""), Some(Cjk::SimplifiedChinese));
    }

    #[test]
    fn a_font_that_is_not_installed_is_stood_in_for_by_its_kind() {
        let kind = |name: &str| kind_from_name(name).map(|k| k.display_name());
        for mono in ["CMTT10", "Lucida Console", "DejaVuSansMono", "Courier Std", "SourceCodePro"] {
            assert_eq!(kind(mono), Some("Courier"), "{mono}");
        }
        for sans in ["CMSS10", "NimbusSanL", "Open Sans", "MyriadPro", "SansSerif", "Segoe UI", "Franklin Gothic"] {
            assert_eq!(kind(sans), Some("Helvetica"), "{sans}");
        }
        for serif in ["CMR10", "CMBX12", "CMTI10", "NimbusRomNo9L", "Minion Pro", "LMRoman10", "Adobe Garamond", "STIXGeneral"] {
            assert_eq!(kind(serif), Some("Times"), "{serif}");
        }
        assert_eq!(kind("Zapfino"), None);
        assert_eq!(kind(""), None);
    }

    #[test]
    fn computer_modern_names_say_their_weight_and_slant() {
        assert_eq!(tex_style("CMR10"), (false, false));
        assert_eq!(tex_style("CMBX12"), (true, false));
        assert_eq!(tex_style("CMTI10"), (false, true));
        assert_eq!(tex_style("CMSL10"), (false, true));
        assert_eq!(tex_style("CMBXTI10"), (true, true));
        assert_eq!(tex_style("SFBX1000"), (true, false));
        assert_eq!(tex_style("Arial"), (false, false));
        assert_eq!(tex_style("Cambria"), (false, false));
    }

    #[test]
    fn resolve_display_goes_by_the_name_before_the_flags() {
        let mut fonts = Fonts::new();
        let spec = |family: &str| FontSpec { family: family.into(), bold: false, italic: false };
        // A subset of Computer Modern: flagged symbolic only, never serif.
        assert_eq!(fonts.resolve_display(&spec("CMR10"), 4, ""), FontSpec { family: "Times".into(), bold: false, italic: false });
        assert_eq!(fonts.resolve_display(&spec("CMBX10"), 4, ""), FontSpec { family: "Times".into(), bold: true, italic: false });
        assert_eq!(fonts.resolve_display(&spec("CMTI10"), 4, "").italic, true);
        assert_eq!(fonts.resolve_display(&spec("CMTT10"), 0, "").family, "Courier");
        assert_eq!(fonts.resolve_display(&spec("CMSS10"), 2, "").family, "Helvetica");
    }

    #[test]
    fn serif_hints() {
        assert!(serif_hint("MS Mincho"));
        assert!(serif_hint("SimSun"));
        assert!(serif_hint("PMingLiU"));
        assert!(!serif_hint("Microsoft YaHei"));
        assert!(!serif_hint("MS Gothic"));
    }

    #[test]
    fn every_script_has_sans_and_serif_families() {
        for s in Cjk::ALL {
            assert!(!s.families(false).is_empty() && !s.families(true).is_empty(), "{s:?}");
        }
    }

    #[test]
    fn is_cjk_characters() {
        for c in ['中', 'あ', 'カ', '한', '。', '「', '（', '々', '\u{20000}'] {
            assert!(is_cjk(c), "{c}");
        }
        for c in ['a', 'é', ' ', '1', '—'] {
            assert!(!is_cjk(c), "{c}");
        }
    }

    /// A font collection holding `faces`, laid out as a real `.ttc`: the header, an
    /// offset per face, then each face's table directory and tables.
    fn collection(faces: &[Vec<u8>]) -> Vec<u8> {
        let mut out = b"ttcf".to_vec();
        out.extend_from_slice(&0x0001_0000u32.to_be_bytes());
        out.extend_from_slice(&(faces.len() as u32).to_be_bytes());
        let mut at = 12 + 4 * faces.len();
        for f in faces {
            out.extend_from_slice(&(at as u32).to_be_bytes());
            at += f.len();
        }
        for f in faces {
            // Table offsets in a collection are from the start of the file.
            let base = out.len();
            let mut f = f.clone();
            let tables = u16::from_be_bytes([f[4], f[5]]) as usize;
            for k in 0..tables {
                let o = 12 + 16 * k + 8;
                let off = u32::from_be_bytes([f[o], f[o + 1], f[o + 2], f[o + 3]]) as usize + base;
                f[o..o + 4].copy_from_slice(&(off as u32).to_be_bytes());
            }
            out.extend_from_slice(&f);
        }
        out
    }

    #[test]
    fn face_file_cuts_one_face_out_of_a_collection() {
        let a = tiny_font(TRUETYPE, Some(0));
        let b = tiny_font(TRUETYPE, Some(0x0002));
        let ttc = collection(&[a.clone(), b.clone()]);
        let first = face_file(&ttc, 0).expect("face 0");
        let second = face_file(&ttc, 1).expect("face 1");
        assert!(embeddable(&first), "a standalone TrueType file, embeddable");
        assert!(!embeddable(&second), "face 1 keeps its own (restricted) license");
        let face = ttf_parser::Face::parse(&first, 0).expect("parses");
        assert_eq!(face.units_per_em(), 1000);
        assert!(face_file(&ttc, 2).is_none(), "no such face");
    }

    #[test]
    fn face_file_of_a_plain_font_is_the_file() {
        let a = tiny_font(TRUETYPE, None);
        assert_eq!(face_file(&a, 0).as_deref(), Some(a.as_slice()));
        assert!(face_file(&a, 1).is_none());
        assert!(face_file(b"ttc", 0).is_none());
    }

    #[test]
    fn face_file_rejects_damaged_collections() {
        let ttc = collection(&[tiny_font(TRUETYPE, None)]);
        // Cut off inside the tables.
        assert!(face_file(&ttc[..ttc.len() - 10], 0).is_none());
        // An offset table that points past the end.
        let mut bad = ttc.clone();
        bad[12..16].copy_from_slice(&u32::MAX.to_be_bytes());
        assert!(face_file(&bad, 0).is_none());
        assert!(face_file(&ttc[..14], 0).is_none());
    }

    #[test]
    fn resolve_display_finds_installed_names_ignoring_spacing() {
        let mut fonts = Fonts::new();
        let Some(name) = fonts.db().faces().filter_map(|f| f.families.first()).map(|(n, _)| n.clone()).find(|n| n.contains(' ') && std_family_for(n).is_none()) else {
            return; // no font with a space in its name installed
        };
        let squashed: String = name.chars().filter(|c| *c != ' ').collect();
        assert_eq!(fonts.resolve_display(&spec(&squashed, false, false), 0, "").family, name);
    }

    #[test]
    fn resolve_display_picks_an_installed_cjk_font_for_cjk_text() {
        let mut fonts = Fonts::new();
        let f = fonts.resolve_display(&spec("NoSuchCjkFontXyz", false, false), 0, "中文");
        let installed = Cjk::ALL.iter().flat_map(|s| s.families(false).iter().chain(s.families(true))).any(|n| fonts.has_family(n));
        if installed {
            assert_ne!(f.family, "Helvetica", "a CJK family, not Helvetica");
        } else {
            assert_eq!(f.family, "Helvetica");
        }
    }

    #[test]
    fn list_families_puts_standard_families_first() {
        let list = list_families();
        assert_eq!(&list[..3], ["Helvetica", "Times", "Courier"]);
        for std in ["Helvetica", "Times", "Courier"] {
            assert_eq!(list.iter().filter(|n| *n == std).count(), 1, "{std} listed twice");
        }
        assert!(!list.iter().any(|n| n.starts_with('.') || n.starts_with('@')));
        let rest: Vec<String> = list[3..].iter().map(|n| n.to_lowercase()).collect();
        assert!(rest.windows(2).all(|w| w[0] <= w[1]), "rest is sorted case-insensitively");
    }
}

#[test]
fn glyph_maps_read_substituted_and_size_variant_glyphs() {
    let mut fonts = Fonts::new();
    assert!(fonts.glyph_chars("No Such Font Family").is_none());
    // Cached, missing or not.
    assert!(fonts.glyph_chars("No Such Font Family").is_none());
    if !fonts.has_family("Cambria Math") {
        eprintln!("Cambria Math is not installed, skipped");
        return;
    }
    let map = fonts.glyph_chars("Cambria Math").unwrap();
    let forms = |c: char| map.values().filter(|&&m| m == c).count();
    // 𝑡 has its own glyph and a script size (`ssty`); ∑ has display sizes (MATH);
    // ⟨ has stretched sizes.
    assert!(forms('𝑡') >= 2, "{}", forms('𝑡'));
    assert!(forms('∑') >= 2, "{}", forms('∑'));
    assert!(forms('⟨') >= 2, "{}", forms('⟨'));
    assert!(std::sync::Arc::ptr_eq(&map, &fonts.glyph_chars("Cambria Math").unwrap()));
}

#[test]
fn a_font_handed_in_counts_as_installed() {
    let mut fonts = Fonts::new();
    fonts.add_font(include_bytes!("../../tests/fonts/Tuffy.ttf").to_vec());
    assert!(fonts.has_family("Tuffy"));
}

#[test]
fn noto_stands_in_for_each_standard_family() {
    // The web version ships Noto: text a standard font can't write goes to Noto of
    // the same kind.
    assert!(StdFamily::Helvetica.system_equivalents().contains(&"Noto Sans"));
    assert!(StdFamily::Times.system_equivalents().contains(&"Noto Serif"));
    assert!(StdFamily::Courier.system_equivalents().contains(&"Noto Sans Mono"));
}
