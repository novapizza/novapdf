# NovaQuire

Desktop PDF editor: organise pages (reorder, rotate, delete, merge), edit existing text,
add text boxes, and add or remove watermarks. Built with Tauri 2, Rust and native PDFium,
with a React + TypeScript UI.

The original Electron + PDFium-WASM spec is kept in [docs/original-spec.md](docs/original-spec.md);
see "Why this differs from the original spec" below.

## Run it

Prerequisites: Node 20+, Rust (stable), and on Windows the VS C++ Build Tools and WebView2.

```bash
npm install          # also downloads the pinned PDFium build into src-tauri/pdfium/
npm run tauri dev    # run the app
npm run tauri build  # installer in src-tauri/target/release/bundle/
npm run test:rust    # unit tests + end-to-end pipeline test against real PDFium
npm run typecheck
npm run test:all     # typecheck, UI + Rust coverage gates, E2E against the real app
```

See [TESTING.md](TESTING.md) for the test layers, coverage gates and where new tests go.

A web version runs the same UI and engine in a browser, with nothing uploaded:
`npm run web:engine` once, then `npm run web:dev`. See [web/README.md](web/README.md).

`npm run setup:pdfium -- --force` re-downloads PDFium. The release is pinned in
`scripts/fetch-pdfium.mjs` to the build that `pdfium-render`'s `pdfium_8125` feature targets.
Bump both together. Each download is checked against a pinned SHA-256 in that script, so
a bump also updates the hashes.

## Features

