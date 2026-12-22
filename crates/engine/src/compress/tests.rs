//! Unit tests for `worker/compress.rs`. Kept in their own file so coverage reports can exclude test code.
//! That PDFium opens and renders the result is checked in `tests/pipeline.rs`.

use super::*;
use lopdf::dictionary;

/// Builds small PDFs for the tests.
struct Pdf {
    doc: Document,
    pages_id: ObjectId,
    kids: Vec<Object>,
}

impl Pdf {
    fn new() -> Self {
        let mut doc = Document::with_version("1.7");
        let pages_id = doc.new_object_id();
        Pdf { doc, pages_id, kids: Vec::new() }
    }

    /// A page drawing `content`, with these XObjects in its resources.
    fn page(&mut self, content: &str, xobjects: Dictionary) -> ObjectId {
        let content_id = self.doc.add_object(Stream::new(dictionary! {}, content.as_bytes().to_vec()));
        let id = self.doc.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => self.pages_id,
            "Contents" => content_id,
            "Resources" => dictionary! { "XObject" => xobjects },
            "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
        });
        self.kids.push(id.into());
        id
    }

    fn bytes(mut self) -> Vec<u8> {
        let count = self.kids.len() as i64;
        self.doc.objects.insert(
            self.pages_id,
            Object::Dictionary(dictionary! { "Type" => "Pages", "Kids" => self.kids, "Count" => count }),
        );
        let catalog = self.doc.add_object(dictionary! { "Type" => "Catalog", "Pages" => self.pages_id });
        self.doc.trailer.set("Root", catalog);
        let mut out = Vec::new();
        self.doc.save_to(&mut out).unwrap();
        out
    }
}

/// Busy RGB pixels: they compress badly with Flate, like a photo.
fn pixels(w: u32, h: u32, comps: u32) -> Vec<u8> {
    let mut seed = 0x1234_5678u32;
    (0..w * h * comps)
        .map(|i| {
            seed ^= seed << 13;
            seed ^= seed >> 17;
            seed ^= seed << 5;
            ((i / comps % w) as u8).wrapping_add((seed & 0x3f) as u8)
        })
        .collect()
}

fn image(w: u32, h: u32, cs: Object, comps: u32) -> Stream {
    let mut s = Stream::new(
        dictionary! {
            "Type" => "XObject", "Subtype" => "Image", "Width" => w as i64, "Height" => h as i64,
            "ColorSpace" => cs, "BitsPerComponent" => 8,
        },
        pixels(w, h, comps),
    );
    s.compress().unwrap();
    s
}

fn rgb(doc: &mut Document, w: u32, h: u32) -> ObjectId {
    doc.add_object(image(w, h, "DeviceRGB".into(), 3))
}

fn jpeg(w: u32, h: u32) -> Stream {
    let mut data = Vec::new();
    JpegEncoder::new_with_quality(&mut data, 95).write_image(&pixels(w, h, 3), w, h, ExtendedColorType::Rgb8).unwrap();
    Stream::new(
        dictionary! {
            "Type" => "XObject", "Subtype" => "Image", "Width" => w as i64, "Height" => h as i64,
            "ColorSpace" => "DeviceRGB", "BitsPerComponent" => 8, "Filter" => "DCTDecode",
        },
        data,
    )
}

fn load(bytes: &[u8]) -> Document {
    Document::load_mem(bytes).unwrap()
}

/// The XObject `name` on page `n` (1-based) of a saved file.
fn xobject(doc: &Document, n: u32, name: &str) -> Stream {
    let page = doc.get_pages()[&n];
    let res = doc.get_dictionary(page).unwrap().get(b"Resources").unwrap();
    let res = match res {
        Object::Reference(id) => doc.get_dictionary(*id).unwrap(),
        o => o.as_dict().unwrap(),
    };
    let id = res.get(b"XObject").unwrap().as_dict().unwrap().get(name.as_bytes()).unwrap().as_reference().unwrap();
    doc.get_object(id).unwrap().as_stream().unwrap().clone()
}

