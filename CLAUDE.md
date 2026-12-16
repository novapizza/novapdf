# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

NovaQuire (formerly NovaPDF) is a desktop PDF editor built with Tauri 2, Rust and native PDFium (via `pdfium-render`), with a React 19 + TypeScript UI. [README.md](README.md) covers features, the security model and known limitations. [TESTING.md](TESTING.md) covers the test layers, coverage gates and where tests go. Read both before making non-trivial changes.

Priorities: performance and security come first. PDF input is treated as hostile.

## Commands

```bash
npm install                  # also runs scripts/fetch-pdfium.mjs → src-tauri/pdfium/
npm run tauri dev            # run the app (Vite on fixed port 1420)
npm run tauri build
npm run typecheck

npm test                     # Vitest, UI unit/integration (jsdom, Tauri faked)
npm run test:coverage        # Vitest + per-file coverage gate
npm run test:rust            # cargo test (unit + real-PDFium pipeline + worker process)
npm run coverage:rust        # cargo-llvm-cov gate (needs cargo-llvm-cov installed)
npm run test:e2e             # Playwright over CDP into the real WebView2 app (Windows only)
npm run test:all             # typecheck → UI gate → Rust gate → E2E
```

Single tests:

```bash
npx vitest run src/lib/pageText.test.ts -t "test name"
cargo test --manifest-path src-tauri/Cargo.toml <name_filter>
npm run test:e2e -- e2e/edit.spec.ts -g "test name"   # extra args pass through to Playwright
E2E_SKIP_BUILD=1 npm run test:e2e                      # skip the cargo build step
```

Always run E2E through `npm run test:e2e`, never `npx playwright test`. The wrapper upper-cases the drive letter. Without it, Playwright on Windows fails with "did not expect test.use()".

Debugging text extraction: `NOVAPDF_INSPECT=file.pdf cargo test --manifest-path src-tauri/Cargo.toml --test inspect -- --ignored --nocapture`

PDFium is pinned in `scripts/fetch-pdfium.mjs` to the build that the `pdfium_8125` feature of `pdfium-render` targets. Bump both together, and update the pinned SHA-256 of each archive in the same script (downloads that do not match fail). To re-download: `npm run setup:pdfium -- --force`.

## Architecture

There are three tiers. One executable is both the app and the worker: `main.rs` checks for `--pdf-worker` and branches into `worker::main()`.

1. **React UI** (`src/`) has no file-system access. Tauri capabilities exclude fs and dialog open/save, and the CSP is strict. All backend calls go through `src/lib/api.ts` (`invoke`). Page images come back as bytes and are shown as `blob:` URLs, cached in `lib/renderCache.ts`. Page-view renders go through a ranked, cancelable lane there (2 in flight), so the page the reader lands on renders before its neighbours and pages scrolled past are dropped.
2. **Rust host** (`src-tauri/src/`):
   - `commands.rs` holds the Tauri commands. Native open/save dialogs run here. Dropped files become one-time path grants before the UI hears about them.
   - `host.rs` runs the worker pool and keeps document bytes in RAM. It also handles per-request timeouts (render 30 s, extract 30 s, save 300 s), restarts crashed workers, recycles thumbnail workers after `RECYCLE_AFTER_RENDERS`, and stops idle workers that hold documents (`trim_idle`, driven by a timer in `lib.rs`). Home covers: `cover` reads a file, renders one page on a thumbnail worker and drops it, so nothing stays loaded; a file whose pages are being flipped is the one held file (`Lane::Thumb`, released after `HOLD_IDLE` or when another is held). Any worker can be killed at any time, so workers must hold no state that can't be rebuilt from the host's bytes.
   - `shared.rs`: on Windows the document bytes live once in an anonymous section. Each worker gets a map-read-only handle via `Request::OpenShared`, instead of the bytes going in an `Open` payload. Other platforms, or a failed section, fall back to `Open`.
   - `sandbox.rs`: on Windows, Job Object (3 GB memory cap, no child processes), Low integrity, and process mitigations. On macOS (`sandbox/mac.rs`), a Seatbelt profile that only allows reading font folders, plus the host-side memory watchdog (`enforce_memory_limit`, polled from `lib.rs`). Anything new the worker reads after start-up must be allowed in that profile, or it fails silently on macOS.
   - Password-protected files: the worker reports `protocol::NEEDS_PASSWORD`; `commands.rs` then holds the file under a one-time id (`Locked`) and the UI sends the password with that id (`unlock_file`). `host.rs` keeps each document's password in memory while it is open, so any worker can load it again. Saves of protected documents are encrypted with AES-256 in the worker (`worker/encrypt.rs`, lopdf) using a key the host makes; PDFium cannot encrypt.
   - `home.rs` keeps what Home shows: the source setting (recent files or a folder) in `home.json` in the app's data folder, the folder listing with a stamp per file (size and mtime), and stable ids. The UI gets names, ids and stamps, never paths, and opens a card with the id.
   - `recent.rs` keeps the recent files list, stored as JSON in the app's data folder. The UI gets names and ids, never paths, and opens an entry with `open_recent(id)`; only files that opened successfully are recorded. A missing file is taken off the list when opened.
   - `menu.rs` builds the macOS menu bar: Tauri's default menu with the app's own File (Open, Open Recent, Merge, Close Tab, Save As) and View menus, and Quit and Close Window routed through the UI's unsaved-changes prompt. It is a second consumer of the recent list: names only, and a click sends the entry's id to the UI ("menu" event), which opens it with `open_recent` like the Open button's menu. Every item emits a "menu" event the UI runs through the same function as its button or shortcut; the UI reports what can run with `set_menu_state`, and the items follow. `AppState::on_recent_change` redraws the menu after each change to the list. The menu shows the keys, but the page's keydown handler takes them first (WebKit hands key equivalents to the page, and the menu only sees what the page leaves unhandled), so each key runs once; items are off while a dialog is open. The model is pure functions, tested in `menu/tests.rs`.
   - `protocol.rs` defines the framed stdin/stdout IPC types and the edit model, and validates both.
