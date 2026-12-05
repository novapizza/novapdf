//! Unit tests for `worker/subset.rs`. Kept in their own file so coverage reports can exclude test code.

use super::*;
use lopdf::dictionary;

/// Tuffy (public domain), standing in for an installed font.
const FONT: &[u8] = include_bytes!("../../../tests/fonts/Tuffy.ttf");

/// A PDF laid out the way PDFium writes a font loaded with `FPDFText_LoadFont`: a
/// Type0 font with Identity-H over a CIDFontType2 with the whole file in /FontFile2.
/// `content` is the page content; `extra` can change the document before it is saved.
fn pdf_with(content: &str, extra: impl FnOnce(&mut Document, ObjectId)) -> Vec<u8> {
    let mut doc = Document::with_version("1.7");
    let mut file = Stream::new(dictionary! { "Length1" => FONT.len() as i64 }, FONT.to_vec());
    file.compress().unwrap();
    let file_id = doc.add_object(file);
    let descriptor = doc.add_object(dictionary! { "Type" => "FontDescriptor", "FontName" => Object::Name(b"Tuffy".to_vec()), "FontFile2" => file_id });
    let cid = doc.add_object(dictionary! {
        "Type" => "Font", "Subtype" => "CIDFontType2", "BaseFont" => Object::Name(b"Tuffy".to_vec()),
        "FontDescriptor" => descriptor, "W" => vec![Object::Integer(36), Object::Array(vec![500.into(), 600.into(), 700.into()])],
    });
    let font = doc.add_object(dictionary! {
        "Type" => "Font", "Subtype" => "Type0", "BaseFont" => Object::Name(b"Tuffy".to_vec()),
        "Encoding" => "Identity-H", "DescendantFonts" => vec![Object::Reference(cid)],
    });
    let contents = doc.add_object(Stream::new(dictionary! {}, content.as_bytes().to_vec()));
    let pages_id = doc.new_object_id();
    let page = doc.add_object(dictionary! {
        "Type" => "Page", "Parent" => pages_id, "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
        "Resources" => dictionary! { "Font" => dictionary! { "F1" => font } }, "Contents" => contents,
    });
    doc.objects.insert(pages_id, Object::Dictionary(dictionary! { "Type" => "Pages", "Kids" => vec![page.into()], "Count" => 1 }));
    let catalog = doc.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages_id });
    doc.trailer.set("Root", catalog);
    extra(&mut doc, font);
    let mut out = Vec::new();
    doc.save_to(&mut out).unwrap();
    out
}

fn pdf(content: &str) -> Vec<u8> {
    pdf_with(content, |_, _| {})
}

/// The CIDFont of the only Type0 font, and the document.
fn cid_font(bytes: &[u8]) -> (Document, Dictionary) {
    let doc = Document::load_mem(bytes).unwrap();
    let type0 = doc.objects.values().filter_map(|o| o.as_dict().ok()).find(|d| d.get(b"Subtype").and_then(Object::as_name).ok() == Some(b"Type0".as_slice())).unwrap();
    let cid_id = type0.get(b"DescendantFonts").unwrap().as_array().unwrap()[0].as_reference().unwrap();
    let cid = doc.get_dictionary(cid_id).unwrap().clone();
    (doc, cid)
}

fn name_of(d: &Dictionary, key: &[u8]) -> String {
    String::from_utf8(d.get(key).unwrap().as_name().unwrap().to_vec()).unwrap()
}

