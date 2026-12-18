//! Host side of the worker pool.
//!
//! Worker 0 serves interactive requests (page view, text extraction, saving) so they
//! never queue behind a flood of thumbnails; the remaining workers render thumbnails.
//! Each worker loads documents lazily from bytes the host keeps in memory, so a
//! crashed worker can be replaced transparently.
//!
//! Memory: document bytes are held once, in shared memory on Windows (see
//! `shared.rs`). PDFium's per-document caches grow with every page a worker touches,
//! so thumbnail workers are recycled after `RECYCLE_AFTER_RENDERS` renders, and any
//! worker holding documents is stopped once it has been idle for a while
//! (`trim_idle`). Both are cheap: a replacement maps the shared bytes again and
//! PDFium parses lazily.
//!
//! Home covers: `cover` opens a file on a thumbnail worker, renders one page and
//! closes it again, so nothing stays loaded. A file whose pages are being flipped
//! through is held instead (`hold`), one at a time, on one pinned thumbnail worker,
//! and released when another file is held or after `HOLD_IDLE`.
//!
//! Passwords: a document opened with a password keeps it here, in memory only and
//! only while the document is open, because any worker may have to load the file again.
//! It is never written to disk, and is overwritten when the document closes.

use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::atomic::{AtomicU32, AtomicUsize, Ordering};
use std::sync::{Arc, RwLock};
use std::time::{Duration, Instant};

use tokio::process::{Child, ChildStdin, ChildStdout, Command};
use tokio::sync::Mutex;

use crate::protocol::{Converted, DocId, IMAGE_NOT_LOADED, ImageFormat, MAX_HELD_IMAGE_BYTES, PageInfo, Request, Response, async_io};
use crate::shared::DocBytes;
use crate::worker::WORKER_FLAG;

pub const OPEN_TIMEOUT: Duration = Duration::from_secs(60);
pub const RENDER_TIMEOUT: Duration = Duration::from_secs(30);
pub const EXTRACT_TIMEOUT: Duration = Duration::from_secs(30);
pub const SCAN_TIMEOUT: Duration = Duration::from_secs(180);
pub const SAVE_TIMEOUT: Duration = Duration::from_secs(300);
/// Word conversion. Files are at most 25 MB, so a long conversion means a hostile or
/// pathological file.
pub const CONVERT_TIMEOUT: Duration = Duration::from_secs(30);

/// A thumbnail worker is replaced after this many renders, which bounds PDFium's
/// cache growth while scrolling through very long documents.
pub const RECYCLE_AFTER_RENDERS: u32 = 300;
/// Idle time after which a worker holding documents is stopped.
pub const INTERACTIVE_IDLE: Duration = Duration::from_secs(180);
pub const BACKGROUND_IDLE: Duration = Duration::from_secs(30);
/// Idle time after which the held Home file is released.
pub const HOLD_IDLE: Duration = Duration::from_secs(15);
/// `render_held` for a file that is not the held one. The caller can fall back to `cover`.
pub const NOT_HELD: &str = "Not held";

#[derive(Clone, Copy)]
pub enum Lane {
    Interactive,
    /// Whichever thumbnail worker is free first.
    Background,
    /// Always the same thumbnail worker: `workers[1 + i % (len - 1)]`.
    Thumb(usize),
    /// Whichever worker is free, the interactive one included. For printing: it is
    /// modal, so nothing interactive is waiting, and every worker can help.
    Any,
}

/// The Home file whose pages are being flipped through.
struct Held {
    source: u32,
    doc: DocId,
    pages: usize,
    /// Index into the thumbnail workers, for `Lane::Thumb`.
    worker: usize,
    last_used: Instant,
}

struct Proc {
    // Field order matters: pipes close before the child handle drops (kill_on_drop).
    stdin: ChildStdin,
    stdout: ChildStdout,
    child: Child,
    #[cfg(windows)]
    _job: crate::sandbox::Job,
    /// Registered with the pool's memory watchdog for as long as this worker lives.
    #[cfg(target_os = "macos")]
    _watch: Arc<Watched>,
}

/// A worker the macOS memory watchdog checks: its pid, and its start time so a
/// reused pid is never mistaken for it.
#[cfg(target_os = "macos")]
struct Watched {
    pid: u32,
    started: u64,
}