3. **PDF worker** (`src-tauri/src/worker/`) is the only place untrusted PDF bytes are parsed:
   - `pdf.rs` wraps PDFium
   - `extract.rs` groups text into lines and then paragraphs
   - `edit.rs` handles layout, text objects, watermark, sanitize and save
   - `content.rs` handles page-object and content handling
   - `fonts.rs` picks fonts: standard-14 if the text is WinAnsi and the family matches, otherwise an installed TrueType font, embedded whole by PDFium
   - `subset.rs` cuts those embedded fonts down to the glyphs used, at the end of `edit::save`. It adds a `/CIDToGIDMap` from the old glyph ids to the subset's, so content streams, `/W` and `/ToUnicode` stay as they are. It only touches fonts whose file is byte-identical to one the save embedded, and leaves a font whole when any use of it cannot be traced (a reference from outside page font resources, a Form XObject drawn while it is the current font, content that does not parse to the end)
   - `annots.rs` handles comments (annotations): lists the ones in a file, returns character boxes for text selection, changes existing ones in place and creates new ones (notes, highlights, ink)
   - `forms.rs` handles form fields (AcroForm). PDFium's page render leaves fields out, so every render draws them on top with `FPDF_FFLDraw` (`pdf::Widgets`), from the source document's form environment (`Doc::form`, made on first use, only for a document with a form; no JavaScript platform, empty callbacks). `list` reads the fields of a page; `Filled` is a second copy of a document (`Doc::reload`) in which values are filled in through PDFium (`FORM_*`), which also redraws each field. `restore` runs last in `edit::save`, with lopdf: PDFium's page copy drops `/AcroForm` and every field's parents, so it reads the field tree from the source file and rebuilds the part the saved pages use, sets the values on the fields that hold them, and drops field scripts
   - `outline.rs` lists the bookmarks, flat in document order with a depth each. The walk is iterative and bounded (entries, depth, loops), and loads at most `MAX_POSITIONED_PAGES` pages to place bookmarks on their page
   - `docx.rs` converts Word files to PDF with docxide-pdf (the `docx` feature, on by default). `check` reads the zip directory itself first and enforces the limits there (entries, unpacked size, ratio, picture pixels, size of every other part), and `same_directory` makes sure the zip crate docxide-pdf reads with sees the directory those limits were checked on; keep new limits in `check`, not after conversion

   The worker never touches the file system for documents.

Key invariants:

