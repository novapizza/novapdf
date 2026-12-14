//! Unit tests for `lib.rs`. Kept in their own file so coverage reports can exclude test code.

use super::*;

fn allowed(s: &str) -> bool {
    is_app_url(&Url::parse(s).unwrap())
}

#[test]
fn app_urls_are_allowed() {
    assert!(allowed("tauri://localhost"));
    assert!(allowed("tauri://localhost/index.html#/doc"));
    assert!(allowed("http://tauri.localhost/"));
    assert!(allowed("https://tauri.localhost/assets/app.js"));
    // Hosts are case-insensitive and normalised by the URL parser.
    assert!(allowed("HTTP://TAURI.LOCALHOST/"));
}

#[test]
fn localhost_is_allowed_only_in_debug_builds() {
    assert_eq!(allowed("http://localhost:1420/"), cfg!(debug_assertions));
    assert_eq!(allowed("https://localhost/"), cfg!(debug_assertions));
}

#[test]
fn other_hosts_and_schemes_are_rejected() {
    for url in [
        "https://example.com/",
        "http://tauri.localhost.evil.com/",
        "http://evil.com/tauri.localhost",
        "http://tauri.localhost@evil.com/",
        "http://evil.tauri.localhost/",
        "http://127.0.0.1:1420/",
        "http://localhost.evil.com/",
        "ftp://tauri.localhost/",
        "file:///C:/Windows/win.ini",
        "javascript:alert(1)",
        "data:text/html,<script>alert(1)</script>",
        "about:blank",
        "mailto:a@b.c",
    ] {
        assert!(!allowed(url), "{url} should be rejected");
    }
}

// ---------- drop overlay ----------

#[test]
fn only_file_drags_show_the_drop_overlay() {
    use tauri::PhysicalPosition;
    let position = PhysicalPosition::new(10.0, 20.0);
    let files = vec![PathBuf::from(r"C:\docs\a.pdf")];
    assert_eq!(drag_hover(&DragDropEvent::Enter { paths: files.clone(), position }), Some(true));
    assert_eq!(
        drag_hover(&DragDropEvent::Enter { paths: Vec::new(), position }),
        Some(false),
        "dragged text or links carry no paths"
    );
    assert_eq!(drag_hover(&DragDropEvent::Over { position }), None, "moving changes nothing");
    assert_eq!(drag_hover(&DragDropEvent::Leave), Some(false));
    assert_eq!(drag_hover(&DragDropEvent::Drop { paths: files, position }), Some(false));
}

// ---------- macOS open-documents event ----------

#[test]
fn opened_urls_keep_only_local_files() {
    let file = if cfg!(windows) { "file:///C:/docs/a%20b.pdf" } else { "file:///docs/a%20b.pdf" };
    let urls = ["https://example.com/x.pdf", file, "mailto:a@b.c"]
        .map(|s| Url::parse(s).unwrap())
        .to_vec();
    let expected = if cfg!(windows) { r"C:\docs\a b.pdf" } else { "/docs/a b.pdf" };
    assert_eq!(file_paths(urls), vec![PathBuf::from(expected)]);
}

// ---------- files the OS asks us to open ----------

#[test]
fn files_opened_before_setup_are_held_and_queued_once_setup_runs() {
    // macOS cold launch: the open-documents event comes before setup has made AppState.
    let app = tauri::test::mock_builder()
        .manage(EarlyLaunch::default())
        .build(tauri::test::mock_context(tauri::test::noop_assets()))
        .unwrap();
    let handle = app.handle();
    let a = PathBuf::from("/Users/me/a.pdf");
    let b = PathBuf::from("/Users/me/b.pdf");
    queue_launch_and_notify(handle, vec![a.clone()]);
    queue_launch_and_notify(handle, Vec::new());

    // What setup does once AppState exists.
    handle.manage(AppState::new(Pool::new(None).unwrap(), None, None));
    let held = handle.state::<EarlyLaunch>().take();
    assert_eq!(held, vec![a.clone()], "the early file was kept, not dropped");
    assert!(handle.state::<AppState>().queue_launch(held));
    assert!(handle.state::<EarlyLaunch>().take().is_empty(), "held files are handed over once");

    // While the app runs, files go straight to the queue.
    queue_launch_and_notify(handle, vec![b.clone()]);
    assert!(handle.state::<EarlyLaunch>().take().is_empty());
    let state = handle.state::<AppState>();
    assert_eq!(state.take_launch(), vec![a.to_string_lossy(), b.to_string_lossy()]);
    // Both are granted, so the UI can open them through open_dropped.
    assert!(state.take_grant(&a));
    assert!(state.take_grant(&b));
}