#[derive(Default)]
struct Slot {
    proc: Option<Proc>,
    loaded: HashSet<DocId>,
    /// Pictures (`Request::LoadImage`) this slot's worker has.
    images: HashSet<u32>,
    renders: u32,
    last_used: Option<Instant>,
}

impl Slot {
    /// Stops the worker. The next request starts a fresh one and reloads documents.
    fn retire(&mut self) {
        if let Some(mut p) = self.proc.take() {
            let _ = p.child.start_kill();
        }
        self.loaded.clear();
        self.images.clear();
        self.renders = 0;
    }
}

pub struct Pool {
    exe: PathBuf,
    lib_dir: Option<PathBuf>,
    workers: Vec<Mutex<Slot>>,
    docs: RwLock<HashMap<DocId, Arc<DocBytes>>>,
    /// Pictures the user picked to replace pictures with, by id.
    images: RwLock<HashMap<u32, Arc<Vec<u8>>>>,
    next_image: AtomicU32,
    passwords: RwLock<HashMap<DocId, Password>>,
    /// Each open document's page turns (/Rotate, degrees), from its open: the UI's
    /// rotations include them, the worker's are on top of them (`extra_rotation`).
    turns: RwLock<HashMap<DocId, Vec<i32>>>,
    next_doc: AtomicU32,
    next_bg: AtomicUsize,
    held: Mutex<Option<Held>>,
    #[cfg(target_os = "macos")]
    watched: std::sync::Mutex<Vec<std::sync::Weak<Watched>>>,
}

impl Pool {
    pub fn new(lib_dir: Option<PathBuf>) -> Result<Self, String> {
        let exe = std::env::current_exe().map_err(|e| format!("Cannot locate app executable: {e}"))?;
        let cores = std::thread::available_parallelism().map_or(2, |n| n.get());
        let count = if cores >= 8 { 3 } else { 2 };
        Ok(Self {
            exe,
            lib_dir,
            workers: (0..count).map(|_| Mutex::new(Slot::default())).collect(),
            docs: RwLock::new(HashMap::new()),
            images: RwLock::new(HashMap::new()),
            next_image: AtomicU32::new(1),
            passwords: RwLock::new(HashMap::new()),
            turns: RwLock::new(HashMap::new()),
            next_doc: AtomicU32::new(1),
            next_bg: AtomicUsize::new(0),
            held: Mutex::new(None),
            #[cfg(target_os = "macos")]
            watched: std::sync::Mutex::new(Vec::new()),
        })
    }

    fn spawn(&self) -> Result<Proc, String> {
        let mut cmd = Command::new(&self.exe);
        cmd.arg(WORKER_FLAG);
        if let Some(dir) = &self.lib_dir {
            cmd.arg("--pdfium").arg(dir);
        }
        // Minimal environment: nothing from the user's session leaks to the worker.
        cmd.env_clear();
        for key in ["SystemRoot", "windir", "LOCALAPPDATA", "HOME", "XDG_DATA_HOME", "XDG_DATA_DIRS"] {
            if let Some(v) = std::env::var_os(key) {
                cmd.env(key, v);
            }
        }
        cmd.stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .kill_on_drop(true);
        #[cfg(windows)]
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW

        let mut child = cmd.spawn().map_err(|e| format!("Could not start the PDF engine: {e}"))?;

        #[cfg(windows)]
        let job = {
            let handle = child.raw_handle().ok_or("PDF engine exited immediately")?;
            crate::sandbox::Job::confine(handle as _, crate::sandbox::WORKER_MEMORY_LIMIT)
                .map_err(|e| format!("Could not sandbox the PDF engine: {e}"))?
        };

        #[cfg(target_os = "macos")]
        let watch = {
            let pid = child.id().ok_or("PDF engine exited immediately")?;
            let usage = crate::sandbox::usage(pid).ok_or("PDF engine exited immediately")?;
            let watch = Arc::new(Watched { pid, started: usage.started });
            self.watched.lock().unwrap().push(Arc::downgrade(&watch));
            watch
        };

        let stdin = child.stdin.take().ok_or("No stdin for PDF engine")?;
        let stdout = child.stdout.take().ok_or("No stdout for PDF engine")?;
        Ok(Proc {
            stdin,
            stdout,
            child,
            #[cfg(windows)]
            _job: job,
            #[cfg(target_os = "macos")]
            _watch: watch,
        })
    }

