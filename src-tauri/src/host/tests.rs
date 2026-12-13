use super::*;

/// A pool that runs the real worker binary (the unit-test binary cannot be one).
#[cfg(target_os = "macos")]
fn pool() -> Pool {
    let manifest = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
    let mut pool = Pool::new(Some(manifest.join("pdfium"))).unwrap();
    // target/debug/deps/<test binary> -> target/debug/novapdf
    pool.exe = std::env::current_exe().unwrap().parent().unwrap().parent().unwrap().join("novapdf");
    assert!(pool.exe.exists(), "build the app binary first: {}", pool.exe.display());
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