fn width(s: &Stream) -> i64 {
    s.dict.get(b"Width").unwrap().as_i64().unwrap()
}

fn filter(s: &Stream) -> Vec<u8> {
    s.dict.get(b"Filter").and_then(Object::as_name).map(<[u8]>::to_vec).unwrap_or_default()
}

// ---------- lossless ----------

#[test]
fn lossless_keeps_pictures_and_writes_object_streams() {
    let mut pdf = Pdf::new();
    let im = rgb(&mut pdf.doc, 400, 400);
    // A long uncompressed content stream, so Flate helps.
    let content = "q 72 0 0 72 0 0 cm /Im1 Do Q ".repeat(50);
    let page = pdf.page(&content, dictionary! { "Im1" => im });
    let thumb = rgb(&mut pdf.doc, 20, 20);
    let page_dict = pdf.doc.get_dictionary_mut(page).unwrap();
    page_dict.set("Thumb", thumb);
    page_dict.set("PieceInfo", dictionary! { "Illustrator" => dictionary! { "Private" => "x" } });
    let input = pdf.bytes();

    let out = compress(&input, CompressLevel::Lossless).unwrap();
    assert_eq!(out.images, 0);
    assert!(out.bytes.len() < input.len());
    assert!(out.bytes.windows(7).any(|w| w == b"/ObjStm"));

    let doc = load(&out.bytes);
    let page = doc.get_dictionary(doc.get_pages()[&1]).unwrap();
    assert!(!page.has(b"Thumb"));
    assert!(!page.has(b"PieceInfo"));
    let contents = doc.get_object(page.get(b"Contents").unwrap().as_reference().unwrap()).unwrap().as_stream().unwrap();
    assert_eq!(filter(contents), b"FlateDecode");
    assert_eq!(contents.decompressed_content().unwrap(), content.as_bytes());
    // The picture's data is unchanged.
    let original = load(&input);
    assert_eq!(xobject(&doc, 1, "Im1").content, xobject(&original, 1, "Im1").content);
}

#[test]
fn identical_streams_are_merged() {
    let mut pdf = Pdf::new();
    let a = rgb(&mut pdf.doc, 200, 200);
    let b = rgb(&mut pdf.doc, 200, 200);
    pdf.page("/A Do", dictionary! { "A" => a });
    pdf.page("/B Do", dictionary! { "B" => b });
    let input = pdf.bytes();
    let out = compress(&input, CompressLevel::Lossless).unwrap();
    let doc = load(&out.bytes);
    let images = doc.objects.values().filter(|o| o.as_stream().is_ok_and(|s| s.dict.has_type(b"XObject"))).count();
    assert_eq!(images, 1);
    assert!(out.bytes.len() < input.len() / 2 + 2000);
}

#[test]
fn a_file_compression_cannot_shrink_comes_back_unchanged() {
    let mut pdf = Pdf::new();
    pdf.page("", dictionary! {});
    let input = pdf.bytes();
    let out = compress(&input, CompressLevel::Smallest).unwrap();
    assert!(out.bytes.len() <= input.len());
    if out.bytes.len() == input.len() {
        assert_eq!(out.bytes, input);
    }
}

#[test]
fn encrypted_and_broken_files_are_refused() {
    assert!(compress(b"%PDF-1.7\nnot a pdf", CompressLevel::Lossless).is_err());
    let mut pdf = Pdf::new();
    pdf.page("", dictionary! {});
    let plain = pdf.bytes();
    let locked = super::super::encrypt::encrypt(&plain, "pw", &[3; 32]).unwrap();
    let err = compress(&locked, CompressLevel::Balanced).err().unwrap();
    assert!(err.contains("encrypted") || err.contains("compressed"), "{err}");
}

// ---------- pictures ----------

