//! Pictures the user picks to replace pictures on a page with.
//!
//! A picked file is hostile input, like a PDF. Its type is told from its first bytes
//! (PNG or JPEG only), it is decoded with the `image` crate within size and memory
//! limits, scaled down to at most `MAX_SIDE`, and drawn or saved from the decoded
//! pixels: the original bytes never go into a PDF. An opaque picture is saved as a
//! JPEG; one with transparency as Flate-compressed RGB with a soft mask.

use std::collections::{HashMap, VecDeque};
use std::io::Cursor;
use std::sync::Arc;

use image::codecs::jpeg::JpegEncoder;
use image::imageops::FilterType;
use image::{ExtendedColorType, ImageEncoder, ImageFormat, ImageReader, Limits};

use crate::geometry::Matrix;
use crate::protocol::{IMAGE_NOT_LOADED, MAX_IMAGE_BYTES};

/// Largest picture decoded, a side and in all.
pub const MAX_DECODE_SIDE: u32 = 10_000;
pub const MAX_DECODE_PIXELS: u64 = 40_000_000;
/// Longest side kept after decoding: 300 ppi over 13.6 inches, more than a page needs.
pub const MAX_SIDE: u32 = 4096;
/// Pictures a worker keeps decoded (each at most `MAX_SIDE`² × 4 bytes).
const KEEP: usize = 6;
/// Most picture file bytes a worker keeps; the least recently used go first (the
/// host sends one again when a request needs it).
const KEEP_FILE_BYTES: usize = 256 * 1024 * 1024;
/// JPEG quality of a saved opaque picture.
const JPEG_QUALITY: u8 = 90;

pub const NOT_A_PICTURE: &str = "This file isn't a PNG or JPEG picture.";

/// A decoded picture, 8-bit RGBA.
pub struct Picture {
    pub width: u32,
    pub height: u32,
    pub rgba: Vec<u8>,
    /// Every pixel is fully opaque: saved as a JPEG, without a soft mask.
    pub opaque: bool,
}

impl std::fmt::Debug for Picture {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "Picture {}x{}{}", self.width, self.height, if self.opaque { "" } else { " with alpha" })
    }
}

/// The type of a picture file from its first bytes.
pub fn sniff(bytes: &[u8]) -> Option<ImageFormat> {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some(ImageFormat::Png)
    } else if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        Some(ImageFormat::Jpeg)
    } else {
        None
    }
}

/// Decodes a picked picture file within the limits above.
pub fn decode(bytes: &[u8]) -> Result<Picture, String> {
    let format = sniff(bytes).ok_or(NOT_A_PICTURE)?;
    if bytes.len() as u64 > MAX_IMAGE_BYTES {
        return Err("Pictures over 25 MB can't be used.".into());
    }
    let mut reader = ImageReader::with_format(Cursor::new(bytes), format);
    let mut limits = Limits::default();
    limits.max_image_width = Some(MAX_DECODE_SIDE);
    limits.max_image_height = Some(MAX_DECODE_SIDE);
    // The decoded picture, plus room for the decoder's own buffers.
    limits.max_alloc = Some(MAX_DECODE_PIXELS * 4 + 64 * 1024 * 1024);
    reader.limits(limits);
    let (w, h) = reader.into_dimensions().map_err(|e| format!("The picture could not be read: {e}"))?;
    if u64::from(w) * u64::from(h) > MAX_DECODE_PIXELS || w == 0 || h == 0 {
        return Err("The picture is too large: at most 40 megapixels.".into());
    }
    let mut reader = ImageReader::with_format(Cursor::new(bytes), format);
    reader.limits(limits_for(w, h));
    let img = reader.decode().map_err(|e| format!("The picture could not be read: {e}"))?;
    let img = if img.width().max(img.height()) > MAX_SIDE { img.resize(MAX_SIDE, MAX_SIDE, FilterType::Triangle) } else { img };
    let rgba = img.to_rgba8();
    let opaque = rgba.pixels().all(|p| p.0[3] == 255);
    Ok(Picture { width: rgba.width(), height: rgba.height(), rgba: rgba.into_raw(), opaque })
}

fn limits_for(w: u32, h: u32) -> Limits {
    let mut limits = Limits::default();
    limits.max_image_width = Some(MAX_DECODE_SIDE);
    limits.max_image_height = Some(MAX_DECODE_SIDE);
    limits.max_alloc = Some(u64::from(w) * u64::from(h) * 4 + 64 * 1024 * 1024);
    limits
}

impl Picture {
    /// The pixels as BGRA, for a PDFium bitmap.
    pub fn bgra(&self) -> Vec<u8> {
        let mut out = self.rgba.clone();
        for px in out.chunks_exact_mut(4) {
            px.swap(0, 2);
        }
        out
    }

    fn rgb(&self) -> Vec<u8> {
        self.rgba.chunks_exact(4).flat_map(|p| [p[0], p[1], p[2]]).collect()
    }

    fn alpha(&self) -> Vec<u8> {
        self.rgba.chunks_exact(4).map(|p| p[3]).collect()
    }

