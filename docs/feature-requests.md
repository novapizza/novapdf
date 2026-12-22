# Feature requests: images, compression, forms

Three features investigated in December 2026, with how each fits the current design, the
order to build them in, and what to leave out at first. Compression is first: it has the
most uses and the least risk. Related: README "Security model" and "Known limitations",
CLAUDE.md (architecture and invariants).

| Feature | Size | Status | Main risk |
|---|---|---|---|
| [Compress PDF](#1-compress-pdf) | M | Done, font subsetting included | The many image formats inside PDFs |
| [Images: insert, replace, delete](#2-images-insert-replace-delete) | M | Replace and delete done (fitted inside the old box); insert proposed | Hostile image files; drawing order of replaced images |
| [PDF forms](#3-pdf-forms) | L | Proposed | Appearance streams; keeping forms through a save |

---

## 1. Compress PDF

**Goal.** A *Compress* action that saves a smaller copy of the document, with a choice of
how much image quality to give up, and tells the user how much smaller the file got.

**Why.** The most common request after merging: scans and slide exports are often tens of
megabytes, too large for email or upload forms. Saves also grow when text is edited,
because the fonts used for new text are embedded in full.

### Levels

| Level | Images | Everything else |
|---|---|---|
| Lossless | Unchanged | Lossless pass (below) |
| Balanced (default) | Over 150 ppi shrunk to 150 ppi; re-encoded as JPEG, quality 75 | Lossless pass |
| Smallest | Over 96 ppi shrunk to 96 ppi; re-encoded as JPEG, quality 60 | Lossless pass |

The lossless pass:

* writes objects into compressed object streams, with a cross-reference stream;
* Flate-compresses streams that were stored uncompressed;
* merges identical streams (the same font or picture imported more than once, which a
  merge of the same file does);
* drops page thumbnails (`/Thumb`) and private application data (`/PieceInfo`; an
  Illustrator file can carry its whole editable copy there).

### How it fits

* It runs in the worker after the normal save build (`edit::save`) and before encryption,
  on bytes PDFium has just written, with lopdf, the same way `content::apply_removals`
  and `encrypt.rs` do. Normal saves are unchanged.
* A picture's displayed size comes from walking the page content (`q`/`Q`/`cm`/`Do`),
  following Form XObjects to a bounded depth. A picture drawn in several places keeps
  enough pixels for its largest use. A picture no page content draws (only in an
  annotation's appearance, say) is left alone.
* Pictures that are re-encoded: 8 bits per component, DeviceGray, DeviceRGB or ICCBased
  with 1 or 3 components, stored uncompressed, Flate (with or without a predictor) or
  DCT. Left alone: image masks, colour-key masks, Indexed, CMYK, 16-bit, JBIG2, JPX,
  CCITT. A soft mask (`/SMask`) is kept as it is. A re-encoded picture replaces the
  original only if it is at least 10% smaller.
* Bounded: decoded pictures are capped in pixels, and decompression in bytes.
* The result must open in PDFium with the same page count. If compression fails, the
  normal save is written instead, with a warning.
* Encrypted saves (from password-protected files) get every step except object streams:
  lopdf's encryption writes classic objects.
* Code: `crates/engine/src/compress.rs` (with `content::xobject_draws` for the walk), the `compress`
  field of `Request::Save`, `CompressDialog.tsx`, and `lib/fileSize.ts` for the message.

### UI

* *Compress…* in the command palette and the toolbar. A dialog picks the level; it then
  saves through the usual *Save as* dialog, suggesting `<name>-compressed.pdf`.
* *Compress* is also in the read toolbar and the Library's quick actions.
* After saving, a message gives the size before and after: "Saved report-compressed.pdf:
  12 MB → 3.1 MB (75% smaller)". "Before" is the size of the source file, or of all
  source files together for a merged document.

### Later

* **Font subsetting: done** (`crates/engine/src/subset.rs`, on every save, not only compressed
  ones). PDFium writes the font as a CIDFont whose CIDs are glyph ids; the subset keeps
  the CIDs and adds a `/CIDToGIDMap` to the new glyph ids, so no text is rewritten. One
  line of Arial text: 590 KB → 37 KB. What is left of that is mostly `/W` and
  `/ToUnicode`, which still list every glyph of the font; trimming them is possible.
* Downsampling of soft masks, CMYK pictures and 1-bit scans (CCITT G4 or JBIG2).
* A "compress on every save" setting.

### Tests (in place)

* Unit tests (`worker/compress/tests.rs`): each level on lopdf-built files; a picture drawn
  at two sizes; skipped formats are byte-for-byte unchanged; identical streams merged;
  `/Thumb` and `/PieceInfo` removed; bounds.
* `crates/engine/tests/pipeline.rs`: a compressed save opens in PDFium and renders.
* `tests/worker_process.rs`: compressed saves through the worker, plain and encrypted.
* UI tests for the dialog and the size message; `e2e/compress.spec.ts` compresses
  `photo.pdf` (a 300 ppi picture) and opens the result in a second instance.

---

## 2. Images: insert, replace, delete

**Goal.** Let users add a picture to a page, swap a picture for another one, and delete
one.

**Where it stands.** The worker already tells pictures apart (`ObjKind::Image`, inline
images included, in `content.rs`), and deleting any page object already works through
`removedObjects` and the byte-level removal on save. Only text is selectable in the UI.

### Recommendation

Do all three, insert first. Inserting is the simplest: it is the same path as an added
text block. A new image object (`FPDFPageObj_NewImageObj`, `FPDFImageObj_SetBitmap`,
`FPDFPageObj_SetMatrix`) is added and `generate_content` appends it as a new content
stream, drawn on top of the page. Delete is nearly free once pictures can be selected.
Leaving insert and delete out would not make replace any simpler.

### Replace

* **View:** `FPDFImageObj_SetBitmap` on the existing object in the scratch copy keeps its
  position, drawing order and clipping.
* **Save:** removing the old picture and adding a new one would draw it above text that
  was on top of the original. Instead, reuse the operator matching in `content.rs` to
  change only the name in that picture's `Do` operator to a new image resource added with
  lopdf. Every other byte of the page stays the same, as with removals.
* A picture shared by several pages (a logo) changes only on the edited page. "Replace
  on every page" can come later.
* The new picture fills the old one's box: crop it to the same aspect ratio rather than
  stretching it.
* Not at first: pictures inside Form XObjects (PDFium does not list them as page objects)
  and pictures with soft masks.

### Edit model

`images: [{ rect, imageId }]` for new pictures, `replacedImages: [{ index, imageId }]` for
replacements. Picture bytes are held by the host, like document bytes, and sent to the
worker that needs them.

### Security

The user's picture is hostile input, like a PDF. It is chosen through a native dialog in
`commands.rs` (a one-time grant, as for Word files), its type is told from its bytes, its
size and pixel count are capped, and it is decoded with the `image` crate in the worker
and re-encoded (JPEG, or PNG/Flate with alpha). The original bytes never go into the PDF.

---

## 3. PDF forms

**Goal.** Create fill-in forms: text fields, checkboxes and drop-down lists.

### What is in the way

1. **Saves lose forms today.** A save builds a new document page by page, so the
   AcroForm dictionary is dropped (README "Known limitations"): widgets keep their
   appearance but are no longer fields.
2. **PDFium cannot create form fields.** Its annotation API does not create widget
   annotations, so fields have to be written with lopdf after the save, like encryption.
   Each needs a field dictionary (`/FT /Tx`, `/Btn`, `/Ch`, name, default appearance), a
   widget with its `/Rect`, an appearance stream (many viewers draw only that, and so does
   this app, which creates no form-fill environment), and `/AcroForm` in the catalog with
   the field font in `/DR`.

### Phases

* **A. Keep forms through a save.** After the PDFium build, collect the widgets on the
  output pages, follow `/Parent` up to the root fields, rebuild `/AcroForm /Fields`, and
  strip actions (`/AA`, JavaScript in `/A`). Fixes a known limitation by itself.
* **B. Create fields:** text, checkbox, drop-down. No signature fields and no calculation
  scripts (no PDF JavaScript is a security rule). In the editor, new fields work like new
  comments: drawn by an overlay, written only on save.
* **C. Fill in existing forms (optional).** Either PDFium's form-fill environment, which is
  a security decision because README says none is created, or writing values ourselves
  with lopdf.