- **Edits are data.** Per-page edits are `{ removedObjects, removedAnnots, blocks, changedAnnots, annotations }` (see `protocol.rs` and `src/lib/types.ts`). Source documents are never mutated. Render copies the page into a scratch document and applies the edits. Save builds a fresh document page by page, so unchanged pages are copied untouched, and doc-level JS, OpenAction, embedded files and XFA are never carried over.
- **Undo/redo is pure UI state.** The workspace (page list, rotation, edits, watermark, paragraph links) lives in the `src/state/workspace.ts` reducer, which keeps past/present/future history. Each document tab holds its own history (`src/state/tabs.ts`). Open and drop add tabs; only *Merge* appends pages to the current tab (with no tab open, it combines the picked files into one new tab, marked `merged` so reopening one of those files still gets its own tab). The `docs` map in `App.tsx` is shared across tabs, and closing a tab frees only documents that no remaining tab references, including through undo. The host de-duplicates by canonical path plus size and mtime (`OpenFiles` in `commands.rs`), so reopening an unchanged file returns the same `docId`. `App.tsx` wires commands, shortcuts and drop events onto it.
- **Memory is a product requirement** (1000-page documents must stay light). The render cache in `src/lib/renderCache.ts` has separate budgets for thumbnails and page views. Thumbnails share one IntersectionObserver (`useVisible` in `PageGrid.tsx`). Keep off-screen `<img>` elements mounted: measured, unmounting them raised WebView memory, because Chromium already discards off-screen decoded bitmaps.
- **Worker 0 is interactive** (view, extract, save). The other workers render thumbnails, so thumbnail floods never block editing. Workers load documents lazily from host-held bytes, so a replacement worker can pick up where a crashed one left off. Printing is the exception: it is modal, so its renders take any free worker (`Lane::Any`, priority `print`), and `pauseThumbnails` in `renderCache.ts` holds queued thumbnails and Home covers until it is done.
- **Open and Import Word file stay apart.** Open and Merge take PDFs only; Word files go through `pick_word_files` + `import_word` (`Accept` in `commands.rs`), and the UI routes dropped .docx files there. The file type comes from its first bytes (`sniff`), never its name. Word files are at most `MAX_DOCX_BYTES` (25 MB); each conversion runs in a fresh thumbnail worker that is stopped afterwards (`Pool::convert_docx`). The recent list and Home showing it take either kind (`Accept::Any`; a Word file is converted again); a Home folder takes PDFs only. Home never converts for a cover: a Word file's cover read fails with `WORD_COVER` and the card shows an icon. The UI offers *Import Word file…* in the Open button's menu, File › Import Word File… on macOS, and Commands.
- **A page's /Rotate is where it starts, not a different space.** The worker's display space is the page turned by `Page::frame_turn`: the turn in which its text reads upright. That is 0 for a page without /Rotate and for upright content that a /Rotate turns (how NovaQuire saves a page turned in Organize), and the /Rotate itself for content drawn to read upright as shown (landscape exports). Text, comments, edits and outline positions are all in that space. Only the open whose pages go to the UI asks for `turns` (it loads every page, about 1 ms each; worker loads, covers and replacement workers don't ask), and it reports the rest of the /Rotate as `PageInfo.rotation`. The page starts at that rotation, so it is edited like a page rotated in the app. UI rotations include it; `Pool::worker_rotation` turns them into the worker's (on top of the file's /Rotate) for renders and saves. The app's watermark is drawn in the frame as shown (`shown_matrix`), so it stays upright to the reader.
- **Bounded inputs everywhere:** 512 MB file limit with a `%PDF-` header check, bounded IPC frames, render size caps, and validated geometry and text lengths. Worker output is checked (PNG/JPEG magic bytes, saves start with `%PDF-`). Keep new requests and responses within these limits.
- Saves are atomic: the file is written to a temp file and then renamed over the target.
- **Read and Edit are two modes of the one document view; comments are created only in Read.** `lib/tools.ts` gives each mode its tools: Read has the Pointer (selects text by dragging, opens comments), Highlight, Note and Draw; Edit has the Pointer (also opens a paragraph on click, picks text boxes and objects) and Add text, and is where image and equation tools go. A file opens in Read (Settings › Start in), and page text (`loadPageText`) loads only in Edit, so reading never asks the worker to extract paragraphs. In Edit the Pointer still opens and moves comments but its selection popup only copies; while Add text is picked comments show dimmed and can't be opened. Switching modes saves what is open (the typing box, a note being written). The Pointer's edit layer sits above the comment layer's text capture (`z-[4]` over `z-[2]`) and lets presses through except on text boxes and objects. The comments sit above the edit layer (`.annot-layer`, z 5 in `document.css`), so a comment over a text object such as a watermark can still be picked; while a text box on that page is typed into they drop under it (`.annot-layer.under`, z 3). A drawing's click target is its strokes, not its box, so it doesn't cover what is between them. Comments live in `/Annots`, so comment-only edits must never set `changed` in `build` (the content stream stays byte-for-byte). Page-view renders leave out new and changed comments (`viewEdits` in `types.ts`) and the overlay (`AnnotationLayer.tsx`) draws them, so typing into a note never re-renders the page; a note or drawing in the file that was moved (`changedAnnots[].at`) is left out of the page render too and drawn by the overlay. Notes and drawings move; markup stays with its text. A drawing in the file moves only when the worker listed its strokes (`AnnotInfo.ink`, capped per page and per request); the worker moves its Rect and rewrites its `/InkList`, and keeps its appearance stream. Thumbnails and saves use the full edits. The worker rejects comments that are not on the page. Comment geometry is in the same display space as `TextBlock`; the comment overlay and the edit layer (`.edit-layer` in `PageSurface.tsx`) are turned with the page, so map pointer positions with `toUnrotated` and drag distances with `deltaToUnrotated` (`lib/textSelect.ts`). `changedAnnots` run before `removedAnnots`, because their indices refer to the original page.
- **Form values are edits too** (`PageEdits.fields`, by the widget's annotation index), filled into a copy of the document, never the source. The form layer (`FormLayer.tsx`, z 3, turned with the page) puts real controls over the fields; they take presses only with the Pointer, in Read or Edit. Page-view renders leave field edits out (`viewEdits`) and the layer draws a filled-in field on white, so typing never re-renders the page; thumbnails, prints and saves use the full edits. An edit is kept only while it differs from the file's value (`withField` in `lib/forms.ts`). Typing commits on every key, with a `merge` key per visit to a field (`setEdits` in `workspace.ts`), so state is always current for a save and one visit is one undo step. In a save, `tag_widgets` marks each copied widget (`/NQSrc`) right after the page copy, before other edits shift annotation indices; `restore` removes the tag. A scratch copy of a page has no form, so anything that must draw or read fields uses the source document or a `Filled` copy of it.
- **The product name is display-only; installs depend on the internal names.** The app shipped as NovaPDF and is now NovaQuire. Only what users see uses the product name: `productName` in `tauri.conf.json`, `APP_NAME` in `src/lib/brand.ts` (a test keeps the two equal), the window title (read from `productName`), and release names. Never rename these, or auto-update breaks for existing installs: the app identifier `io.novapdf.app` (settings and WebView data, macOS bundle id, single-instance lock), the `novapdf` crate and program file (macOS restarts into it after an in-place update; both names' installs share it), the `novapdf.*` localStorage keys, and the updater endpoint and key (CI secrets). On Windows an install is keyed by product name, so `src-tauri/windows/hooks.nsh` retires the other name's install after installing; README "Product name and updates" has the release and rollback steps.

Debug-only hooks, compiled out of release builds:

- `NOVAPDF_DEV_OPEN="a.pdf;b.pdf"` pre-grants files.
- The main window is created hidden and shown on page load, with a 3 s fallback (`lib.rs`), to avoid a white flash at startup.
- `NOVAPDF_DEV_SAVE_TO` makes *Save as…* skip the native dialog (see `save_with_dialog` in `commands.rs`).
- `NOVAPDF_DEV_PICK_FOLDER=folder.txt` makes *Choose folder* for Home return the folder on the file's first line, or cancel when it is empty (see `choose_home_folder`).
- `NOVAPDF_DEV_PICK=list.txt` makes *Open*/*Merge* return the paths in that file instead of showing the native dialog (see `open_with_dialog`).
- `NOVAPDF_DEV_DATA_DIR` puts the recent files list (`recent.json`) in that folder instead of the app's data folder (`recent_file` in `lib.rs`). `launchApp` gives each launch its own unless `dataDir` is passed, so tests never touch the developer's list.
- `NOVAPDF_DEV_MULTI_INSTANCE=1` turns off the single-instance lock (`single_instance` in `lib.rs`), so a test can open a second app to check a save. `launchApp` sets it unless `singleInstance: true`.

E2E tests depend on these.

## Testing conventions

These rules are enforced by gates. TESTING.md has the details.

- Coverage thresholds are **per file** and work as a ratchet. Never lower them; raise them when coverage goes up.
  - UI thresholds are in `vitest.config.ts`. `src/lib/**` and `src/state/**` need about 98% lines and functions.
  - The Rust threshold is `--fail-under-lines` in `package.json`.
  - A new untested file fails the gate.
- Rust tests go in a sibling `foo/tests.rs`, declared with `#[cfg(test)] mod tests;` at the end of `foo.rs`. Never put them inline: llvm-cov would count test code as covered lines.
- Anything that needs real PDFium in-process goes as a new section inside the **single** test in `src-tauri/tests/pipeline.rs`, because PDFium binds once per process. Worker request handling is tested in `src-tauri/tests/worker_process.rs`.
- UI tests use the fake backend in `src/test/tauri.ts` (`tauriMock.handle/emit/calls`). Any unhandled command throws. Test data builders are in `src/test/fixtures.ts`.
- User-facing flows (a new tool, dialog or save option) also need an `e2e/*.spec.ts` test. Use the `app` fixture from `e2e/app.ts`. To verify a save, call `launchApp()` for a second instance and open the saved file in it.
- Known bugs are pinned with `it.fails` / `test.fail` (listed in TESTING.md). When you fix one, flip the marker to `it` / `test`.
