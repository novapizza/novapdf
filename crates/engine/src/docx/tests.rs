//! Unit tests for `docx.rs`. Kept in their own file so coverage reports can exclude test code.

use super::*;
use std::io::Write;
use zip::CompressionMethod::{Deflated, Stored};
use zip::write::SimpleFileOptions;

const CONTENT_TYPES: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/word/document.xml" ContentType="MAIN"/>
</Types>"#;
const WORD: &str = "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml";
const RELS: &str = r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>"#;

fn document(run_props: &str) -> String {
    format!(
        r#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r>{run_props}<w:t>Hello from Word</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/></w:sectPr></w:body></w:document>"#
    )
}

fn zip_of(entries: &[(&str, &[u8])], method: zip::CompressionMethod) -> Vec<u8> {
    let mut w = zip::ZipWriter::new(Cursor::new(Vec::new()));
    for (name, data) in entries {
        w.start_file(*name, SimpleFileOptions::default().compression_method(method)).unwrap();
        w.write_all(data).unwrap();
    }
    w.finish().unwrap().into_inner()
}

/// A minimal Word file whose main part has content type `main`.
fn docx_with(main: &str, run_props: &str) -> Vec<u8> {
    let types = CONTENT_TYPES.replace("MAIN", main);
    let doc = document(run_props);
    zip_of(
        &[("[Content_Types].xml", types.as_bytes()), ("_rels/.rels", RELS.as_bytes()), ("word/document.xml", doc.as_bytes())],
        Deflated,
    )
}

fn docx() -> Vec<u8> {
    docx_with(WORD, "")
}

/// Offset of the first central directory record.
fn central(b: &[u8]) -> usize {
    b.windows(4).position(|w| w == CENTRAL).unwrap()
}

fn end_record(b: &[u8]) -> usize {
    b.windows(4).rposition(|w| w == END).unwrap()
}

#[test]
fn a_word_file_passes_and_converts_to_pdf() {
    let file = docx();
    assert_eq!(check(&file), Ok(()));
    let (converted, pdf) = convert(&file).unwrap();
    assert!(pdf.starts_with(b"%PDF-"));
    assert!(converted.validate(&pdf).is_ok());
}

#[test]
fn templates_and_macro_files_are_word_files_too() {
    for main in WORD_MAIN {
        assert_eq!(check(&docx_with(main, "")), Ok(()), "{main}");
    }
}

#[test]
fn missing_fonts_are_reported() {
    let props = r#"<w:rPr><w:rFonts w:ascii="Nosuch Fontfamily" w:hAnsi="Nosuch Fontfamily"/></w:rPr>"#;
    let (converted, _) = convert(&docx_with(WORD, props)).unwrap();
    assert_eq!(converted.missing_fonts, vec!["Nosuch Fontfamily".to_string()]);
}

#[test]
fn other_files_are_not_word_files() {
    assert_eq!(check(b"%PDF-1.7").unwrap_err(), NOT_WORD);
    assert_eq!(check(b"").unwrap_err(), NOT_WORD);
    // A zip, but not an Office file.
    let plain = zip_of(&[("readme.txt", b"hi")], Deflated);
    assert_eq!(check(&plain).unwrap_err(), NOT_WORD);
    assert_eq!(check(&docx_with("application/xml", "")).unwrap_err(), NOT_WORD);
}

#[test]
fn excel_and_powerpoint_files_get_their_own_message() {
    for main in [
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml",
        "application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml",
        "application/vnd.ms-excel.sheet.macroEnabled.main+xml",
    ] {
        assert_eq!(check(&docx_with(main, "")).unwrap_err(), OTHER_OFFICE, "{main}");
    }
}

#[test]
fn unreadable_content_types_are_damaged() {
    let bad = zip_of(&[("[Content_Types].xml", b"<Types><unclosed")], Deflated);
    assert_eq!(check(&bad).unwrap_err(), DAMAGED);
}

#[test]
fn files_over_25_mb_are_turned_away() {
    let mut big = docx();
    big.resize(MAX_DOCX_BYTES as usize + 1, 0);
    assert_eq!(check(&big).unwrap_err(), TOO_LARGE);
}

