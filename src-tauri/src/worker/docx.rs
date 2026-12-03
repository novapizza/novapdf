//! Word (.docx) files to PDF, with `docxide-pdf`. Runs only in the worker: a .docx is
//! a zip of XML from an untrusted source, so it is parsed here, like a PDF.
//!
//! `check` reads the zip's central directory itself before the converter sees the
//! file, and turns away what a real Word file never needs: ZIP64, encrypted or
//! unusually compressed entries, two entries with one name (zip readers disagree on
//! which one counts), too many entries or too much data once unpacked. It then checks
//! that the zip crate the converter uses reads the very same directory, entry by entry:
//! a file built so that two readers find two different directories is turned away. The
//! sizes it checks are the ones the file declares; the zip crate stops reading an entry
//! at its declared size, and the worker's memory cap stops anything else.
//!
//! Memory: the converter decodes every picture at full size (about 3 bytes a pixel,
//! plus a resampling buffer several times that), and parses each XML part into a tree
//! several times its size. So `check` reads the start of every part: a picture (told by
//! its content, not its name) has its pixels capped, and any other part its size, since
//! the converter finds XML parts through relationships, whatever they are called. Pictures are resampled (the converter's
//! default), which keeps the PDF, of which it holds several copies, small.

use std::collections::HashSet;
use std::io::{Cursor, Read};

use crate::protocol::{Converted, MAX_CONVERTED_BYTES, MAX_DOCX_BYTES, MAX_FONT_NAME, MAX_MISSING_FONTS};

/// Most entries in the zip. Most Word files have tens, but real ones with over 2,000
/// were seen; the unpacked size is the limit that matters.
pub const MAX_ENTRIES: usize = 10_000;
/// Most bytes all entries may unpack to.
pub const MAX_UNPACKED: u64 = 200 * 1024 * 1024;
/// Most bytes one part that is not a picture (XML, mostly) may unpack to. The biggest
/// in 373 real files was 7 MB.
pub const MAX_PART: u64 = 32 * 1024 * 1024;
/// Most pixels in one picture: 60 megapixels decode to about 180 MB, with a resampling
/// buffer of a few hundred MB more. Cameras make up to about 50.
pub const MAX_PICTURE_PIXELS: u64 = 60_000_000;
/// How much of a picture is read to find its size; the rest only when that fails.
const PICTURE_HEAD: u64 = 512 * 1024;
/// An entry bigger than this once unpacked may be compressed at most `MAX_RATIO` to 1.
/// Word's XML compresses about 10 to 1; a zip bomb, thousands to 1.
const RATIO_FROM: u64 = 1024 * 1024;
const MAX_RATIO: u64 = 100;
/// Most bytes read from `[Content_Types].xml`.
const MAX_CONTENT_TYPES: u64 = 1024 * 1024;

pub const NOT_WORD: &str = "This file is not a Word document.";
pub const DAMAGED: &str = "This Word file is damaged or uses a format that is not supported.";
pub const TOO_LARGE: &str = "Word files larger than 25 MB are not supported.";
pub const TOO_BIG_UNPACKED: &str = "This Word file is too large to convert.";
pub const PROTECTED: &str =
    "This Word file is password-protected or in the old .doc format. In Word, remove the password or save it as .docx, then open it again.";
pub const OTHER_OFFICE: &str = "This is an Excel or PowerPoint file. Only Word (.docx) files can be imported.";
pub const PDF_TOO_LARGE: &str = "The converted PDF would be too large.";
pub const PICTURE_TOO_LARGE: &str =
    "This Word file has a picture too large to convert (over 60 megapixels). In Word, compress its pictures, then try again.";

const LOCAL: &[u8] = b"PK\x03\x04";
const CENTRAL: &[u8] = b"PK\x01\x02";
const END: &[u8] = b"PK\x05\x06";
const END_LEN: usize = 22;
const CENTRAL_LEN: usize = 46;

const WORD_MAIN: [&str; 4] = [
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.template.main+xml",
    "application/vnd.ms-word.document.macroEnabled.main+xml",
    "application/vnd.ms-word.template.macroEnabledTemplate.main+xml",
];

/// Converts a Word file. Returns what the conversion reports and the PDF bytes.
pub fn convert(bytes: &[u8]) -> Result<(Converted, Vec<u8>), String> {
    check(bytes)?;
    // No font cache: it would be written to the user's profile, which the sandbox
    // does not allow. System fonts are read from their folders, as for PDFs.
    let options = docxide_pdf::ConvertOptions::new().font_cache(false);
    let out = docxide_pdf::convert(bytes, &options).map_err(|_| DAMAGED.to_string())?;
    if out.pdf.len() > MAX_CONVERTED_BYTES {
        return Err(PDF_TOO_LARGE.into());
    }
    let mut missing: Vec<String> = out
        .missing_fonts
        .into_iter()
        .map(|f| f.name.chars().take(MAX_FONT_NAME).collect())
        .collect();
    missing.sort();
    missing.dedup();
    missing.truncate(MAX_MISSING_FONTS);
    Ok((Converted { missing_fonts: missing }, out.pdf))
}

