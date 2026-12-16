use super::*;

/// A pool that runs the real worker binary (the unit-test binary cannot be one).
fn pool() -> Pool {
    let manifest = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
    let mut pool = Pool::new(Some(manifest.join("pdfium"))).unwrap();
    // The test binary sits under target/debug (in deps/ or, with newer cargo,
    // build/novapdf/<hash>/out/); the app binary is target/debug/novapdf (.exe on
    // Windows).
    let app = format!("novapdf{}", std::env::consts::EXE_SUFFIX);
    let test_exe = std::env::current_exe().unwrap();
    let dir = test_exe.ancestors().find(|d| d.join(&app).is_file());
    pool.exe = dir.expect("build the app binary first: cargo build").join(&app);
    pool
}

#[cfg(target_os = "macos")]
fn layout() -> Request {
    serde_json::from_value(serde_json::json!({
        "op": "layout", "text": "one two", "font": {"family": "Helvetica"},
        "size": 12, "width": null
    }))
    .unwrap()
}

// Drives the macOS memory watchdog.
#[cfg(target_os = "macos")]
#[tokio::test]
async fn memory_watchdog_kills_a_worker_over_the_cap_and_the_pool_recovers() {
    let pool = pool();
    pool.warm().await;
    assert_eq!(pool.watched.lock().unwrap().len(), 1);

    // Under the real cap, a fresh worker is left alone.
    assert_eq!(pool.enforce_memory_cap(crate::sandbox::WORKER_MEMORY_LIMIT as u64), 0);
    pool.call(Lane::Interactive, layout(), RENDER_TIMEOUT).await.unwrap();

    // Over a tiny cap it is killed; the next request starts a replacement.
    assert_eq!(pool.enforce_memory_cap(1), 1);
    tokio::time::sleep(Duration::from_millis(200)).await;
    pool.call(Lane::Interactive, layout(), RENDER_TIMEOUT).await.unwrap();

    // The dead worker drops out of the watch list; only the replacement remains.
    assert_eq!(pool.enforce_memory_cap(u64::MAX), 0);
    assert_eq!(pool.watched.lock().unwrap().len(), 1);
}

/// A three-page Letter PDF, one line of Helvetica on each page.
fn three_pages() -> Vec<u8> {
    let mut objects = vec![
        "<< /Type /Catalog /Pages 2 0 R >>".to_string(),
        "<< /Type /Pages /Kids [4 0 R 6 0 R 8 0 R] /Count 3 >>".to_string(),
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".to_string(),
    ];
    for page in 1..=3 {
        let content = format!("BT /F1 24 Tf 72 700 Td (Page {page}) Tj ET");
        let next = objects.len() + 2;
        objects.push(format!(
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents {next} 0 R >>"
        ));
        objects.push(format!("<< /Length {} >>\nstream\n{content}\nendstream", content.len() + 1));
    }
    let mut pdf = b"%PDF-1.7\n".to_vec();
    let mut offsets = Vec::new();
    for (i, o) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        pdf.extend(format!("{} 0 obj\n{o}\nendobj\n", i + 1).into_bytes());
    }
    let xref = pdf.len();
    pdf.extend(format!("xref\n0 {}\n0000000000 65535 f \n", objects.len() + 1).into_bytes());
    for off in offsets {
        pdf.extend(format!("{off:010} 00000 n \n").into_bytes());
    }
    pdf.extend(format!("trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n", objects.len() + 1).into_bytes());
    pdf
}

/// `three_pages()` with an open password (RC4 128-bit, as in `tests/worker_process.rs`).
fn protected() -> Vec<u8> {
    use lopdf::{Document, EncryptionState, EncryptionVersion, Object, Permissions};
    let mut doc = Document::load_mem(&three_pages()).unwrap();
    let id = Object::string_literal(b"0123456789abcdef".to_vec());
    doc.trailer.set("ID", vec![id.clone(), id]);
    let state = EncryptionState::try_from(EncryptionVersion::V2 {
        document: &doc,
        owner_password: "owner-only",
        user_password: "open sesame",
        key_length: 128,
        permissions: Permissions::all(),
    })
    .unwrap();
    doc.encrypt(&state).unwrap();
    let mut out = Vec::new();
    doc.save_to(&mut out).unwrap();
    out
}

