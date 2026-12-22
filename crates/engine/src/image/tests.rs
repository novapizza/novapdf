//! Unit tests for `worker/image.rs`. Kept in their own file so coverage reports can exclude test code.

use super::*;
use image::codecs::png::PngEncoder;
use image::{ImageEncoder, RgbaImage};

fn png(w: u32, h: u32, alpha: u8) -> Vec<u8> {
    let img = RgbaImage::from_fn(w, h, |x, y| image::Rgba([(x * 40) as u8, (y * 40) as u8, 200, alpha]));
    let mut out = Vec::new();
    PngEncoder::new(&mut out).write_image(img.as_raw(), w, h, ExtendedColorType::Rgba8).unwrap();
    out
}

fn jpeg(w: u32, h: u32) -> Vec<u8> {
    let rgb: Vec<u8> = (0..w * h).flat_map(|i| [(i % 251) as u8, 90, 160]).collect();
    let mut out = Vec::new();
    JpegEncoder::new_with_quality(&mut out, 80).write_image(&rgb, w, h, ExtendedColorType::Rgb8).unwrap();
    out
}

fn crc32(data: &[u8]) -> u32 {
    let mut crc = 0xFFFF_FFFFu32;
    for &b in data {
        crc ^= u32::from(b);
        for _ in 0..8 {
            crc = if crc & 1 != 0 { (crc >> 1) ^ 0xEDB8_8320 } else { crc >> 1 };
        }
    }
    !crc
}

/// A PNG that claims to be `w` × `h` (its IHDR, with a valid checksum) over the
/// data of a 2 × 2 picture: the size check must refuse it before decoding.
fn png_claiming(w: u32, h: u32) -> Vec<u8> {
    let mut p = png(2, 2, 255);
    // Signature (8), length (4), "IHDR" (4), then width and height.
    p[16..20].copy_from_slice(&w.to_be_bytes());
    p[20..24].copy_from_slice(&h.to_be_bytes());
    let crc = crc32(&p[12..29]);
    p[29..33].copy_from_slice(&crc.to_be_bytes());
    p
}

#[test]
fn sniffs_png_and_jpeg_only() {
    assert_eq!(sniff(&png(1, 1, 255)), Some(ImageFormat::Png));
    assert_eq!(sniff(&jpeg(8, 8)), Some(ImageFormat::Jpeg));
    assert_eq!(sniff(b"GIF89a"), None);
    assert_eq!(sniff(b"%PDF-1.7"), None);
    assert_eq!(sniff(&[]), None);
}

#[test]
fn decodes_pictures_and_tells_transparency() {
    let p = decode(&png(3, 2, 255)).unwrap();
    assert_eq!((p.width, p.height, p.opaque), (3, 2, true));
    assert_eq!(p.rgba.len(), 3 * 2 * 4);
    assert!(!decode(&png(3, 2, 128)).unwrap().opaque);
    let j = decode(&jpeg(16, 8)).unwrap();
    assert_eq!((j.width, j.height, j.opaque), (16, 8, true));
}

#[test]
fn refuses_what_is_not_a_picture_or_too_large() {
    assert_eq!(decode(b"not a picture").err().unwrap(), NOT_A_PICTURE);
    // Damaged after a good signature.
    let mut broken = png(4, 4, 255);
    broken.truncate(40);
    assert!(decode(&broken).unwrap_err().starts_with("The picture could not be read"));
    // Over the pixel limit, told from the header alone.
    assert!(decode(&png_claiming(7000, 7000)).unwrap_err().contains("40 megapixels"));
    // Over the side limit.
    assert!(decode(&png_claiming(MAX_DECODE_SIDE + 1, 1)).is_err());
    assert!(decode(&png_claiming(0, 5)).is_err());
}

#[test]
fn large_pictures_are_scaled_down() {
    let p = decode(&png(MAX_SIDE + 100, 10, 255)).unwrap();
    assert_eq!(p.width, MAX_SIDE);
    assert!(p.height <= 10);
}

#[test]
fn bgra_swaps_red_and_blue() {
    let p = Picture { width: 1, height: 1, rgba: vec![1, 2, 3, 4], opaque: false };
    assert_eq!(p.bgra(), [3, 2, 1, 4]);
}

