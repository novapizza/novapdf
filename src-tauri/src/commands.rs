//! Tauri commands.
//!
//! Security model for file access: the web UI never supplies a path to read or write.
//! Paths come from native dialogs opened here, or from OS drag-and-drop events and
//! launch command lines (a double-clicked PDF), which Rust records as one-time grants
//! before the UI hears about them. Recently opened files (`recent.rs`) are kept here
//! too, and the UI names one only by an id. A file that needs a password is held the
//! same way: the UI gets an id for it and sends the password with that id. Files on
//! the Home page (`home.rs`) are named by id as well.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::SystemTime;

use serde::{Deserialize, Serialize};
use tauri::ipc::Response;
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;

use crate::home::{Home, HomeView, Listing, list_folder, stamped};
use crate::recent::{Recent, RecentView, now_ms};
use crate::host::{EXTRACT_TIMEOUT, Lane, NOT_HELD, Pool, RENDER_TIMEOUT, SAVE_TIMEOUT, SCAN_TIMEOUT};
use crate::protocol::{
    CompressLevel, Converted, DocId, Encrypt, ImageFormat, MAX_DOCX_BYTES, MAX_IMAGE_BYTES, NEEDS_PASSWORD, WORD_COVER, validate_password, LayoutArgs, LayoutResult, MAX_ANNOT_PAGES, Outline, OutputPage, PageAnnots, PageFields,
    PageEdits, PageInfo, PageText, Request, TextChars, Watermark, WatermarkScan,
};

const MAX_FILE_BYTES: u64 = crate::protocol::MAX_DOC_BYTES;
/// Home covers read from disk at once (each read can be up to `MAX_FILE_BYTES`).
pub const COVER_READS: usize = 2;

pub struct AppState {
    pub pool: Pool,
    grants: Mutex<HashSet<PathBuf>>,
    open_files: Mutex<OpenFiles>,
    /// Files named on a launch's command line, granted and waiting for the UI to take.
    launch: Mutex<Vec<PathBuf>>,
    recent: Mutex<Recent>,
    /// Files waiting for a password, by the id the UI was given.
    locked: Mutex<Locked>,
    /// Called after the recent list changed (the native menu shows it too).
    recent_listener: OnceLock<Box<dyn Fn() + Send + Sync>>,
    /// What the Home page shows, and the ids of its files.
    pub(crate) home: Mutex<Home>,
    /// Bounds the cover reads in memory; a permit is held across read and render.
    pub(crate) cover_reads: tokio::sync::Semaphore,
}

/// How many files may wait for a password at once (the oldest is dropped).
const MAX_LOCKED: usize = 64;

/// Files the user picked that turned out to need a password. Kept so the password can
/// be sent with an id: the UI still never names a path.
#[derive(Default)]
pub(crate) struct Locked {
    next: u32,
    files: Vec<(u32, PathBuf)>,
}

impl Locked {
    pub(crate) fn add(&mut self, path: PathBuf) -> u32 {
        self.next += 1;
        if self.files.len() == MAX_LOCKED {
            self.files.remove(0);
        }
        self.files.push((self.next, path));
        self.next
    }

    pub(crate) fn get(&self, id: u32) -> Option<PathBuf> {
        self.files.iter().find(|(i, _)| *i == id).map(|(_, p)| p.clone())
    }

    pub(crate) fn remove(&mut self, id: u32) {
        self.files.retain(|(i, _)| *i != id);
    }
}

/// The most files one launch (or one drop) may hand the app.
const MAX_OPEN_BATCH: usize = 500;

/// Files macOS asked us to open before `AppState` existed. On a cold launch AppKit
/// sends the "open documents" event (`RunEvent::Opened`) before the app has finished
/// launching, so before Tauri runs `setup`, which is where `AppState` is made. This
/// holder is managed on the builder, so it is there from the first event; `setup`
/// moves what it holds into the launch queue.
#[derive(Default)]
pub struct EarlyLaunch(Mutex<Vec<PathBuf>>);

impl EarlyLaunch {
    /// Keeps files until `setup` takes them, at most `MAX_OPEN_BATCH`.
    pub fn hold(&self, paths: Vec<PathBuf>) {
        let mut held = self.0.lock().unwrap();
        held.extend(paths);
        held.truncate(MAX_OPEN_BATCH);
    }

    /// Hands over everything held, once.
    pub fn take(&self) -> Vec<PathBuf> {
        std::mem::take(&mut *self.0.lock().unwrap())
    }
}

/// The files a launch names on its command line. Windows starts `novapdf.exe "<file>"`
/// when the user opens a PDF that the app is the default for, and a second launch
/// forwards its arguments to the running app. `args[0]` is the program; flags are
/// skipped; relative paths resolve against the launch's working directory.
pub(crate) fn launch_paths<S: AsRef<std::ffi::OsStr>>(args: &[S], cwd: &Path) -> Vec<PathBuf> {
    args.iter()
        .skip(1)
        .map(|a| Path::new(a.as_ref()))
        .filter(|p| !p.as_os_str().is_empty() && !p.to_string_lossy().starts_with('-'))
        .take(MAX_OPEN_BATCH)
        .map(|p| if p.is_absolute() { p.to_path_buf() } else { cwd.join(p) })
        .collect()
}

/// Size and modification time: a file whose stamp changed is opened afresh.
pub(crate) type FileStamp = (u64, Option<SystemTime>);

struct OpenFile {
    stamp: FileStamp,
    doc_id: DocId,
    pages: Vec<PageInfo>,
    /// What the file is: a Word file opened again through Open is turned away, as it
    /// was the first time.
    kind: Kind,
}

/// Files that are open right now, by canonical path. Opening one again hands back
/// the same document (the UI switches to its tab) instead of a second copy in RAM.
#[derive(Default)]
pub(crate) struct OpenFiles(HashMap<PathBuf, OpenFile>);

impl OpenFiles {
    pub(crate) fn lookup(&self, path: &Path, stamp: FileStamp) -> Option<(DocId, Vec<PageInfo>, Kind)> {
        self.0
            .get(path)
            .filter(|f| f.stamp == stamp)
            .map(|f| (f.doc_id, f.pages.clone(), f.kind))
    }

    pub(crate) fn remember(&mut self, path: PathBuf, stamp: FileStamp, doc_id: DocId, pages: Vec<PageInfo>, kind: Kind) {
        self.0.insert(path, OpenFile { stamp, doc_id, pages, kind });
    }

    pub(crate) fn forget(&mut self, doc_id: DocId) {
        self.0.retain(|_, f| f.doc_id != doc_id);
    }

    /// The open files' paths. A file changed on disk since it was opened still counts:
    /// its tab is still open (a save over it changes its stamp, for one).
    pub(crate) fn paths(&self) -> HashSet<PathBuf> {
        self.0.keys().cloned().collect()
    }
}

