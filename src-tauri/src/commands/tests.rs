//! Unit tests for `commands.rs`. Kept in their own file so coverage reports can exclude test code.

use super::*;
use serde_json::json;
use std::sync::atomic::{AtomicU32, Ordering};

/// A fresh, empty directory under the system temp dir, removed on drop.
struct TempDir(PathBuf);

impl TempDir {
    fn new() -> Self {
        static N: AtomicU32 = AtomicU32::new(0);
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |d| d.as_nanos());
        let dir = std::env::temp_dir().join(format!(
            "novapdf-test-{}-{nanos}-{}",
            std::process::id(),
            N.fetch_add(1, Ordering::Relaxed)
        ));
        std::fs::create_dir_all(&dir).unwrap();
        TempDir(dir)
    }
    fn path(&self, name: &str) -> PathBuf {
        self.0.join(name)
    }
    fn entries(&self) -> Vec<String> {
        let mut v: Vec<String> = std::fs::read_dir(&self.0)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        v.sort();
        v
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

// ---------- safe_file_name ----------

#[test]
fn safe_file_name_strips_path_and_reserved_characters() {
    assert_eq!(safe_file_name("report.pdf"), "report.pdf");
    assert_eq!(safe_file_name(r#"a/b\c:d*e?f"g<h>i|j.pdf"#), "abcdefghij.pdf");
    assert_eq!(safe_file_name("..\\..\\Windows\\evil.pdf"), "Windowsevil.pdf");
    assert_eq!(safe_file_name("tab\there\u{0}nul\u{7}bell\n.pdf"), "tabherenulbell.pdf");
    assert_eq!(safe_file_name("Tài liệu.pdf"), "Tài liệu.pdf");
}

#[test]
fn safe_file_name_trims_and_drops_leading_dots() {
    assert_eq!(safe_file_name("  spaced.pdf  "), "spaced.pdf");
    assert_eq!(safe_file_name(".hidden.pdf"), "hidden.pdf");
    assert_eq!(safe_file_name("...pdf"), "pdf");
    assert_eq!(safe_file_name(" ./x.pdf"), "x.pdf");
}

#[test]
fn safe_file_name_falls_back_when_empty() {
    for name in ["", "   ", "...", "///", "\u{1}\u{2}", " . "] {
        assert_eq!(safe_file_name(name), "document.pdf", "{name:?}");
    }
}

#[test]
fn safe_file_name_limits_length_in_characters() {
    let out = safe_file_name(&"é".repeat(400));
    assert_eq!(out.chars().count(), 150);
    // Removed characters do not count towards the limit.
    let out = safe_file_name(&format!("{}{}", "/".repeat(200), "a".repeat(10)));
    assert_eq!(out, "a".repeat(10));
}

// ---------- file_name_of ----------

#[test]
fn file_name_of_returns_last_component() {
    // Backslash is a separator only on Windows; elsewhere it is part of a file name.
    #[cfg(windows)]
    assert_eq!(file_name_of(Path::new("C:\\docs\\Report 2024.pdf")), "Report 2024.pdf");
    #[cfg(not(windows))]
    assert_eq!(file_name_of(Path::new("/docs/a\\b.pdf")), "a\\b.pdf");
    assert_eq!(file_name_of(Path::new("/tmp/a/b.PDF")), "b.PDF");
    assert_eq!(file_name_of(Path::new("plain")), "plain");
}

#[test]
fn file_name_of_falls_back_without_a_name() {
    assert_eq!(file_name_of(Path::new("")), "document.pdf");
    assert_eq!(file_name_of(Path::new("/")), "document.pdf");
    assert_eq!(file_name_of(Path::new("some/dir/..")), "document.pdf");
}

// ---------- read_document ----------

#[test]
fn read_document_accepts_a_pdf_header() {
    let dir = TempDir::new();
    let p = dir.path("ok.pdf");
    std::fs::write(&p, b"%PDF-1.7\nrest").unwrap();
    assert_eq!(read_document(&p).unwrap(), (Kind::Pdf, b"%PDF-1.7\nrest".to_vec()));
}

#[test]
fn read_document_finds_header_within_first_1024_bytes() {
    let dir = TempDir::new();
    // Junk before the header is allowed as long as the header ends by byte 1024.
    let mut bytes = vec![b' '; 1019];
    bytes.extend_from_slice(b"%PDF-1.4 tail");
    let p = dir.path("late.pdf");
    std::fs::write(&p, &bytes).unwrap();
    assert!(read_document(&p).is_ok());

    let mut bytes = vec![b' '; 1020];
    bytes.extend_from_slice(b"%PDF-1.4 tail");
    let p = dir.path("too-late.pdf");
    std::fs::write(&p, &bytes).unwrap();
    assert_eq!(read_document(&p).unwrap_err(), NOT_SUPPORTED);
}

#[test]
fn read_document_rejects_non_pdfs() {
    let dir = TempDir::new();
    for (name, bytes) in [
        ("empty.pdf", &b""[..]),
        ("png.pdf", &b"\x89PNG\r\n\x1a\n"[..]),
        ("short.pdf", &b"%PDF"[..]),
        ("lower.pdf", &b"%pdf-1.7"[..]),
    ] {
        let p = dir.path(name);
        std::fs::write(&p, bytes).unwrap();
        assert_eq!(read_document(&p).unwrap_err(), NOT_SUPPORTED, "{name}");
    }
}

#[test]
fn read_capped_refuses_more_than_the_limit() {
    use std::io::Read;
    // A file that keeps growing while it is read never gets past the limit.
    assert_eq!(read_capped(std::io::repeat(b'x'), 10, 4).unwrap(), None);
    assert_eq!(read_capped(std::io::repeat(b'x').take(11), 10, 11).unwrap(), None);
    assert_eq!(read_capped(std::io::repeat(b'x').take(10), 10, 10).unwrap(), Some(vec![b'x'; 10]));
    assert_eq!(read_capped(&b"%PDF-1.7"[..], 10, 0).unwrap(), Some(b"%PDF-1.7".to_vec()));
}

#[test]
fn read_document_rejects_directories_and_missing_files() {
    let dir = TempDir::new();
    let sub = dir.path("folder.pdf");
    std::fs::create_dir(&sub).unwrap();
    assert_eq!(read_document(&sub).unwrap_err(), "This isn't a file.");
    let err = read_document(&dir.path("missing.pdf")).unwrap_err();
    assert!(err.starts_with("Could not read the file:"), "{err}");
}

#[test]
fn read_document_rejects_files_over_the_size_limit_before_reading() {
    let dir = TempDir::new();
    let p = dir.path("huge.pdf");
    let f = std::fs::File::create(&p).unwrap();
    // Extending the length does not write data, so this is fast.
    f.set_len(MAX_FILE_BYTES + 1).unwrap();
    drop(f);
    assert_eq!(read_document(&p).unwrap_err(), "Files over 512 MB can't be opened.");
}

// ---------- sniff / Word files ----------

const ZIP: &[u8] = b"PK\x03\x04rest of a zip";
const OLE: &[u8] = b"\xD0\xCF\x11\xE0\xA1\xB1\x1A\xE1rest";

#[test]
fn sniff_goes_by_content_not_name() {
    assert_eq!(sniff(b"%PDF-1.7"), Ok(Kind::Pdf));
    // A zip that also has a PDF header is a PDF, as it always was.
    assert_eq!(sniff(b"PK\x03\x04 %PDF-1.4"), Ok(Kind::Pdf));
    assert_eq!(sniff(b"<html>").unwrap_err(), NOT_SUPPORTED);
    if cfg!(feature = "docx") {
        assert_eq!(sniff(ZIP), Ok(Kind::Docx));
        assert_eq!(sniff(OLE).unwrap_err(), PROTECTED_OR_DOC);
    } else {
        assert_eq!(sniff(ZIP).unwrap_err(), "This file isn't a PDF.");
        assert_eq!(sniff(OLE).unwrap_err(), "This file isn't a PDF.");
    }
}

#[test]
fn word_files_have_their_own_size_limit() {
    assert!(check_size(Kind::Docx, MAX_DOCX_BYTES).is_ok());
    assert_eq!(
        check_size(Kind::Docx, MAX_DOCX_BYTES + 1).unwrap_err(),
        "Word files over 25 MB can't be opened."
    );
    assert!(check_size(Kind::Pdf, MAX_DOCX_BYTES + 1).is_ok());
    assert!(check_size(Kind::Pdf, MAX_FILE_BYTES + 1).is_err());
}

#[cfg(feature = "docx")]
#[test]
fn read_document_reads_a_zip_as_a_word_file_within_10_mb() {
    let dir = TempDir::new();
    let p = dir.path("a.docx");
    std::fs::write(&p, ZIP).unwrap();
    assert_eq!(read_document(&p).unwrap(), (Kind::Docx, ZIP.to_vec()));

    // Over 25 MB: turned away before the file is read.
    let big = dir.path("big.docx");
    let mut f = std::fs::File::create(&big).unwrap();
    std::io::Write::write_all(&mut f, ZIP).unwrap();
    f.set_len(MAX_DOCX_BYTES + 1).unwrap();
    drop(f);
    assert_eq!(read_document(&big).unwrap_err(), "Word files over 25 MB can't be opened.");

    let old = dir.path("old.doc");
    std::fs::write(&old, OLE).unwrap();
    assert_eq!(read_document(&old).unwrap_err(), PROTECTED_OR_DOC);
}

#[test]
fn extensions_are_compared_without_case() {
    assert!(has_extension(Path::new("a.PDF"), "pdf"));
    assert!(has_extension(Path::new("a.Docx"), "docx"));
    assert!(!has_extension(Path::new("a.doc"), "docx"));
    assert!(!has_extension(Path::new("a"), "pdf"));
}

#[test]
fn open_takes_pdfs_and_import_takes_word_files() {
    // Open: PDFs only, and a Word file is pointed to Import.
    assert_eq!(accepts(Accept::Pdf, Ok(Kind::Pdf)), Ok(Kind::Pdf));
    assert_eq!(accepts(Accept::Pdf, Ok(Kind::Docx)).unwrap_err(), USE_IMPORT);
    assert_eq!(accepts(Accept::Pdf, Err(NOT_SUPPORTED.into())).unwrap_err(), NOT_PDF);
    // Import: Word files only, and a PDF is pointed to Open.
    assert_eq!(accepts(Accept::Word, Ok(Kind::Docx)), Ok(Kind::Docx));
    assert_eq!(accepts(Accept::Word, Ok(Kind::Pdf)).unwrap_err(), USE_OPEN);
    assert_eq!(accepts(Accept::Word, Err(NOT_SUPPORTED.into())).unwrap_err(), NOT_WORD);
    // The recent files list: either.
    assert_eq!(accepts(Accept::Any, Ok(Kind::Pdf)), Ok(Kind::Pdf));
    assert_eq!(accepts(Accept::Any, Ok(Kind::Docx)), Ok(Kind::Docx));
    // Other errors pass through unchanged.
    assert_eq!(accepts(Accept::Pdf, Err("This isn't a file.".into())).unwrap_err(), "This isn't a file.");
    assert_eq!(accepts(Accept::Any, Err(NOT_SUPPORTED.into())).unwrap_err(), NOT_SUPPORTED);
}

// ---------- write_atomically ----------

#[test]
fn write_atomically_writes_and_overwrites_without_leftovers() {
    let dir = TempDir::new();
    let target = dir.path("out.pdf");
    write_atomically(&target, b"%PDF-first").unwrap();
    assert_eq!(std::fs::read(&target).unwrap(), b"%PDF-first");
    write_atomically(&target, b"%PDF-second, longer").unwrap();
    assert_eq!(std::fs::read(&target).unwrap(), b"%PDF-second, longer");
    assert_eq!(dir.entries(), ["out.pdf"]);
}

#[test]
fn write_atomically_cleans_up_on_failure() {
    let dir = TempDir::new();
    // The target is a non-empty directory: the final rename fails.
    let target = dir.path("taken.pdf");
    std::fs::create_dir(&target).unwrap();
    std::fs::write(target.join("keep"), b"x").unwrap();
    let err = write_atomically(&target, b"%PDF-data").unwrap_err();
    assert!(err.starts_with("Couldn't write the file: "), "{err}");
    assert_eq!(dir.entries(), ["taken.pdf"], "temporary file left behind");

    // The folder does not exist: creating the temporary file fails.
    let err = write_atomically(&dir.path("missing").join("x.pdf"), b"%PDF-").unwrap_err();
    assert!(err.starts_with("Couldn't write the file: "), "{err}");
}

#[test]
fn write_atomically_rejects_a_path_without_parent() {
    assert_eq!(write_atomically(Path::new(""), b"x").unwrap_err(), "Invalid save location");
}

// ---------- AppState grants ----------

#[test]
fn grants_are_one_time() {
    let state = AppState::new(Pool::new(None).unwrap(), None, None);
    let a = PathBuf::from("C:\\drop\\a.pdf");
    let b = PathBuf::from("C:\\drop\\b.pdf");
    assert!(!state.take_grant(&a), "nothing granted yet");
    state.grant(&[a.clone(), b.clone(), a.clone()]);
    assert!(state.take_grant(&a));
    assert!(!state.take_grant(&a), "a grant can be used once");
    assert!(!state.take_grant(Path::new("C:\\drop\\c.pdf")));
    assert!(state.take_grant(&b));
    // Granting again (a second drop) re-enables it.
    state.grant(std::slice::from_ref(&a));
    assert!(state.take_grant(&a));
}

// ---------- recent files ----------

#[test]
fn opened_files_go_on_the_recent_list_and_are_stored() {
    let dir = TempDir::new();
    let store = dir.path("recent.json");
    let state = AppState::new(Pool::new(None).unwrap(), Some(store.clone()), None);
    assert!(state.recent_view().enabled);
    state.record_open(dir.path("a.pdf"));
    state.record_open(dir.path("b.pdf"));
    let names: Vec<_> = state.recent_view().items.into_iter().map(|i| i.file_name).collect();
    assert_eq!(names, ["b.pdf", "a.pdf"]);
    // Stored at once, so the next launch has it.
    let again = AppState::new(Pool::new(None).unwrap(), Some(store), None);
    assert_eq!(again.recent_view().items.len(), 2);
}

#[test]
fn a_recent_entry_opens_by_id_only_while_the_file_is_there() {
    let dir = TempDir::new();
    let state = AppState::new(Pool::new(None).unwrap(), None, None);
    let file = dir.path("here.pdf");
    std::fs::write(&file, b"%PDF-1.7").unwrap();
    state.record_open(file.clone());
    state.record_open(dir.path("gone.pdf"));
    let view = state.recent_view();
    let (gone, here) = (view.items[0].id, view.items[1].id);

    assert_eq!(state.recent_target(here).ok(), Some(file));

    // A file that was moved or deleted comes off the list, and the outcome says why.
    let out = state.recent_target(gone).unwrap_err();
    assert_eq!(out.file_name, "gone.pdf");
    assert!(out.error.unwrap().contains("moved or deleted"));
    assert_eq!(state.recent_view().items.len(), 1);

    // An id the list does not have opens nothing.
    let out = state.recent_target(9999).unwrap_err();
    assert!(out.document.is_none());
    assert_eq!(out.file_name, "", "no name to give; the UI names it");
    assert!(out.error.unwrap().contains("no longer in recent files"));
}

#[test]
fn a_recent_list_that_cannot_be_stored_still_works_for_the_session() {
    let dir = TempDir::new();
    // A folder where the file should go: every save fails.
    let store = dir.path("recent.json");
    std::fs::create_dir_all(store.join("blocker")).unwrap();
    let state = AppState::new(Pool::new(None).unwrap(), Some(store), None);
    state.record_open(dir.path("a.pdf"));
    assert_eq!(state.recent_view().items.len(), 1);
}

#[test]
fn each_change_to_the_recent_list_tells_the_listener() {
    use std::sync::Arc;
    let dir = TempDir::new();
    let state = AppState::new(Pool::new(None).unwrap(), None, None);
    // No listener yet: changes still work.
    state.record_open(dir.path("a.pdf"));
    let heard = Arc::new(AtomicU32::new(0));
    let count = heard.clone();
    state.on_recent_change(move || {
        count.fetch_add(1, Ordering::Relaxed);
    });
    let heard = || heard.load(Ordering::Relaxed);
    state.record_open(dir.path("b.pdf"));
    assert_eq!(heard(), 1);
    // Nothing changed (an unknown id): nothing to tell.
    state.change_recent(|r| r.remove(9999));
    assert_eq!(heard(), 1);
    let id = state.recent_view().items[0].id;
    state.change_recent(|r| r.remove(id));
    assert_eq!(heard(), 2);
    // A file gone from disk comes off the list when opened from it.
    let gone = state.recent_view().items[0].id;
    let _ = state.recent_target(gone);
    assert_eq!(heard(), 3);
}

#[test]
fn recent_view_serializes_as_the_ui_reads_it() {
    let state = AppState::new(Pool::new(None).unwrap(), None, None);
    state.record_open(std::env::temp_dir().join("a.pdf"));
    let v = serde_json::to_value(state.recent_view()).unwrap();
    assert_eq!(v["enabled"], json!(true));
    let item = &v["items"][0];
    assert_eq!(item["fileName"], json!("a.pdf"));
    assert!(item["id"].is_u64() && item["openedAt"].is_u64() && item["folder"].is_string());
    // No path the UI could send back.
    assert!(item.get("path").is_none());
}

// ---------- password-protected files ----------

#[test]
fn locked_files_are_held_by_id_and_capped() {
    let mut l = Locked::default();
    let a = l.add(PathBuf::from(r"C:\docs\a.pdf"));
    let b = l.add(PathBuf::from(r"C:\docs\b.pdf"));
    assert_ne!(a, b);
    assert_eq!(l.get(a), Some(PathBuf::from(r"C:\docs\a.pdf")));
    l.remove(a);
    assert_eq!(l.get(a), None);
    assert!(l.get(b).is_some());
    // The oldest is dropped once the cap is reached.
    for i in 0..MAX_LOCKED {
        l.add(PathBuf::from(format!(r"C:\docs\{i}.pdf")));
    }
    assert_eq!(l.get(b), None);
    assert_eq!(l.files.len(), MAX_LOCKED);
}

fn out_page(doc_id: DocId) -> OutputPage {
    serde_json::from_value(json!({ "docId": doc_id, "pageIndex": 0 })).unwrap()
}

#[test]
fn a_save_is_encrypted_with_the_first_protected_files_password() {
    let pw = |id: DocId| match id {
        2 => Some("two".to_string()),
        3 => Some("three".to_string()),
        4 => Some("two".to_string()),
        _ => None,
    };
    let key = || Ok(vec![5u8; 32]);

    // Nothing protected: a plain save, and no key is made.
    let (enc, warn) = save_encryption(&[out_page(1)], pw, || panic!("no key needed")).unwrap();
    assert!(enc.is_none() && warn.is_none());

    // The first protected file in page order decides.
    let (enc, warn) = save_encryption(&[out_page(1), out_page(2), out_page(1)], pw, key).unwrap();
    let enc = enc.unwrap();
    assert_eq!((enc.password.as_str(), enc.key.len()), ("two", 32));
    assert!(warn.is_none());

    // Two files with the same password: no warning.
    let (_, warn) = save_encryption(&[out_page(2), out_page(4)], pw, key).unwrap();
    assert!(warn.is_none());

    // Different passwords: the first wins, and the user is told.
    let (enc, warn) = save_encryption(&[out_page(3), out_page(2)], pw, key).unwrap();
    assert_eq!(enc.unwrap().password, "three");
    assert!(warn.unwrap().contains("different ones"));

    // No random key, no save.
    let err = save_encryption(&[out_page(2)], pw, || Err("no randomness".into())).unwrap_err();
    assert_eq!(err, "no randomness");
}

#[test]
fn random_keys_are_32_bytes_and_differ() {
    let (a, b) = (random_key().unwrap(), random_key().unwrap());
    assert_eq!((a.len(), b.len()), (32, 32));
    assert_ne!(a, b);
}

#[test]
fn open_outcomes_serialize_as_the_ui_reads_them() {
    let failed = serde_json::to_value(OpenOutcome::failed("a.pdf".into(), "Nope")).unwrap();
    assert_eq!(failed, json!({ "fileName": "a.pdf", "document": null, "error": "Nope" }));
    let locked = OpenOutcome { file_name: "b.pdf".into(), document: None, error: None, locked: Some(3) };
    assert_eq!(serde_json::to_value(locked).unwrap()["locked"], json!(3));
    let opened = OpenOutcome {
        file_name: "c.pdf".into(),
        document: Some(OpenedDocument { doc_id: 1, file_name: "c.pdf".into(), pages: vec![], protected: true, converted: None }),
        error: None,
        locked: None,
    };
    assert_eq!(serde_json::to_value(opened).unwrap()["document"]["protected"], json!(true));
}

// ---------- launch command line ----------

#[test]
fn launch_paths_skip_the_program_and_flags_and_resolve_relative_paths() {
    let cwd = std::env::temp_dir();
    let abs = cwd.join("abs.pdf");
    let args = [
        "C:\\Program Files\\NovaPDF\\novapdf.exe".to_string(),
        abs.to_string_lossy().into_owned(),
        "--flag".into(),
        String::new(),
        "rel.pdf".into(),
    ];
    assert_eq!(launch_paths(&args, &cwd), vec![abs, cwd.join("rel.pdf")]);
    assert!(launch_paths(&args[..1], &cwd).is_empty(), "a plain launch names no files");
    assert!(launch_paths::<String>(&[], &cwd).is_empty());
}

#[test]
fn launch_paths_are_capped() {
    let cwd = std::env::temp_dir();
    let args: Vec<String> = std::iter::once("app.exe".to_string())
        .chain((0..MAX_OPEN_BATCH + 10).map(|i| format!("{i}.pdf")))
        .collect();
    assert_eq!(launch_paths(&args, &cwd).len(), MAX_OPEN_BATCH);
}

#[test]
fn launch_files_are_granted_and_taken_once() {
    let state = AppState::new(Pool::new(None).unwrap(), None, None);
    assert!(!state.queue_launch(Vec::new()), "nothing to queue");
    assert!(state.take_launch().is_empty());

    let a = PathBuf::from("C:\\docs\\a.pdf");
    let b = PathBuf::from("C:\\docs\\b.pdf");
    assert!(state.queue_launch(vec![a.clone()]));
    assert!(state.queue_launch(vec![b.clone()]), "a second launch adds to the queue");
    let taken = state.take_launch();
    assert_eq!(taken, vec![a.to_string_lossy(), b.to_string_lossy()]);
    assert!(state.take_launch().is_empty(), "taken once");
    // The UI opens them through open_dropped, which needs the grant.
    assert!(state.take_grant(&a));
    assert!(state.take_grant(&b));
}

#[test]
fn early_launch_files_are_capped_and_taken_once() {
    let early = EarlyLaunch::default();
    assert!(early.take().is_empty());
    early.hold(vec![PathBuf::from("/a.pdf")]);
    early.hold((0..MAX_OPEN_BATCH + 10).map(|i| PathBuf::from(format!("/{i}.pdf"))).collect());
    let taken = early.take();
    assert_eq!(taken.len(), MAX_OPEN_BATCH);
    assert_eq!(taken[0], PathBuf::from("/a.pdf"), "the first files are kept");
    assert!(early.take().is_empty(), "taken once");
}

// ---------- argument / result JSON (must match src/lib/api.ts) ----------

#[test]
fn render_args_parse_as_the_ui_sends_them() {
    let args: RenderArgs = serde_json::from_value(json!({
        "docId": 3, "pageIndex": 1, "width": 900, "format": "jpeg", "rotation": 90,
        "edits": null, "watermark": null, "priority": "thumb"
    }))
    .unwrap();
    assert_eq!((args.doc_id, args.page_index, args.width, args.rotation), (3, 1, 900, 90));
    assert!(matches!(args.format, ImageFormat::Jpeg));
    assert!(matches!(args.priority, Priority::Thumb));
    assert!(args.edits.is_none() && args.watermark.is_none());

    let args: RenderArgs = serde_json::from_value(json!({
        "docId": 1, "pageIndex": 0, "width": 100, "format": "png", "priority": "view"
    }))
    .unwrap();
    assert_eq!(args.rotation, 0);
    assert!(matches!(args.priority, Priority::View));
    let args: RenderArgs = serde_json::from_value(json!({
        "docId": 1, "pageIndex": 0, "width": 1275, "format": "jpeg", "priority": "print"
    }))
    .unwrap();
    assert!(matches!(args.priority, Priority::Print));
    assert!(serde_json::from_value::<RenderArgs>(json!({
        "docId": 1, "pageIndex": 0, "width": 100, "format": "png", "priority": "urgent"
    }))
    .is_err());
}

#[test]
fn save_args_defaults() {
    let args: SaveArgs = serde_json::from_value(json!({
        "pages": [{"docId": 1, "pageIndex": 0, "rotation": 0, "edits": null}],
        "watermark": null, "sanitize": false, "suggestedName": "Report.pdf"
    }))
    .unwrap();
    assert!(!args.sanitize);
    assert_eq!(args.suggested_name, "Report.pdf");
    assert_eq!(args.pages.len(), 1);
    // Sanitizing is on unless the UI explicitly turns it off.
    let args: SaveArgs = serde_json::from_value(json!({"pages": []})).unwrap();
    assert!(args.sanitize);
    assert_eq!(args.suggested_name, "");
    assert!(args.watermark.is_none());
    assert!(args.compress.is_none());
    let args: SaveArgs = serde_json::from_value(json!({"pages": [], "compress": "smallest"})).unwrap();
    assert_eq!(args.compress, Some(CompressLevel::Smallest));
    assert!(serde_json::from_value::<SaveArgs>(json!({"pages": [], "compress": "max"})).is_err());
}

#[test]
fn source_size_counts_each_file_once() {
    let size = |id: DocId| (id != 9).then_some(u64::from(id) * 100);
    assert_eq!(source_size(&[out_page(1), out_page(2), out_page(1)], size), Some(300));
    assert_eq!(source_size(&[], size), Some(0));
    // A document that is no longer open: the size is unknown.
    assert_eq!(source_size(&[out_page(1), out_page(9)], size), None);
}

#[test]
fn outcomes_serialize_as_the_ui_expects() {
    let ok = OpenOutcome {
        file_name: "a.pdf".into(),
        document: Some(OpenedDocument {
            doc_id: 4,
            file_name: "a.pdf".into(),
            pages: vec![PageInfo { width: 612.0, height: 792.0, rotation: 0 }],
            protected: false,
            converted: None,
        }),
        error: None,
        locked: None,
    };
    assert_eq!(
        serde_json::to_value(&ok).unwrap(),
        json!({"fileName": "a.pdf", "error": null,
               "document": {"docId": 4, "fileName": "a.pdf", "pages": [{"width": 612.0, "height": 792.0}], "protected": false}})
    );
    let converted = OpenedDocument {
        doc_id: 5,
        file_name: "c.docx".into(),
        pages: vec![],
        protected: false,
        converted: Some(Converted { missing_fonts: vec!["Calibri".into()] }),
    };
    assert_eq!(serde_json::to_value(&converted).unwrap()["converted"], json!({"missingFonts": ["Calibri"]}));
    let err = OpenOutcome::failed("b.pdf".into(), "nope");
    assert_eq!(
        serde_json::to_value(&err).unwrap(),
        json!({"fileName": "b.pdf", "document": null, "error": "nope"})
    );
    let saved = SaveOutcome { path: "C:\\x.pdf".into(), warnings: vec!["w".into()], protected: true, mixed_passwords: true, size: 10, original_size: None };
    assert_eq!(
        serde_json::to_value(&saved).unwrap(),
        json!({"path": "C:\\x.pdf", "warnings": ["w"], "protected": true, "mixedPasswords": true, "size": 10})
    );
    let compressed = SaveOutcome { path: "y.pdf".into(), warnings: vec![], protected: false, mixed_passwords: false, size: 10, original_size: Some(40) };
    assert_eq!(serde_json::to_value(&compressed).unwrap()["originalSize"], 40);
}

// ---------- open-file de-duplication ----------

fn letter() -> Vec<PageInfo> {
    serde_json::from_value(json!([{ "width": 612.0, "height": 792.0 }])).unwrap()
}

#[test]
fn open_files_hand_back_the_same_document_while_unchanged() {
    let mut files = OpenFiles::default();
    let path = PathBuf::from("C:/docs/a.pdf");
    let stamp: FileStamp = (100, None);
    assert!(files.lookup(&path, stamp).is_none());
    files.remember(path.clone(), stamp, 7, letter(), Kind::Pdf);
    let (doc_id, pages, kind) = files.lookup(&path, stamp).unwrap();
    assert_eq!(kind, Kind::Pdf);
    assert_eq!(doc_id, 7);
    assert_eq!(pages.len(), 1);
    // Changed on disk (another size or time): opened afresh.
    assert!(files.lookup(&path, (101, None)).is_none());
    assert!(files.lookup(&PathBuf::from("C:/docs/b.pdf"), stamp).is_none());
}

#[test]
fn open_files_forget_a_closed_document() {
    let mut files = OpenFiles::default();
    files.remember(PathBuf::from("a.pdf"), (1, None), 1, letter(), Kind::Pdf);
    files.remember(PathBuf::from("b.pdf"), (1, None), 2, letter(), Kind::Pdf);
    files.forget(1);
    assert!(files.lookup(&PathBuf::from("a.pdf"), (1, None)).is_none());
    assert!(files.lookup(&PathBuf::from("b.pdf"), (1, None)).is_some());
}

#[test]
fn identify_uses_the_canonical_path_and_tracks_changes() {
    let dir = TempDir::new();
    let path = dir.path("x.pdf");
    std::fs::write(&path, b"%PDF-1.7").unwrap();
    let (key, stamp) = identify(&path).unwrap();
    // The same file through a different spelling of its path has the same key.
    let (again, _) = identify(&dir.0.join(".").join("x.pdf")).unwrap();
    assert_eq!(key, again);
    std::fs::write(&path, b"%PDF-1.7 longer").unwrap();
    assert_ne!(identify(&path).unwrap().1, stamp);
    assert!(identify(&dir.path("missing.pdf")).is_none());
}

#[test]
fn page_range_is_bounded() {
    assert!(page_range(0, 1).is_ok());
    assert!(page_range(10, crate::protocol::MAX_ANNOT_PAGES).is_ok());
    assert!(page_range(-1, 1).is_err());
    assert!(page_range(0, 0).is_err());
    assert!(page_range(0, crate::protocol::MAX_ANNOT_PAGES + 1).is_err());
}

#[test]
fn watermark_scans_from_the_worker_are_checked() {
    let one = json!({"pages": [{"pageIndex": 0, "objects": [1], "text": [], "annots": []}],
                     "markedObjects": 1, "annotations": 0, "matchingText": 0});
    assert_eq!(check_watermarks(one.clone(), 1).unwrap().marked_objects, 1);
    assert!(check_watermarks(one, 0).is_err());
    assert!(check_watermarks(json!({"pages": 3}), 5).is_err());
    let candidate = json!({"object": 0, "key": "draft", "lone": false});
    let page = |n: usize| json!({"pageIndex": 0, "objects": [], "text": [], "annots": [], "candidates": vec![candidate.clone(); n]});
    let scan = |n: usize| json!({"pages": [page(n)], "markedObjects": 0, "annotations": 0, "matchingText": 0});
    assert_eq!(check_watermarks(scan(2), 1).unwrap().pages[0].candidates.len(), 2);
    assert!(check_watermarks(scan(crate::protocol::MAX_WM_CANDIDATES + 1), 1).is_err());
}

#[test]
fn text_chars_from_the_worker_are_checked() {
    use crate::protocol::TextChars;
    let ok = TextChars { codes: vec![65], boxes: vec![1.0, 2.0, 3.0, 4.0] };
    assert!(check_text_chars(ok).is_ok());
    assert!(check_text_chars(TextChars { codes: vec![65], boxes: vec![1.0] }).is_err());
    assert!(check_text_chars(TextChars { codes: vec![65], boxes: vec![f32::NAN, 0.0, 0.0, 0.0] }).is_err());
}

#[test]
fn comments_from_the_worker_are_checked() {
    let page = |ink: serde_json::Value| {
        json!([{ "pageIndex": 0, "more": 0, "annots": [{
            "index": 0, "subtype": "Ink", "rect": { "x": 0, "y": 0, "width": 1, "height": 1 },
            "contents": "", "truncated": false, "author": "", "date": "", "color": null,
            "popup": null, "inReplyTo": null, "ink": ink,
        }] }])
    };
    let ok = check_annotations(page(json!({ "strokes": [[{ "x": 1, "y": 2 }]], "width": 1, "opacity": 1 }))).unwrap();
    assert_eq!(ok[0].annots[0].ink.as_ref().unwrap().strokes[0][0].y, 2.0);
    assert!(check_annotations(page(json!(null))).is_ok());
    assert!(check_annotations(page(json!({ "strokes": [], "width": 1, "opacity": 1 }))).is_err());
    assert!(check_annotations(page(json!({ "strokes": [[{ "x": 1e9, "y": 2 }]], "width": 1, "opacity": 1 }))).is_err());
    assert!(check_annotations(json!({ "pages": "nope" })).is_err());
    let many = json!(vec![json!({ "pageIndex": 0, "annots": [], "more": 0 }); crate::protocol::MAX_ANNOT_PAGES as usize + 1]);
    assert!(check_annotations(many).is_err());
}

#[test]
fn form_fields_from_the_worker_are_checked() {
    let page = |name: &str| {
        json!([{ "pageIndex": 0, "more": 0, "fields": [{
            "index": 0, "kind": "text", "name": name, "rect": { "x": 0, "y": 0, "width": 1, "height": 1 },
            "value": "v", "checked": false, "options": [], "selected": null, "readOnly": false,
            "multiline": false, "password": false, "maxLen": 5, "fontSize": 0, "align": 0,
        }] }])
    };
    let ok = check_fields(page("city")).unwrap();
    assert_eq!((ok[0].fields[0].name.as_str(), ok[0].fields[0].max_len), ("city", Some(5)));
    assert!(check_fields(json!([])).unwrap().is_empty());
    assert!(check_fields(page(&"n".repeat(crate::protocol::MAX_FIELD_NAME + 1))).is_err());
    assert!(check_fields(json!({ "pages": "nope" })).is_err());
    let many = json!(vec![json!({ "pageIndex": 0, "fields": [], "more": 0 }); crate::protocol::MAX_ANNOT_PAGES as usize + 1]);
    assert!(check_fields(many).is_err());
}

#[test]
fn outlines_from_the_worker_are_checked() {
    let ok = serde_json::json!({ "items": [{ "title": "A", "depth": 0, "pageIndex": 2, "y": null, "open": false }], "truncated": false });
    assert_eq!(check_outline(ok).unwrap().items[0].page_index, Some(2));
    let deep = serde_json::json!({ "items": [{ "title": "A", "depth": 99, "pageIndex": null, "y": null, "open": false }], "truncated": false });
    assert!(check_outline(deep).is_err());
    assert!(check_outline(serde_json::json!({ "items": "nope" })).is_err());
}

// ---------- Home ----------

use crate::home::{HomeSource, HomeState};

fn args(page_index: i32, width: i32) -> CoverArgs {
    CoverArgs { id: 1, page_index, width, hold: false }
}

/// State whose recent list and Home setting are stored in `dir`, with `a.pdf` recorded.
fn state_with(dir: &TempDir) -> AppState {
    let state = AppState::new(
        Pool::new(None).unwrap(),
        Some(dir.path("recent.json")),
        Some(dir.path("home.json")),
    );
    state.record_open(dir.path("a.pdf"));
    state
}

#[test]
fn cover_args_are_bounded() {
    assert!(check_cover_args(&args(0, 170)).is_ok());
    assert!(check_cover_args(&args(3, 16)).is_ok() && check_cover_args(&args(3, 1200)).is_ok());
    assert!(check_cover_args(&args(-1, 170)).is_err());
    assert!(check_cover_args(&args(0, 15)).is_err() && check_cover_args(&args(0, 1201)).is_err());
}

#[test]
fn cover_args_parse_as_the_ui_sends_them() {
    let a: CoverArgs = serde_json::from_value(json!({ "id": 4, "pageIndex": 2, "width": 180, "hold": true })).unwrap();
    assert_eq!((a.id, a.page_index, a.width, a.hold), (4, 2, 180, true));
}

#[test]
fn cover_reply_prefixes_the_page_count_and_checks_the_image() {
    assert_eq!(cover_reply(7, vec![0xFF, 0xD8, 0xFF, 1]).unwrap(), [7, 0, 0, 0, 0xFF, 0xD8, 0xFF, 1]);
    assert_eq!(cover_reply(258, vec![0xFF, 0xD8, 0xFF]).unwrap()[..4], [2, 1, 0, 0]);
    assert_eq!(
        cover_reply(1, b"\x89PNG\r\n\x1a\n".to_vec()).unwrap_err(),
        "The PDF engine returned an invalid image."
    );
    assert!(cover_reply(1, Vec::new()).is_err());
}

#[tokio::test]
async fn home_lists_recent_files_then_a_folder_then_says_it_is_missing() {
    let dir = TempDir::new();
    let state = state_with(&dir);
    let v = state.home_view().await;
    assert_eq!((v.source, v.state, v.items.len()), (HomeSource::Recent, HomeState::Ok, 1));
    assert_eq!(v.items[0].file_name, "a.pdf");

    let folder = dir.path("Invoices");
    std::fs::create_dir_all(&folder).unwrap();
    std::fs::write(folder.join("b.pdf"), b"%PDF-1.7").unwrap();
    state.home.lock().unwrap().set_folder(Some(folder.clone())).unwrap();
    let v = state.home_view().await;
    assert_eq!((v.source, v.state, v.folder_name.as_deref()), (HomeSource::Folder, HomeState::Ok, Some("Invoices")));
    assert_eq!(v.items[0].file_name, "b.pdf");
    assert!(!v.items[0].stamp.is_empty());

    std::fs::remove_dir_all(&folder).unwrap();
    let v = state.home_view().await;
    assert_eq!((v.state, v.items.len()), (HomeState::Missing, 0));
}

#[tokio::test]
async fn home_marks_the_files_open_in_tabs_until_closed() {
    let dir = TempDir::new();
    let state = state_with(&dir);
    state.record_open(dir.path("b.pdf"));
    state.open_files.lock().unwrap().remember(dir.path("a.pdf"), (1, None), 3, letter(), Kind::Pdf);
    let v = state.home_view().await;
    let open: Vec<(&str, bool)> = v.items.iter().map(|i| (i.file_name.as_str(), i.open)).collect();
    assert_eq!(open, [("b.pdf", false), ("a.pdf", true)]);
    assert!(serde_json::to_string(&v).unwrap().contains("\"open\":true"));

    state.open_files.lock().unwrap().forget(3); // what close_document does
    assert!(state.home_view().await.items.iter().all(|i| !i.open));
}

#[tokio::test]
async fn home_with_recent_files_off_is_off() {
    let dir = TempDir::new();
    let state = state_with(&dir);
    state.change_recent(|r| {
        r.set_enabled(false);
        true
    });
    let v = state.home_view().await;
    assert_eq!((v.source, v.state, v.items.len()), (HomeSource::Recent, HomeState::Off, 0));
}

#[tokio::test]
async fn opening_a_moved_recent_file_from_home_takes_it_off_the_list() {
    let dir = TempDir::new();
    let state = state_with(&dir);
    std::fs::write(dir.path("a.pdf"), b"%PDF-1.7").unwrap();
    let id = state.home_view().await.items[0].id;
    std::fs::remove_file(dir.path("a.pdf")).unwrap();

    let out = open_home_entry(&state, id).await;
    assert_eq!(out.file_name, "a.pdf");
    assert_eq!(out.error.as_deref(), Some("It was moved or deleted"));
    assert!(state.recent_view().items.is_empty());
    assert!(state.home_view().await.items.is_empty());
}

#[tokio::test]
async fn opening_from_home_needs_a_known_id_and_a_pdf() {
    let dir = TempDir::new();
    let state = state_with(&dir);
    let out = open_home_entry(&state, 9999).await;
    assert_eq!((out.file_name.as_str(), out.error.as_deref()), ("", Some("It's no longer on Home.")));

    // Still there but not a PDF: it opens like any file, and says why it can't.
    std::fs::write(dir.path("a.pdf"), b"not a pdf").unwrap();
    let id = state.home_view().await.items[0].id;
    let out = open_home_entry(&state, id).await;
    assert_eq!(out.error.as_deref(), Some(NOT_SUPPORTED));
    assert_eq!(state.recent_view().items.len(), 1);
}

#[tokio::test]
async fn a_cover_is_checked_before_any_worker_sees_it() {
    let dir = TempDir::new();
    let state = state_with(&dir);
    std::fs::write(dir.path("a.pdf"), b"not a pdf").unwrap();
    let id = state.home_view().await.items[0].id;
    let cover = |page_index, width, hold| CoverArgs { id, page_index, width, hold };

    assert!(render_cover_entry(&state, cover(-1, 170, false)).await.is_err());
    assert!(render_cover_entry(&state, cover(0, 2000, true)).await.is_err());
    let unknown = CoverArgs { id: 9999, page_index: 0, width: 170, hold: false };
    assert_eq!(render_cover_entry(&state, unknown).await.unwrap_err(), "It's no longer on Home.");
    // Every read goes through `read_document`, held or not.
    for hold in [false, true] {
        assert_eq!(render_cover_entry(&state, cover(0, 170, hold)).await.unwrap_err(), NOT_SUPPORTED);
    }
    assert!(!state.pool.holds(id).await);
    // The read permits come back after a failed read.
    assert_eq!(state.cover_reads.available_permits(), COVER_READS);
}

#[cfg(feature = "docx")]
#[tokio::test]
async fn a_word_file_on_home_has_no_cover_and_opens_only_from_recent_files() {
    let dir = TempDir::new();
    let state = state_with(&dir);
    state.record_open(dir.path("plan.docx"));
    std::fs::write(dir.path("plan.docx"), b"PK\x03\x04rest").unwrap();
    let id = state.home_view().await.items[0].id;
    for hold in [false, true] {
        let args = CoverArgs { id, page_index: 0, width: 170, hold };
        assert_eq!(render_cover_entry(&state, args).await.unwrap_err(), WORD_COVER);
    }
    assert!(!state.pool.holds(id).await);
    assert_eq!(state.cover_reads.available_permits(), COVER_READS);

    // A folder lists PDFs, and takes only those, as Open does: a zip named .pdf is
    // pointed to Import Word file.
    let folder = dir.path("Inbox");
    std::fs::create_dir_all(&folder).unwrap();
    std::fs::write(folder.join("odd.pdf"), b"PK\x03\x04rest").unwrap();
    state.home.lock().unwrap().set_folder(Some(folder)).unwrap();
    let id = state.home_view().await.items[0].id;
    assert_eq!(open_home_entry(&state, id).await.error.as_deref(), Some(USE_IMPORT));
}

#[tokio::test]
async fn choosing_a_home_folder_stores_it_and_lists_it() {
    let dir = TempDir::new();
    let state = state_with(&dir);
    assert!(choose_home_folder_entry(&state, None).await.unwrap().is_none(), "cancelled");
    assert_eq!(state.home.lock().unwrap().folder(), None);

    let folder = dir.path("Scans");
    std::fs::create_dir_all(&folder).unwrap();
    std::fs::write(folder.join("c.pdf"), b"%PDF-1.7").unwrap();
    let v = choose_home_folder_entry(&state, Some(folder.join("."))).await.unwrap().unwrap();
    assert_eq!((v.source, v.folder_name.as_deref(), v.items.len()), (HomeSource::Folder, Some("Scans"), 1));
    // Stored canonical, so the next launch finds it.
    let canonical = std::fs::canonicalize(&folder).unwrap();
    assert_eq!(state.home.lock().unwrap().folder(), Some(canonical.clone()));
    assert_eq!(crate::home::Home::load(Some(dir.path("home.json"))).folder(), Some(canonical));

    assert!(choose_home_folder_entry(&state, Some(folder.join("c.pdf"))).await.is_err(), "a file");
    assert!(choose_home_folder_entry(&state, Some(dir.path("nowhere"))).await.is_err());

    let v = state.use_recent_on_home().await;
    assert_eq!((v.source, v.items[0].file_name.as_str()), (HomeSource::Recent, "a.pdf"));
    assert_eq!(crate::home::Home::load(Some(dir.path("home.json"))).folder(), None);
}

#[tokio::test]
async fn a_home_setting_that_cannot_be_stored_still_applies_for_the_session() {
    let dir = TempDir::new();
    let state = state_with(&dir);
    let scans = dir.path("Scans");
    std::fs::create_dir_all(&scans).unwrap();
    choose_home_folder_entry(&state, Some(scans.clone())).await.unwrap();
    // A folder where the file should go: every save from here on fails.
    std::fs::remove_file(dir.path("home.json")).unwrap();
    std::fs::create_dir_all(dir.path("home.json").join("blocker")).unwrap();

    let v = state.use_recent_on_home().await;
    assert_eq!((v.source, v.items[0].file_name.as_str()), (HomeSource::Recent, "a.pdf"));
    assert_eq!(state.home.lock().unwrap().folder(), None);

    // Choosing a folder works for the session too, instead of failing.
    let v = choose_home_folder_entry(&state, Some(scans)).await.unwrap().unwrap();
    assert_eq!((v.source, v.folder_name.as_deref()), (HomeSource::Folder, Some("Scans")));
}

// ---------- Open and Import Word file stay apart ----------

fn run<F: std::future::Future>(f: F) -> F::Output {
    tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap().block_on(f)
}

#[test]
fn word_import_is_available_only_with_the_feature() {
    assert_eq!(word_import_available(), cfg!(feature = "docx"));
}

#[cfg(debug_assertions)]
#[test]
fn the_dev_folder_pick_is_the_first_line_and_empty_means_cancel() {
    assert_eq!(dev_folder_pick("\n  /tmp/Scans  \n/other\n"), Some(PathBuf::from("/tmp/Scans")));
    assert_eq!(dev_folder_pick(""), None);
    assert_eq!(dev_folder_pick(" \n\n"), None);
}

#[cfg(debug_assertions)]
#[test]
fn dev_pick_lists_one_path_per_line() {
    let dir = TempDir::new();
    let list = dir.path("pick.txt");
    std::fs::write(&list, "  C:\\a.docx \n\nC:\\b.docx\n").unwrap();
    assert_eq!(dev_pick_list(list.as_os_str()), vec![PathBuf::from("C:\\a.docx"), PathBuf::from("C:\\b.docx")]);
    assert!(dev_pick_list(dir.path("missing.txt").as_os_str()).is_empty());
}

#[test]
fn picked_files_are_granted_once_and_capped() {
    let state = AppState::new(Pool::new(None).unwrap(), None, None);
    let picked: Vec<PathBuf> = (0..MAX_OPEN_BATCH + 5).map(|i| PathBuf::from(format!("C:\\w\\{i}.docx"))).collect();
    let paths = state.grant_picked(picked.clone());
    assert_eq!(paths.len(), MAX_OPEN_BATCH);
    assert!(state.take_grant(&picked[0]));
    assert!(!state.take_grant(&picked[0]), "one-time");
    assert!(!state.take_grant(&picked[MAX_OPEN_BATCH]), "past the cap: not granted");
}

#[test]
fn import_needs_a_grant_and_a_word_file() {
    let dir = TempDir::new();
    let state = AppState::new(Pool::new(None).unwrap(), None, None);
    let err = |o: OpenOutcome| o.error.unwrap();

    let not_granted = dir.path("a.docx");
    assert_eq!(err(run(import_word_file(&state, not_granted))), "This file was not picked or dropped.");

    let wrong_ext = dir.path("a.pdf");
    state.grant(std::slice::from_ref(&wrong_ext));
    assert_eq!(err(run(import_word_file(&state, wrong_ext))), "Only Word (.docx) files can be imported.");

    // A PDF named .docx is pointed to Open; other content is not a Word file. Neither
    // reaches the converter.
    let pdf = dir.path("really-a-pdf.docx");
    std::fs::write(&pdf, b"%PDF-1.7\n").unwrap();
    state.grant(std::slice::from_ref(&pdf));
    assert_eq!(err(run(import_word_file(&state, pdf))), USE_OPEN);
    let junk = dir.path("junk.docx");
    std::fs::write(&junk, b"hello").unwrap();
    state.grant(std::slice::from_ref(&junk));
    assert_eq!(err(run(import_word_file(&state, junk))), NOT_WORD);
}

#[test]
fn open_turns_away_word_files() {
    let dir = TempDir::new();
    let state = AppState::new(Pool::new(None).unwrap(), None, None);
    let zip = dir.path("letter.pdf");
    std::fs::write(&zip, b"PK\x03\x04rest").unwrap();
    let outcome = run(open_path(&state, zip, Accept::Pdf));
    assert_eq!(outcome.error.unwrap(), if cfg!(feature = "docx") { USE_IMPORT } else { NOT_PDF });
    assert!(outcome.document.is_none());
}

#[test]
fn an_open_word_file_is_still_turned_away_by_open() {
    // The file is already open (imported): a cache hit must apply the same check.
    let dir = TempDir::new();
    let state = AppState::new(Pool::new(None).unwrap(), None, None);
    let docx = dir.path("plan.docx");
    std::fs::write(&docx, b"PK\x03\x04rest").unwrap();
    let (key, stamp) = identify(&docx).unwrap();
    state.open_files.lock().unwrap().remember(key, stamp, 9, vec![], Kind::Docx);
    let outcome = run(open_path(&state, docx.clone(), Accept::Pdf));
    assert_eq!(outcome.error.unwrap(), USE_IMPORT);
    // Through the recent list (either kind), it switches to the open document.
    let outcome = run(open_path(&state, docx, Accept::Any));
    assert_eq!(outcome.document.unwrap().doc_id, 9);
}