#[test]
fn subsets_to_the_glyphs_shown_and_maps_old_ids_to_new() {
    let content = "q BT /F1 12 Tf 1 0 0 1 72 700 Tm <00240025> Tj [<0026> -200 <0024>] TJ (\\000') ' ET Q";
    let bytes = pdf(content);
    let out = subset_fonts(&bytes, &[FONT]).unwrap().expect("subset");
    assert!(out.len() * 4 < bytes.len(), "{} -> {}", bytes.len(), out.len());

    let (doc, cid) = cid_font(&out);
    // The subset holds .notdef plus the four glyphs shown, in id order.
    let descriptor = doc.get_dictionary(cid.get(b"FontDescriptor").unwrap().as_reference().unwrap()).unwrap();
    let file = doc.get_object(descriptor.get(b"FontFile2").unwrap().as_reference().unwrap()).unwrap().as_stream().unwrap();
    let data = file.decompressed_content().unwrap();
    assert_eq!(file.dict.get(b"Length1").unwrap().as_i64().unwrap(), data.len() as i64);
    assert_eq!(ttf_parser::Face::parse(&data, 0).unwrap().number_of_glyphs(), 5);

    let map_id = cid.get(b"CIDToGIDMap").unwrap().as_reference().unwrap();
    let map = doc.get_object(map_id).unwrap().as_stream().unwrap().decompressed_content().unwrap();
    assert_eq!(map.len(), 2 * (0x27 + 1));
    let gid = |cid: usize| u16::from_be_bytes([map[2 * cid], map[2 * cid + 1]]);
    assert_eq!([gid(0x24), gid(0x25), gid(0x26), gid(0x27), gid(0x23), gid(0)], [1, 2, 3, 4, 0, 0]);

    // The names carry a subset tag; content and widths are unchanged.
    let tag = &name_of(&cid, b"BaseFont")[..7];
    assert!(tag.ends_with('+') && tag[..6].bytes().all(|b| b.is_ascii_uppercase()), "{tag}");
    assert_eq!(name_of(&cid, b"BaseFont"), format!("{tag}Tuffy"));
    assert_eq!(name_of(descriptor, b"FontName"), format!("{tag}Tuffy"));
    let page = doc.get_pages()[&1];
    assert_eq!(doc.get_page_content(page).trim_ascii_end(), content.as_bytes());
    assert!(cid.get(b"W").is_ok());
}

#[test]
fn the_same_glyphs_give_the_same_tag() {
    let a = subset_tag(&[0, 1, 0, 2]);
    assert_eq!(a, subset_tag(&[0, 1, 0, 2]));
    assert_ne!(a, subset_tag(&[0, 1, 0, 3]));
    assert_eq!(a.len(), 7);
}

#[test]
fn glyph_ids_past_the_font_are_ignored() {
    let out = subset_fonts(&pdf("BT /F1 12 Tf <0024FFFE> Tj ET"), &[FONT]).unwrap().unwrap();
    let (doc, cid) = cid_font(&out);
    let map = doc.get_object(cid.get(b"CIDToGIDMap").unwrap().as_reference().unwrap()).unwrap().as_stream().unwrap();
    assert_eq!(map.decompressed_content().unwrap().len(), 2 * (0x24 + 1));
}

#[test]
fn text_in_other_fonts_or_before_tf_is_not_counted() {
    let content = "BT <0030> Tj /F2 12 Tf <0031> Tj /F1 12 Tf <0024> Tj ET q BT /F2 9 Tf ET Q BT <0032> Tj ET";
    let out = subset_fonts(&pdf(content), &[FONT]).unwrap().unwrap();
    let (doc, cid) = cid_font(&out);
    let map = doc.get_object(cid.get(b"CIDToGIDMap").unwrap().as_reference().unwrap()).unwrap().as_stream().unwrap();
    // 0x30 and 0x31 are not shown in F1; F1 is current again after the q/Q pair, so 0x32 is.
    assert_eq!(map.decompressed_content().unwrap().len(), 2 * (0x32 + 1));
}

#[test]
fn leaves_fonts_this_save_did_not_embed() {
    let bytes = pdf("BT /F1 12 Tf <0024> Tj ET");
    assert_eq!(subset_fonts(&bytes, &[]).unwrap(), None);
    let other = [&FONT[..FONT.len() - 1]];
    assert_eq!(subset_fonts(&bytes, &other).unwrap(), None);
    let mut changed = FONT.to_vec();
    *changed.last_mut().unwrap() ^= 1;
    assert_eq!(subset_fonts(&bytes, &[&changed]).unwrap(), None);
}

#[test]
fn leaves_fonts_used_where_their_text_cannot_be_seen() {
    // A Form XObject drawn while the font is current could show text in it.
    let bytes = pdf("BT /F1 12 Tf <0024> Tj ET /X0 Do");
    assert_eq!(subset_fonts(&bytes, &[FONT]).unwrap(), None);
    // After Q restores the state, drawing one is fine.
    let bytes = pdf("q BT /F1 12 Tf <0024> Tj ET Q /X0 Do");
    assert!(subset_fonts(&bytes, &[FONT]).unwrap().is_some());
    // A reference from anywhere but page font resources (an XObject's, here).
    let bytes = pdf_with("BT /F1 12 Tf <0024> Tj ET", |doc, font| {
        doc.add_object(Stream::new(dictionary! { "Subtype" => "Form", "Resources" => dictionary! { "Font" => dictionary! { "F9" => font } } }, b"BT /F9 1 Tf <0030> Tj ET".to_vec()));
    });
    assert_eq!(subset_fonts(&bytes, &[FONT]).unwrap(), None);
    // Content that cannot be parsed.
    assert_eq!(subset_fonts(&pdf("BT /F1 12 Tf <0024> Tj ET [ << ] )"), &[FONT]).unwrap(), None);
}