    /// Sends one request on a locked slot. Any transport failure or timeout kills the
    /// worker; the next request starts a fresh one.
    async fn exchange(
        &self,
        slot: &mut Slot,
        req: &Request,
        payload: &[u8],
        timeout: Duration,
    ) -> Result<(serde_json::Value, Vec<u8>), String> {
        self.ensure_proc(slot)?;
        let header = serde_json::to_vec(req).map_err(|e| e.to_string())?;
        let proc = slot.proc.as_mut().unwrap();

        let io = async {
            async_io::write_frame(&mut proc.stdin, &header, payload).await?;
            async_io::read_frame(&mut proc.stdout).await
        };
        let outcome = tokio::time::timeout(timeout, io).await;

        let (resp_header, resp_payload) = match outcome {
            Ok(Ok(frame)) => frame,
            other => {
                let timed_out = other.is_err();
                slot.retire();
                return Err(if timed_out {
                    "The file took too long to read. It may be very complex or damaged.".into()
                } else {
                    "The PDF engine stopped on this file. It may be damaged or unsafe.".into()
                });
            }
        };

        match serde_json::from_slice::<Response>(&resp_header) {
            Ok(Response::Ok { result }) => Ok((result, resp_payload)),
            Ok(Response::Err { message }) => Err(message),
            Err(_) => {
                slot.retire();
                Err("The PDF engine sent a bad reply. Try again.".into())
            }
        }
    }

    fn ensure_proc(&self, slot: &mut Slot) -> Result<(), String> {
        if slot.proc.is_none() {
            slot.proc = Some(self.spawn()?);
            slot.loaded.clear();
            slot.images.clear();
            slot.renders = 0;
        }
        Ok(())
    }

    /// Loads one document into the slot's worker: by handing it the shared section
    /// where possible, otherwise by sending the bytes.
    /// `turns`: the reply gives each page's /Rotate (see `Request::Open`); only the
    /// open whose pages go to the UI asks, since it loads every page.
    async fn load(
        &self,
        slot: &mut Slot,
        id: DocId,
        bytes: &DocBytes,
        turns: bool,
    ) -> Result<(serde_json::Value, Vec<u8>), String> {
        let password = self.password_of(id);
        match bytes {
            DocBytes::Owned(v) => {
                self.exchange(slot, &Request::Open { doc_id: id, password, turns }, v, OPEN_TIMEOUT).await
            }
            #[cfg(windows)]
            DocBytes::Shared(section) => {
                self.ensure_proc(slot)?;
                let process = slot
                    .proc
                    .as_ref()
                    .and_then(|p| p.child.raw_handle())
                    .ok_or("PDF engine exited")?;
                let handle = section.share_with(process as _)?;
                let req = Request::OpenShared { doc_id: id, handle, len: section.len() as u64, password, turns };
                self.exchange(slot, &req, &[], OPEN_TIMEOUT).await
            }
        }
    }

    /// Drops a worker that died while idle (a crash from an earlier request, the job's
    /// memory cap, or the OS), so the next request starts a fresh one and reloads its
    /// documents instead of failing for something it did not cause.
    fn reap(slot: &mut Slot) {
        if let Some(p) = slot.proc.as_mut()
            && !matches!(p.child.try_wait(), Ok(None))
        {
            slot.proc = None;
            slot.loaded.clear();
            slot.images.clear();
            slot.renders = 0;
        }
    }