/// `three_pages()` with page 2 turned /Rotate 90 and page 3 /Rotate 180.
fn turned() -> Vec<u8> {
    let mut doc = lopdf::Document::load_mem(&three_pages()).unwrap();
    let pages = doc.get_pages();
    for (n, turn) in [(2, 90), (3, 180)] {
        let id = pages[&n];
        doc.get_object_mut(id).unwrap().as_dict_mut().unwrap().set("Rotate", turn);
    }
    let mut out = Vec::new();
    doc.save_to(&mut out).unwrap();
    out
}

#[tokio::test]
async fn open_gives_each_page_its_turn_and_its_size_unturned() {
    let pool = pool();
    let (id, pages) = pool.open(turned(), None).await.unwrap();
    let got: Vec<(f32, f32, i32)> = pages.iter().map(|p| (p.width, p.height, p.rotation)).collect();
    assert_eq!(got, [(612.0, 792.0, 0), (612.0, 792.0, 90), (612.0, 792.0, 180)]);
    // The UI's rotation includes the file's turn; the worker's goes on top of it.
    assert_eq!(pool.worker_rotation(id, 1, 90), 0);
    assert_eq!(pool.worker_rotation(id, 1, 180), 90);
    assert_eq!(pool.worker_rotation(id, 1, 0), 270);
    assert_eq!(pool.worker_rotation(id, 2, 180), 0);
    assert_eq!(pool.worker_rotation(id, 0, 90), 90);
    assert_eq!(pool.worker_rotation(id, 9, 90), 90); // a page it doesn't know
    assert_eq!(pool.worker_rotation(id, -1, 90), 90);
    pool.close(id).await;
    assert_eq!(pool.worker_rotation(id, 1, 90), 90); // forgotten with the document
}

#[test]
fn extra_rotation_is_the_turn_on_top_of_the_files() {
    assert_eq!(extra_rotation(90, 0), 90);
    assert_eq!(extra_rotation(90, 90), 0);
    assert_eq!(extra_rotation(0, 90), 270);
    assert_eq!(extra_rotation(270, 180), 90);
    assert_eq!(extra_rotation(450, 0), 90);
    assert_eq!(extra_rotation(-90, 0), 270);
}

#[tokio::test]
async fn a_cover_renders_one_page_and_leaves_nothing_loaded() {
    let pool = pool();
    let (pages, jpeg) = pool.cover(three_pages(), 1, 170).await.unwrap();
    assert_eq!(pages, 3);
    assert!(jpeg.starts_with(&[0xFF, 0xD8, 0xFF]));
    assert!(pool.docs.read().unwrap().is_empty());
    for w in &pool.workers[1..] {
        assert!(w.lock().await.loaded.is_empty());
    }
    assert!(pool.workers[0].lock().await.proc.is_none()); // worker 0 never started
}

#[tokio::test]
async fn a_bad_cover_fails_and_the_next_one_renders() {
    let pool = pool();
    assert!(pool.cover(b"%PDF-1.7\ngarbage".to_vec(), 0, 170).await.is_err());
    assert!(pool.cover(three_pages(), 9, 170).await.is_err()); // past the last page: closed anyway
    assert_eq!(pool.cover(three_pages(), 0, 170).await.unwrap().0, 3);
}

#[tokio::test]
async fn a_protected_file_says_so() {
    assert_eq!(pool().cover(protected(), 0, 170).await.unwrap_err(), crate::protocol::NEEDS_PASSWORD);
    let pool = pool();
    assert_eq!(pool.hold(1, protected()).await.unwrap_err(), crate::protocol::NEEDS_PASSWORD);
    assert!(!pool.holds(1).await);
    assert!(pool.docs.read().unwrap().is_empty());
}

#[tokio::test]
async fn one_file_is_held_at_a_time() {
    let pool = pool();
    assert_eq!(pool.hold(1, three_pages()).await.unwrap(), 3);
    assert!(pool.holds(1).await);
    assert_eq!(pool.render_held(1, 2, 170).await.unwrap().0, 3);
    pool.hold(2, three_pages()).await.unwrap();
    assert!(!pool.holds(1).await && pool.holds(2).await);
    assert_eq!(pool.docs.read().unwrap().len(), 1);
    assert_eq!(pool.render_held(1, 0, 170).await.unwrap_err(), NOT_HELD);
    pool.release_stale_hold(Duration::from_secs(60)).await;
    assert!(pool.holds(2).await);
    pool.release_stale_hold(Duration::ZERO).await;
    assert!(!pool.holds(2).await);
    assert!(pool.docs.read().unwrap().is_empty());
    for w in &pool.workers {
        assert!(w.lock().await.loaded.is_empty());
    }
}