    /// The picture as a PDF image XObject, and its soft mask when it has transparency.
    pub fn pdf_streams(&self) -> Result<(lopdf::Stream, Option<lopdf::Stream>), String> {
        use lopdf::{Dictionary, Object, Stream};
        let image_dict = |color_space: &str| {
            let mut d = Dictionary::new();
            d.set("Type", Object::Name(b"XObject".to_vec()));
            d.set("Subtype", Object::Name(b"Image".to_vec()));
            d.set("Width", i64::from(self.width));
            d.set("Height", i64::from(self.height));
            d.set("ColorSpace", Object::Name(color_space.as_bytes().to_vec()));
            d.set("BitsPerComponent", 8);
            d
        };
        if self.opaque {
            let mut jpeg = Vec::new();
            JpegEncoder::new_with_quality(&mut jpeg, JPEG_QUALITY)
                .write_image(&self.rgb(), self.width, self.height, ExtendedColorType::Rgb8)
                .map_err(|e| format!("Could not encode the picture: {e}"))?;
            let mut d = image_dict("DeviceRGB");
            d.set("Filter", Object::Name(b"DCTDecode".to_vec()));
            let mut s = Stream::new(d, jpeg);
            s.allows_compression = false;
            return Ok((s, None));
        }
        let mut color = Stream::new(image_dict("DeviceRGB"), self.rgb());
        color.compress().map_err(|e| e.to_string())?;
        let mut mask = Stream::new(image_dict("DeviceGray"), self.alpha());
        mask.compress().map_err(|e| e.to_string())?;
        Ok((color, Some(mask)))
    }
}

/// Where a `w` × `h` picture goes inside the box of an image drawn with `m` (the
/// unit square under that transformation): as large as fits with its shape kept,
/// centred. The result applies in the unit square, before `m`, so it holds for
/// turned, skewed and flipped pictures too.
pub fn fit(m: &Matrix, w: u32, h: u32) -> Matrix {
    let bw = (m.a * m.a + m.b * m.b).sqrt();
    let bh = (m.c * m.c + m.d * m.d).sqrt();
    if !(bw > 0.0 && bh > 0.0 && w > 0 && h > 0) || !bw.is_finite() || !bh.is_finite() {
        return Matrix::new(1.0, 0.0, 0.0, 1.0, 0.0, 0.0);
    }
    let (box_ratio, pic_ratio) = (bw / bh, w as f32 / h as f32);
    let (sx, sy) = if pic_ratio > box_ratio { (1.0, box_ratio / pic_ratio) } else { (pic_ratio / box_ratio, 1.0) };
    Matrix::new(sx, 0.0, 0.0, sy, (1.0 - sx) / 2.0, (1.0 - sy) / 2.0)
}

/// Pictures loaded in this worker. The files are kept (the host sends one again when
/// a worker no longer has it), and the last few decoded: a page re-renders on every
/// edit, and decoding a large picture each time would be slow.
#[derive(Default)]
pub struct Store {
    /// Least recently used first.
    files: VecDeque<(u32, Arc<Vec<u8>>)>,
    /// Least recently used first.
    decoded: VecDeque<(u32, Arc<Picture>)>,
}

impl Store {
    /// Takes a picture file, decoding it once so a bad file is refused now, not at
    /// the first render.
    pub fn load(&mut self, id: u32, bytes: Vec<u8>) -> Result<(), String> {
        let picture = decode(&bytes)?;
        self.files.retain(|(i, _)| *i != id);
        self.files.push_back((id, Arc::new(bytes)));
        let mut total: usize = self.files.iter().map(|(_, f)| f.len()).sum();
        while total > KEEP_FILE_BYTES && self.files.len() > 1 {
            let (old, f) = self.files.pop_front().unwrap();
            total -= f.len();
            self.decoded.retain(|(i, _)| *i != old);
        }
        self.remember(id, Arc::new(picture));
        Ok(())
    }

    pub fn has(&self, id: u32) -> bool {
        self.files.iter().any(|(i, _)| *i == id)
    }

    fn remember(&mut self, id: u32, picture: Arc<Picture>) {
        self.decoded.retain(|(i, _)| *i != id);
        self.decoded.push_back((id, picture));
        while self.decoded.len() > KEEP {
            self.decoded.pop_front();
        }
    }

    /// The pictures a request needs, decoded, or an error when one is not loaded.
    pub fn pick(&mut self, ids: &[u32]) -> Result<Pictures, String> {
        let mut out = HashMap::new();
        for &id in ids {
            let at = self.files.iter().position(|(i, _)| *i == id).ok_or(IMAGE_NOT_LOADED)?;
            let file = self.files.remove(at).unwrap();
            let picture = match self.decoded.iter().find(|(i, _)| *i == id) {
                Some((_, p)) => p.clone(),
                None => Arc::new(decode(&file.1)?),
            };
            self.files.push_back(file);
            self.remember(id, picture.clone());
            out.insert(id, picture);
        }
        Ok(out)
    }

    /// Decoded pictures kept.
    pub fn decoded_count(&self) -> usize {
        self.decoded.len()
    }
}

/// The pictures one request uses, by id.
pub type Pictures = HashMap<u32, Arc<Picture>>;

#[cfg(test)]
mod tests;