/// Checks that `bytes` is a Word file within the limits, without unpacking it
/// (except `[Content_Types].xml`, which says what kind of Office file it is).
pub fn check(bytes: &[u8]) -> Result<(), String> {
    if bytes.len() as u64 > MAX_DOCX_BYTES {
        return Err(TOO_LARGE.into());
    }
    if !bytes.starts_with(LOCAL) {
        return Err(NOT_WORD.into());
    }
    let entries = entries(bytes)?;
    let mut names = HashSet::new();
    let mut unpacked = 0u64;
    for e in &entries {
        // Part names are case-insensitive in Office files.
        if !names.insert(e.name.to_ascii_lowercase()) {
            return Err(DAMAGED.into());
        }
        if e.size > RATIO_FROM && e.size > e.packed.saturating_mul(MAX_RATIO) {
            return Err(TOO_BIG_UNPACKED.into());
        }
        unpacked += e.size;
    }
    if unpacked > MAX_UNPACKED {
        return Err(TOO_BIG_UNPACKED.into());
    }
    let mut zip = zip::ZipArchive::new(Cursor::new(bytes)).map_err(|_| DAMAGED.to_string())?;
    same_directory(&mut zip, &entries)?;
    office_kind(&mut zip)?;
    check_parts(&mut zip)
}

/// Checks that the zip crate, which the converter reads the file with, sees the
/// directory `entries` read: the same entries, in order, with the same names and sizes,
/// none encrypted. Otherwise the limits above were checked on a different directory.
fn same_directory(zip: &mut zip::ZipArchive<Cursor<&[u8]>>, entries: &[Entry]) -> Result<(), String> {
    if zip.len() != entries.len() {
        return Err(DAMAGED.into());
    }
    for (i, e) in entries.iter().enumerate() {
        let f = zip.by_index_raw(i).map_err(|_| DAMAGED.to_string())?;
        if f.name_raw() != e.name.as_slice() || f.compressed_size() != e.packed || f.size() != e.size || f.encrypted() {
            return Err(DAMAGED.into());
        }
    }
    Ok(())
}

/// Reads the start of every part. A picture, told by its content, not its name (the
/// converter decodes what the document points to, whatever it is called), may have at
/// most `MAX_PICTURE_PIXELS`; any other part may unpack to at most `MAX_PART`.
fn check_parts(zip: &mut zip::ZipArchive<Cursor<&[u8]>>) -> Result<(), String> {
    for i in 0..zip.len() {
        let mut entry = zip.by_index(i).map_err(|_| DAMAGED.to_string())?;
        let declared = entry.size();
        let mut data = Vec::new();
        (&mut entry).take(PICTURE_HEAD).read_to_end(&mut data).map_err(|_| DAMAGED.to_string())?;
        if picture_format(&data).is_none() {
            if declared > MAX_PART {
                return Err(TOO_BIG_UNPACKED.into());
            }
            continue;
        }
        let mut size = picture_size(&data);
        // Some formats keep the size further in (TIFF, or a JPEG after a big EXIF block).
        // Only then is the rest read, and only up to the size any other part may have.
        if size.is_none() && declared > data.len() as u64 {
            if declared > MAX_PART {
                return Err(TOO_BIG_UNPACKED.into());
            }
            entry.read_to_end(&mut data).map_err(|_| DAMAGED.to_string())?;
            size = picture_size(&data);
        }
        if size.is_some_and(|(w, h)| w as u64 * h as u64 > MAX_PICTURE_PIXELS) {
            return Err(PICTURE_TOO_LARGE.into());
        }
    }
    Ok(())
}

/// The picture format `data` starts with, if any.
fn picture_format(data: &[u8]) -> Option<image::ImageFormat> {
    image::ImageReader::new(Cursor::new(data)).with_guessed_format().ok()?.format()
}

/// Width and height of a picture, from its header. `None` when it is not a picture,
/// or not one this can read (the converter then cannot decode it either).
fn picture_size(data: &[u8]) -> Option<(u32, u32)> {
    image::ImageReader::new(Cursor::new(data)).with_guessed_format().ok()?.into_dimensions().ok()
}

struct Entry {
    name: Vec<u8>,
    packed: u64,
    size: u64,
}

fn u16_at(b: &[u8], at: usize) -> Result<u16, String> {
    b.get(at..at + 2).map(|s| u16::from_le_bytes([s[0], s[1]])).ok_or_else(|| DAMAGED.into())
}

fn u32_at(b: &[u8], at: usize) -> Result<u32, String> {
    b.get(at..at + 4)
        .map(|s| u32::from_le_bytes([s[0], s[1], s[2], s[3]]))
        .ok_or_else(|| DAMAGED.into())
}