#[test]
fn a_comment_after_the_end_record_is_fine() {
    let mut w = zip::ZipWriter::new(Cursor::new(Vec::new()));
    w.set_comment("made by a test").unwrap();
    for (name, data) in [("[Content_Types].xml", CONTENT_TYPES.replace("MAIN", WORD)), ("word/document.xml", document(""))] {
        w.start_file(name, SimpleFileOptions::default()).unwrap();
        w.write_all(data.as_bytes()).unwrap();
    }
    assert_eq!(check(&w.finish().unwrap().into_inner()), Ok(()));
}

#[test]
fn data_after_the_end_record_is_rejected() {
    let mut file = docx();
    file.extend(b"XX");
    assert_eq!(check(&file).unwrap_err(), DAMAGED);
}

#[test]
fn an_end_record_hidden_in_the_comment_is_not_taken_for_the_real_one() {
    // A fake end record, inside the real one's comment, whose own comment would run past
    // the end of the file. The zip crate skips it; so must the pre-check, or it would read
    // a different directory from the one the converter reads.
    let mut fake = END.to_vec();
    fake.extend([0u8; 16]);
    fake.extend(0xFFFFu16.to_le_bytes());
    let mut w = zip::ZipWriter::new(Cursor::new(Vec::new()));
    w.set_raw_comment(fake.into_boxed_slice()).unwrap();
    for (name, data) in [("[Content_Types].xml", CONTENT_TYPES.replace("MAIN", WORD)), ("word/document.xml", document(""))] {
        w.start_file(name, SimpleFileOptions::default()).unwrap();
        w.write_all(data.as_bytes()).unwrap();
    }
    assert_eq!(check(&w.finish().unwrap().into_inner()), Ok(()));
}

#[test]
fn a_directory_the_zip_crate_reads_differently_is_rejected() {
    let file = docx();
    let mut zip = zip::ZipArchive::new(Cursor::new(&file[..])).unwrap();
    let ours = entries(&file).unwrap();
    assert_eq!(same_directory(&mut zip, &ours), Ok(()));
    // One entry fewer, a different name, a different size.
    assert_eq!(same_directory(&mut zip, &ours[1..]).unwrap_err(), DAMAGED);
    let mut renamed = entries(&file).unwrap();
    renamed[0].name = b"other.xml".to_vec();
    assert_eq!(same_directory(&mut zip, &renamed).unwrap_err(), DAMAGED);
    let mut resized = entries(&file).unwrap();
    resized[1].size += 1;
    assert_eq!(same_directory(&mut zip, &resized).unwrap_err(), DAMAGED);
}

#[test]
fn encrypted_entries_mean_a_protected_file() {
    for bit in [0x01, 0x40] {
        let mut file = docx();
        let at = central(&file);
        file[at + 8] |= bit;
        assert_eq!(check(&file).unwrap_err(), PROTECTED);
    }
}

#[test]
fn two_entries_with_one_name_are_rejected() {
    let file = zip_of(&[("word/a.xml", b"1"), ("word/b.xml", b"2")], Stored);
    // Rename the second in the central directory only, differing just in case.
    let mut patched = file.clone();
    let dir = central(&file);
    let at = dir + file[dir..].windows(10).position(|w| w == b"word/b.xml").unwrap();
    patched[at..at + 10].copy_from_slice(b"word/A.xml");
    assert_eq!(check(&patched).unwrap_err(), DAMAGED);
}

#[test]
fn zip_bombs_are_rejected() {
    // One entry compressed far beyond Word's ratio.
    let zeros = vec![0u8; 2 * 1024 * 1024];
    let bomb = zip_of(&[("[Content_Types].xml", CONTENT_TYPES.as_bytes()), ("word/media/x.bin", &zeros)], Deflated);
    assert_eq!(check(&bomb).unwrap_err(), TOO_BIG_UNPACKED);

    // Many entries, each under the ratio rule's size, together over the unpacked limit.
    let part = vec![0u8; 1024 * 1024];
    let names: Vec<String> = (0..=MAX_UNPACKED / (1024 * 1024)).map(|i| format!("word/media/{i}.bin")).collect();
    let entries: Vec<(&str, &[u8])> = names.iter().map(|n| (n.as_str(), &part[..])).collect();
    assert_eq!(check(&zip_of(&entries, Deflated)).unwrap_err(), TOO_BIG_UNPACKED);
}