| Area | What it does |
|---|---|
| Tabs | Each opened or dropped PDF gets its own tab with its own pages and undo history. Opening a file that is already open (and unchanged on disk) switches to its tab. Ctrl+Tab / Ctrl+Shift+Tab switch, Ctrl+W or middle-click closes |
| Pages | Thumbnails, multi-select (Ctrl/Shift, or drag a rectangle over empty space; a click on empty space deselects), drag to reorder, rotate (R / Shift+R), delete, merge more PDFs into the current tab, or with nothing open combine several into one new tab (*Merge PDFs*, Ctrl+Shift+O), undo/redo |
| Edit text | In *Edit* (the top bar's Read \| Edit \| Organize switch; files open in Read), with the *Pointer* (V) a paragraph shows the text cursor; click it to edit it inline, also on a page you turned. Drag over text to select it. Lines are grouped into paragraphs (columns and tables are kept apart). An edit keeps as much of the file as it can: the lines it leaves alone stay as the file drew them, and in a changed line each part is drawn as it was, in its own font, size and colour, so a bold word, a coloured link or a subscript survives. A character you type takes the style of the text it replaces or follows. A character the file's font lacks goes to another font on its own; the rest of the line keeps the file's font. When the saved result can look different from the plain typing box (a paragraph in several styles, mathematics, a font that could not be kept), it shows under the box once you stop typing |
| Move | In Edit, a handle shows beside the paragraph, equation or loose text under the pointer, and beside a picture you picked. Drag it to move the item as it is: nothing is drawn again, so text keeps its font exactly. The drag snaps to the edges, centres and baselines around it, with guide lines and the room above and below in points. Shift keeps the drag straight, Alt turns snapping off |
| Table cells | Each cell is edited on its own. A cell takes the alignment of its column, so a longer number in a right-aligned column grows to the left and the column's edge stays straight. A row Word wrote as one piece of text is split into its cells where the table has column borders |
| Guard rails | While you type, a pill under the typing box warns when the text outgrows its place. Too wide for its row (it would run into the next cell): *Tighten to fit* narrows the letters by up to 6%, or *Shrink to X pt* makes the text smaller, never below half its size. More lines than there is room for: *Tighten to fit*, or *Move it down*, which moves everything under the edit down by the lines added. A second pill says when the file's font could not be kept and which characters it lacks |
| Add text | *Add text* (T) places text boxes with font, size, colour, bold/italic, alignment, line height and wrap width. Drag to move |
| Equations | *Equation* (E) in Edit: click the page and type LaTeX (TeX with the AMS packages); a live preview shows the result and any mistake in the LaTeX. *Insert* draws it as vector shapes (MathJax's glyph outlines, one path object per glyph or rule), tagged with its LaTeX, so NovaQuire opens it as LaTeX again after saving. Click an equation to edit it, drag to move it. An equation Word or LaTeX drew opens with LaTeX rebuilt from where its characters sit (fractions, sums and their limits, scripts, roots, accents, brackets, words), with a note to check it; *Update* replaces it on its own baseline. Simple equations come back exact; matrices, `cases` and aligned lines come back roughly, to fix in the editor. Word's script-size letters and stretched brackets, which its PDFs map to no character, are read through the installed Cambria Math. Characters outside MathJax's TeX fonts (CJK inside `\text{}`, say) can't be drawn and are refused. MathJax loads the first time the editor opens |
| Mathematics in a paragraph | Mathematics inside a sentence opens as LaTeX between dollars in the paragraph's text (`the scope and $q_t^{final}$ is…`), rebuilt from the page like an equation. Edit the words and the LaTeX together; type `$…$` in any text box to add some. It is drawn in the line, on its baseline, and a line never breaks inside it. LaTeX with a mistake in it is drawn as the text typed. Prices are left alone (`$5 and $6`), and `\$` is a dollar sign. After saving, each piece is an equation of its own in the file: opened again, it is edited with the Equation editor, not as part of the paragraph |
| Pictures | In Edit, a click with the Pointer on a picture (not on text over it) picks it. *Replace picture…* swaps it for a PNG or JPEG (up to 25 MB, 40 megapixels): the new one keeps the old one's place, box and drawing order, fitted inside the box with its shape kept and the rest left clear. *Delete* (or the Delete key) removes it. The picked file is read in the host, decoded and re-encoded in the sandboxed worker (JPEG when opaque, Flate with a soft mask otherwise); its original bytes never go into the PDF. Pictures inside Form XObjects can't be picked |
| Comments | In *Read*, with the comment tools: highlight text, add sticky notes, draw with a pen 1, 2 or 4 pt wide at 30, 60 or 100% opacity; with the Pointer, select and copy text and open comments. Notes and drawings can be dragged, or nudged with the arrow keys (Shift for 10 pt), also when they sit on a text object such as a watermark; Tab reaches every comment and Enter opens it. A highlight that carries a comment shows a small badge. Comments already in the file open in a card where their text can be edited in place or deleted (with their popup and replies). The *Marks* tab lists every comment in the document. Written as real PDF annotations (`/Annots`), never into the page content. In Edit, the Pointer still opens and moves comments but adds none; while Add text is picked, comments show dimmed |
| Forms | A PDF form (AcroForm) shows its fields with their values, in renders, thumbnails and prints. With the Pointer, in Read or Edit, click a field to fill it in: text (one line or several), check boxes, radio buttons, dropdowns and lists. Tab moves between fields; typing into a field is one undo step. A save writes the values and keeps the file a form, so it can be filled in again here or in another app |
| Outline | The *Outline* tab shows the file's bookmarks as a tree, collapsed where the file says. Clicking one goes to its page and the spot on it; the entry for the section being read is marked. Bookmarks follow pages that were moved, and are greyed out for pages that were removed. With merged files, each file's outline is listed under its name |
| Password-protected files | Opening one asks for its password; a wrong one can be retried. The tab shows a lock. A save keeps the password: the saved file is encrypted with AES-256 and opens with the same password |
| Import Word files | *Import Word file…* (the Open button's menu, File › Import Word File… on macOS, or Commands) converts a .docx to PDF in the sandboxed worker and opens it in its own tab; dropped .docx files are imported too. A progress toast names the file being converted. Open and Merge take PDFs only. You save the converted document as a new PDF; the app never changes the .docx. Up to 25 MB; the app refuses password-protected and old .doc files. A Word file on the recent list is converted again when you open it, and Home shows it with a Word icon in place of a cover |
| Recent files | The chevron beside the top bar's Open button lists the last 10 files opened, newest first, with their folder. A click reopens one, without a dialog; the × on a row takes it off. Files that were moved or deleted are taken off when clicked. The list can be cleared, and turned off in Settings (which also clears it and hides the chevron). On macOS File › Open Recent shows the same list |
| Menu bar (macOS) | File: Open… (⌘O), Open Recent ▸ (the recent files, then Clear Menu), Import Word File…, Merge PDFs… (⇧⌘O), Close Tab (⌘W), Save As… (⌘S), Compress PDF…, Print… (⌘P). View: Edit Document, Organize Pages (the one on screen checked), Toggle Full Screen. Each item runs what its button or shortcut runs and is off when that can't run, and all are off while a dialog is open. Window › Close Window has no key, since ⌘W closes the tab. Windows has no menu bar; the buttons, shortcuts and Commands cover the same |
| Settings | The gear or Ctrl+, opens the Settings page. General: sanitize on save, recent files (with Clear list), what shows at launch (Home or the file opened last), what Home shows. Documents: open files in a new tab or in place of a front tab with no unsaved changes, the view a file opens in (Edit or Organize), the default zoom (fit width, fit page, 100%). Also the name on new comments, the theme and interface size, the shortcuts and updates. General and Documents are stored in the WebView (`novapdf.prefs`) |
| Find | Ctrl+F searches the text of the file, ignoring case and line breaks, and marks every match on the page. Enter and Shift+Enter step through them. Text is read page by page from the sandboxed worker and only the matches are kept |
| Watermark | Text watermark on every page (font, size, colour, opacity, angle), written as a real PDF object tagged `/Artifact /Watermark`. The same dialog removes watermarks already in the file: tagged watermark artifacts (the `/Subtype` written as a string, as NovaQuire does, or as the name `/Watermark` the PDF spec and Acrobat use), watermark annotations, untagged text shaped like a watermark (at least 24 pt, spanning 40% of the page's width or height, turned at least 10° off the axes or see-through) whose text repeats on two or more pages, or that spans 60% of a one-page file, and, given the text, untagged text that matches it in full or in part, only when turned more than 10° off the axes or see-through, so body text that reads exactly the phrase stays. Each document is scanned once in the background, 20 pages per request on a thumbnail worker, and the Watermark button shows a dot while the pages still hold any |
| Compress | *Compress PDF…* (Commands, or File › Compress PDF… on macOS) saves a smaller copy. *Balanced* shrinks pictures to 150 ppi of the size they are drawn at and re-encodes them as JPEG; *Smallest file* uses 96 ppi and stronger compression; *Lossless* leaves pictures as they are. Every level drops page thumbnails and private application data, merges identical streams and writes compressed object streams. The toast after saving gives the size before and after |
| Print | Ctrl+P (the top bar's printer button, Commands, or File › Print… on macOS) prints the workspace as it is now: rotation, edits, comments and watermark, the same pages a save would write. The sandboxed workers render each page at 150 dpi, using every worker while thumbnails and Home covers wait, and the system print dialog gets only those images, never the app's interface. A dialog counts the pages and can cancel |
| Save | Builds a new PDF with PDFium. Unchanged pages are copied untouched (vector, links, annotations kept); the "Sanitize" option removes risky annotations |

Every preview is the real PDFium render of the edited page, so what you see is what is saved.

## Architecture

```
React UI (WebView)          Rust app process                 PDF worker processes (same exe, --pdf-worker)
------------------          ----------------                 ----------------------------------------------
no file access     invoke   commands.rs: dialogs, grants,    worker/  the engine (crates/engine), on
blob: page images  ------>  host.rs: worker pool, timeouts,  -------> PDFium (C API via pdfium-render):
edit model (JSON)           restart, doc bytes kept in RAM   stdin/   extract.rs  text → lines → paragraphs
                                                             stdout   edit.rs     layout, text objects,
                                                                      watermark, sanitize, render, save
```

The PDF work is a crate of its own, `crates/engine` (`novapdf-engine`), so a web version
can use it too. The worker process (`src-tauri/src/worker/mod.rs`) is the sandbox and the
pipe around it.

* **Edits are data.** A page's edits are `{ removedObjects, removedAnnots, blocks,
  changedAnnots, annotations }` (see `crates/engine/src/protocol.rs`). Source documents are never modified. Rendering an edited page
  copies that page into a scratch document and applies the edits; saving does the same into
  a fresh document. Undo/redo is just UI state.
* **Worker pool.** Worker 0 handles interactive work (page view, text extraction, save), and
  the others render thumbnails, so a 500-page thumbnail flood never blocks the editor.
  Workers load documents lazily from bytes the host keeps, so a crashed worker is replaced
  transparently. Worker 0 is started in the background at launch, so the first open does
  not wait for PDFium to load.
* **Memory.** A document's bytes are held once: on Windows the host copies them into an
  anonymous shared-memory section and gives each worker a map-read-only handle
  (`src-tauri/src/shared.rs`), instead of every process keeping its own copy. PDFium's
  caches grow with every page a worker touches, so thumbnail workers are replaced after
  300 renders and workers holding documents are stopped after being idle (30 s for
  thumbnail workers, 3 min for worker 0). The UI keeps separate render-cache budgets for
  thumbnails (96 MB) and page views (128 MB), and all thumbnails share one
  IntersectionObserver.
* **Fonts.** An edited paragraph that is in one font keeps that font from the file while it
  has every character typed: each character is written into a probe and must read back the
  same and draw a real glyph (an embedded font is usually a subset, missing what the document
  never used). Otherwise, and for new text boxes, text uses a standard-14 font when the family
  matches and the text is WinAnsi (nothing embedded), or an installed TrueType font that covers
  every character; Vietnamese and CJK take this path. Font collections (`.ttc`, how most CJK
  system fonts ship) are cut down to the one face used. CJK text gets a font for its script
  (kana: Japanese, Hangul: Korean, Han alone: the original font's name decides, else
  Simplified Chinese), and when no installed font has every character, the one with the most.
  CFF-based fonts (`.otf`, many Noto CJK installs) cannot be embedded. Saving cuts the font
  down to the glyphs the pages use (unless its license forbids subsetting), so one line of text
  adds tens of kilobytes rather than the whole font file.
* **CJK text.** No space is added where CJK characters meet across a gap or a line break;
  lines wrap between any two CJK characters, never before closing punctuation or after
  opening brackets; justified CJK lines spread the extra width between characters. Keys that
  belong to an input method (Enter, Esc while composing) are left to it.

## Security model

PDF is a hostile format, so untrusted bytes are parsed only in the worker:

* **Process isolation.** PDFium runs in separate worker processes. A crash or a hang (render
  30 s, extract 30 s, save 300 s timeouts) kills only that worker; the app restarts it.
* **Windows sandbox.** Each worker runs in its own Job Object: 3 GB memory cap, no child
  processes, UI restrictions, and it is killed with the app. It drops to **Low integrity**
  (no writes to user files or the registry) and enables mitigations: no dynamic code, no
  extension-point DLLs, no remote or low-label image loads, strict handle checks. The
  mitigations are best-effort; a worker that cannot drop to Low integrity exits before it
  reads any document.
* **macOS sandbox.** Once PDFium is loaded, each worker enters a Seatbelt sandbox that denies
  everything except reading the installed font folders: no file writes, no other file
  reads, no network, no starting programs. A worker that cannot enter the sandbox exits
  before it reads any document. The host checks each worker's memory every
  0.5 s and kills one that goes over 3 GB; the app restarts it.
* On every platform the worker's environment is cleared, and it never touches the file
  system for documents (bytes in, bytes out over pipes).
* **Word files** are hostile too, and parsed only in a worker, by docxide-pdf. Before it sees
  one, the worker checks the zip itself (no ZIP64, encryption, duplicate names or data after
  the end record; at most 10,000 entries, 200 MB unpacked, 100:1 compression, 60 megapixels
  per picture and 32 MB per other part), and checks that the zip reader the converter uses
  sees the same directory. Each conversion runs in a fresh worker that is stopped
  afterwards, with a 30 s timeout. The file type is told from its bytes, never its name.
* **No PDF JavaScript.** The bundled PDFium build has no V8/XFA. PDFium's form-fill
  environment is created only for a document that has a form, in the worker, with an empty
  callback table and no JavaScript platform: a field's scripts and actions have nothing to
  run on. A save drops them: every `/AA`, and every field action but a single GoTo or an
  http(s)/mailto link (no `/Next` chains).
* **Output.** Saving builds a new document page by page, so document-level JavaScript,
  OpenAction, embedded files and XFA are never copied. With *Sanitize* on (the default), link
  annotations with JavaScript, Launch or remote actions and non-http(s)/mailto URIs are
  removed, as are file-attachment, sound, movie, screen, rich-media and 3D annotations.
* **Compression** runs in the worker, on the file PDFium has just written, never on an input
  file. Pictures are decoded with caps on pixels and decompressed bytes, and only plain
  ones are re-encoded (8-bit gray or RGB; uncompressed, Flate or JPEG); anything else is
  left as it is. The result must open in PDFium with the same page count, or the save is
  written uncompressed with a warning.
* **UI has no file access.** Open and save dialogs run in Rust. Dropped files, and files
  the OS opens the app with (a double-clicked PDF: the command line on Windows, an
  open-documents event on macOS), are recorded as one-time grants in Rust before the UI
  hears about them. The recent files list is kept in Rust as well: the UI and the macOS
  File menu get file names and ids, never paths, and reopen an entry by its id, so the UI
  still cannot name a file to read. A file that needs a password is held in Rust under a one-time id that the UI
  sends with the password. Passwords are kept in memory only while their document is
  open (any worker may have to load it again), are never written to disk, and are
  overwritten when the document closes. The UI
  capability set has no fs or dialog open/save permissions. A strict CSP is set, and
  navigation away from the app is blocked.
* **Bounded inputs.** 512 MB file limit with a `%PDF-` header check, bounded IPC frames,
  render size caps, validated edit geometry and text lengths. Worker output is checked
  (images must be PNG/JPEG, saves must start with `%PDF-`) before use.
* **Atomic saves.** Output is written to a temporary file and renamed over the target.

## Known limitations

* Editing text: the typing box is plain text in one font, so styles come from the file.
  There is no way to type new bold or a new subscript inside a paragraph, and changing a
  paragraph's font, size or colour gives all of it one style. Lines that are drawn again
  can break slightly differently from the original. A paragraph linked across a page
  break is drawn again whole.
* A font that is not installed is replaced by a serif, sans-serif or fixed-width font of
  the same weight and slant, scaled to the original's letter height; it is not the same
  design. Glyphs are looked for in the font's other copies on the same page only, not on
  other pages.
* Moved text: selecting text and Find in Read use the file's positions until the document
  is saved and reopened. *Move it down* moves text, pictures and equations, but not rules,
  table borders or shaded bands, which the editor does not track.
* Table cells: a column whose cells are all the same width is edited as left-aligned,
  and an empty cell cannot be clicked (there is no text there to find).
* Text inside Form XObjects, rotated text and invisible OCR text are not editable as
  paragraphs (rotated text can still be deleted).
* Watermarks added by NovaQuire are tagged `/Artifact` with `/Subtype (Watermark)`, a
  string: PDFium cannot write the name `/Watermark` that the PDF spec uses. NovaQuire
  finds both, but other tools may not recognise its watermarks as tagged.
* Page-level `/AA` actions cannot be removed through PDFium's API.
* Forms: XFA-only (dynamic) forms are not supported; a form that also has AcroForm fields is
  filled in through those, and a save drops its XFA part. Calculated and formatted fields do
  not update (no scripts run). Lists that take several picks, signature fields and push
  buttons are shown but cannot be changed, and a dropdown takes one of its options, not typed
  text. Text PDFium cannot draw with the field's own font is drawn with a system font that is
  not embedded. A filled-in check box shows a tick on screen; the saved file uses the form's
  own mark. Merging two files whose fields share names gives fields with the same name. The
  field tree is rebuilt from source files up to 128 MB; past that, or when it cannot be read,
  the save warns and its fields can no longer be filled in.
* Password-protected PDFs: a save keeps the open password (AES-256), but not the
  original's restrictions (printing, copying, editing): the saved file grants every
  permission. Files with only restrictions and no open password already opened without a
  prompt, and are still saved without protection. A save that combines files with
  different passwords uses the password of the first protected one in page order (the
  save warns).
* Word import converts with docxide-pdf, which aims to match Word's own PDF export but
  is young: layout can differ, some features are not drawn (complex-script shaping
  such as Thai or Devanagari, some chart types), and fonts that are not installed are
  replaced (the app lists them). Files whose main part is not `word/document.xml` fail.
  Only .docx: no .doc, Excel or PowerPoint.
* The OS sandbox covers Windows and macOS. On Linux the worker is still isolated with
  timeouts and restart, but has no sandbox or memory cap; add seccomp/landlock before
  shipping there.
* The macOS memory cap is polled, so a worker can overshoot 3 GB by whatever it allocates
  in half a second before it is stopped.
* The page editor shows pages in their original orientation; the app-level rotation is
  applied on save and in thumbnails.
* Comments: free text, shapes, replies and review status cannot be created yet. Rich text
  (`/RC`) is never shown (only the plain `/Contents`); editing a comment that has rich text
  replaces it with the plain text. New notes get no `/Popup` annotation (viewers create one
  when the note is opened). A highlight stays where it was drawn when the text under it is
  edited (the editor warns).
* Find searches the text of the file as opened: text you changed or
  added in the editor is not found until the document is saved and reopened. Scanned
  pages without a text layer have nothing to find. A search stops after 2,000 matches.
* Printing sends page images, not the PDF itself: pages print at 150 dpi, which is draft
  quality (text readable, edges a little soft; 300 dpi is the usual print standard), rather
  than as vectors, and all the page images are held in
  memory until the print dialog closes. On macOS the dialog is the system's print panel;
  printing has only been tested on Windows.
* Bookmarks are shown but not edited, and a saved PDF has none: saving builds a new
  document page by page, and the outline is not carried over. Long outlines are capped
  (10,000 entries, 32 levels); past 200 distinct pages, a bookmark goes to the top of its
  page rather than the exact spot.

## Why this differs from the original spec

| Spec | Here | Reason |
|---|---|---|
| Electron + PDFium WASM | Tauri 2 + native PDFium | ~20 MB vs ~150 MB, no WASM heap limit, and OS-level sandboxing of the parser |
| Strip text, render the background to canvas, overlay HTML, export via `printToPDF` | Edit the PDF itself with PDFium page objects | `printToPDF` would rasterise every page and drop links, forms, bookmarks and metadata |
| Reuse extracted embedded fonts in `FontFace` | The file's font in the PDF for each character it has, else standard-14 or installed TrueType for that character | A subset lacks characters the document never used, and CFF/Type1 fonts can't be embedded again; the PDF keeps referring to the font it already has, so nothing is re-embedded |
| TipTap/Lexical rich text | Plain text per paragraph; each part keeps the style the file gave it | Smaller attack surface; typing new styles is a possible next step |

## Developer notes

* `NOVAPDF_INSPECT=file.pdf cargo test -p novapdf-engine --test inspect -- --ignored --nocapture`
  prints the paragraphs PDFium sees and writes `src-tauri/target/inspect-N.png`.
* Debug builds only: `NOVAPDF_DEV_OPEN="a.pdf;b.pdf"` pre-grants files as if dropped, and
  `NOVAPDF_DEV_PICK=list.txt` makes Open/Merge return the paths listed in that file instead
  of showing the native dialog, for scripted UI tests (drive the WebView via
  `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9333`).

## Product name and updates

The app shipped as NovaPDF up to 0.2.1 and is now NovaQuire. Installed copies move to the
new name through the normal auto-update; nobody has to reinstall.

- **What changes:** only the name people see (window, menus, installer, Start menu, Dock,
  release names). It lives in `productName` in `src-tauri/tauri.conf.json` and `APP_NAME` in
  `src/lib/brand.ts`, which a test keeps equal.
- **What must never change**, or existing installs stop updating or lose their settings: the
  app identifier `io.novapdf.app`, the `novapdf` crate and program file, the `novapdf.*`
  settings keys, and the updater endpoint and signing key.
- **Windows:** an install is keyed by its product name, so the new installer would otherwise
  sit next to the old one. `src-tauri/windows/hooks.nsh` retires the other name's install
  after installing: it deletes that install's program, shortcuts and Apps & features entry,
  re-creates the shortcuts under the new name and points a taskbar pin at the new program. It
  keeps settings and the PDF file association, and touches nothing if the old program is
  still locked (the next update retries).
- **macOS:** the updater replaces the app in place, so it keeps its path. An updated copy is
  still the file `NovaPDF.app` in Finder, while the Dock, menu bar and window say NovaQuire.
  New downloads are `NovaQuire.app`.

**If a renamed release fails to update people:**

1. Stop the rollout: re-upload the previous release's `latest.json` to the bucket. Copies
   that have not updated keep the old version and keep checking.
2. Copies already on the new release go back with a newer version under the old name: set
   `productName` and `APP_NAME` to `NovaPDF`, set the release names in
   `.github/workflows/release.yml`, bump the version and release. Its installer retires the
   NovaQuire install the same way.
3. Fix the problem, then rename forward again with a higher version. Repeat until it sticks;
   every step is an ordinary update because the hook is symmetric and the internal names
   never change.

Before releasing a renamed version, test the update from the last released version on
Windows and macOS (see `TESTING.md`, "Testing a rename update").

## License

NovaQuire is released under the [MIT License](LICENSE).

The installers bundle third-party code under its own licenses, and ship those licenses with it:

- PDFium (BSD-3-Clause and Apache-2.0) and the libraries built into it, such as FreeType,
  ICU and libjpeg-turbo. `npm install` fetches the binary together with its license files
  into `src-tauri/pdfium/licenses/`, and they are installed next to the library.
- The Rust crates and npm packages the app is built from, and the bundled OFL fonts. Their
  licenses are in [src-tauri/THIRD-PARTY-NOTICES.txt](src-tauri/THIRD-PARTY-NOTICES.txt),
  which is installed with the app. After changing dependencies, run `npm run notices` and
  commit the result; the release workflow fails if the file is out of date
  (`npm run notices:check`).

When text needs a font that is not one of the PDF standard fonts, saving embeds an installed
font. Fonts whose license forbids embedding (OS/2 `fsType` "Restricted") are skipped.
