# Home with File Covers: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Bring Home back as a page of file covers (recent files or a chosen folder's PDFs) that replaces the empty window, opens a file with a click and flips through its pages on the card.

**Architecture:** Rust lists Home's files (`home.rs`) and hands the UI names, stable ids and a stamp per file, never paths. A cover is read, rendered and dropped on a thumbnail worker (`Pool::cover`: Open, Render, Close in one slot); the card being flipped keeps its file loaded in one pinned thumbnail worker (`Pool::hold`). The UI queues covers in their own ranked lane in `renderCache.ts` (thumbnail budget), and Home sits over the tab in front as an `homeOpen` flag in `App.tsx`, like Settings.

**Tech Stack:** Tauri 2, Rust (tokio, serde, tauri-plugin-dialog), PDFium worker processes, React 19 + TypeScript, Tailwind 4, Vitest + Testing Library (`src/test/tauri.ts` fake backend), Playwright E2E (Windows only).

**Spec:** `docs/superpowers/specs/2026-12-14-home-covers-design.md` (its "Calls made after review" section is binding).

## Global Constraints

- No commits. Jasper commits when he says so; a task ends with its tests passing.
- Shell setup before any test: `export PATH=~/.nvm/versions/node/v23.11.0/bin:$HOME/.cargo/bin:$PATH`.
- Vitest: `npx vitest run <file> -t "<name>"`. Rust: `cargo test --manifest-path src-tauri/Cargo.toml <filter>`. `host/tests.rs` runs the real worker binary: run `cargo build --manifest-path src-tauri/Cargo.toml` first. E2E (`npm run test:e2e`) runs on Windows only: E2E steps say "write; not runnable on macOS", and are checked on macOS with `npm run typecheck` plus the ad-hoc e2e typecheck from the 2026-12-11 plan.
- Paths never reach the UI. Home items carry `id`, `fileName`, `stamp` only; the folder shows by its last part (`folderName`), never its full path.
- PDF input is hostile. Every cover read goes through `read_pdf` (512 MB cap, `%PDF-` in the first 1024 bytes). Covers render at width 16..=1200, JPEG only, and the reply's image must start with `FF D8 FF`.
- Covers never use worker 0: `Lane::Background` for read-render-drop, `Lane::Thumb(i)` for the held file. No new worker request: covers reuse `Open`/`Render`/`Close`, so `protocol.rs` and the macOS Seatbelt profile don't change (the host reads files, the worker gets bytes).
- Nothing about documents is written to disk. `home.json` (next to `recent.json`, honouring `NOVAPDF_DEV_DATA_DIR`) stores only the chosen folder.
- Exact values: recent mode lists up to `MAX_RECENT` (10) newest first; folder mode lists at most `HOME_FOLDER_CAP = 500` `*.pdf` files directly in the folder (case-insensitive extension, no subfolders), newest modified first, scanning at most `HOME_SCAN_CAP = 20_000` entries; `COVER_READS = 2` covers read at once; `HOLD_LINGER_MS = 3000` before a left card lets go of its file; `HOLD_IDLE = 15 s` host-side safety release; card `COVER_W = 170`, well `COVER_H = 220`.
- Coverage gates are per file and only go up (`vitest.config.ts`, `--fail-under-lines` in `package.json`). `src/lib/**` files need about 98% lines and functions. New files need tests.
- Rust tests go in sibling `foo/tests.rs` (`#[cfg(test)] mod tests;` at the end of `foo.rs`), never inline.
- Debug-only dev hooks stay under `#[cfg(debug_assertions)]`.
- Nova rules: colours from roles only, no motion, disabled is `text-fg-disabled` (never faded), no shadows.
- Copy is fixed in the tasks below. Any line you add beyond it (UI, docs, comments meant for others) goes through the `stop-slop` skill first.
- Never rename `io.novapdf.app`, the `novapdf` crate or `novapdf.*` keys.

## Review Focus

1. **A broken or hostile PDF in the folder** (garbage after `%PDF-`, a crash, a non-PDF named `.pdf`): that card shows "Couldn't render" and every other cover still renders. Tests: Task 2 (pool recovers after a bad cover), Task 8 (one card fails, the rest draw), Task 12 (E2E with `not-a.pdf` in the folder).
2. **A file that changed on disk since Home last showed** keeps its id but must get a new cover, not the cached one. Tests: Task 1 (`stamp` changes when the file is rewritten), Task 6 (a new stamp misses the cache).
3. **A click on a flip arrow, or Left/Right on a focused card,** must flip and never open the file or reach App's keys. Test: Task 8.
4. **Sweeping the pointer across many cards** must keep at most one file held, never one per card, and a card's late linger timer must not drop another card's hold. Tests: Task 2 (holding B releases A), Task 7 (A's linger doesn't release B).
5. **The chosen folder is deleted, renamed or unreadable later:** Home shows "Can't find this folder" with "Choose folder…", no error toast, no crash. Tests: Task 1 (`Listing::Missing`), Task 8 (missing state), Task 3 (`list_home` on a removed folder).

---

### Task 1: `home.rs`: Home's source, folder listing, stable ids

**Files:**
- Create: `src-tauri/src/home.rs`, `src-tauri/src/home/tests.rs`
- Modify: `src-tauri/src/recent.rs` (add `paths`, `remove_path`), `src-tauri/src/recent/tests.rs`, `src-tauri/src/lib.rs` (`mod home;`)