#[test]
fn too_many_entries_are_rejected() {
    let names: Vec<String> = (0..=MAX_ENTRIES).map(|i| format!("p/{i}")).collect();
    let entries: Vec<(&str, &[u8])> = names.iter().map(|n| (n.as_str(), &b""[..])).collect();
    assert_eq!(check(&zip_of(&entries, Stored)).unwrap_err(), TOO_BIG_UNPACKED);
}

/// Changes `len` bytes at `offset` past the given record and checks the file is
/// then rejected as damaged.
fn assert_damaged(record: fn(&[u8]) -> usize, offset: usize, bytes: &[u8]) {
    let mut file = docx_stored();
    let at = record(&file) + offset;
    file[at..at + bytes.len()].copy_from_slice(bytes);
    assert_eq!(check(&file).unwrap_err(), DAMAGED, "offset {offset} = {bytes:?}");
}

fn docx_stored() -> Vec<u8> {
    let types = CONTENT_TYPES.replace("MAIN", WORD);
    zip_of(&[("[Content_Types].xml", types.as_bytes()), ("word/document.xml", document("").as_bytes())], Stored)
}

#[test]
fn malformed_end_records_are_damaged() {
    assert_eq!(check(&docx_stored()), Ok(()));
    assert_damaged(end_record, 10, &[0xFF, 0xFF]); // ZIP64 entry count
    assert_damaged(end_record, 12, &[0xFF; 4]); // ZIP64 directory size
    assert_damaged(end_record, 16, &[0xFF; 4]); // ZIP64 directory offset
    assert_damaged(end_record, 4, &[1, 0]); // multi-disk
    assert_damaged(end_record, 8, &[1, 0]); // entries here != total
    assert_damaged(end_record, 12, &[0xFF, 0xFF, 0, 0]); // directory runs past the end record
    assert_damaged(end_record, 8, &[1, 0, 1, 0]); // fewer entries than the directory holds
    assert_damaged(end_record, 0, b"XXXX"); // no end record at all
}

#[test]
fn malformed_directory_entries_are_damaged() {
    assert_damaged(central, 0, b"XXXX"); // not a directory record
    assert_damaged(central, 10, &[12, 0]); // bzip2, which Word never writes
    assert_damaged(central, 20, &[0, 0, 0, 0]); // stored, but sizes differ
    assert_damaged(central, 20, &[0xFF; 4]); // ZIP64 sizes
    assert_damaged(central, 42, &[0xFF, 0xFF, 0, 0]); // local header past the directory
    assert_damaged(central, 42, &[1, 0, 0, 0]); // local header not where it says
    assert_damaged(central, 28, &[0xFF, 0xFF]); // name runs past the directory
}

#[test]
fn truncated_files_are_damaged() {
    assert_eq!(check(b"PK\x03\x04").unwrap_err(), DAMAGED);
    let file = docx();
    assert_eq!(check(&file[..file.len() - 1]).unwrap_err(), DAMAGED);
}

#[test]
fn converter_failures_are_reported_as_damaged() {
    // Passes the pre-check, but has no word/document.xml for the converter to read.
    let types = CONTENT_TYPES.replace("MAIN", WORD);
    let empty = zip_of(&[("[Content_Types].xml", types.as_bytes())], Deflated);
    assert_eq!(check(&empty), Ok(()));
    assert_eq!(convert(&empty).unwrap_err(), DAMAGED);
}

/// The header of a BMP picture of the given size (no pixel data: only the size is read).
fn bmp_header(width: i32, height: i32) -> Vec<u8> {
    let mut b = b"BM".to_vec();
    for v in [54u32 + 3, 0, 54, 40] {
        b.extend(v.to_le_bytes());
    }
    b.extend(width.to_le_bytes());
    b.extend(height.to_le_bytes());
    b.extend(1u16.to_le_bytes());
    b.extend(24u16.to_le_bytes());
    for _ in 0..6 {
        b.extend(0u32.to_le_bytes());
    }
    b.extend([0, 0, 0]);
    b
}

fn docx_with_picture(name: &str, picture: &[u8]) -> Vec<u8> {
    let types = CONTENT_TYPES.replace("MAIN", WORD);
    let doc = document("");
    zip_of(
        &[("[Content_Types].xml", types.as_bytes()), ("word/document.xml", doc.as_bytes()), (name, picture)],
        Deflated,
    )
}

