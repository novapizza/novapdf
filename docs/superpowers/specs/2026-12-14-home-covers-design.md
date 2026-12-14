# Home with file covers (design)

Jasper, 2026-12-14. Branch `style/nova-restyle` (uncommitted restyle work in the tree).

## Intent

Home comes back as a page of file covers, one card per file, so you can see and reopen your files at a glance. It replaces the empty window and is always one click away, also while documents are open. The removed Library page (recent list, open-document cards, quick actions) does not come back; this page is only covers.

## What Jasper decided

- **Home button** in the tab bar, before the tabs, framed like a tab (as the Library button was: 28px square, tab fill, border and on strip while Home shows). It shows Home; a tab click goes back to that document.
- **Home replaces the empty window.** With no tab open, Home is what you see. The "No open documents" empty state goes, except as Home's own empty state (below).
- **Cards:** one per file, like Organize's page cards: the page on a well, a one-line caption under it. A click opens the file in a tab (or brings up its tab if already open), exactly as Open Recent does.
- **Flipping:** a multi-page file shows left and right buttons on the cover while the pointer is over the card; they step through its pages on the card itself.
- **Source:** by default Home shows the recent files. A setting can pick a home folder instead; then Home shows every PDF in that folder.
- **Covers render on demand and live in memory only** (approach A below). Nothing about the documents is written to disk.

## Approaches considered

- **A. On demand, in memory (chosen).** Each card asks Rust for one page of that file. Rust reads the file from its path, a thumbnail worker renders the page, and the bytes are dropped. Results go into the existing thumbnail cache. Flipping renders the next page the same way. Memory stays flat however many files there are; covers come back after a restart by rendering again.
- **B. A, plus a cover cache on disk.** Instant covers after launch, but page images of private documents would sit in the app's data folder, with invalidation and cleanup to manage. Not chosen.
- **C. Open each file as a hidden document.** Reuses the most code but keeps every file's bytes in RAM while Home shows; breaks "memory is a product requirement". Ruled out.

## Goals