/// The key and stamp a path is remembered by. `None` when it cannot be read, in
/// which case it is simply opened (and reports its own error).
fn identify(path: &Path) -> Option<(PathBuf, FileStamp)> {
    let key = std::fs::canonicalize(path).ok()?;
    let meta = std::fs::metadata(&key).ok()?;
    Some((key, (meta.len(), meta.modified().ok())))
}

impl AppState {
    /// `recent_file` is where the recent files list is stored and `home_file` where the
    /// Home setting is; `None` keeps it in memory.
    pub fn new(pool: Pool, recent_file: Option<PathBuf>, home_file: Option<PathBuf>) -> Self {
        Self {
            pool,
            grants: Mutex::new(HashSet::new()),
            open_files: Mutex::new(OpenFiles::default()),
            launch: Mutex::new(Vec::new()),
            recent: Mutex::new(Recent::load(recent_file)),
            locked: Mutex::new(Locked::default()),
            recent_listener: OnceLock::new(),
            home: Mutex::new(Home::load(home_file)),
            cover_reads: tokio::sync::Semaphore::new(COVER_READS),
        }
    }

    // ---------- Home ----------

    /// The Home page: the recent files, or the PDFs in the chosen folder. The disk is
    /// read off the async threads; a folder that can't be read shows as missing.
    pub(crate) async fn home_view(&self) -> HomeView {
        let folder = self.home.lock().unwrap().folder();
        let listing = match folder {
            Some(dir) => tokio::task::spawn_blocking(move || {
                list_folder(&dir).map_or(Listing::Missing, Listing::Files)
            })
            .await
            .unwrap_or(Listing::Missing),
            None => {
                let (enabled, paths) = {
                    let r = self.recent.lock().unwrap();
                    (r.view().enabled, r.paths())
                };
                if enabled {
                    tokio::task::spawn_blocking(move || Listing::Files(stamped(paths)))
                        .await
                        .unwrap_or(Listing::Files(Vec::new()))
                } else {
                    Listing::RecentOff
                }
            }
        };
        let open = self.open_files.lock().unwrap().paths();
        self.home.lock().unwrap().view(listing, &open)
    }

    /// Home goes back to the recent files. A failed write is logged, not returned: the
    /// change still applies for this session, like the recent list.
    pub(crate) async fn use_recent_on_home(&self) -> HomeView {
        if let Err(e) = self.home.lock().unwrap().set_folder(None) {
            eprintln!("{e}");
        }
        self.home_view().await
    }

    // ---------- recent files ----------

    pub(crate) fn recent_view(&self) -> RecentView {
        self.recent.lock().unwrap().view()
    }

    /// Sets what runs after each change to the recent list (once, at setup).
    pub fn on_recent_change(&self, f: impl Fn() + Send + Sync + 'static) {
        let _ = self.recent_listener.set(Box::new(f));
    }

    /// Applies a change to the list and stores it. A failed write is not an error for
    /// the caller: the list in memory is still right for this session. The listener
    /// runs after the lock is let go.
    fn change_recent(&self, f: impl FnOnce(&mut Recent) -> bool) {
        let changed = {
            let mut r = self.recent.lock().unwrap();
            let changed = f(&mut r);
            if changed {
                if let Err(e) = r.save() {
                    eprintln!("{e}");
                }
            }
            changed
        };
        if changed {
            if let Some(listener) = self.recent_listener.get() {
                listener();
            }
        }
    }

    /// A file that opened: it goes to the top of the list.
    fn record_open(&self, key: PathBuf) {
        self.change_recent(|r| r.record(key, now_ms()));
    }

    /// The file behind a list entry, if it is still there. A file that was moved or
    /// deleted is taken off the list, and the outcome says so.
    fn recent_target(&self, id: u32) -> Result<PathBuf, OpenOutcome> {
        let found = self.recent.lock().unwrap().path_of(id);
        let Some(path) = found else {
            return Err(OpenOutcome::failed(String::new(), "It's no longer in recent files."));
        };
        if std::fs::metadata(&path).is_err_and(|e| e.kind() == std::io::ErrorKind::NotFound) {
            self.change_recent(|r| r.remove(id));
            return Err(OpenOutcome::failed(
                file_name_of(&path),
                "It was moved or deleted, so it's off the list now",
            ));
        }
        Ok(path)
    }

    /// Grants files named on a launch's command line and queues them for the UI.
    /// The queue, not an event, carries them: at startup the UI is not listening yet.
    /// Returns whether anything was queued.
    pub fn queue_launch(&self, paths: Vec<PathBuf>) -> bool {
        if paths.is_empty() {
            return false;
        }
        self.grant(&paths);
        self.launch.lock().unwrap().extend(paths);
        true
    }

    /// Hands the queued launch files to the UI, once.
    pub(crate) fn take_launch(&self) -> Vec<String> {
        std::mem::take(&mut *self.launch.lock().unwrap())
            .into_iter()
            .map(|p| p.to_string_lossy().into_owned())
            .collect()
    }

    /// Called from the native drag-and-drop handler.
    pub fn grant(&self, paths: &[PathBuf]) {
        let mut g = self.grants.lock().unwrap();
        for p in paths {
            g.insert(p.clone());
        }
    }

    pub(crate) fn take_grant(&self, path: &Path) -> bool {
        self.grants.lock().unwrap().remove(path)
    }