    async fn lock(&self, lane: Lane) -> tokio::sync::MutexGuard<'_, Slot> {
        let mut guard = self.lock_slot(lane).await;
        Self::reap(&mut guard);
        guard
    }

    async fn lock_slot(&self, lane: Lane) -> tokio::sync::MutexGuard<'_, Slot> {
        match lane {
            Lane::Interactive => self.workers[0].lock().await,
            Lane::Background => self.first_free(&self.workers[1..]).await,
            Lane::Any => self.first_free(&self.workers).await,
            Lane::Thumb(i) => {
                let bg = &self.workers[1..];
                bg[i % bg.len()].lock().await
            }
        }
    }

    /// The first of `slots` that is free, or else the next one in turn.
    async fn first_free<'a>(&self, slots: &'a [Mutex<Slot>]) -> tokio::sync::MutexGuard<'a, Slot> {
        for w in slots {
            if let Ok(g) = w.try_lock() {
                return g;
            }
        }
        let i = self.next_bg.fetch_add(1, Ordering::Relaxed) % slots.len();
        slots[i].lock().await
    }

    async fn ensure_loaded(&self, slot: &mut Slot, ids: &[DocId]) -> Result<(), String> {
        for &id in ids {
            if slot.loaded.contains(&id) && slot.proc.is_some() {
                continue;
            }
            let bytes = self
                .docs
                .read()
                .unwrap()
                .get(&id)
                .cloned()
                .ok_or("This document has been closed.")?;
            self.load(slot, id, &bytes, false).await?;
            slot.loaded.insert(id);
        }
        Ok(())
    }

    /// Sends the pictures a request names to the slot's worker, as `ensure_loaded`
    /// does documents.
    async fn ensure_images(&self, slot: &mut Slot, ids: &[u32]) -> Result<(), String> {
        for &id in ids {
            if slot.images.contains(&id) && slot.proc.is_some() {
                continue;
            }
            let bytes = self.images.read().unwrap().get(&id).cloned().ok_or("This picture is no longer available. Pick it again.")?;
            self.exchange(slot, &Request::LoadImage { id }, &bytes, OPEN_TIMEOUT).await?;
            slot.images.insert(id);
        }
        Ok(())
    }

    /// Keeps a picture the user picked, for requests that name it. Its bytes are
    /// checked by a worker when first sent, not here.
    pub fn add_image(&self, bytes: Vec<u8>) -> Result<u32, String> {
        let mut images = self.images.write().unwrap();
        let held: u64 = images.values().map(|b| b.len() as u64).sum();
        if held + bytes.len() as u64 > MAX_HELD_IMAGE_BYTES {
            return Err("Too many pictures are in use. Save and close a document, then try again.".into());
        }
        let id = self.next_image.fetch_add(1, Ordering::Relaxed);
        images.insert(id, Arc::new(bytes));
        Ok(id)
    }

    /// Sends a newly picked picture to the interactive worker, which decodes it: a
    /// file that is not a usable picture is refused now, not at the first render.
    pub async fn check_image(&self, id: u32) -> Result<(), String> {
        let mut slot = self.lock(Lane::Interactive).await;
        self.ensure_images(&mut slot, &[id]).await
    }

    /// Forgets pictures no document uses any more. Workers drop their copies as they
    /// load others or restart.
    pub fn release_images(&self, ids: &[u32]) {
        let mut images = self.images.write().unwrap();
        for id in ids {
            images.remove(id);
        }
    }

    pub async fn call(
        &self,
        lane: Lane,
        req: Request,
        timeout: Duration,
    ) -> Result<(serde_json::Value, Vec<u8>), String> {
        let mut slot = self.lock(lane).await;
        let is_render = matches!(req, Request::Render { .. });
        self.ensure_loaded(&mut slot, &req.doc_ids()).await?;
        let images = req.image_ids();
        self.ensure_images(&mut slot, &images).await?;
        let mut result = self.exchange(&mut slot, &req, &[], timeout).await;
        // The worker let a picture go to keep its memory down: send it again, once.
        if !images.is_empty() && result.as_ref().is_err_and(|e| e == IMAGE_NOT_LOADED) {
            slot.images.clear();
            self.ensure_images(&mut slot, &images).await?;
            result = self.exchange(&mut slot, &req, &[], timeout).await;
        }
        slot.last_used = Some(Instant::now());
        // Large print renders count too: they grow PDFium's caches the most.
        if is_render && !matches!(lane, Lane::Interactive) {
            Self::count_render(&mut slot);
        }
        result
    }

    /// Counts a thumbnail worker's render and recycles it after `RECYCLE_AFTER_RENDERS`.
    fn count_render(slot: &mut Slot) {
        slot.renders += 1;
        if slot.renders >= RECYCLE_AFTER_RENDERS {
            slot.retire();
        }
    }

    /// Renders one page of a file for a Home cover on a thumbnail worker, then closes
    /// it there: nothing stays loaded and the bytes are dropped on return. The id is
    /// never registered, so no other request can reach the file. Returns the page
    /// count and a JPEG.
    pub async fn cover(&self, bytes: Vec<u8>, page_index: i32, width: i32) -> Result<(usize, Vec<u8>), String> {
        let id = self.next_doc.fetch_add(1, Ordering::Relaxed);
        let mut slot = self.lock(Lane::Background).await;
        let opened = self
            .exchange(&mut slot, &Request::Open { doc_id: id, password: None, turns: false }, &bytes, OPEN_TIMEOUT)
            .await;
        drop(bytes);
        let (info, _) = opened?;
        let render = Request::Render {
            doc_id: id,
            page_index,
            width,
            format: ImageFormat::Jpeg,
            rotation: 0,
            edits: None,
            watermark: None,
        };
        let image = self.exchange(&mut slot, &render, &[], RENDER_TIMEOUT).await;
        // A transport failure already stopped the worker, and the file with it.
        if slot.proc.is_some()
            && self.exchange(&mut slot, &Request::Close { doc_id: id }, &[], OPEN_TIMEOUT).await.is_err()
        {
            // The worker may still have the file: stop it rather than leave it loaded.
            slot.retire();
        }
        slot.last_used = Some(Instant::now());
        Self::count_render(&mut slot);
        drop(slot);
        let (_, image) = image?;
        Ok((page_count(info)?, image))
    }

    /// Whether `source` is the held Home file.
    pub async fn holds(&self, source: u32) -> bool {
        self.held.lock().await.as_ref().is_some_and(|h| h.source == source)
    }

    /// Holds a Home file for page flipping: releases any other held file, keeps the
    /// bytes like an open document (no password, so a protected file fails with
    /// `NEEDS_PASSWORD` and leaves nothing behind) and loads it on one thumbnail
    /// worker. Returns the page count.
    /// Holding the file already held keeps it as it is.
    pub async fn hold(&self, source: u32, bytes: Vec<u8>) -> Result<usize, String> {
        let mut held = self.held.lock().await;
        if let Some(h) = held.as_mut().filter(|h| h.source == source) {
            h.last_used = Instant::now();
            return Ok(h.pages);
        }
        if let Some(old) = held.take() {
            self.close_held(old.doc, old.worker).await;
        }
        let id = self.next_doc.fetch_add(1, Ordering::Relaxed);
        let bytes = tokio::task::spawn_blocking(move || Arc::new(DocBytes::new(bytes)))
            .await
            .map_err(|e| e.to_string())?;
        self.docs.write().unwrap().insert(id, bytes.clone());

        let worker = self.next_bg.fetch_add(1, Ordering::Relaxed) % (self.workers.len() - 1);
        let loaded = {
            let mut slot = self.lock(Lane::Thumb(worker)).await;
            let result = self.load(&mut slot, id, &bytes, false).await;
            if result.is_ok() {
                slot.loaded.insert(id);
                slot.last_used = Some(Instant::now());
            }
            result
        };
        drop(bytes);
        match loaded.and_then(|(info, _)| page_count(info)) {
            Ok(pages) => {
                *held = Some(Held { source, doc: id, pages, worker, last_used: Instant::now() });
                Ok(pages)
            }
            Err(e) => {
                self.close_held(id, worker).await;
                Err(e)
            }
        }
    }

    /// Closes a held file. It is only ever loaded on its pinned thumbnail worker, so
    /// only that one is locked: a hold switch never waits on worker 0 (a long save).
    async fn close_held(&self, doc: DocId, worker: usize) {
        self.docs.write().unwrap().remove(&doc);
        self.passwords.write().unwrap().remove(&doc);
        let mut slot = self.lock(Lane::Thumb(worker)).await;
        if slot.loaded.remove(&doc) && slot.proc.is_some() {
            let _ = self.exchange(&mut slot, &Request::Close { doc_id: doc }, &[], OPEN_TIMEOUT).await;
        }
    }

    /// Renders a page of the held file on its worker, which loads it again if it was
    /// recycled or crashed. Fails with `NOT_HELD` when `source` is not the held file.
    pub async fn render_held(&self, source: u32, page_index: i32, width: i32) -> Result<(usize, Vec<u8>), String> {
        // Kept locked for the render, so the file cannot be released halfway through.
        let mut held = self.held.lock().await;
        let Some(h) = held.as_mut().filter(|h| h.source == source) else {
            return Err(NOT_HELD.into());
        };
        let render = Request::Render {
            doc_id: h.doc,
            page_index,
            width,
            format: ImageFormat::Jpeg,
            rotation: 0,
            edits: None,
            watermark: None,
        };
        let result = self.call(Lane::Thumb(h.worker), render, RENDER_TIMEOUT).await;
        h.last_used = Instant::now();
        Ok((h.pages, result?.1))
    }

    /// Releases the held Home file, if any.
    pub async fn release_hold(&self) {
        let mut held = self.held.lock().await;
        if let Some(h) = held.take() {
            self.close_held(h.doc, h.worker).await;
        }
    }

    /// Releases the held Home file once it has gone unused for `idle`. A hold or
    /// render in progress counts as use.
    pub async fn release_stale_hold(&self, idle: Duration) {
        let Ok(mut held) = self.held.try_lock() else { return };
        if held.as_ref().is_some_and(|h| h.last_used.elapsed() >= idle)
            && let Some(h) = held.take()
        {
            self.close_held(h.doc, h.worker).await;
        }
    }

    /// Converts a Word file to PDF in a thumbnail worker, so a slow conversion never
    /// blocks viewing or editing. It runs in a fresh process, so its peak does not add
    /// to PDFium's caches, and that process is stopped afterwards, which hands the
    /// converter's memory (fonts, pictures) back to the OS. Returns the checked PDF.
    pub async fn convert_docx(&self, docx: &[u8]) -> Result<(Converted, Vec<u8>), String> {
        let mut slot = self.lock(Lane::Background).await;
        slot.retire();
        let result = self.exchange(&mut slot, &Request::ConvertDocx, docx, CONVERT_TIMEOUT).await;
        slot.retire();
        let (value, pdf) = result?;
        let converted: Converted =
            serde_json::from_value(value).map_err(|_| "The Word converter returned an invalid file.".to_string())?;
        converted.validate(&pdf)?;
        Ok((converted, pdf))
    }

    /// Starts the interactive worker ahead of the first request, so opening the
    /// first file does not wait for a process launch and PDFium start-up.
    pub async fn warm(&self) {
        let mut slot = self.lock(Lane::Interactive).await;
        if self.ensure_proc(&mut slot).is_ok() {
            slot.last_used = Some(Instant::now());
        }
    }

    /// Stops workers that hold documents and have been idle for a while, returning
    /// PDFium's caches to the OS. Busy workers are skipped. A worker with nothing
    /// loaded is left running: it is small and keeps the next request fast.
    pub fn trim_idle(&self) {
        for (i, w) in self.workers.iter().enumerate() {
            let Ok(mut slot) = w.try_lock() else { continue };
            Self::reap(&mut slot);
            let idle = if i == 0 { INTERACTIVE_IDLE } else { BACKGROUND_IDLE };
            let stale = slot.last_used.is_some_and(|t| t.elapsed() >= idle);
            if slot.proc.is_some() && !slot.loaded.is_empty() && stale {
                slot.retire();
            }
        }
    }

    /// macOS: kills any worker whose memory is over `WORKER_MEMORY_LIMIT`, as the Job
    /// Object does on Windows. Runs every `MEMORY_POLL` without taking slot locks, so
    /// it reaches the worker that is busy (and growing). The request in flight then
    /// fails like a crash, and the next request starts a fresh worker.
    #[cfg(target_os = "macos")]
    pub fn enforce_memory_limit(&self) {
        self.enforce_memory_cap(crate::sandbox::WORKER_MEMORY_LIMIT as u64);
    }

    /// Kills workers over `cap` bytes; returns how many.
    #[cfg(target_os = "macos")]
    fn enforce_memory_cap(&self, cap: u64) -> usize {
        let mut watched = self.watched.lock().unwrap();
        watched.retain(|w| w.strong_count() > 0);
        let mut killed = 0;
        for w in watched.iter().filter_map(std::sync::Weak::upgrade) {
            if let Some(u) = crate::sandbox::usage(w.pid)
                && u.started == w.started
                && u.footprint > cap
            {
                eprintln!("[host] PDF engine {} used {} MB; stopping it", w.pid, u.footprint >> 20);
                crate::sandbox::kill(w.pid);
                killed += 1;
            }
        }
        killed
    }

    /// The size of an open document's file, in bytes.
    pub fn size_of(&self, id: DocId) -> Option<u64> {
        self.docs.read().unwrap().get(&id).map(|b| b.len() as u64)
    }

    /// The password a document was opened with, if it needed one.
    pub fn password_of(&self, id: DocId) -> Option<String> {
        self.passwords.read().unwrap().get(&id).map(|p| p.0.clone())
    }

    /// The rotation to send the worker for a page the UI shows turned `shown`: the
    /// worker turns pages on top of their own /Rotate, which the UI's rotation already
    /// includes. A page the pool doesn't know keeps `shown`.
    pub fn worker_rotation(&self, id: DocId, page_index: i32, shown: i32) -> i32 {
        let turns = self.turns.read().unwrap();
        let file = usize::try_from(page_index).ok().and_then(|i| turns.get(&id)?.get(i).copied()).unwrap_or(0);
        extra_rotation(shown, file)
    }

    /// Registers a document's bytes and parses it in the interactive worker.
    /// `password` opens a protected file; a file that needs one and did not get it (or
    /// got the wrong one) fails with `protocol::NEEDS_PASSWORD`.
    pub async fn open(&self, bytes: Vec<u8>, password: Option<String>) -> Result<(DocId, Vec<PageInfo>), String> {
        let id = self.next_doc.fetch_add(1, Ordering::Relaxed);
        if let Some(p) = password {
            self.passwords.write().unwrap().insert(id, Password(p));
        }
        // Copying into shared memory touches every byte; keep it off the async threads.
        let bytes = tokio::task::spawn_blocking(move || Arc::new(DocBytes::new(bytes)))
            .await
            .map_err(|e| e.to_string())?;
        self.docs.write().unwrap().insert(id, bytes.clone());

        let mut slot = self.lock(Lane::Interactive).await;
        let result = self
            .load(&mut slot, id, &bytes, true)
            .await
            .and_then(|(v, _)| serde_json::from_value::<Vec<PageInfo>>(v).map_err(|e| e.to_string()));
        match result {
            Ok(pages) => {
                self.turns.write().unwrap().insert(id, pages.iter().map(|p| p.rotation).collect());
                slot.loaded.insert(id);
                slot.last_used = Some(Instant::now());
                Ok((id, pages))
            }
            Err(e) => {
                drop(slot);
                self.docs.write().unwrap().remove(&id);
                self.passwords.write().unwrap().remove(&id);
                Err(e)
            }
        }
    }

    pub async fn close(&self, id: DocId) {
        self.docs.write().unwrap().remove(&id);
        self.passwords.write().unwrap().remove(&id);
        self.turns.write().unwrap().remove(&id);
        for w in &self.workers {
            let mut slot = w.lock().await;
            Self::reap(&mut slot);
            if slot.loaded.remove(&id) && slot.proc.is_some() {
                let _ = self
                    .exchange(&mut slot, &Request::Close { doc_id: id }, &[], OPEN_TIMEOUT)
                    .await;
            }
        }
    }
}

/// The page count from an `Open` reply.
fn page_count(info: serde_json::Value) -> Result<usize, String> {
    serde_json::from_value::<Vec<PageInfo>>(info).map(|p| p.len()).map_err(|e| e.to_string())
}

/// A document's password, overwritten in memory when it is dropped.
struct Password(String);

impl Drop for Password {
    fn drop(&mut self) {
        // SAFETY: zero bytes are valid UTF-8, so the string stays well-formed.
        unsafe { self.0.as_mut_vec().fill(0) };
    }
}

/// A rotation as the UI shows a page (its file's /Rotate included) as the worker takes
/// it: on top of the file's own. Both in clockwise degrees; the result is 0–270.
pub fn extra_rotation(shown: i32, file: i32) -> i32 {
    (shown - file).rem_euclid(360) / 90 * 90
}

#[cfg(test)]
mod tests;