**Interfaces:**
- Produces (`home.rs`):
  - `pub const HOME_FOLDER_CAP: usize = 500; pub const HOME_SCAN_CAP: usize = 20_000;` private `MAX_HOME_IDS = 5000`, `MAX_STORE_BYTES = 64 * 1024`, `STORE_VERSION = 1`.
  - `#[derive(Serialize, Debug, PartialEq, Clone, Copy)] #[serde(rename_all = "lowercase")] pub enum HomeSource { Recent, Folder }`
  - `#[derive(Serialize, Debug, PartialEq, Clone, Copy)] #[serde(rename_all = "lowercase")] pub enum HomeState { Ok, Off, Missing }`
  - `#[derive(Serialize, Debug, PartialEq)] #[serde(rename_all = "camelCase")] pub struct HomeItem { pub id: u32, pub file_name: String, pub stamp: String }`
  - `#[derive(Serialize, Debug, PartialEq)] #[serde(rename_all = "camelCase")] pub struct HomeView { pub source: HomeSource, pub folder_name: Option<String>, pub state: HomeState, pub items: Vec<HomeItem> }`
  - `pub enum Listing { RecentOff, Missing, Files(Vec<(PathBuf, String)>) }`
  - `pub fn stamp(path: &Path) -> String`: `"{len}-{mtime ms}"`, `""` when metadata can't be read.
  - `pub fn stamped(paths: Vec<PathBuf>) -> Vec<(PathBuf, String)>`
  - `pub fn list_folder(dir: &Path) -> std::io::Result<Vec<(PathBuf, String)>>`: regular files (following links) with a case-insensitive `pdf` extension directly in `dir`, newest modified first (ties by name), at most `HOME_FOLDER_CAP`, reading at most `HOME_SCAN_CAP` entries.
  - `pub struct Home` with `pub fn load(file: Option<PathBuf>) -> Self`, `pub fn folder(&self) -> Option<PathBuf>`, `pub fn set_folder(&mut self, folder: Option<PathBuf>) -> Result<(), String>` (stores atomically like `recent.rs`; `None` means recent files), `pub fn view(&mut self, listing: Listing) -> HomeView`, `pub fn path_of(&self, id: u32) -> Option<PathBuf>`.
  - Ids: one per path for the whole session (the same path always gets the same id, so the UI's cover cache hits across Home shows). Past `MAX_HOME_IDS` the table clears and numbering continues, so old ids miss instead of naming another file.
  - Stored folder rules (as `recent.rs`): absolute, at most 4096 bytes, no NUL, file over `MAX_STORE_BYTES` or wrong version is ignored.
- Produces (`recent.rs`): `pub fn paths(&self) -> Vec<PathBuf>` (newest first), `pub fn remove_path(&mut self, path: &Path) -> bool`.

- [ ] **Step 1: Failing tests** in `home/tests.rs` (temp dirs via `tempfile` if already a dev-dependency, otherwise `std::env::temp_dir()` plus a unique name, as `commands/tests.rs` does):

```rust
#[test] fn list_folder_lists_pdfs_directly_inside_newest_first() {
    // a.pdf (older), B.PDF (newer), notes.txt, sub/c.pdf
    let names: Vec<_> = list_folder(&dir).unwrap().iter().map(|(p, _)| file_name(p)).collect();
    assert_eq!(names, ["B.PDF", "a.pdf"]);
}
#[test] fn list_folder_caps_the_list() { /* 505 pdfs */ assert_eq!(list_folder(&dir).unwrap().len(), HOME_FOLDER_CAP); }
#[test] fn list_folder_fails_on_a_missing_folder() { assert!(list_folder(&dir.join("gone")).is_err()); }
#[test] fn stamp_changes_when_the_file_is_rewritten() {
    let a = stamp(&f); std::fs::write(&f, b"%PDF-1.7 longer").unwrap();
    assert_ne!(stamp(&f), a); assert_eq!(stamp(&dir.join("gone.pdf")), "");
}
#[test] fn the_same_path_keeps_its_id_across_views() {
    let mut h = Home::load(None);
    let v1 = h.view(Listing::Files(vec![(p1.clone(), "1".into()), (p2.clone(), "2".into())]));
    let v2 = h.view(Listing::Files(vec![(p2.clone(), "3".into())]));
    assert_eq!(v2.items[0].id, v1.items[1].id);
    assert_eq!(v2.items[0].stamp, "3");
    assert_eq!(h.path_of(v1.items[0].id), Some(p1));
    assert_eq!(h.path_of(999_999), None);
}
#[test] fn views_say_source_state_and_folder_name_never_a_path() {
    let mut h = Home::load(None);
    assert_eq!(h.view(Listing::RecentOff), HomeView { source: HomeSource::Recent, folder_name: None, state: HomeState::Off, items: vec![] });
    h.set_folder(Some(dir.join("Invoices"))).unwrap();
    let v = h.view(Listing::Missing);
    assert_eq!((v.source, v.state, v.folder_name.as_deref()), (HomeSource::Folder, HomeState::Missing, Some("Invoices")));
    let json = serde_json::to_string(&h.view(Listing::Files(vec![(dir.join("Invoices/x.pdf"), "s".into())]))).unwrap();
    assert!(!json.contains(&*dir.to_string_lossy()));   // names only
    assert!(json.contains("\"fileName\":\"x.pdf\"") && json.contains("\"folderName\":\"Invoices\""));
}
#[test] fn the_folder_survives_a_reload_and_a_bad_store_is_ignored() {
    let file = dir.join("home.json");
    Home::load(Some(file.clone())).set_folder(Some(folder.clone())).unwrap();
    assert_eq!(Home::load(Some(file.clone())).folder(), Some(folder));
    std::fs::write(&file, br#"{"v":1,"folder":"relative/path"}"#).unwrap();
    assert_eq!(Home::load(Some(file.clone())).folder(), None);
    std::fs::write(&file, b"not json").unwrap();
    assert_eq!(Home::load(Some(file)).folder(), None);
}
#[test] fn ids_reset_past_the_cap_without_reusing_numbers() { /* MAX_HOME_IDS + 1 paths: the first path's old id now misses, its new id is larger */ }
```

In `recent/tests.rs`: `paths_are_newest_first` (record a then b → `[b, a]`), `remove_path_takes_one_entry_off` (true, then false for a path not on the list).

- [ ] **Step 2:** `cargo test --manifest-path src-tauri/Cargo.toml home::` and `recent::`: FAIL (module missing).
- [ ] **Step 3:** Implement `home.rs` to the interfaces, and the two `Recent` methods. Stored JSON: `{ "v": 1, "folder": "<path>" | null }`. `view` takes `source` from `self.folder` (Folder when set), `folder_name` from its last part.
- [ ] **Step 4:** Same commands: PASS.

### Task 2: Pool: read-render-drop covers and one held file

**Files:**
- Modify: `src-tauri/src/host.rs`, `src-tauri/src/host/tests.rs` (macOS only, real worker binary), `src-tauri/tests/worker_process.rs`

**Interfaces:**
- Consumes: `Request::{Open, Render, Close}`, `ImageFormat::Jpeg`, `NEEDS_PASSWORD`.
- Produces (`host.rs`):
  - `pub enum Lane { Interactive, Background, Thumb(usize) }`: `Thumb(i)` locks thumbnail worker `workers[1 + i % (len - 1)]`. `call` counts renders on any non-interactive lane toward `RECYCLE_AFTER_RENDERS`.
  - `pub const HOLD_IDLE: Duration = Duration::from_secs(15);`
  - `pub async fn cover(&self, bytes: Vec<u8>, page_index: i32, width: i32) -> Result<(usize, Vec<u8>), String>`: takes a fresh `DocId` from `next_doc` (never registered in `docs`), locks one background slot, sends `Open` with the bytes as payload, `Render` (JPEG, rotation 0, no edits or watermark), then `Close`, and returns `(page count, image)`. `Close` is sent whenever `Open` succeeded, also when `Render` errs; a transport failure retires the slot as `exchange` already does. The bytes are dropped when it returns.
  - Held file: field `held: tokio::sync::Mutex<Option<Held>>`, `struct Held { source: u32, doc: DocId, pages: usize, worker: usize, last_used: Instant }`.
  - `pub async fn holds(&self, source: u32) -> bool`
  - `pub async fn hold(&self, source: u32, bytes: Vec<u8>) -> Result<usize, String>`: releases any other held file, registers the bytes in `docs` under a new id (no password, so a protected file fails with `NEEDS_PASSWORD` and leaves nothing behind), picks a worker index from `next_bg`, loads it there through `Lane::Thumb(worker)`, returns the page count.
  - `pub async fn render_held(&self, source: u32, page_index: i32, width: i32) -> Result<(usize, Vec<u8>), String>`: `call(Lane::Thumb(held.worker), Render{..}, RENDER_TIMEOUT)` (so a recycled or crashed worker reloads from `docs`); `Err("Not held")` when `source` isn't the held one; touches `last_used`.
  - `pub async fn release_hold(&self)` (closes the held doc through `close`), `pub async fn release_stale_hold(&self, idle: Duration)`.

- [ ] **Step 1: Failing tests** in `host/tests.rs` (add a hand-written 3-page PDF builder like `worker_process.rs`'s `sample_pdf`):

```rust
#[tokio::test] async fn a_cover_renders_one_page_and_leaves_nothing_loaded() {
    let pool = pool();
    let (pages, jpeg) = pool.cover(three_pages(), 1, 170).await.unwrap();
    assert_eq!(pages, 3); assert!(jpeg.starts_with(&[0xFF, 0xD8, 0xFF]));
    assert!(pool.docs.read().unwrap().is_empty());
    for w in &pool.workers[1..] { assert!(w.lock().await.loaded.is_empty()); }
    assert!(pool.workers[0].lock().await.proc.is_none()); // worker 0 never started
}
#[tokio::test] async fn a_bad_cover_fails_and_the_next_one_renders() {
    let pool = pool();
    assert!(pool.cover(b"%PDF-1.7\ngarbage".to_vec(), 0, 170).await.is_err());
    assert!(pool.cover(three_pages(), 9, 170).await.is_err()); // past the last page: closed anyway
    assert_eq!(pool.cover(three_pages(), 0, 170).await.unwrap().0, 3);
}
#[tokio::test] async fn a_protected_file_says_so() {
    assert_eq!(pool().cover(protected(), 0, 170).await.unwrap_err(), NEEDS_PASSWORD);
}
#[tokio::test] async fn one_file_is_held_at_a_time() {
    let pool = pool();
    assert_eq!(pool.hold(1, three_pages()).await.unwrap(), 3);
    assert!(pool.holds(1).await);
    assert_eq!(pool.render_held(1, 2, 170).await.unwrap().0, 3);
    pool.hold(2, three_pages()).await.unwrap();
    assert!(!pool.holds(1).await && pool.holds(2).await);
    assert_eq!(pool.docs.read().unwrap().len(), 1);
    assert!(pool.render_held(1, 0, 170).await.is_err());
    pool.release_stale_hold(Duration::from_secs(60)).await; assert!(pool.holds(2).await);
    pool.release_stale_hold(Duration::ZERO).await;          assert!(!pool.holds(2).await);
    assert!(pool.docs.read().unwrap().is_empty());
}
```

In `worker_process.rs`: `a_closed_document_is_forgotten`: `open` doc 900 with `sample_pdf()`, `render` it, `close`, then `render` 900 errs, and `open` 900 again succeeds (the cover cycle the host runs).

- [ ] **Step 2:** `cargo build --manifest-path src-tauri/Cargo.toml && cargo test --manifest-path src-tauri/Cargo.toml host::tests` and `--test worker_process a_closed_document`: host tests FAIL to compile; the worker test may already pass (it pins behaviour the host now relies on).
- [ ] **Step 3:** Implement to the interfaces.
- [ ] **Step 4:** Same commands: PASS. Also `cargo test --manifest-path src-tauri/Cargo.toml` (whole Rust suite, since `Lane` changed): PASS.

### Task 3: Commands, dev hook and wiring

**Files:**
- Modify: `src-tauri/src/commands.rs`, `src-tauri/src/commands/tests.rs`, `src-tauri/src/lib.rs`

**Interfaces:**
- Consumes: Task 1 (`Home`, `Listing`, `list_folder`, `stamped`, `HomeView`), Task 2 (`Pool::{cover, holds, hold, render_held, release_hold, release_stale_hold}`, `HOLD_IDLE`), existing `read_pdf`, `open_path`, `OpenOutcome::failed`, `change_recent`.
- Produces:
  - `AppState::new(pool, recent_file: Option<PathBuf>, home_file: Option<PathBuf>)`; fields `home: Mutex<Home>`, `cover_reads: tokio::sync::Semaphore` (`COVER_READS = 2` permits, held across read and render).
  - `pub(crate) async fn home_view(&self) -> HomeView`: under the lock take the folder (or the recent paths and whether recent is on), list or stamp in `spawn_blocking`, then `home.view(listing)`. A folder that can't be read gives `Listing::Missing`.
  - Tauri commands (all registered in `lib.rs`):
    - `list_home() -> HomeView`
    - `set_home_recent() -> HomeView` (folder off; a failed store write is logged, like recent)
    - `choose_home_folder(app) -> Option<HomeView>`: native `app.dialog().file().pick_folder(..)`; cancel gives `None`; a pick stores the canonical folder and returns the new view. Debug builds: `NOVAPDF_DEV_PICK_FOLDER` names a text file read on every call; its first non-empty line is the folder, an empty file means cancel.
    - `open_home(id: u32) -> OpenOutcome`: unknown id → `failed("", "It's no longer on Home.")`; `NotFound` → `change_recent(|r| r.remove_path(&path))` and `failed(name, "It was moved or deleted")`; else `open_path`.
    - `render_cover(args: CoverArgs) -> Result<Response, String>` with `#[serde(rename_all = "camelCase")] pub struct CoverArgs { id: u32, page_index: i32, width: i32, hold: bool }`. `hold`: if `!pool.holds(id)` read and `pool.hold`, then `render_held`; else take a `cover_reads` permit, read, `pool.cover`. Errors pass through as strings (`NEEDS_PASSWORD` unchanged, so the UI can tell a locked file).
    - `release_cover_hold()`.
  - `pub fn check_cover_args(a: &CoverArgs) -> Result<(), String>`: `page_index >= 0`, `16 <= width <= 1200`.
  - `pub fn cover_reply(pages: usize, image: Vec<u8>) -> Result<Vec<u8>, String>`: image must start `FF D8 FF` else `"The PDF engine returned an invalid image."`; reply is `[pages as u32 LE][image]`.
  - `lib.rs`: `fn home_file(app) -> Option<PathBuf>` (`data_dir(app)` + `home.json`); the 10 s tick also runs `pool.release_stale_hold(HOLD_IDLE).await`.

- [ ] **Step 1: Failing tests** in `commands/tests.rs` (an `AppState` with `Pool::new(None)` never spawns a worker for these):

```rust
#[test] fn cover_args_are_bounded() {
    assert!(check_cover_args(&args(0, 170)).is_ok());
    assert!(check_cover_args(&args(-1, 170)).is_err());
    assert!(check_cover_args(&args(0, 15)).is_err() && check_cover_args(&args(0, 1201)).is_err());
}
#[test] fn cover_reply_prefixes_the_page_count_and_checks_the_image() {
    assert_eq!(cover_reply(7, vec![0xFF, 0xD8, 0xFF, 1]).unwrap(), [7, 0, 0, 0, 0xFF, 0xD8, 0xFF, 1]);
    assert!(cover_reply(1, b"\x89PNG\r\n\x1a\n".to_vec()).is_err());
}
#[tokio::test] async fn home_lists_recent_files_then_a_folder_then_says_it_is_missing() {
    let state = state_with(tmp);              // recent: a.pdf recorded; recent and home stores in tmp
    let v = state.home_view().await;
    assert_eq!((v.source, v.state, v.items.len()), (HomeSource::Recent, HomeState::Ok, 1));
    state.home.lock().unwrap().set_folder(Some(folder.clone())).unwrap();   // b.pdf inside
    assert_eq!(state.home_view().await.items[0].file_name, "b.pdf");
    std::fs::remove_dir_all(&folder).unwrap();
    assert_eq!(state.home_view().await.state, HomeState::Missing);
}
#[tokio::test] async fn home_with_recent_files_off_is_off() { /* set_enabled(false) → state Off, no items */ }
#[tokio::test] async fn opening_a_moved_recent_file_from_home_takes_it_off_the_list() {
    // id from home_view, then delete the file: open_home-equivalent helper returns the error and recent_view() no longer lists it
}
```

Put `open_home`'s body in `pub(crate) async fn open_home_entry(state: &AppState, id: u32) -> OpenOutcome` so the test calls it without a `State`.

- [ ] **Step 2:** `cargo test --manifest-path src-tauri/Cargo.toml commands::`: FAIL.
- [ ] **Step 3:** Implement; update the existing `AppState::new` callers (`lib.rs`, tests).
- [ ] **Step 4:** `cargo test --manifest-path src-tauri/Cargo.toml`: PASS. `npm run coverage:rust`: PASS at the current threshold (raise it if the new code lifted the total).

### Task 4: macOS View menu: Home

**Files:**
- Modify: `src-tauri/src/menu.rs`, `src-tauri/src/menu/tests.rs`

**Interfaces:**
- Produces: `View::Home` (serde `"home"`); `const SHOW_HOME: &str = "view.home"`; `MenuAction::ShowHome` (serialises `{"action":"showHome"}`); `view_menu` puts `Check { id: "view.home", text: "Home", enabled: !modal, checked: view == Some(View::Home) }` first, then a separator, then Edit Document and Organize Pages (still `!modal && has_tab`), separator, Full Screen.

- [ ] **Step 1: Failing tests:** update `view_menu_checks_the_view_on_screen`:

```rust
assert_eq!(lines(&view_menu(&MenuState { view: Some(View::Home), ..READY })),
    ["✓ Home [view.home]", "---", "Edit Document [view.doc]", "Organize Pages [view.grid]", "---", "(full screen)"]);
assert_eq!(lines(&view_menu(&MenuState::default())),
    ["Home [view.home]", "---", "Edit Document [view.doc] off", "Organize Pages [view.grid] off", "---", "(full screen)"]);
```

Plus in `menu_ids_map_to_ui_actions`: `action_for("view.home") == Some(MenuAction::ShowHome)`; in `actions_serialize_as_the_ui_reads_them`: `{"action":"showHome"}`; in `state_parses_as_the_ui_sends_it_and_reports_changes`: `"view":"home"` parses to `Some(View::Home)`. `a_dialog_turns_every_item_off` covers Home through the loop.
- [ ] **Step 2:** `cargo test --manifest-path src-tauri/Cargo.toml menu::`: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Same command: PASS.

### Task 5: UI types and api

**Files:**
- Modify: `src/lib/types.ts`, `src/lib/api.ts`, `src/lib/api.test.ts`

**Interfaces:**
- Produces (`types.ts`):
  - `export interface HomeItem { id: number; fileName: string; stamp: string }`
  - `export interface HomeView { source: "recent" | "folder"; folderName: string | null; state: "ok" | "off" | "missing"; items: HomeItem[] }`
  - `MenuState.view: "home" | "doc" | "grid" | null`; `MenuAction` gains `"showHome"`.
  - `export const NEEDS_PASSWORD = "This PDF is protected with a password.";` (the Rust constant's text; a comment says they must match).
- Produces (`api.ts`):
  - `export interface CoverRequest { id: number; stamp: string; pageIndex: number; width: number; hold: boolean }`
  - `listHome: () => invoke<HomeView>("list_home")`, `setHomeRecent: () => invoke<HomeView>("set_home_recent")`, `chooseHomeFolder: () => invoke<HomeView | null>("choose_home_folder")`, `openHome: (id: number) => invoke<OpenOutcome>("open_home", { id })`, `releaseCoverHold: () => invoke<void>("release_cover_hold")`.
  - `renderCover(req: CoverRequest): Promise<{ blob: Blob; pages: number }>`: invokes `render_cover` with `{ args: { id, pageIndex, width, hold } }` (no `stamp`); reads the first 4 bytes as a little-endian u32 page count; the rest is an `image/jpeg` Blob.

- [ ] **Step 1: Failing tests** in `api.test.ts`: extend "passes command names and argument names the Rust side expects" with the five new calls; add

```ts
it("renderCover reads the page count before the image", async () => {
  tauriMock.handle("render_cover", () => new Uint8Array([7, 0, 0, 0, 0xff, 0xd8, 0xff, 1]).buffer);
  const { blob, pages } = await api.renderCover({ id: 3, stamp: "s", pageIndex: 0, width: 180, hold: false });
  expect(pages).toBe(7);
  expect(blob.type).toBe("image/jpeg");
  expect(blob.size).toBe(4);
  expect(tauriMock.calls("render_cover")[0]).toEqual({ args: { id: 3, pageIndex: 0, width: 180, hold: false } });
});
```

- [ ] **Step 2:** `npx vitest run src/lib/api.test.ts`: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Same command: PASS; `npm run typecheck`: PASS.

### Task 6: renderCache: a ranked cover lane on the thumbnail budget

**Files:**
- Modify: `src/lib/renderCache.ts`, `src/lib/renderCache.test.ts`

**Interfaces:**
- Consumes: `api.renderCover`, `CoverRequest`, `NEEDS_PASSWORD`.
- Produces:
  - `export type Cover = { url: string; pages: number } | { locked: true }`
  - `export function coverKey(req: CoverRequest): string`: hash of `{ id, stamp, pageIndex, width }` with a `"c"` prefix (never equal to a `renderKey`); `hold` is left out.
  - `export function cachedCover(req: CoverRequest): Cover | undefined`
  - `export function requestCover(req: CoverRequest, signal?: AbortSignal, rank?: Rank): Promise<Cover>`
  - `export const COVER_RANK = { shown: 0, preload: 1 } as const`
  - `CONCURRENCY.cover = 2`. Covers queue in their own lane, picked by rank like page views (lowest first, oldest among equals); results are stored as kind `"thumb"` (the thumbnail budget and eviction), with `pages` kept on the entry. A `NEEDS_PASSWORD` rejection resolves `{ locked: true }` and is remembered by key (a `Set` capped at `BUDGET.thumb.entries`), so the next `cachedCover` answers without asking Rust. Other errors reject and are not cached. Aborted queued jobs reject with `AbortError`, as thumbnails do.

- [ ] **Step 1: Failing tests** (a `manualCovers()` backend like `manualBackend`, answering `render_cover` with `[pages LE][jpeg]`):

```ts
describe("requestCover", () => {
  it("caches a cover with its page count", ...);       // 2nd request: no backend call; cachedCover(req) → { url, pages: 3 }
  it("a new stamp is a new cover", ...);               // same id/page/width, stamp "2" → backend called again
  it("sends at most two at once and runs on-screen covers before preloads", ...);
      // queue 3 preloads (rank 1) then 1 shown (rank 0) while 2 are in flight; release one → the shown one starts next
  it("remembers a locked file without asking again", ...); // reject NEEDS_PASSWORD → { locked: true }; cachedCover → { locked: true }; 1 call
  it("does not cache other errors", ...);
  it("drops covers aborted before they start", ...);
  it("shares the thumbnail budget", ...);              // fill with covers past BUDGET.thumb.entries → oldest cover's URL revoked
});
```

- [ ] **Step 2:** `npx vitest run src/lib/renderCache.test.ts`: FAIL.
- [ ] **Step 3:** Implement. Keep `requestRender` and its tests unchanged; give `Job` a way to run either backend call (builder's choice), and keep the file at its coverage gate.
- [ ] **Step 4:** Same command: PASS.

### Task 7: `coverHold.ts`: one card holds a file, and lets go late

**Files:**
- Create: `src/lib/coverHold.ts`, `src/lib/coverHold.test.ts`

**Interfaces:**
- Consumes: `api.releaseCoverHold`.
- Produces:
  - `export const HOLD_LINGER_MS = 3000;`
  - `export function takeHold(id: number): void`: this card's file is the held one now; cancels any pending let-go.
  - `export function letGo(id: number): void`: after `HOLD_LINGER_MS`, if `id` still holds, calls `api.releaseCoverHold()` once and clears.
  - `export function releaseNow(): void`: Home hid; releases at once if anything is held.
  - `export function holder(): number | null` (for tests and the card's `hold` flag).

- [ ] **Step 1: Failing tests** with `vi.useFakeTimers()` and a `release_cover_hold` handler:

```ts
it("lets go after the linger", ...);          // takeHold(1); letGo(1); advance 2999 → 0 calls; advance 1 → 1 call; holder() null
it("taking it back cancels the let-go", ...); // takeHold(1); letGo(1); takeHold(1); advance 5000 → 0 calls
it("another card's hold isn't dropped by a late let-go", ...); // takeHold(1); letGo(1); takeHold(2); advance 5000 → 0 calls; holder() 2
it("releaseNow releases once, and only when something is held", ...);
```

- [ ] **Step 2:** `npx vitest run src/lib/coverHold.test.ts`: FAIL.
- [ ] **Step 3:** Implement (module state, like `renderCache`).
- [ ] **Step 4:** Same command: PASS.

### Task 8: The Home page and its cards

**Files:**
- Create: `src/components/Home.tsx`, `src/components/Home.test.tsx`
- Modify: `src/components/nova/Icon.tsx` (`home_recent: ListClock`, `home_folder: Folder`), `src/components/PageGrid.tsx` (export `renderWidth`)

**Interfaces:**
- Consumes: `HomeView`, `HomeItem`, `requestCover`, `cachedCover`, `COVER_RANK`, `takeHold`, `letGo`, `releaseNow`, `holder`, `useVisible`, `tipIfCut`, `renderWidth`, `BUTTON`. `plural` is a local one-liner in `App.tsx` and `FileWatermarks.tsx`; copy it into `Home.tsx` the same way.
- Produces:
  - `export const COVER_W = 170; export const COVER_H = 220;`
  - `export function Home(props: { view: HomeView | null; onOpen: (item: HomeItem) => void; onChooseFolder: () => void })`. Calls `releaseNow()` on unmount.
  - Layout: `home h-full overflow-y-auto bg-content p-5 flex flex-wrap content-start items-start gap-3`, `role="list"`, `aria-label="Home"`; each card a `role="listitem"` wrapper `group/card relative` of width `COVER_W`.
  - Card: Organize's look (`rounded-lg bg-toolbar overflow-hidden`, edge `ring-1 ring-inset ring-line group-hover/card:ring-line-strong`), a `bg-content` well `COVER_H` tall with the page `object-contain`; caption `border-t border-line px-2.5 py-2 flex items-baseline gap-2`: the name `text-[11px] font-semibold text-fg truncate` with `onPointerOver={tipIfCut}`, then at the right at Meta rank (`text-[10px] font-medium text-fg-secondary`) `plural(pages, "page")` on page 1, `"2 / 7"` while flipped, nothing until the count is known or when locked.
  - The card body is `role="button"`, `tabIndex={0}`, `aria-label={fileName}`: click or Enter opens (`onOpen(item)`); Left/Right flip and `preventDefault` + `stopPropagation`. The arrows are siblings over the well, not inside the button: `aria-label="Previous page"` / `"Next page"`, `tabIndex={-1}`, `absolute top-1/2 -translate-y-1/2 left-2|right-2 z-[2] w-6 h-6 rounded-full bg-toolbar border border-line-strong` with a 14px `chevron_left`/`chevron_right`, `invisible group-hover/card:visible`, `disabled` (`text-fg-disabled`) at the ends, rendered only when `pages > 1`; `onClick` stops propagation.
  - Cover states: blank well while rendering; `file_x` 20px `role="img"` `aria-label="Couldn't render"` `data-tip="Couldn't render"`; locked: `lock` 20px `role="img"` `aria-label="Protected"` `data-tip="Protected"` (no arrows, click still opens).
  - Requests: page 1 when `useVisible` says so, `hold: false`, rank `COVER_RANK.shown`. Pointer enter on a multi-page card: `takeHold(id)` and preload the next page (`hold: true`, rank `preload`). A flip to page p: request p (`hold: true`, rank `shown`) and preload p-1 and p+1 when in range. Preloads share one `AbortController` per card, aborted on pointer leave and unmount; pointer leave also calls `letGo(id)`. The flipped page stays until Home unmounts.
  - Empty states (Lumia's, centred: 24px `fg-tertiary` icon, `mb-2`, then `text-xs font-medium text-fg-secondary`):
    - recent, no items: `home_recent`, "No recent files"
    - recent, `state: "off"`: same, plus a `text-[10px]` line "Recent files are off in Settings"
    - folder, no items: `home_folder`, "No PDFs in this folder"
    - folder, `state: "missing"`: `home_folder`, "Can't find this folder", a `text-[10px]` line with `folderName`, then `BUTTON` "Choose folder…" (`mt-2`) calling `onChooseFolder`
    - `view === null`: render nothing (the list is loading).

- [ ] **Step 1: Failing tests** in `Home.test.tsx` (`render_cover` handler answering `[pages LE][JPEG_BYTES]` per id; IntersectionObserver from `src/test/setup.ts`, triggering visibility the way `PageGrid.visibility.test.tsx` does):

```ts
it("a card per file with its cover, name and page count", ...);
    // items a.pdf (3 pages), b.pdf (1): two listitems; img src set; "3 pages" / "1 page"; render_cover args { id, pageIndex: 0, hold: false }
it("a click or Enter opens the file", ...);           // onOpen called with the item
it("the arrows flip on the card and never open it", ...);
    // hover a.pdf → render_cover for pageIndex 1 with hold: true (preload); click "Next page" → caption "2 / 3", onOpen not called;
    // preloads for pageIndex 0 and 2 requested; "Previous page" disabled on page 1, "Next page" disabled on page 3
it("Left and Right flip a focused card and don't reach the window", ...);
    // window keydown spy: not called for ArrowRight on the card; caption "2 / 3"
it("a one-page file has no arrows", ...);
it("a protected file shows the lock card and still opens", ...); // render_cover rejects NEEDS_PASSWORD → img "Protected"; click → onOpen
it("one broken file gets the failed card and the others still draw", ...);
it("leaving the card lets go of the file after the linger", ...); // fake timers: release_cover_hold after 3000 ms
it("unmounting releases the held file at once", ...);
it("empty states: no recent files, recent files off, empty folder", ...);
it("a missing folder offers Choose folder…", ...);    // text "Can't find this folder", "Invoices"; click button → onChooseFolder
```

- [ ] **Step 2:** `npx vitest run src/components/Home.test.tsx`: FAIL.
- [ ] **Step 3:** Implement; add the two icons; export `renderWidth`. `EmptyWindow` stays until Task 11 (App still renders it).
- [ ] **Step 4:** Same command: PASS; `npx vitest run src/components/PageGrid.test.tsx`: PASS.

### Task 9: Tab bar: the Home button

**Files:**
- Modify: `src/components/TabBar.tsx`, `src/components/TabBar.test.tsx`

**Interfaces:**
- Produces: `TabBar` props gain `homeShown: boolean`, `homeSource: "recent" | "folder"`, `onHome: () => void`. `DocTab` gets `onScreen` beside `active`: `active` keeps `aria-selected`, `tabIndex` and `text-fg`; the on strip and the reserved end slot follow `onScreen` (`active && !homeShown`).
- Home button, first in the bar, before the strip: `button` `aria-label="Home"` `data-tip="Home"`, `aria-pressed={homeShown}`, classes `home-button group/on relative w-7 h-7 inline-flex items-center justify-center rounded-md bg-elevated border border-line flex-shrink-0 text-fg-secondary hover:bg-elevated-hover hover:text-fg` (`text-fg` while shown), 16px icon `home_recent` or `home_folder` by `homeSource`, `<OnStrip rounded="rounded-[5px]" />` while shown.
- `TAB_MAX_W = 246 - 10 - 28 - 8` (200): the first tab still ends at 246px after the bar's padding, the 28px Home button and the 8px gap.

- [ ] **Step 1: Failing tests:** replace the "No Library button" lines with:

```ts
const home = screen.getByRole("button", { name: "Home" });
expect(home.parentElement!.firstElementChild).toBe(home);         // first in the bar
expect(home.compareDocumentPosition(tabs[0]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
expect(tabs[0]).toHaveStyle({ maxWidth: "200px" });
await userEvent.click(home); expect(h.onHome).toHaveBeenCalled();
```

New tests: "while Home shows, the button has the on strip and the tab in front keeps aria-selected without it" (`homeShown` → `home` has `.bg-accent` strip, `aria-pressed="true"`; front tab `aria-selected="true"` and no `.bg-accent`); "the Home icon follows the source" (`homeSource="folder"` renders a different svg than `"recent"`: check the lucide class, `lucide-folder` vs `lucide-list-clock`). Update `handlers()` with `onHome`.
- [ ] **Step 2:** `npx vitest run src/components/TabBar.test.tsx`: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Same command: PASS.

### Task 10: Settings › General: "Home shows"

**Files:**
- Modify: `src/components/Settings.tsx`, `src/components/Settings.test.tsx`

**Interfaces:**
- Produces: `SettingsProps` gain `homeSource: "recent" | "folder"`, `homeFolder: string | null`, `onHomeRecent(): void`, `onChooseHomeFolder(): void`.
- After "Remember recent files", a `Row label="Home shows" description="Recent files, or every PDF in a folder"` with `Segmented` options `[{ key: "recent", label: "Recent files" }, { key: "folder", label: "A folder" }]`, value `homeSource`. Picking "A folder" calls `onChooseHomeFolder` (the segment moves only when the dialog returns a folder, because the value comes from props); picking "Recent files" calls `onHomeRecent`. With a folder set, a further `Row label={homeFolder}` with `BUTTON` "Choose…" calling `onChooseHomeFolder`.

- [ ] **Step 1: Failing tests:** "Home shows: recent files or a folder" (recent: no "Choose…"; click "A folder" → `onChooseHomeFolder`; rerender with `homeSource="folder" homeFolder="Invoices"` → row "Invoices" and "Choose…" calls `onChooseHomeFolder`; click "Recent files" → `onHomeRecent`). Update the existing props helper with the four new props.
- [ ] **Step 2:** `npx vitest run src/components/Settings.test.tsx`: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Same command: PASS.

### Task 11: App: Home over the tab in front

**Files:**
- Modify: `src/App.tsx`, `src/App.test.tsx`, `src/components/Shell.tsx` and `src/components/Shell.test.tsx` (delete `EmptyWindow` and its test)

**Interfaces:**
- Consumes: Tasks 5, 8, 9, 10 (`Home`, `api.listHome/openHome/chooseHomeFolder/setHomeRecent`, TabBar and Settings props, `MenuAction "showHome"`).
- Produces (inside `App`):
  - `const [homeOpen, setHomeOpen] = useState(false); const [home, setHome] = useState<HomeView | null>(null);`
  - `const homeShown = !settingsOpen && (homeOpen || !tab);`
  - `refreshHome()` = `api.listHome().then(setHome, () => {})`: on mount, whenever `homeShown` turns true, and after `addOutcomes` (next to `refreshRecent`).
  - `showHome()`: `setSettingsOpen(false); setHomeOpen(true)`.
  - `activateTab(id)` also `setHomeOpen(false)`; the Ctrl+Tab key and the next/previous tab commands go through it. `addOutcomes` sets `homeOpen` false when anything opened. `navigate(target)` sets `homeOpen` false before its `target === section` early return, so picking the current view in the top bar leaves Home.
  - `openHome(item)`: as `openRecent` (progress toast, `busy`), with `api.openHome(item.id)` and `item.fileName` as the fallback name.
  - Open mode `"tabs" | "merge" | "mergeNew"`: `openFiles("merge")` while `homeShown` uses `"mergeNew"`, which always dispatches `openMerged` (a new tab), also for files that wait for a password (the mode is stored in `locked`).
  - While `homeShown`: `<Home view={home} onOpen={openHome} onChooseFolder={chooseHomeFolder} />` in `<main>` instead of the document view or Organize; Undo, Redo (keys and commands), Find (Mod+F and the command), Go to page, zoom, the Organize keys and rotate/delete commands are off (in `onKey`, return after the tab/Mod keys when `homeShown`, as for Settings; `inView` and `inGrid` include `!homeShown`); Save as, Close tab, Watermark still act on the tab in front.
  - Command `{ id: "home", title: "Show Home", description: "Your recent files as covers" | "The PDFs in <folderName>", icon: home_recent | home_folder, run: homeShown ? undefined : showHome }`; the "add" command's description is "Combine files into one new tab" while `homeShown`; `settingsAbout.general` becomes "Sanitize on save, recent files and Home".
  - Menu: `menuView = settingsOpen ? null : homeShown ? "home" : hasTab ? section : null`; `case "showHome": showHome()`.
  - `chooseHomeFolder()`: `api.chooseHomeFolder().then((v) => v && setHome(v), (e) => sayError("Couldn't choose the folder", e))`; Settings `onHomeRecent`: `api.setHomeRecent().then(setHome, …)`. TabBar gets `homeShown`, `homeSource={home?.source ?? "recent"}`, `onHome={showHome}`.

- [ ] **Step 1: Failing tests** in `App.test.tsx`. In `backend()` add `list_home` (derived from `recentList`: `{ source: "recent", folderName: null, state: recentList.enabled ? "ok" : "off", items: recentList.items.map((r) => ({ id: r.id, fileName: r.fileName, stamp: "1" })) }`), `render_cover` (`[1,0,0,0, ...JPEG_BYTES]`), `release_cover_hold`, `open_home`. The `emptyWindow` helper becomes `homeEmpty = () => screen.queryByText("No recent files")`; update "starts with the empty window" to expect a.pdf's card on Home. New tests in a `describe("App: Home")`:

```ts
it("shows Home with no tab, and again when the last tab closes", ...);
it("the Home button shows Home over the tab in front; a tab click goes back", ...);
    // open report.pdf; click Home → list "Home" visible, front tab aria-selected, set_menu_state last view "home"; click tab → document view
it("a card opens its file in a tab and leaves Home", ...); // open_home called with id; tab appears; Home gone
it("page-only commands are off on Home; Save as and Close tab still work", ...);
    // palette: no "Undo", "Find in document", "Zoom in", "Go to page…"; has "Save as…", "Close tab"; Mod+Z dispatches nothing (no undo of a prior edit)
it("Merge from Home makes a new tab", ...);              // one tab open, Home shown, Mod+Shift+O → two tabs, first tab's pages unchanged
it("the menu's Home and the Show Home command show Home", ...);
it("Settings › Home shows a folder: Home lists it and the button icon follows", ...);
    // choose_home_folder → folder view; lucide-folder icon in the Home button
it("Edit in the top bar leaves Home even when it is the current view", ...);
```

- [ ] **Step 2:** `npx vitest run src/App.test.tsx -t "Home"`: FAIL.
- [ ] **Step 3:** Implement; render `Home` where `EmptyWindow` was, then delete `EmptyWindow` from `Shell.tsx` and its `describe` from `Shell.test.tsx`.
- [ ] **Step 4:** `npx vitest run src/App.test.tsx`: PASS (the whole file, since `backend()` and the start state changed). Then `npm run typecheck` and `npm run test:coverage`: PASS (raise thresholds only if a number went up).

### Task 12: E2E, dev hook helper and docs

**Files:**
- Create: `e2e/home.spec.ts`
- Modify: `e2e/app.ts` (`NOVAPDF_DEV_PICK_FOLDER`, `pickFolder`), `e2e/open.spec.ts`, `e2e/password.spec.ts`, `e2e/recent.spec.ts` (the "No open documents" checks), `design/STYLEGUIDE.md`, `CLAUDE.md`, `TESTING.md`

**Interfaces:**
- Produces (`e2e/app.ts`): `launchApp` writes `<profile>/folder.txt` (empty) and sets `NOVAPDF_DEV_PICK_FOLDER` to it; `App.pickFolder(dir: string | null): void` writes the folder (or nothing, for cancel). Add `homeCard(page, name)` = `page.getByRole("list", { name: "Home" }).getByRole("button", { name, exact: true })`.

- [ ] **Step 1: Write `e2e/home.spec.ts`** (write; not runnable on macOS):
  - "Home shows recent covers and opens one in a tab": open `sample.pdf` via `pick`, close the tab, Home shows its card with "3 pages" and a loaded `<img>`; hover, click "Next page" → "2 / 3"; click the card → its tab, Home gone.
  - "A home folder lists its PDFs; a broken one gets the failed card and a protected one the lock": temp folder with copies of `sample.pdf`, `protected.pdf`, `not-a.pdf`; Settings › "A folder" with `pickFolder(dir)`; Home lists all three; `not-a.pdf` shows "Couldn't render", `protected.pdf` shows "Protected" and clicking it opens the password dialog.
  - "A home folder that disappears offers Choose folder…": remove the folder, show Home → "Can't find this folder"; `pickFolder(newDir)` + "Choose folder…" lists the new folder.
  - "Home sits over the tab in front": open a file, click Home, the tab is still `aria-selected`, Merge (`pick` second.pdf, Mod+Shift+O) makes a second tab.
- [ ] **Step 2:** Update the three specs: "No open documents" becomes Home's empty state ("No recent files") or, where the test opened files earlier in the same data folder, a Home card check. Check with `npm run typecheck` and the ad-hoc e2e typecheck (expect no output).
- [ ] **Step 3: Docs** (stop-slop on every line):
  - `design/STYLEGUIDE.md` › Tab bar: replace "No Home" with the Home button (28px framed like a tab, on strip while Home shows, `ListClock` or `Folder`, tooltip "Home", the front tab keeps `aria-selected` without its strip) and the 200px tab cap; "No tabs": Home shows. Line 274 (Library gone): Home is back as covers only. Add a Home section: grid, card, flip arrows, lock and failed cards, empty states, the "Home shows" setting.
  - `CLAUDE.md` › Rust host: a `home.rs` bullet (source setting in `home.json`, folder listing, stable ids, names never paths) and a sentence in the `host.rs` bullet on `cover` (read, render, drop on a thumbnail worker) and the one held file (`Lane::Thumb`, `HOLD_IDLE`). Debug hooks: `NOVAPDF_DEV_PICK_FOLDER`.
  - `TESTING.md` › Debug-build hooks: `NOVAPDF_DEV_PICK_FOLDER` (a text file read on every call; first line is the folder, empty means cancel; `app.pickFolder()`), living in `choose_home_folder` in `commands.rs`.
- [ ] **Step 4:** Full local gates: `npm run typecheck`, `npm run test:coverage`, `cargo build --manifest-path src-tauri/Cargo.toml && npm run coverage:rust`: PASS. E2E stays for a Windows run.