#[test]
fn a_font_shared_through_one_resource_dictionary_counts_every_page() {
    let bytes = pdf_with("BT /F1 12 Tf <0024> Tj ET", |doc, font| {
        let fonts = doc.add_object(dictionary! { "F1" => font });
        let first = doc.get_pages()[&1];
        let pages_id = doc.get_dictionary(first).unwrap().get(b"Parent").unwrap().as_reference().unwrap();
        doc.get_dictionary_mut(first).unwrap().set("Resources", dictionary! { "Font" => fonts });
        let contents = doc.add_object(Stream::new(dictionary! {}, b"BT /F1 12 Tf <0030> Tj ET".to_vec()));
        let second = doc.add_object(dictionary! {
            "Type" => "Page", "Parent" => pages_id, "Resources" => dictionary! { "Font" => fonts }, "Contents" => contents,
        });
        let pages = doc.get_dictionary_mut(pages_id).unwrap();
        pages.set("Kids", vec![Object::Reference(first), Object::Reference(second)]);
        pages.set("Count", 2);
    });
    let out = subset_fonts(&bytes, &[FONT]).unwrap().unwrap();
    let (doc, cid) = cid_font(&out);
    let map = doc.get_object(cid.get(b"CIDToGIDMap").unwrap().as_reference().unwrap()).unwrap().as_stream().unwrap();
    assert_eq!(map.decompressed_content().unwrap().len(), 2 * (0x30 + 1));
}

#[test]
fn leaves_fonts_that_are_not_laid_out_as_pdfium_writes_them() {
    let cases: [fn(&mut Document, ObjectId); 4] = [
        |doc, font| {
            doc.get_dictionary_mut(font).unwrap().set("Encoding", Object::Name(b"WinAnsiEncoding".to_vec()));
        },
        |doc, font| {
            let cid = doc.get_dictionary(font).unwrap().get(b"DescendantFonts").unwrap().as_array().unwrap()[0].as_reference().unwrap();
            doc.get_dictionary_mut(cid).unwrap().set("CIDToGIDMap", Object::Reference((1, 0)));
        },
        |doc, font| {
            let cid = doc.get_dictionary(font).unwrap().get(b"DescendantFonts").unwrap().as_array().unwrap()[0].as_reference().unwrap();
            doc.get_dictionary_mut(cid).unwrap().set("Subtype", Object::Name(b"CIDFontType0".to_vec()));
        },
        |doc, font| {
            doc.get_dictionary_mut(font).unwrap().set("DescendantFonts", Vec::<Object>::new());
        },
    ];
    for change in cases {
        assert_eq!(subset_fonts(&pdf_with("BT /F1 12 Tf <0024> Tj ET", change), &[FONT]).unwrap(), None);
    }
    // An identity CIDToGIDMap given by name is fine.
    let named = pdf_with("BT /F1 12 Tf <0024> Tj ET", |doc, font| {
        let cid = doc.get_dictionary(font).unwrap().get(b"DescendantFonts").unwrap().as_array().unwrap()[0].as_reference().unwrap();
        doc.get_dictionary_mut(cid).unwrap().set("CIDToGIDMap", Object::Name(b"Identity".to_vec()));
    });
    assert!(subset_fonts(&named, &[FONT]).unwrap().is_some());
}

/// `FONT` with OS/2 fsType set to `fs_type`.
fn with_fs_type(fs_type: u16) -> Vec<u8> {
    let mut f = FONT.to_vec();
    let tables = u16::from_be_bytes([f[4], f[5]]) as usize;
    let os2 = (0..tables).map(|i| 12 + 16 * i).find(|&r| &f[r..r + 4] == b"OS/2").unwrap();
    let offset = u32::from_be_bytes(f[os2 + 8..os2 + 12].try_into().unwrap()) as usize;
    f[offset + 8..offset + 10].copy_from_slice(&fs_type.to_be_bytes());
    f
}

#[test]
fn respects_a_license_that_forbids_subsetting() {
    let glyphs = BTreeSet::from([0x24]);
    assert!(subset_one(&with_fs_type(0x0100), &glyphs).is_none());
    assert!(subset_one(&with_fs_type(0), &glyphs).is_some());
    assert!(subset_one(b"not a font", &glyphs).is_none());
}

#[test]
fn unreadable_documents_are_an_error() {
    assert!(subset_fonts(b"not a pdf", &[FONT]).is_err());
}