    /// Grants files picked in a dialog (at most `MAX_OPEN_BATCH`) and returns their
    /// paths for the UI to send back, one at a time.
    fn grant_picked(&self, paths: Vec<PathBuf>) -> Vec<String> {
        let paths: Vec<PathBuf> = paths.into_iter().take(MAX_OPEN_BATCH).collect();
        self.grant(&paths);
        paths.iter().map(|p| p.to_string_lossy().into_owned()).collect()
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenedDocument {
    doc_id: DocId,
    file_name: String,
    pages: Vec<PageInfo>,
    /// Opened with a password: a save keeps it.
    protected: bool,
    /// Converted from a Word file: what the conversion reported.
    #[serde(skip_serializing_if = "Option::is_none")]
    converted: Option<Converted>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenOutcome {
    /// Empty when the file isn't known (a stale recent id or password wait); the UI
    /// then names it itself or says "file".
    file_name: String,
    document: Option<OpenedDocument>,
    error: Option<String>,
    /// The file needs a password: send it with this id (`unlock_file`). With `error`
    /// set as well, the password just tried was wrong.
    #[serde(skip_serializing_if = "Option::is_none")]
    locked: Option<u32>,
}

impl OpenOutcome {
    fn failed(file_name: String, error: impl Into<String>) -> Self {
        OpenOutcome { file_name, document: None, error: Some(error.into()), locked: None }
    }
}

fn file_name_of(path: &Path) -> String {
    path.file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "document.pdf".into())
}

/// What a file is, told by its first bytes, never by its name or a MIME type.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) enum Kind {
    Pdf,
    /// A zip, so maybe a Word file: the worker checks the rest.
    Docx,
}

/// How far into a file its type is looked for.
const HEAD: usize = 1024;
const OLE2: &[u8] = &[0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1];
pub(crate) const NOT_SUPPORTED: &str =
    if cfg!(feature = "docx") { "This file isn't a PDF or a Word file." } else { "This file isn't a PDF." };
/// Word wraps a password-protected .docx in the same container (OLE2) as the old
/// .doc format. Neither is supported, so both get one message and no parsing.
pub(crate) const PROTECTED_OR_DOC: &str =
    "This Word file has a password or is in the old .doc format. Remove the password in Word or save it as .docx, then try again.";

/// The type of a file from its first `HEAD` bytes.
pub(crate) fn sniff(head: &[u8]) -> Result<Kind, String> {
    // PDF readers allow junk before the header, so it is looked for, not matched.
    if head.windows(5).any(|w| w == b"%PDF-") {
        return Ok(Kind::Pdf);
    }
    if cfg!(feature = "docx") {
        if head.starts_with(b"PK\x03\x04") {
            return Ok(Kind::Docx);
        }
        if head.starts_with(OLE2) {
            return Err(PROTECTED_OR_DOC.into());
        }
    }
    Err(NOT_SUPPORTED.into())
}

/// The most bytes a file of this type may have.
fn size_limit(kind: Kind) -> u64 {
    match kind {
        Kind::Pdf => MAX_FILE_BYTES,
        Kind::Docx => MAX_DOCX_BYTES,
    }
}

fn too_big(kind: Kind) -> String {
    match kind {
        Kind::Pdf => "Files over 512 MB can't be opened.".into(),
        Kind::Docx => "Word files over 25 MB can't be opened.".into(),
    }
}

fn check_size(kind: Kind, len: u64) -> Result<(), String> {
    if len > size_limit(kind) { Err(too_big(kind)) } else { Ok(()) }
}

fn read_document(path: &Path) -> Result<(Kind, Vec<u8>), String> {
    use std::io::Read;
    let read_err = |e: std::io::Error| format!("Could not read the file: {e}");
    let meta = std::fs::metadata(path).map_err(read_err)?;
    if !meta.is_file() {
        return Err("This isn't a file.".into());
    }
    if meta.len() > MAX_FILE_BYTES {
        return Err(too_big(Kind::Pdf));
    }
    // The limit depends on the type, so look at the first bytes before reading it all.
    let mut file = std::fs::File::open(path).map_err(read_err)?;
    let mut head = Vec::with_capacity(HEAD);
    (&mut file).take(HEAD as u64).read_to_end(&mut head).map_err(read_err)?;
    let kind = sniff(&head)?;
    check_size(kind, meta.len())?;
    // The size can change after the check (a download still writing): read within
    // the limit, on from the head already read.
    let limit = size_limit(kind);
    let rest = read_capped(file, limit - head.len() as u64, (meta.len() as usize).saturating_sub(head.len()))
        .map_err(read_err)?
        .ok_or_else(|| too_big(kind))?;
    head.extend(rest);
    Ok((kind, head))
}

/// Reads at most `limit` bytes, or `None` when there is more. `size` is the
/// expected length, so a file is read into one allocation.
fn read_capped(r: impl std::io::Read, limit: u64, size: usize) -> std::io::Result<Option<Vec<u8>>> {
    use std::io::Read;
    let mut bytes = Vec::with_capacity(size.saturating_add(1));
    r.take(limit + 1).read_to_end(&mut bytes)?;
    Ok((bytes.len() as u64 <= limit).then_some(bytes))
}

/// What a way of opening files takes. *Open* takes PDFs and *Import Word file* Word
/// files: the two stay apart, so a PDF is never converted and a Word file never
/// opens through the PDF path by mistake. The recent files list takes both.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) enum Accept {
    Pdf,
    Word,
    Any,
}

pub(crate) const NOT_PDF: &str = "This file isn't a PDF.";
pub(crate) const NOT_WORD: &str = "This file isn't a Word file.";
pub(crate) const USE_IMPORT: &str = "It's a Word file. Use Import Word file to convert it to PDF.";
pub(crate) const USE_OPEN: &str = "It's a PDF. Use Open instead.";

/// Checks a file's type against what the way it was opened takes.
pub(crate) fn accepts(accept: Accept, read: Result<Kind, String>) -> Result<Kind, String> {
    match (accept, read) {
        (Accept::Pdf, Ok(Kind::Docx)) => Err(USE_IMPORT.into()),
        (Accept::Word, Ok(Kind::Pdf)) => Err(USE_OPEN.into()),
        (Accept::Pdf, Err(e)) if e == NOT_SUPPORTED => Err(NOT_PDF.into()),
        (Accept::Word, Err(e)) if e == NOT_SUPPORTED => Err(NOT_WORD.into()),
        (_, other) => other,
    }
}

/// Reads a file and opens it, converting a Word file to PDF first.
async fn read_and_open(
    state: &AppState,
    path: PathBuf,
    password: Option<String>,
    accept: Accept,
) -> Result<(DocId, Vec<PageInfo>, Option<Converted>), String> {
    let read = tokio::task::spawn_blocking(move || read_document(&path))
        .await
        .map_err(|e| e.to_string())?;
    let (kind, bytes) = match read {
        Ok((kind, bytes)) => (accepts(accept, Ok(kind))?, bytes),
        Err(e) => return Err(accepts(accept, Err(e)).unwrap_err()),
    };
    match kind {
        Kind::Pdf => state.pool.open(bytes, password).await.map(|(id, pages)| (id, pages, None)),
        Kind::Docx => {
            let (converted, pdf) = state.pool.convert_docx(&bytes).await?;
            drop(bytes);
            let (id, pages) = state.pool.open(pdf, None).await?;
            Ok((id, pages, Some(converted)))
        }
    }
}

async fn open_path(state: &AppState, path: PathBuf, accept: Accept) -> OpenOutcome {
    open_file(state, path, None, accept).await
}

