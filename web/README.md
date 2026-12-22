# NovaQuire for the web

The desktop app's UI (`src/`) running in a browser, with the same PDF engine
(`crates/engine`) compiled to WebAssembly. Files are opened, edited and saved on the
user's device; nothing is uploaded. The site is static: no server code.

## How it fits together

```
src/ (the desktop UI, unchanged)
  └─ @tauri-apps/api/*  ──alias──►  web/src/tauri/*        browser stand-ins
                                     └─ invoke(cmd, args) ─► web/src/host/commands.ts
                                                              (the role of src-tauri/src/commands.rs)
                                                              └─ web/src/host/engine.ts
                                                                 └─ Web Worker: web/src/engine.worker.ts
                                                                    ├─ pdfium.js + pdfium.wasm   (PDFium 8125, bblanchon)
                                                                    └─ novapdf_engine_wasm(.js, _bg.wasm)  (crates/engine-wasm)
```

- **The UI is not forked.** `web/vite.config.ts` aliases the four `@tauri-apps/api`
  modules the UI imports to `web/src/tauri/`, so `api.ts` and every component run as on
  the desktop. The commands answer with the same results and messages.
- **One engine worker.** Requests are the desktop's `protocol::Request`, as JSON.
  `engine.ts` keeps each document's bytes and password: if the engine aborts (a panic
  in WebAssembly can't be caught), a new worker starts and documents open again in it
  as they are next used.
- **Files.** Chrome and Edge use the File System Access dialogs; other browsers a file
  input and a download. Dropped files become grants (`web:N`), as dropped paths do on
  the desktop. The save dialog is asked for before the PDF is built, because a browser
  shows it only shortly after a click.
- **Engine differences** are in the engine itself, behind `cfg(target_arch = "wasm32")`
  (`pdf.rs`, `edit.rs`): PDFium has its own WebAssembly heap, so renders and pictures
  are copied across it, and saves use pdfium-render's writer layout. pdfium-render's
  WASM binding of `FPDFText_GetCharBox` passes its pointers in the wrong order;
  `pdf::char_box` puts the values back.
- **Fonts for new text.** A browser has no installed fonts, so the site ships Noto
  Sans, Serif and Sans Mono (regular, bold, italic; Latin, Greek, Cyrillic, Vietnamese;
  static TrueType, SIL OFL), from `npm run web:engine`. `web/src/host/fonts.ts` loads
  a face into the engine the first time a request draws text that needs it (anything
  outside WinAnsi, or a Noto family picked in the app), by the kind of the text's font
  (sans, serif, mono) and its style; a new worker gets them again. The engine lists
  Noto as a look-alike of Helvetica, Times and Courier, so its usual rules pick it.
  Reading a file fetches no font.
- **PDFium start-up.** pdfium-render starts PDFium with `PDFium_Init`, which only
  paulocoutinhox's builds export; the worker points it at `FPDF_InitLibrary`.

## Commands

```bash
rustup target add wasm32-unknown-unknown
cargo install wasm-bindgen-cli --version <the version in Cargo.lock> --locked

npm run web:engine      # engine + PDFium → web/engine/ (checked against a pinned SHA-256)
npm run web:dev         # http://localhost:1430
npm run web:build       # → web/dist/, a static site
npm run web:typecheck
npm run test:web        # engine, build, then Playwright in Chromium (web/e2e/)
```

On Windows, run `test:web` from PowerShell: from Git Bash, Playwright fails to load the
tests ("did not expect test.use()") even through the wrapper.

## Not in the web version yet

| | Why | Next step |
|---|---|---|
| Recent files, Home folder | A browser can't open a file again by path | Keep File System Access handles in IndexedDB (Chrome, Edge) |
| Saving back over the opened file | Saves always ask where | Keep the open's file handle and write to it |
| Word import | docxide-pdf is not built for WebAssembly yet | Build the engine's `docx` feature for wasm32 |
| Fonts for CJK, Arabic, Thai… in new text | Shipped fonts cover Latin, Greek, Cyrillic and Vietnamese only | CJK needs TrueType Noto (the static CJK builds are CFF, which PDFium can't embed; the TrueType ones are 30 MB variable fonts), loaded per script |
| Reading Word equations | Needs Cambria Math installed | A free math font with the same glyph coverage |
| Interface size | The desktop zooms its window; the browser's own zoom does that here | — |
| Two engine workers | One worker: thumbnails and the page view share it | A second worker for thumbnails |
| Size | ~3.8 MB gzipped on first visit (PDFium 2.4 MB, engine 1.2 MB, UI 0.2 MB; MathJax loads when used) | `wasm-opt`, Brotli on the host |
| Files over 256 MB | WebAssembly has 4 GB, shared by PDFium and the engine | — |

## Releasing

The site is `web/dist/`, deployed on its own: desktop releases (`v*` tags) don't deploy it.
Its license notices ship with it: `THIRD-PARTY-NOTICES.txt` (every Rust crate and npm
package, for the website too), `pdfium/licenses/` and `fonts/OFL.txt` (the Noto fonts).