#[test]
fn balanced_shrinks_a_picture_to_150_ppi_of_its_drawn_size() {
    let mut pdf = Pdf::new();
    let im = rgb(&mut pdf.doc, 1000, 500);
    // Drawn 1 inch by half an inch: 150 by 75 pixels are enough.
    pdf.page("q 72 0 0 36 100 100 cm /Im1 Do Q", dictionary! { "Im1" => im });
    let input = pdf.bytes();
    let out = compress(&input, CompressLevel::Balanced).unwrap();
    assert_eq!(out.images, 1);
    let s = xobject(&load(&out.bytes), 1, "Im1");
    assert_eq!(filter(&s), b"DCTDecode");
    assert_eq!(width(&s), 150);
    assert_eq!(s.dict.get(b"Height").unwrap().as_i64().unwrap(), 75);
    assert_eq!(s.dict.get(b"ColorSpace").unwrap().as_name().unwrap(), b"DeviceRGB");
    assert!(!s.dict.has(b"DecodeParms"));
    assert!(out.bytes.len() * 10 < input.len());
}

#[test]
fn smallest_uses_96_ppi_and_a_rotated_draw_counts_its_true_size() {
    let mut pdf = Pdf::new();
    let im = rgb(&mut pdf.doc, 1000, 1000);
    // Two inches square, turned 90 degrees.
    pdf.page("q 0 144 -144 0 300 300 cm /Im1 Do Q", dictionary! { "Im1" => im });
    let out = compress(&pdf.bytes(), CompressLevel::Smallest).unwrap();
    assert_eq!(width(&xobject(&load(&out.bytes), 1, "Im1")), 192);
}

#[test]
fn a_picture_drawn_twice_keeps_enough_for_the_larger_use() {
    let mut pdf = Pdf::new();
    let im = rgb(&mut pdf.doc, 1200, 1200);
    pdf.page("q 72 0 0 72 0 0 cm /Im1 Do Q", dictionary! { "Im1" => im });
    pdf.page("q 288 0 0 288 0 0 cm /Im1 Do Q", dictionary! { "Im1" => im });
    let out = compress(&pdf.bytes(), CompressLevel::Balanced).unwrap();
    // Four inches at 150 ppi.
    assert_eq!(width(&xobject(&load(&out.bytes), 2, "Im1")), 600);
}

#[test]
fn pictures_inside_forms_are_measured_through_the_form_matrix() {
    let mut pdf = Pdf::new();
    let im = rgb(&mut pdf.doc, 1000, 1000);
    let form = pdf.doc.add_object(Stream::new(
        dictionary! {
            "Type" => "XObject", "Subtype" => "Form", "BBox" => vec![0.into(), 0.into(), 1.into(), 1.into()],
            "Matrix" => vec![2.into(), 0.into(), 0.into(), 2.into(), 0.into(), 0.into()],
            "Resources" => dictionary! { "XObject" => dictionary! { "Im1" => im } },
        },
        b"/Im1 Do".to_vec(),
    ));
    // 36 points, doubled by the form's matrix: one inch.
    pdf.page("q 36 0 0 36 0 0 cm /Fm1 Do Q", dictionary! { "Fm1" => form });
    let out = compress(&pdf.bytes(), CompressLevel::Balanced).unwrap();
    assert_eq!(out.images, 1);
    let doc = load(&out.bytes);
    let form = xobject(&doc, 1, "Fm1");
    let res = form.dict.get(b"Resources").unwrap().as_dict().unwrap();
    let im = res.get(b"XObject").unwrap().as_dict().unwrap().get(b"Im1").unwrap().as_reference().unwrap();
    assert_eq!(width(doc.get_object(im).unwrap().as_stream().unwrap()), 150);
}

#[test]
fn a_form_without_resources_uses_the_page_resources() {
    let mut pdf = Pdf::new();
    let im = rgb(&mut pdf.doc, 1000, 1000);
    let form = pdf.doc.add_object(Stream::new(
        dictionary! { "Type" => "XObject", "Subtype" => "Form", "BBox" => vec![0.into(), 0.into(), 1.into(), 1.into()] },
        b"/Im1 Do".to_vec(),
    ));
    pdf.page("q 72 0 0 72 0 0 cm /Fm1 Do Q", dictionary! { "Fm1" => form, "Im1" => im });
    let out = compress(&pdf.bytes(), CompressLevel::Balanced).unwrap();
    assert_eq!(width(&xobject(&load(&out.bytes), 1, "Im1")), 150);
}