- See recent files (or a folder's PDFs) as covers and open one with a click.
- Look through a file's pages from its card without opening it.
- Stay light: memory flat regardless of the number of files or pages; renders never compete with an open document's view.

## Non-goals

- No search, sorting controls, list view, grouping, or subfolders.
- No file management (rename, delete, move) on Home.
- No disk cache of covers.
- No editing from Home.

## Anti-goals

- Home must not slow the document view: cover renders never block page renders of an open tab (they go to the thumbnail workers, never worker 0, and are ranked behind visible page renders).
- Paths never reach the UI (the existing security model: names and ids only).
- A hostile or broken PDF in a folder must not crash the app or hang Home: it gets an error card like any failed render.

## Constraints and how it fits today's code

- The recent list lives in `src-tauri/src/recent.rs` (ids, names, folders, `path_of(id)`), exposed by `list_recent`, `open_recent(id)` etc. in `commands.rs`. The UI gets names and ids only.
- Page renders today need an open document (`render_page` with a `docId`; host holds the bytes, workers load lazily). Covers need a new host path that renders a page of a file by **source id** without opening it as a document: read the file (same 512 MB limit and `%PDF-` check as opening), hand it to a thumbnail worker for one render, drop the bytes. Same render size caps and output checks as thumbnails.
- Password-protected files can't render without the password: Rust reports them as locked and the card shows a lock cover; clicking it opens the file, which asks for the password as today.
- Page count for flipping: the cover request also returns the file's page count (worker already knows it after loading).
- Thumbnail cache: `src/lib/renderCache.ts` has separate budgets for thumbnails and page views; covers use the thumbnail budget and its eviction.
- The macOS sandbox profile (`sandbox/mac.rs`): the worker never touches the file system for documents; the host reads the file and passes bytes, as for opening. Nothing new for the worker.
- Folder access: the folder is picked with the native folder dialog in Rust (like open/save dialogs today) and stored in the app data folder next to `recent.json`. Listing reads the folder from Rust.

## Design

### Source and setting

- Settings › General: a "Home shows" row with two choices, **Recent files** (default) and **A folder**, plus the folder's name and a "Choose…" button when a folder is set. Choosing opens the native folder dialog. If the folder disappears or can't be read, Home shows a message with "Choose folder…".
- Recent mode lists the recent list's entries (up to 10, newest first). If recent files are turned off in Settings, Home shows its empty state with a short line saying recent files are off.
- Folder mode lists `*.pdf` files directly in the folder (not subfolders), newest modified first, capped at a sensible number (builder's call, e.g. 500) with lazy rendering so only visible cards render.
- Home lists are fetched when Home shows (no file watching).
- Home's button icon follows the source: `ListClock` for recent files, a folder icon for a folder. Tooltip "Home".

### Page

- Fills the document area. A grid of cards using Organize's card look (well on `bg-content`, one-line caption: file name, cut short with the full name in a tooltip; page count at Meta rank at the right).
- Cover: page 1 rendered at thumbnail size. While rendering, a blank well (as Organize). Failed render: Organize's failed-render card. Locked: a lock icon on the well, tooltip "Protected".
- Hover on a multi-page card: left and right buttons on the well (Nova's hover buttons, like Organize's check button style), disabled at the ends; a small "2 / 7" at Meta rank in the caption while flipped. Flipping renders that page on demand. Leaving the card keeps the flipped page until Home is shown again.
- Click (not on the arrows): opens the file in a tab, or activates its tab if already open. Keyboard: cards are focusable; Enter opens; Left and Right flip.
- Empty state (no recent files, or an empty folder): Lumia's empty state, centred: a 24px icon over one Caption line ("No recent files" / "No PDFs in this folder").

### Navigation

- Home button active (on strip) while Home shows; tabs keep their state. Opening a file from Home switches to its tab.
- With no tabs, Home shows. Closing the last tab shows Home.
- Command palette: "Show Home". macOS View menu: "Home" item (with the existing Edit Document / Organize Pages).

## Calls made after review (CC, for Jasper to check)

- **Instant flips (Jasper, 2026-12-14): preload the neighbours.** When the pointer enters a multi-page card, page 2 renders in the background straight away. After each flip, the pages either side of the one shown render ahead (next and previous), so the arrow shows a page that is already drawn. Preloads go into the thumbnail cache and are cancelled when the pointer leaves the card or Home hides; they never queue ahead of covers that are on screen and not drawn yet.
- **Flipping keeps one file loaded.** The card being flipped keeps its file loaded in one thumbnail worker while the pointer is on it (and for a few seconds after), so each flip doesn't re-read the file. Only one file at a time; it is dropped when the pointer leaves, Home hides, or another card starts flipping. Covers (page 1) stay read-render-drop.
- **Home sits over the tab in front, like the Library did.** The tab in front stays the "current" document while Home shows (no on strip, keeps `aria-selected`). Commands that only make sense with the page on screen (Find, Undo, Redo, zoom, tools, Go to page) are off while Home shows. Save as, Close tab and Watermark still act on the tab in front, as they did from the Library. **Merge from Home always makes a new tab**, never appends to a tab you can't see.
- **Covers show the file on disk**, not an open tab's unsaved edits. A protected file shows the lock card even if it's open and unlocked in a tab; clicking it switches to that tab.
- The TabBar test that pins "no Library button, the tabs come first" is replaced: the Home button comes first again.

## Left to the builder

- Exact cover size and grid breakpoints (match Organize's card width).
- Folder list cap and lazy-render mechanics (reuse `useVisible` from PageGrid).
- How the host bounds concurrent cover renders (keep a small cap; cancel when Home hides).
- IPC shape for the new commands (validated like the rest of `protocol.rs`).
- Tests at every layer per TESTING.md (Rust unit + worker_process for the new request; vitest for the page, setting and navigation; e2e for open-from-Home and the folder setting with `NOVAPDF_DEV_PICK`-style dev hooks for the folder dialog).