/// The central directory's entries, checked against the rules in the module comment.
fn entries(b: &[u8]) -> Result<Vec<Entry>, String> {
    // The end record is the last 22 bytes, unless a comment (at most 64 KB) follows it.
    // Its comment must end exactly where the file does: a signature inside a comment, or
    // data after it, is how a file shows two readers two different directories.
    let last = b.len().checked_sub(END_LEN).ok_or(DAMAGED)?;
    let first = last.saturating_sub(0xFFFF);
    let end = (first..=last)
        .rev()
        .find(|&i| &b[i..i + 4] == END && u16_at(b, i + 20).is_ok_and(|c| i + END_LEN + c as usize == b.len()))
        .ok_or(DAMAGED)?;
    let (disk, dir_disk) = (u16_at(b, end + 4)?, u16_at(b, end + 6)?);
    let (here, total) = (u16_at(b, end + 8)?, u16_at(b, end + 10)?);
    let (dir_len, dir_at) = (u32_at(b, end + 12)?, u32_at(b, end + 16)?);
    // 0xFFFF and 0xFFFFFFFF mean "see the ZIP64 record": a 25 MB file never needs one.
    if total == u16::MAX || dir_len == u32::MAX || dir_at == u32::MAX {
        return Err(DAMAGED.into());
    }
    if disk != 0 || dir_disk != 0 || here != total {
        return Err(DAMAGED.into());
    }
    if total as usize > MAX_ENTRIES {
        return Err(TOO_BIG_UNPACKED.into());
    }
    // u64, so nothing here can overflow on a 32-bit build.
    let (start, stop) = (dir_at as u64, dir_at as u64 + dir_len as u64);
    if stop > end as u64 {
        return Err(DAMAGED.into());
    }
    let (start, stop) = (start as usize, stop as usize);

    let mut out = Vec::with_capacity(total as usize);
    let mut at = start;
    for _ in 0..total {
        if b.get(at..at.saturating_add(4)) != Some(CENTRAL) {
            return Err(DAMAGED.into());
        }
        let flags = u16_at(b, at + 8)?;
        let method = u16_at(b, at + 10)?;
        let packed = u32_at(b, at + 20)?;
        let size = u32_at(b, at + 24)?;
        let name_len = u16_at(b, at + 28)? as usize;
        let extra_len = u16_at(b, at + 30)? as usize;
        let comment_len = u16_at(b, at + 32)? as usize;
        let local = u32_at(b, at + 42)? as usize;
        // Bit 0: encrypted; bit 6: strong encryption.
        if flags & 0x41 != 0 {
            return Err(PROTECTED.into());
        }
        // Stored or deflated only, as Word writes them.
        let method_ok = match method {
            0 => packed == size,
            8 => true,
            _ => false,
        };
        if !method_ok || packed == u32::MAX || size == u32::MAX || local >= start {
            return Err(DAMAGED.into());
        }
        if b.get(local..local.saturating_add(4)) != Some(LOCAL) {
            return Err(DAMAGED.into());
        }
        // `at` is below `stop`, which is within the file, and the lengths are 16-bit, so
        // these sums stay far below `usize::MAX` even on a 32-bit build.
        let name = b.get(at + CENTRAL_LEN..at + CENTRAL_LEN + name_len).ok_or(DAMAGED)?.to_vec();
        at += CENTRAL_LEN + name_len + extra_len + comment_len;
        if at > stop {
            return Err(DAMAGED.into());
        }
        out.push(Entry { name, packed: packed as u64, size: size as u64 });
    }
    if at != stop {
        return Err(DAMAGED.into());
    }
    Ok(out)
}

/// Reads `[Content_Types].xml` and checks the file's main part is a Word document.
fn office_kind(zip: &mut zip::ZipArchive<Cursor<&[u8]>>) -> Result<(), String> {
    let mut xml = String::new();
    zip.by_name("[Content_Types].xml")
        .map_err(|_| NOT_WORD.to_string())?
        .take(MAX_CONTENT_TYPES)
        .read_to_string(&mut xml)
        .map_err(|_| DAMAGED.to_string())?;
    let doc = roxmltree::Document::parse(&xml).map_err(|_| DAMAGED.to_string())?;
    let types: Vec<&str> = doc
        .descendants()
        .filter(|n| n.has_tag_name("Override"))
        .filter_map(|n| n.attribute("ContentType"))
        .collect();
    if types.iter().any(|t| WORD_MAIN.contains(t)) {
        return Ok(());
    }
    let other_office = types.iter().any(|t| {
        t.ends_with(".main+xml")
            && ["spreadsheetml", "presentationml", "ms-excel", "ms-powerpoint"].iter().any(|k| t.contains(k))
    });
    Err(if other_office { OTHER_OFFICE } else { NOT_WORD }.into())
}

#[cfg(test)]
mod tests;