/// A held file survives its worker being recycled or killed: the next render loads
/// it again from the bytes the host keeps.
#[tokio::test]
async fn a_held_file_reloads_after_its_worker_is_retired() {
    let pool = pool();
    pool.hold(7, three_pages()).await.unwrap();
    let worker = pool.held.lock().await.as_ref().unwrap().worker;
    pool.workers[1 + worker].lock().await.retire();
    let (pages, jpeg) = pool.render_held(7, 0, 170).await.unwrap();
    assert_eq!(pages, 3);
    assert!(jpeg.starts_with(&[0xFF, 0xD8, 0xFF]));
    pool.release_hold().await;
    assert!(!pool.holds(7).await);
    assert!(pool.docs.read().unwrap().is_empty());
}

#[tokio::test]
async fn a_thumb_lane_picks_the_same_worker_every_time() {
    let pool = pool();
    let n = pool.workers.len() - 1;
    for i in [0, 1, n, n + 1, 7] {
        let slot = pool.lock_slot(Lane::Thumb(i)).await;
        // While it is locked, the worker `Thumb(i)` names is the one that is busy.
        assert!(pool.workers[1 + i % n].try_lock().is_err());
        drop(slot);
    }
}

#[tokio::test]
async fn holding_the_held_file_again_keeps_it_loaded() {
    let pool = pool();
    assert_eq!(pool.hold(1, three_pages()).await.unwrap(), 3);
    let doc = pool.held.lock().await.as_ref().unwrap().doc;
    assert_eq!(pool.hold(1, three_pages()).await.unwrap(), 3);
    assert_eq!(pool.held.lock().await.as_ref().unwrap().doc, doc, "not reloaded");
    assert_eq!(pool.docs.read().unwrap().len(), 1);
    pool.release_hold().await;
}

/// The held file is only ever loaded on its own thumbnail worker, so letting go of it
/// never waits for worker 0 (which may be busy with a long save).
#[tokio::test]
async fn a_hold_switch_never_waits_on_worker_0() {
    let pool = pool();
    let quick = Duration::from_secs(20);
    pool.hold(1, three_pages()).await.unwrap();
    let busy = pool.workers[0].lock().await;
    tokio::time::timeout(quick, pool.hold(2, three_pages())).await.expect("switch waited").unwrap();
    assert!(pool.holds(2).await);
    let locked = tokio::time::timeout(quick, pool.hold(3, protected())).await.expect("failed hold waited");
    assert_eq!(locked.unwrap_err(), crate::protocol::NEEDS_PASSWORD);
    pool.hold(4, three_pages()).await.unwrap();
    tokio::time::timeout(quick, pool.release_hold()).await.expect("release waited");
    pool.hold(5, three_pages()).await.unwrap();
    tokio::time::timeout(quick, pool.release_stale_hold(Duration::ZERO)).await.expect("idle release waited");
    assert!(!pool.holds(5).await);
    drop(busy);
    assert!(pool.docs.read().unwrap().is_empty());
    for w in &pool.workers {
        assert!(w.lock().await.loaded.is_empty());
    }
}

#[tokio::test]
async fn print_renders_use_every_worker_thumbnails_never_the_interactive_one() {
    let pool = Pool::new(None).unwrap();
    let n = pool.workers.len();
    assert!(n >= 2);
    let wait = Duration::from_millis(50);

    // Every thumbnail worker busy: Background waits, even with the interactive one free.
    let busy: Vec<_> = pool.workers[1..].iter().map(|w| w.try_lock().unwrap()).collect();
    assert!(tokio::time::timeout(wait, pool.lock_slot(Lane::Background)).await.is_err());
    // Any takes the interactive worker.
    let any = tokio::time::timeout(wait, pool.lock_slot(Lane::Any)).await.unwrap();
    assert!(pool.workers[0].try_lock().is_err());
    drop((any, busy));

    // Any spreads over all of them: n locks held at once are n different workers.
    let mut held = Vec::new();
    for _ in 0..n {
        held.push(tokio::time::timeout(wait, pool.lock_slot(Lane::Any)).await.unwrap());
    }
    assert!(pool.workers.iter().all(|w| w.try_lock().is_err()));
    // With all of them taken, it waits for the next in turn.
    assert!(tokio::time::timeout(wait, pool.lock_slot(Lane::Any)).await.is_err());
}