#[test]
fn a_jpeg_is_shrunk_too() {
    let mut pdf = Pdf::new();
    let im = pdf.doc.add_object(jpeg(600, 600));
    pdf.page("q 72 0 0 72 0 0 cm /Im1 Do Q", dictionary! { "Im1" => im });
    let out = compress(&pdf.bytes(), CompressLevel::Balanced).unwrap();
    let s = xobject(&load(&out.bytes), 1, "Im1");
    assert_eq!((width(&s), filter(&s)), (150, b"DCTDecode".to_vec()));
}

#[test]
fn gray_and_icc_pictures_are_re_encoded_keeping_their_colour_space() {
    let mut pdf = Pdf::new();
    let gray = pdf.doc.add_object(image(800, 800, "DeviceGray".into(), 1));
    let mut profile = Stream::new(dictionary! { "N" => 3 }, vec![0; 16]);
    profile.allows_compression = false;
    let icc = pdf.doc.add_object(profile);
    let cs = Object::Array(vec!["ICCBased".into(), icc.into()]);
    let colour = pdf.doc.add_object(image(800, 800, cs, 3));
    pdf.page("q 72 0 0 72 0 0 cm /G Do Q q 72 0 0 72 0 0 cm /C Do Q", dictionary! { "G" => gray, "C" => colour });
    let out = compress(&pdf.bytes(), CompressLevel::Balanced).unwrap();
    assert_eq!(out.images, 2);
    let doc = load(&out.bytes);
    let g = xobject(&doc, 1, "G");
    assert_eq!((width(&g), g.dict.get(b"ColorSpace").unwrap().as_name().unwrap()), (150, b"DeviceGray".as_slice()));
    let c = xobject(&doc, 1, "C");
    assert_eq!(width(&c), 150);
    assert!(c.dict.get(b"ColorSpace").unwrap().as_array().is_ok());
}

#[test]
fn a_picture_already_at_its_resolution_is_only_re_encoded() {
    let mut pdf = Pdf::new();
    let im = rgb(&mut pdf.doc, 300, 300);
    // Drawn at 2 inches: 150 ppi already.
    pdf.page("q 144 0 0 144 0 0 cm /Im1 Do Q", dictionary! { "Im1" => im });
    let out = compress(&pdf.bytes(), CompressLevel::Balanced).unwrap();
    let s = xobject(&load(&out.bytes), 1, "Im1");
    assert_eq!((width(&s), filter(&s)), (300, b"DCTDecode".to_vec()));
}