/// Opens a file, with the password for it when `unlock` names the waiting entry.
async fn open_file(state: &AppState, path: PathBuf, unlock: Option<(u32, String)>, accept: Accept) -> OpenOutcome {
    let file_name = file_name_of(&path);
    let opened = |doc_id: DocId, pages: Vec<PageInfo>, converted: Option<Converted>| OpenOutcome {
        document: Some(OpenedDocument {
            doc_id,
            file_name: file_name.clone(),
            pages,
            protected: state.pool.password_of(doc_id).is_some(),
            converted,
        }),
        file_name: file_name.clone(),
        error: None,
        locked: None,
    };
    let id_path = path.clone();
    let identity = tokio::task::spawn_blocking(move || identify(&id_path)).await.ok().flatten();
    if let Some((key, stamp)) = &identity {
        let open = state.open_files.lock().unwrap().lookup(key, *stamp);
        if let Some((doc_id, pages, kind)) = open {
            // Already open this session (unlocked then, if it needed a password). Open
            // and Import still take only their own kind of file.
            if let Err(e) = accepts(accept, Ok(kind)) {
                return OpenOutcome::failed(file_name, e);
            }
            state.record_open(key.clone());
            if let Some((id, _)) = &unlock {
                state.locked.lock().unwrap().remove(*id);
            }
            // A converted file's tab already says so; the conversion is not repeated.
            return opened(doc_id, pages, None);
        }
    }
    let password = unlock.as_ref().map(|(_, p)| p.clone());
    match read_and_open(state, path.clone(), password, accept).await {
        Ok((doc_id, pages, converted)) => {
            if let Some((key, stamp)) = identity {
                let kind = if converted.is_some() { Kind::Docx } else { Kind::Pdf };
                state.open_files.lock().unwrap().remember(key.clone(), stamp, doc_id, pages.clone(), kind);
                state.record_open(key);
            }
            if let Some((id, _)) = &unlock {
                state.locked.lock().unwrap().remove(*id);
            }
            opened(doc_id, pages, converted)
        }
        // Needs a password: hold the file and hand the UI an id to send it with. A
        // wrong password keeps the same id, so the user can try again.
        Err(e) if e == NEEDS_PASSWORD => match unlock {
            Some((id, _)) => OpenOutcome {
                file_name,
                document: None,
                error: Some("Wrong password".into()),
                locked: Some(id),
            },
            None => {
                let id = state.locked.lock().unwrap().add(path);
                OpenOutcome { file_name, document: None, error: None, locked: Some(id) }
            }
        },
        Err(e) => {
            if let Some((id, _)) = &unlock {
                state.locked.lock().unwrap().remove(*id);
            }
            OpenOutcome::failed(file_name, e)
        }
    }
}

/// Opens a file that needs a password, named by the id `open_*` gave for it.
#[tauri::command]
pub async fn unlock_file(state: State<'_, AppState>, locked_id: u32, password: String) -> Result<OpenOutcome, String> {
    let Some(path) = state.locked.lock().unwrap().get(locked_id) else {
        return Ok(OpenOutcome::failed(String::new(), "Open the file again."));
    };
    if let Err(e) = validate_password(&password) {
        return Ok(OpenOutcome { file_name: file_name_of(&path), document: None, error: Some(e), locked: Some(locked_id) });
    }
    Ok(open_file(&state, path, Some((locked_id, password)), Accept::Pdf).await)
}

/// The user chose not to enter a password: forget the waiting file.
#[tauri::command]
pub fn discard_locked(state: State<'_, AppState>, locked_id: u32) {
    state.locked.lock().unwrap().remove(locked_id);
}