#[test]
fn pictures_over_60_megapixels_are_rejected() {
    assert_eq!(picture_size(&bmp_header(8000, 6000)), Some((8000, 6000)));
    // 48 MP passes; 80 MP does not, whatever the entry is called.
    assert_eq!(check(&docx_with_picture("word/media/image1.bmp", &bmp_header(8000, 6000))), Ok(()));
    let big = bmp_header(10_000, 8_000);
    assert_eq!(check(&docx_with_picture("word/media/image1.bmp", &big)).unwrap_err(), PICTURE_TOO_LARGE);
    assert_eq!(check(&docx_with_picture("word/media/image1.bin", &big)).unwrap_err(), PICTURE_TOO_LARGE);
    // Not a picture: not checked.
    assert_eq!(check(&docx_with_picture("word/embeddings/x.bin", b"plain bytes")), Ok(()));
}

/// A real JPEG, with `before` bytes of APP1 metadata in front of its headers, and the
/// size in its SOF0 header changed to `width` x `height` (only the headers are read).
fn jpeg_with_size_after(before: usize, width: u16, height: u16) -> Vec<u8> {
    let mut small = Vec::new();
    image::codecs::jpeg::JpegEncoder::new(&mut small)
        .encode(&[128u8; 16 * 16 * 3], 16, 16, image::ExtendedColorType::Rgb8)
        .unwrap();
    let sof = small.windows(2).position(|w| w == [0xFF, 0xC0]).unwrap();
    small[sof + 5..sof + 7].copy_from_slice(&height.to_be_bytes());
    small[sof + 7..sof + 9].copy_from_slice(&width.to_be_bytes());
    let mut b = small[..2].to_vec();
    let mut left = before;
    while left > 0 {
        let n = left.min(65_533);
        b.extend([0xFF, 0xE1]);
        b.extend(((n + 2) as u16).to_be_bytes());
        b.extend(std::iter::repeat_n(0u8, n));
        left -= n;
    }
    b.extend(&small[2..]);
    b
}

#[test]
fn a_picture_whose_size_is_far_in_is_read_whole() {
    // A JPEG with over 512 KB of metadata before its size: the start alone does not
    // show the size, so the rest is read, and the size is found.
    let far = jpeg_with_size_after(PICTURE_HEAD as usize + 70_000, 10_000, 8_000);
    assert_eq!(picture_size(&far[..PICTURE_HEAD as usize]), None);
    assert_eq!(picture_size(&far), Some((10_000, 8_000)));
    assert_eq!(check(&docx_with_picture("word/media/x.jpg", &far)).unwrap_err(), PICTURE_TOO_LARGE);
    let small = jpeg_with_size_after(PICTURE_HEAD as usize + 70_000, 4_000, 3_000);
    assert_eq!(check(&docx_with_picture("word/media/x.jpg", &small)), Ok(()));
}

/// Text that compresses only a little, so the ratio rule does not catch it first.
fn incompressible_text(len: u64) -> Vec<u8> {
    let mut text = Vec::with_capacity(len as usize + 16);
    let mut x: u32 = 1;
    while (text.len() as u64) < len {
        x = x.wrapping_mul(1_103_515_245).wrapping_add(12_345);
        text.extend(format!("{:08x}", x).as_bytes());
    }
    text
}

#[test]
fn a_part_over_32_mb_is_rejected_whatever_it_is_called() {
    // The converter finds XML parts through relationships, so the name proves nothing.
    let big = incompressible_text(MAX_PART + 1);
    for name in ["word/document.xml", "word/h.dat"] {
        let types = CONTENT_TYPES.replace("MAIN", WORD);
        let file = zip_of(&[("[Content_Types].xml", types.as_bytes()), (name, &big)], Deflated);
        assert!((file.len() as u64) < MAX_DOCX_BYTES);
        assert_eq!(check(&file).unwrap_err(), TOO_BIG_UNPACKED, "{name}");
    }
}

#[test]
fn a_picture_over_32_mb_must_show_its_size_up_front() {
    // A picture may be bigger than other parts, but then its size must be in its first
    // 512 KB: the rest of a part that big is never read to find it.
    let mut far = jpeg_with_size_after(PICTURE_HEAD as usize + 70_000, 4_000, 3_000);
    far.extend(incompressible_text(MAX_PART));
    assert_eq!(check(&docx_with_picture("word/media/x.jpg", &far)).unwrap_err(), TOO_BIG_UNPACKED);
}