/// Pictures this module must leave byte-for-byte as they are.
#[test]
fn unsupported_pictures_are_left_alone() {
    let mut pdf = Pdf::new();
    let mut cmyk = image(400, 400, "DeviceCMYK".into(), 4);
    cmyk.dict.set("Name", "cmyk");
    let mut deep = image(400, 400, "DeviceRGB".into(), 3);
    deep.dict.set("BitsPerComponent", 16);
    let mut mask = image(400, 400, "DeviceGray".into(), 1);
    mask.dict.set("ImageMask", true);
    let mut keyed = image(400, 400, "DeviceRGB".into(), 3);
    keyed.dict.set("Mask", vec![0.into(), 10.into(), 0.into(), 10.into(), 0.into(), 10.into()]);
    let mut jpx = image(400, 400, "DeviceRGB".into(), 3);
    jpx.dict.set("Filter", "JPXDecode");
    let mut parms = jpeg(400, 400);
    parms.dict.set("DecodeParms", dictionary! { "ColorTransform" => 0 });
    let mut short = image(400, 400, "DeviceRGB".into(), 3);
    short.set_plain_content(vec![1; 30]);
    short.compress().unwrap();
    let mut indexed = image(400, 400, "DeviceGray".into(), 1);
    indexed.dict.set("ColorSpace", vec!["Indexed".into(), "DeviceRGB".into(), 1.into(), Object::string_literal("abcdef")]);
    let mut icc4 = image(400, 400, "DeviceGray".into(), 1);
    let profile = pdf.doc.add_object(Stream::new(dictionary! { "N" => 4 }, vec![0; 16]));
    icc4.dict.set("ColorSpace", vec!["ICCBased".into(), profile.into()]);
    let mut huge = image(10, 10, "DeviceRGB".into(), 3);
    huge.dict.set("Width", 100_000);

    let list = [cmyk, deep, mask, keyed, jpx, parms, short, indexed, icc4, huge];
    let mut xobjects = Dictionary::new();
    let mut content = String::new();
    for (i, s) in list.iter().enumerate() {
        let id = pdf.doc.add_object(s.clone());
        xobjects.set(format!("I{i}"), id);
        content.push_str(&format!("q 10 0 0 10 0 0 cm /I{i} Do Q "));
    }
    pdf.page(&content, xobjects);
    let input = pdf.bytes();
    let out = compress(&input, CompressLevel::Smallest).unwrap();
    assert_eq!(out.images, 0);
    let (before, after) = (load(&input), load(&out.bytes));
    for i in 0..list.len() {
        let name = format!("I{i}");
        assert_eq!(xobject(&after, 1, &name).content, xobject(&before, 1, &name).content, "{name}");
    }
}

#[test]
fn a_picture_also_used_where_the_walk_cannot_see_is_left_alone() {
    let mut pdf = Pdf::new();
    let im = rgb(&mut pdf.doc, 1000, 1000);
    // Also drawn by an annotation's appearance, which may show it larger.
    let ap = pdf.doc.add_object(Stream::new(
        dictionary! {
            "Type" => "XObject", "Subtype" => "Form", "BBox" => vec![0.into(), 0.into(), 1.into(), 1.into()],
            "Resources" => dictionary! { "XObject" => dictionary! { "Im1" => im } },
        },
        b"/Im1 Do".to_vec(),
    ));
    let page = pdf.page("q 10 0 0 10 0 0 cm /Im1 Do Q", dictionary! { "Im1" => im });
    let annot = pdf.doc.add_object(dictionary! {
        "Type" => "Annot", "Subtype" => "Stamp", "Rect" => vec![0.into(), 0.into(), 500.into(), 500.into()],
        "AP" => dictionary! { "N" => ap },
    });
    pdf.doc.get_dictionary_mut(page).unwrap().set("Annots", vec![annot.into()]);
    let out = compress(&pdf.bytes(), CompressLevel::Smallest).unwrap();
    assert_eq!(out.images, 0);
    assert_eq!(width(&xobject(&load(&out.bytes), 1, "Im1")), 1000);
}

#[test]
fn a_form_also_used_where_the_walk_cannot_see_keeps_its_pictures() {
    let mut pdf = Pdf::new();
    let im = rgb(&mut pdf.doc, 1000, 1000);
    let form = pdf.doc.add_object(Stream::new(
        dictionary! {
            "Type" => "XObject", "Subtype" => "Form", "BBox" => vec![0.into(), 0.into(), 1.into(), 1.into()],
            "Resources" => dictionary! { "XObject" => dictionary! { "Im1" => im } },
        },
        b"/Im1 Do".to_vec(),
    ));
    let page = pdf.page("q 10 0 0 10 0 0 cm /Fm1 Do Q", dictionary! { "Fm1" => form });
    let annot = pdf.doc.add_object(dictionary! {
        "Type" => "Annot", "Subtype" => "Stamp", "Rect" => vec![0.into(), 0.into(), 500.into(), 500.into()],
        "AP" => dictionary! { "N" => form },
    });
    pdf.doc.get_dictionary_mut(page).unwrap().set("Annots", vec![annot.into()]);
    let out = compress(&pdf.bytes(), CompressLevel::Smallest).unwrap();
    assert_eq!(out.images, 0);
}