#[tauri::command]
pub async fn open_with_dialog(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Vec<OpenOutcome>, String> {
    // Debug builds only: NOVAPDF_DEV_PICK names a text file listing the paths to
    // "pick" (one per line), read at each call, instead of showing the native
    // dialog, for the scripted E2E tests (e2e/). Compiled out of release builds.
    #[cfg(debug_assertions)]
    if let Some(list) = std::env::var_os("NOVAPDF_DEV_PICK").filter(|v| !v.is_empty()) {
        let mut out = Vec::new();
        for path in dev_pick_list(&list) {
            out.push(open_path(&state, path, Accept::Pdf).await);
        }
        return Ok(out);
    }

    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .add_filter("PDF documents", &["pdf"])
        .pick_files(move |files| {
            let _ = tx.send(files);
        });
    let files = rx.await.ok().flatten().unwrap_or_default();
    let mut out = Vec::new();
    for f in files {
        match f.into_path() {
            Ok(p) => out.push(open_path(&state, p, Accept::Pdf).await),
            Err(e) => out.push(OpenOutcome::failed(String::new(), e.to_string())),
        }
    }
    Ok(out)
}

#[tauri::command]
pub async fn open_dropped(
    state: State<'_, AppState>,
    paths: Vec<String>,
) -> Result<Vec<OpenOutcome>, String> {
    let mut out = Vec::new();
    for p in paths.into_iter().take(MAX_OPEN_BATCH) {
        let path = PathBuf::from(&p);
        if !state.take_grant(&path) {
            out.push(OpenOutcome::failed(file_name_of(&path), "This file was not dropped onto the window."));
            continue;
        }
        // The extension only filters what is tried; the content decides (`sniff`).
        // The UI sends dropped Word files to `import_word` instead.
        if !has_extension(&path, "pdf") {
            out.push(OpenOutcome::failed(file_name_of(&path), "Only PDF files can be opened."));
            continue;
        }
        out.push(open_path(&state, path, Accept::Pdf).await);
    }
    Ok(out)
}

pub(crate) fn has_extension(path: &Path, ext: &str) -> bool {
    path.extension().is_some_and(|e| e.eq_ignore_ascii_case(ext))
}

/// Debug builds: the paths listed in a `NOVAPDF_DEV_PICK` file, one per line.
#[cfg(debug_assertions)]
fn dev_pick_list(list: &std::ffi::OsStr) -> Vec<PathBuf> {
    let text = std::fs::read_to_string(list).unwrap_or_default();
    text.lines().map(str::trim).filter(|l| !l.is_empty()).map(PathBuf::from).collect()
}

/// Asks for a picture to replace one on a page with, and keeps it for the edits that
/// name it. The UI gets an id, never a path or the bytes. `None`: nothing was picked.
#[tauri::command]
pub async fn pick_image(app: AppHandle, state: State<'_, AppState>) -> Result<Option<u32>, String> {
    // Debug builds only: NOVAPDF_DEV_PICK_IMAGE names a file listing the picture to
    // "pick" (its first line; none: cancelled), for the E2E tests.
    #[cfg(debug_assertions)]
    if let Some(list) = std::env::var_os("NOVAPDF_DEV_PICK_IMAGE").filter(|v| !v.is_empty()) {
        return match dev_pick_list(&list).into_iter().next() {
            Some(path) => load_picture(&state, &path).await.map(Some),
            None => Ok(None),
        };
    }

    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .add_filter("Pictures", &["png", "jpg", "jpeg"])
        .pick_file(move |file| {
            let _ = tx.send(file);
        });
    match rx.await.ok().flatten().map(|f| f.into_path()) {
        Some(Ok(path)) => load_picture(&state, &path).await.map(Some),
        Some(Err(e)) => Err(e.to_string()),
        None => Ok(None),
    }
}

/// Reads a picked picture within `MAX_IMAGE_BYTES`, tells its type from its first
/// bytes, and has a worker decode it before it is kept.
async fn load_picture(state: &AppState, path: &Path) -> Result<u32, String> {
    let read_err = |e: std::io::Error| format!("Could not read the picture: {e}");
    let meta = std::fs::metadata(path).map_err(read_err)?;
    if !meta.is_file() {
        return Err("This isn't a file.".into());
    }
    let too_big = || "Pictures over 25 MB can't be used.".to_string();
    if meta.len() > MAX_IMAGE_BYTES {
        return Err(too_big());
    }
    let file = std::fs::File::open(path).map_err(read_err)?;
    let bytes = read_capped(file, MAX_IMAGE_BYTES, meta.len() as usize).map_err(read_err)?.ok_or_else(too_big)?;
    if novapdf_engine::image::sniff(&bytes).is_none() {
        return Err(novapdf_engine::image::NOT_A_PICTURE.into());
    }
    let id = state.pool.add_image(bytes)?;
    if let Err(e) = state.pool.check_image(id).await {
        state.pool.release_images(&[id]);
        return Err(e);
    }
    Ok(id)
}

/// Forgets picked pictures that no document's edits (or their undo history) use.
#[tauri::command]
pub fn release_images(state: State<'_, AppState>, ids: Vec<u32>) {
    state.pool.release_images(&ids[..ids.len().min(10_000)]);
}

/// Whether this build can import Word files (the `docx` feature).
#[tauri::command]
pub fn word_import_available() -> bool {
    cfg!(feature = "docx")
}

/// Asks which Word files to import, and grants them, as a drop does. The UI then
/// converts them one at a time with `import_word`, so it can say which file it is on.
#[tauri::command]
pub async fn pick_word_files(app: AppHandle, state: State<'_, AppState>) -> Result<Vec<String>, String> {
    if !cfg!(feature = "docx") {
        return Err(crate::protocol::DOCX_UNSUPPORTED.into());
    }
    // Debug builds only: NOVAPDF_DEV_PICK, as for `open_with_dialog`.
    #[cfg(debug_assertions)]
    if let Some(list) = std::env::var_os("NOVAPDF_DEV_PICK").filter(|v| !v.is_empty()) {
        return Ok(state.grant_picked(dev_pick_list(&list)));
    }

    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .add_filter("Word documents", &["docx"])
        .pick_files(move |files| {
            let _ = tx.send(files);
        });
    let picked = rx.await.ok().flatten().unwrap_or_default();
    Ok(state.grant_picked(picked.into_iter().filter_map(|f| f.into_path().ok()).collect()))
}

/// Converts a picked or dropped Word file to PDF and opens it as a new document.
#[tauri::command]
pub async fn import_word(state: State<'_, AppState>, path: String) -> Result<OpenOutcome, String> {
    Ok(import_word_file(&state, PathBuf::from(path)).await)
}

async fn import_word_file(state: &AppState, path: PathBuf) -> OpenOutcome {
    if !state.take_grant(&path) {
        return OpenOutcome::failed(file_name_of(&path), "This file was not picked or dropped.");
    }
    if !has_extension(&path, "docx") {
        return OpenOutcome::failed(file_name_of(&path), "Only Word (.docx) files can be imported.");
    }
    open_path(state, path, Accept::Word).await
}

/// Files the app was launched with (by the OS, e.g. a double-clicked PDF), already
/// granted. The UI then opens them through `open_dropped`, like a drop.
#[tauri::command]
pub fn take_launch_files(state: State<'_, AppState>) -> Vec<String> {
    state.take_launch()
}

/// The recent files list: names to show and ids to open them by.
#[tauri::command]
pub fn list_recent(state: State<'_, AppState>) -> RecentView {
    state.recent_view()
}

/// Opens a file from the recent list. The UI names it only by its id.
#[tauri::command]
pub async fn open_recent(state: State<'_, AppState>, id: u32) -> Result<OpenOutcome, String> {
    Ok(match state.recent_target(id) {
        Ok(path) => open_path(&state, path, Accept::Any).await,
        Err(outcome) => outcome,
    })
}

#[tauri::command]
pub fn remove_recent(state: State<'_, AppState>, id: u32) -> RecentView {
    state.change_recent(|r| r.remove(id));
    state.recent_view()
}

#[tauri::command]
pub fn clear_recent(state: State<'_, AppState>) -> RecentView {
    state.change_recent(|r| {
        r.clear();
        true
    });
    state.recent_view()
}

/// Off also forgets the list.
#[tauri::command]
pub fn set_recent_enabled(state: State<'_, AppState>, enabled: bool) -> RecentView {
    state.change_recent(|r| {
        r.set_enabled(enabled);
        true
    });
    state.recent_view()
}

// ---------- Home ----------

#[tauri::command]
pub async fn list_home(state: State<'_, AppState>) -> Result<HomeView, String> {
    Ok(state.home_view().await)
}

#[tauri::command]
pub async fn set_home_recent(state: State<'_, AppState>) -> Result<HomeView, String> {
    Ok(state.use_recent_on_home().await)
}

/// Asks for a folder for Home to show. `None` when the user cancels.
#[tauri::command]
pub async fn choose_home_folder(app: AppHandle, state: State<'_, AppState>) -> Result<Option<HomeView>, String> {
    // Debug builds only: NOVAPDF_DEV_PICK_FOLDER names a text file, read at each call,
    // whose first line is the folder to "pick" (an empty file cancels), for the
    // scripted E2E tests (e2e/). Compiled out of release builds.
    #[cfg(debug_assertions)]
    if let Some(file) = std::env::var_os("NOVAPDF_DEV_PICK_FOLDER").filter(|v| !v.is_empty()) {
        let text = std::fs::read_to_string(file).unwrap_or_default();
        return choose_home_folder_entry(&state, dev_folder_pick(&text)).await;
    }

    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog().file().pick_folder(move |folder| {
        let _ = tx.send(folder);
    });
    let picked = match rx.await.ok().flatten() {
        Some(f) => Some(f.into_path().map_err(|e| e.to_string())?),
        None => None,
    };
    choose_home_folder_entry(&state, picked).await
}

/// The folder named in a `NOVAPDF_DEV_PICK_FOLDER` file: its first non-empty line.
#[cfg(debug_assertions)]
pub(crate) fn dev_folder_pick(text: &str) -> Option<PathBuf> {
    text.lines().map(str::trim).find(|l| !l.is_empty()).map(PathBuf::from)
}

/// Stores a picked folder (canonical) as Home's source and lists it.
pub(crate) async fn choose_home_folder_entry(
    state: &AppState,
    picked: Option<PathBuf>,
) -> Result<Option<HomeView>, String> {
    let Some(dir) = picked else {
        return Ok(None);
    };
    let dir = tokio::task::spawn_blocking(move || {
        let dir = std::fs::canonicalize(dir).map_err(|e| format!("Couldn't open that folder: {e}"))?;
        if dir.is_dir() { Ok(dir) } else { Err("That isn't a folder.".to_string()) }
    })
    .await
    .map_err(|e| e.to_string())??;
    {
        let mut home = state.home.lock().unwrap();
        if let Err(e) = home.set_folder(Some(dir.clone())) {
            // Refused: nothing changed. Otherwise only the write failed, which is
            // logged: the folder still applies for this session.
            if home.folder() != Some(dir) {
                return Err(e);
            }
            eprintln!("{e}");
        }
    }
    Ok(Some(state.home_view().await))
}

/// Opens a file shown on Home. The UI names it only by its id.
#[tauri::command]
pub async fn open_home(state: State<'_, AppState>, id: u32) -> Result<OpenOutcome, String> {
    Ok(open_home_entry(&state, id).await)
}

/// A file that was moved or deleted also comes off the recent list. Home showing
/// the recent files takes what the list takes (a Word file is converted again);
/// a folder lists PDFs, so it takes only those, as Open does.
pub(crate) async fn open_home_entry(state: &AppState, id: u32) -> OpenOutcome {
    let (found, accept) = {
        let home = state.home.lock().unwrap();
        (home.path_of(id), if home.folder().is_some() { Accept::Pdf } else { Accept::Any })
    };
    let Some(path) = found else {
        return OpenOutcome::failed(String::new(), "It's no longer on Home.");
    };
    let probe = path.clone();
    let gone = tokio::task::spawn_blocking(move || {
        std::fs::metadata(&probe).is_err_and(|e| e.kind() == std::io::ErrorKind::NotFound)
    })
    .await
    .unwrap_or(false);
    if gone {
        state.change_recent(|r| r.remove_path(&path));
        return OpenOutcome::failed(file_name_of(&path), "It was moved or deleted");
    }
    open_path(state, path, accept).await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CoverArgs {
    id: u32,
    page_index: i32,
    width: i32,
    /// The user is flipping through this file's pages: keep it loaded.
    hold: bool,
}

pub fn check_cover_args(a: &CoverArgs) -> Result<(), String> {
    if a.page_index < 0 || !(16..=1200).contains(&a.width) {
        return Err("Cover page or size is invalid.".into());
    }
    Ok(())
}

/// The reply to `render_cover`: the page count as 4 bytes (little-endian), then the
/// JPEG. Worker output is untrusted: anything that isn't plainly a JPEG is refused.
pub fn cover_reply(pages: usize, image: Vec<u8>) -> Result<Vec<u8>, String> {
    if !image.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return Err("The PDF engine returned an invalid image.".into());
    }
    let mut out = Vec::with_capacity(4 + image.len());
    out.extend_from_slice(&(pages as u32).to_le_bytes());
    out.extend(image);
    Ok(out)
}

/// Renders one page of a Home file as a cover: `[page count, u32 LE][JPEG]`. Errors
/// pass through as text, so the UI can tell a file that needs a password.
#[tauri::command]
pub async fn render_cover(state: State<'_, AppState>, args: CoverArgs) -> Result<Response, String> {
    Ok(Response::new(render_cover_entry(&state, args).await?))
}

pub(crate) async fn render_cover_entry(state: &AppState, args: CoverArgs) -> Result<Vec<u8>, String> {
    check_cover_args(&args)?;
    let found = state.home.lock().unwrap().path_of(args.id);
    let path = found.ok_or("It's no longer on Home.")?;
    let (pages, image) = if args.hold {
        if !state.pool.holds(args.id).await {
            let _permit = state.cover_reads.acquire().await.map_err(|e| e.to_string())?;
            // Another request may have held it while this one waited.
            if !state.pool.holds(args.id).await {
                let bytes = read_blocking(path.clone()).await?;
                state.pool.hold(args.id, bytes).await?;
            }
        }
        match state.pool.render_held(args.id, args.page_index, args.width).await {
            // Another file was held in between: render this page without holding.
            Err(e) if e == NOT_HELD => read_and_cover(state, path, &args).await?,
            other => other?,
        }
    } else {
        read_and_cover(state, path, &args).await?
    };
    cover_reply(pages, image)
}

/// Reads a file and renders one page of it, opened only for that render.
async fn read_and_cover(state: &AppState, path: PathBuf, args: &CoverArgs) -> Result<(usize, Vec<u8>), String> {
    let _permit = state.cover_reads.acquire().await.map_err(|e| e.to_string())?;
    let bytes = read_blocking(path).await?;
    state.pool.cover(bytes, args.page_index, args.width).await
}

/// Reads a Home file for its cover. A Word file has no cover: converting it only
/// to draw one would cost seconds of a worker, so it fails with `WORD_COVER`.
async fn read_blocking(path: PathBuf) -> Result<Vec<u8>, String> {
    let (kind, bytes) = tokio::task::spawn_blocking(move || read_document(&path)).await.map_err(|e| e.to_string())??;
    match kind {
        Kind::Pdf => Ok(bytes),
        Kind::Docx => Err(WORD_COVER.into()),
    }
}

/// Lets go of the file Home kept loaded for page flipping.
#[tauri::command]
pub async fn release_cover_hold(state: State<'_, AppState>) -> Result<(), String> {
    state.pool.release_hold().await;
    Ok(())
}

#[tauri::command]
pub async fn close_document(state: State<'_, AppState>, doc_id: DocId) -> Result<(), String> {
    state.open_files.lock().unwrap().forget(doc_id);
    state.pool.close(doc_id).await;
    Ok(())
}

#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "lowercase")]
pub enum Priority {
    View,
    Thumb,
    /// Printing: any free worker, the interactive one included.
    Print,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenderArgs {
    doc_id: DocId,
    page_index: i32,
    width: i32,
    format: ImageFormat,
    #[serde(default)]
    rotation: i32,
    #[serde(default)]
    edits: Option<PageEdits>,
    #[serde(default)]
    watermark: Option<Watermark>,
    priority: Priority,
}

/// Renders a page and returns the encoded image as raw bytes.
#[tauri::command]
pub async fn render_page(state: State<'_, AppState>, args: RenderArgs) -> Result<Response, String> {
    if let Some(e) = &args.edits {
        e.validate()?;
    }
    if let Some(w) = &args.watermark {
        w.validate()?;
    }
    let lane = match args.priority {
        Priority::View => Lane::Interactive,
        Priority::Thumb => Lane::Background,
        Priority::Print => Lane::Any,
    };
    let req = Request::Render {
        doc_id: args.doc_id,
        page_index: args.page_index,
        width: args.width,
        format: args.format,
        rotation: state.pool.worker_rotation(args.doc_id, args.page_index, args.rotation),
        edits: args.edits,
        watermark: args.watermark,
    };
    let (_, bytes) = state.pool.call(lane, req, RENDER_TIMEOUT).await?;
    // Treat worker output as untrusted: only pass on what is plainly a JPEG or PNG.
    let is_jpeg = bytes.starts_with(&[0xFF, 0xD8, 0xFF]);
    let is_png = bytes.starts_with(b"\x89PNG\r\n\x1a\n");
    if !(is_jpeg || is_png) {
        return Err("The PDF engine returned an invalid image.".into());
    }
    Ok(Response::new(bytes))
}

#[tauri::command]
pub async fn extract_page(
    state: State<'_, AppState>,
    doc_id: DocId,
    page_index: i32,
) -> Result<PageText, String> {
    let (v, _) = state
        .pool
        .call(Lane::Interactive, Request::Extract { doc_id, page_index }, EXTRACT_TIMEOUT)
        .await?;
    serde_json::from_value(v).map_err(|e| e.to_string())
}

/// Line breaks for a text block, measured with the fonts used to draw it.
#[tauri::command]
pub async fn layout_text(state: State<'_, AppState>, args: LayoutArgs) -> Result<LayoutResult, String> {
    args.validate()?;
    let (v, _) = state
        .pool
        .call(Lane::Interactive, Request::Layout(args), EXTRACT_TIMEOUT)
        .await?;
    serde_json::from_value(v).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn find_watermarks(
    state: State<'_, AppState>,
    doc_id: DocId,
    text: Option<String>,
    first: i32,
    count: i32,
) -> Result<WatermarkScan, String> {
    if text.as_ref().is_some_and(|t| t.chars().count() > 500) {
        return Err("Search text is too long.".into());
    }
    page_range(first, count)?;
    let (v, _) = state
        .pool
        .call(Lane::Background, Request::FindWatermarks { doc_id, text, first, count }, SCAN_TIMEOUT)
        .await?;
    check_watermarks(v, count)
}

/// Worker output is untrusted: at most one entry per page asked for, candidates bounded.
pub fn check_watermarks(v: serde_json::Value, count: i32) -> Result<WatermarkScan, String> {
    let scan: WatermarkScan = serde_json::from_value(v).map_err(|e| e.to_string())?;
    scan.validate(count.max(0) as usize)?;
    Ok(scan)
}

/// Checks a page range for `list_annotations` and `find_watermarks`.
pub fn page_range(first: i32, count: i32) -> Result<(), String> {
    if first < 0 || !(1..=MAX_ANNOT_PAGES).contains(&count) {
        return Err("Page range is invalid.".into());
    }
    Ok(())
}

/// Comments already in the file, for a range of pages. `background` sends the request
/// to a thumbnail worker, so a whole-document scan never blocks viewing or editing.
#[tauri::command]
pub async fn list_annotations(
    state: State<'_, AppState>,
    doc_id: DocId,
    first: i32,
    count: i32,
    background: bool,
) -> Result<Vec<PageAnnots>, String> {
    page_range(first, count)?;
    let lane = if background { Lane::Background } else { Lane::Interactive };
    let (v, _) = state
        .pool
        .call(lane, Request::Annotations { doc_id, first, count }, EXTRACT_TIMEOUT)
        .await?;
    check_annotations(v)
}

/// Form fields in the file, for a range of pages; empty when the file has no form.
/// `background` sends the request to a thumbnail worker, as for comments.
#[tauri::command]
pub async fn list_fields(
    state: State<'_, AppState>,
    doc_id: DocId,
    first: i32,
    count: i32,
    background: bool,
) -> Result<Vec<PageFields>, String> {
    page_range(first, count)?;
    let lane = if background { Lane::Background } else { Lane::Interactive };
    let (v, _) = state
        .pool
        .call(lane, Request::Fields { doc_id, first, count }, EXTRACT_TIMEOUT)
        .await?;
    check_fields(v)
}

/// Worker output is untrusted: decode it, then check the bounds of every page.
pub fn check_fields(v: serde_json::Value) -> Result<Vec<PageFields>, String> {
    let pages: Vec<PageFields> = serde_json::from_value(v).map_err(|e| e.to_string())?;
    if pages.len() > MAX_ANNOT_PAGES as usize {
        return Err("The PDF engine returned invalid form fields.".into());
    }
    for p in &pages {
        p.validate()?;
    }
    Ok(pages)
}

/// Worker output is untrusted: decode it, then check the bounds of every page.
pub fn check_annotations(v: serde_json::Value) -> Result<Vec<PageAnnots>, String> {
    let pages: Vec<PageAnnots> = serde_json::from_value(v).map_err(|e| e.to_string())?;
    if pages.len() > MAX_ANNOT_PAGES as usize {
        return Err("The PDF engine returned invalid comments.".into());
    }
    for p in &pages {
        p.validate()?;
    }
    Ok(pages)
}

/// Characters of a page with their boxes, for text selection and highlights.
#[tauri::command]
pub async fn text_chars(state: State<'_, AppState>, doc_id: DocId, page_index: i32) -> Result<TextChars, String> {
    let (v, _) = state
        .pool
        .call(Lane::Interactive, Request::TextChars { doc_id, page_index }, EXTRACT_TIMEOUT)
        .await?;
    check_text_chars(serde_json::from_value(v).map_err(|e| e.to_string())?)
}

/// Worker output is untrusted: one box of four numbers per character, all finite.
pub fn check_text_chars(chars: TextChars) -> Result<TextChars, String> {
    if chars.boxes.len() != chars.codes.len() * 4 || chars.boxes.iter().any(|v| !v.is_finite()) {
        return Err("The PDF engine returned invalid text.".into());
    }
    Ok(chars)
}

/// The document's outline (bookmarks). Read on a thumbnail worker, so a long outline
/// never queues in front of viewing or editing.
#[tauri::command]
pub async fn get_outline(state: State<'_, AppState>, doc_id: DocId) -> Result<Outline, String> {
    let (v, _) = state
        .pool
        .call(Lane::Background, Request::Outline { doc_id }, EXTRACT_TIMEOUT)
        .await?;
    check_outline(v)
}

/// Worker output is untrusted: decode it, then check its bounds.
pub fn check_outline(v: serde_json::Value) -> Result<Outline, String> {
    let outline: Outline = serde_json::from_value(v).map_err(|e| e.to_string())?;
    outline.validate()?;
    Ok(outline)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveArgs {
    pages: Vec<OutputPage>,
    #[serde(default)]
    watermark: Option<Watermark>,
    #[serde(default = "default_true")]
    sanitize: bool,
    #[serde(default)]
    suggested_name: String,
    /// Compresses the saved file (*Compress…*).
    #[serde(default)]
    compress: Option<CompressLevel>,
}

fn default_true() -> bool {
    true
}

fn safe_file_name(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .filter(|c| !matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') && !c.is_control())
        .take(150)
        .collect();
    let cleaned = cleaned.trim().trim_start_matches('.').to_string();
    if cleaned.is_empty() { "document.pdf".into() } else { cleaned }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveOutcome {
    path: String,
    warnings: Vec<String>,
    /// The saved file needs a password to open.
    protected: bool,
    /// The pages came from files with different passwords; a warning says which one
    /// the saved file takes, so the UI doesn't say "the same password".
    mixed_passwords: bool,
    /// Size of the saved file, in bytes.
    size: u64,
    /// For a compressed save: the size of the source files the pages come from, together.
    #[serde(skip_serializing_if = "Option::is_none")]
    original_size: Option<u64>,
}

/// The size of the files `pages` come from, each counted once.
pub(crate) fn source_size(pages: &[OutputPage], size_of: impl Fn(DocId) -> Option<u64>) -> Option<u64> {
    let mut seen: Vec<DocId> = Vec::new();
    let mut total = 0u64;
    for p in pages {
        if !seen.contains(&p.doc_id) {
            seen.push(p.doc_id);
            total = total.saturating_add(size_of(p.doc_id)?);
        }
    }
    Some(total)
}

/// How a save is encrypted: with the password of the first page (in page order) that
/// comes from a password-protected file, if any. Pages from files with different
/// passwords get a warning, since the saved file can have only one.
pub(crate) fn save_encryption(
    pages: &[OutputPage],
    password_of: impl Fn(DocId) -> Option<String>,
    key: impl FnOnce() -> Result<Vec<u8>, String>,
) -> Result<(Option<Encrypt>, Option<String>), String> {
    let mut seen: Vec<DocId> = Vec::new();
    let mut passwords: Vec<String> = Vec::new();
    for p in pages {
        if seen.contains(&p.doc_id) {
            continue;
        }
        seen.push(p.doc_id);
        if let Some(pw) = password_of(p.doc_id)
            && !passwords.contains(&pw)
        {
            passwords.push(pw);
        }
    }
    let Some(first) = passwords.first().cloned() else {
        return Ok((None, None));
    };
    let warning = (passwords.len() > 1).then(|| {
        "Opens with the first page's password (the files had different ones)".to_string()
    });
    Ok((Some(Encrypt { password: first, key: key()? }), warning))
}

/// 32 random bytes from the OS.
fn random_key() -> Result<Vec<u8>, String> {
    let mut key = vec![0u8; 32];
    getrandom::fill(&mut key).map_err(|e| format!("Could not make an encryption key: {e}"))?;
    Ok(key)
}

/// Builds the output PDF, asks where to save it and writes it atomically.
/// Returns the saved path and any warnings, or `None` when the user cancels.
#[tauri::command]
pub async fn save_with_dialog(
    app: AppHandle,
    state: State<'_, AppState>,
    args: SaveArgs,
) -> Result<Option<SaveOutcome>, String> {
    if args.pages.is_empty() {
        return Err("There are no pages to save.".into());
    }
    for p in &args.pages {
        if let Some(e) = &p.edits {
            e.validate()?;
        }
    }
    if let Some(w) = &args.watermark {
        w.validate()?;
    }

    // Debug builds only: NOVAPDF_DEV_SAVE_TO skips the native dialog and saves to that
    // path, for the scripted E2E tests (e2e/). Compiled out of release builds.
    #[cfg(debug_assertions)]
    let dev_target = std::env::var_os("NOVAPDF_DEV_SAVE_TO")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from);
    #[cfg(not(debug_assertions))]
    let dev_target: Option<PathBuf> = None;

    let mut target = match dev_target {
        Some(t) => t,
        None => {
            let (tx, rx) = tokio::sync::oneshot::channel();
            app.dialog()
                .file()
                .add_filter("PDF document", &["pdf"])
                .set_file_name(safe_file_name(&args.suggested_name))
                .save_file(move |p| {
                    let _ = tx.send(p);
                });
            let Some(target) = rx.await.ok().flatten() else {
                return Ok(None);
            };
            target.into_path().map_err(|e| e.to_string())?
        }
    };
    if !target
        .extension()
        .is_some_and(|e| e.eq_ignore_ascii_case("pdf"))
    {
        target.set_extension("pdf");
    }

    let (encrypt, mixed) = save_encryption(&args.pages, |id| state.pool.password_of(id), random_key)?;
    let protected = encrypt.is_some();
    let original_size = args.compress.and_then(|_| source_size(&args.pages, |id| state.pool.size_of(id)));
    // The UI's rotations include each page's own /Rotate; the worker's go on top of it.
    let pages = args
        .pages
        .into_iter()
        .map(|p| OutputPage { rotation: state.pool.worker_rotation(p.doc_id, p.page_index, p.rotation), ..p })
        .collect();
    let req = Request::Save {
        pages,
        watermark: args.watermark,
        sanitize: args.sanitize,
        encrypt,
        compress: args.compress,
    };
    let (meta, bytes) = state.pool.call(Lane::Interactive, req, SAVE_TIMEOUT).await?;
    // Worker output is untrusted: keep only short plain strings.
    let mut warnings: Vec<String> = meta
        .get("warnings")
        .and_then(|w| w.as_array())
        .map(|a| a.iter().filter_map(|v| v.as_str()).take(10).map(|s| s.chars().take(300).collect()).collect())
        .unwrap_or_default();
    if !bytes.starts_with(b"%PDF-") {
        return Err("The PDF engine produced an invalid file.".into());
    }

    let size = bytes.len() as u64;
    let path_for_write = target.clone();
    tokio::task::spawn_blocking(move || write_atomically(&path_for_write, &bytes))
        .await
        .map_err(|e| e.to_string())??;
    let mixed_passwords = mixed.is_some();
    warnings.extend(mixed);
    Ok(Some(SaveOutcome { path: target.to_string_lossy().into_owned(), warnings, protected, mixed_passwords, size, original_size }))
}

/// Writes to a temporary file in the same folder, then renames over the target, so a
/// failure never leaves a half-written PDF behind.
fn write_atomically(target: &Path, bytes: &[u8]) -> Result<(), String> {
    use std::io::Write;
    let dir = target.parent().ok_or("Invalid save location")?;
    let tmp = dir.join(format!(".{}.novapdf-tmp", file_name_of(target)));
    let result = (|| {
        let mut f = std::fs::File::create(&tmp)?;
        f.write_all(bytes)?;
        f.sync_all()?;
        drop(f);
        std::fs::rename(&tmp, target)
    })();
    if let Err(e) = result {
        let _ = std::fs::remove_file(&tmp);
        return Err(format!("Couldn't write the file: {e}"));
    }
    Ok(())
}

#[tauri::command]
pub async fn list_fonts() -> Result<Vec<String>, String> {
    static FONTS: OnceLock<Vec<String>> = OnceLock::new();
    if let Some(f) = FONTS.get() {
        return Ok(f.clone());
    }
    let list = tokio::task::spawn_blocking(novapdf_engine::fonts::list_families)
        .await
        .map_err(|e| e.to_string())?;
    Ok(FONTS.get_or_init(|| list).clone())
}

#[cfg(test)]
mod tests;