#[test]
fn pdf_streams_are_jpeg_or_flate_with_a_soft_mask() {
    let opaque = decode(&png(4, 3, 255)).unwrap();
    let (image, mask) = opaque.pdf_streams().unwrap();
    assert!(mask.is_none());
    assert_eq!(image.dict.get(b"Filter").unwrap().as_name().unwrap(), b"DCTDecode");
    assert_eq!(image.dict.get(b"Width").unwrap().as_i64().unwrap(), 4);
    assert!(image.content.starts_with(&[0xFF, 0xD8]));

    let clear = decode(&png(4, 3, 100)).unwrap();
    let (image, mask) = clear.pdf_streams().unwrap();
    let mask = mask.expect("a soft mask");
    assert_eq!(image.dict.get(b"ColorSpace").unwrap().as_name().unwrap(), b"DeviceRGB");
    assert_eq!(mask.dict.get(b"ColorSpace").unwrap().as_name().unwrap(), b"DeviceGray");
    assert_eq!(mask.decompressed_content().unwrap(), vec![100u8; 12]);
    assert_eq!(image.decompressed_content().unwrap().len(), 4 * 3 * 3);
}

fn close(m: &Matrix, want: [f32; 6]) {
    let got = [m.a, m.b, m.c, m.d, m.e, m.f];
    assert!(got.iter().zip(want).all(|(g, w)| (g - w).abs() < 1e-5), "{got:?} != {want:?}");
}

#[test]
fn fit_keeps_the_shape_and_centres() {
    // A 200 × 100 box.
    let wide_box = Matrix::new(200.0, 0.0, 0.0, 100.0, 50.0, 50.0);
    // Same shape: fills it.
    close(&fit(&wide_box, 400, 200), [1.0, 0.0, 0.0, 1.0, 0.0, 0.0]);
    // Square picture: full height, half the width, centred.
    close(&fit(&wide_box, 100, 100), [0.5, 0.0, 0.0, 1.0, 0.25, 0.0]);
    // Wider picture (4:1): full width, half the height.
    close(&fit(&wide_box, 400, 100), [1.0, 0.0, 0.0, 0.5, 0.0, 0.25]);
    // A turned box measures by its sides, not its axis-aligned bounds.
    let turned = Matrix::new(0.0, 200.0, -100.0, 0.0, 0.0, 0.0);
    close(&fit(&turned, 100, 100), [0.5, 0.0, 0.0, 1.0, 0.25, 0.0]);
    // A flipped box (negative d) keeps its flip: the fit is in the unit square.
    let flipped = Matrix::new(200.0, 0.0, 0.0, -100.0, 0.0, 100.0);
    close(&fit(&flipped, 100, 100), [0.5, 0.0, 0.0, 1.0, 0.25, 0.0]);
    // Nothing to fit into, or no picture: left as it is.
    close(&fit(&Matrix::new(0.0, 0.0, 0.0, 0.0, 0.0, 0.0), 10, 10), [1.0, 0.0, 0.0, 1.0, 0.0, 0.0]);
    close(&fit(&wide_box, 0, 10), [1.0, 0.0, 0.0, 1.0, 0.0, 0.0]);
    close(&fit(&Matrix::new(f32::NAN, 0.0, 0.0, 1.0, 0.0, 0.0), 10, 10), [1.0, 0.0, 0.0, 1.0, 0.0, 0.0]);
}

#[test]
fn store_keeps_files_and_a_few_decoded() {
    let mut store = Store::default();
    assert!(store.pick(&[1]).unwrap_err().contains("no longer loaded"));
    assert!(store.load(1, b"junk".to_vec()).is_err(), "refused when loaded");
    assert!(!store.has(1));
    for id in 1..=(KEEP as u32 + 2) {
        store.load(id, png(2, 2, 255)).unwrap();
    }
    assert_eq!(store.decoded_count(), KEEP);
    // The oldest is decoded again from its file.
    let got = store.pick(&[1, 2, 3]).unwrap();
    assert_eq!(got.len(), 3);
    assert_eq!(got[&1].width, 2);
    assert!(store.has(1));
    assert_eq!(store.decoded_count(), KEEP);
    assert!(store.pick(&[]).unwrap().is_empty());
}