#[test]
fn a_page_whose_content_cannot_be_read_keeps_its_pictures() {
    let mut pdf = Pdf::new();
    let im = rgb(&mut pdf.doc, 1000, 1000);
    pdf.page("q 10 0 0 10 0 0 cm /Im1 Do Q (unterminated", dictionary! { "Im1" => im });
    let out = compress(&pdf.bytes(), CompressLevel::Smallest).unwrap();
    assert_eq!(out.images, 0);
}

#[test]
fn forms_that_draw_each_other_stop_the_picture_pass_but_not_the_rest() {
    let mut pdf = Pdf::new();
    let im = rgb(&mut pdf.doc, 1000, 1000);
    let a = pdf.doc.new_object_id();
    let b = pdf.doc.add_object(Stream::new(
        dictionary! { "Subtype" => "Form", "Resources" => dictionary! { "XObject" => dictionary! { "A" => a } } },
        b"/A Do".to_vec(),
    ));
    pdf.doc.objects.insert(
        a,
        Object::Stream(Stream::new(
            dictionary! { "Subtype" => "Form", "Resources" => dictionary! { "XObject" => dictionary! { "B" => b } } },
            b"/B Do".to_vec(),
        )),
    );
    // A long content stream, so the lossless steps still make the file smaller.
    let content = format!("q 10 0 0 10 0 0 cm /Im1 Do Q /A Do {}", "0 0 m 1 1 l S ".repeat(2000));
    pdf.page(&content, dictionary! { "Im1" => im, "A" => a });
    let out = compress(&pdf.bytes(), CompressLevel::Smallest).unwrap();
    assert_eq!(out.images, 0);
    assert!(out.bytes.windows(7).any(|w| w == b"/ObjStm"));
    assert_eq!(width(&xobject(&load(&out.bytes), 1, "Im1")), 1000);
}

#[test]
fn page_resources_are_inherited_from_the_page_tree() {
    let mut pdf = Pdf::new();
    let im = rgb(&mut pdf.doc, 1000, 1000);
    let page = pdf.page("q 72 0 0 72 0 0 cm /Im1 Do Q", dictionary! {});
    pdf.doc.get_dictionary_mut(page).unwrap().remove(b"Resources");
    let count = 1;
    let pages_id = pdf.pages_id;
    let kids = std::mem::take(&mut pdf.kids);
    pdf.doc.objects.insert(
        pages_id,
        Object::Dictionary(dictionary! {
            "Type" => "Pages", "Kids" => kids, "Count" => count,
            "Resources" => dictionary! { "XObject" => dictionary! { "Im1" => im } },
        }),
    );
    let catalog = pdf.doc.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages_id });
    pdf.doc.trailer.set("Root", catalog);
    let mut input = Vec::new();
    pdf.doc.save_to(&mut input).unwrap();
    let out = compress(&input, CompressLevel::Balanced).unwrap();
    assert_eq!(out.images, 1);
}

#[test]
fn target_sizes() {
    // 1000 pixels over 1 inch at 150 ppi.
    assert_eq!(target_size(1000, 500, (72.0, 36.0), 150.0), (150, 75));
    // Within 25% of the target: kept.
    assert_eq!(target_size(180, 180, (72.0, 72.0), 150.0), (180, 180));
    // The direction that needs more pixels decides.
    assert_eq!(target_size(1000, 1000, (72.0, 144.0), 150.0), (300, 300));
    // Never below one pixel; nothing to measure keeps the size.
    assert_eq!(target_size(1000, 1000, (0.1, 0.1), 96.0), (1, 1));
    assert_eq!(target_size(10, 10, (f32::INFINITY, 1.0), 96.0), (10, 10));
}

#[test]
fn image_settings_per_level() {
    assert_eq!(image_settings(CompressLevel::Lossless), None);
    assert_eq!(image_settings(CompressLevel::Balanced), Some((150.0, 75)));
    assert_eq!(image_settings(CompressLevel::Smallest), Some((96.0, 60)));
}
