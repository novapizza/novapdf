//! Unit tests for `home.rs`. Kept in their own file so coverage reports can exclude test code.

use super::*;
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::{Duration, SystemTime};

/// A fresh, empty directory under the system temp dir, removed on drop.
struct TempDir(PathBuf);

impl TempDir {
    fn new() -> Self {
        static N: AtomicU32 = AtomicU32::new(0);
        let dir = std::env::temp_dir().join(format!(
            "novapdf-home-test-{}-{}-{}",
            std::process::id(),
            crate::recent::now_ms(),
            N.fetch_add(1, Ordering::Relaxed)
        ));
        std::fs::create_dir_all(&dir).unwrap();
        TempDir(dir)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

impl std::ops::Deref for TempDir {
    type Target = Path;
    fn deref(&self) -> &Path {
        &self.0
    }
}

fn file_name(p: &Path) -> String {
    p.file_name().unwrap().to_string_lossy().into_owned()
}

/// Writes a file whose modified time is `secs` after the epoch.
fn write_at(path: &Path, secs: u64) {
    std::fs::write(path, b"%PDF-1.7").unwrap();
    let f = std::fs::File::options().write(true).open(path).unwrap();
    f.set_modified(SystemTime::UNIX_EPOCH + Duration::from_secs(secs)).unwrap();
}

#[test]
fn list_folder_lists_pdfs_directly_inside_newest_first() {
    let dir = TempDir::new();
    write_at(&dir.join("a.pdf"), 1000);
    write_at(&dir.join("B.PDF"), 2000);
    write_at(&dir.join("notes.txt"), 3000);
    std::fs::create_dir(dir.join("sub")).unwrap();
    write_at(&dir.join("sub/c.pdf"), 4000);
    let names: Vec<_> = list_folder(&dir).unwrap().iter().map(|(p, _)| file_name(p)).collect();
    assert_eq!(names, ["B.PDF", "a.pdf"]);
}

#[test]
fn list_folder_breaks_ties_by_name() {
    let dir = TempDir::new();
    write_at(&dir.join("b.pdf"), 1000);
    write_at(&dir.join("a.pdf"), 1000);
    let names: Vec<_> = list_folder(&dir).unwrap().iter().map(|(p, _)| file_name(p)).collect();
    assert_eq!(names, ["a.pdf", "b.pdf"]);
}

#[test]
fn list_folder_caps_the_list() {
    let dir = TempDir::new();
    for i in 0..505 {
        std::fs::write(dir.join(format!("f{i}.pdf")), b"%PDF-").unwrap();
    }
    assert_eq!(list_folder(&dir).unwrap().len(), HOME_FOLDER_CAP);
}

#[test]
fn list_folder_fails_on_a_missing_folder() {
    let dir = TempDir::new();
    assert!(list_folder(&dir.join("gone")).is_err());
}

#[test]
fn stamp_changes_when_the_file_is_rewritten() {
    let dir = TempDir::new();
    let f = dir.join("a.pdf");
    std::fs::write(&f, b"%PDF-1.7").unwrap();
    let a = stamp(&f);
    std::fs::write(&f, b"%PDF-1.7 longer").unwrap();
    assert_ne!(stamp(&f), a);
    assert_eq!(stamp(&dir.join("gone.pdf")), "");
}

#[test]
fn stamped_pairs_each_path_with_its_stamp() {
    let dir = TempDir::new();
    let f = dir.join("a.pdf");
    std::fs::write(&f, b"%PDF-").unwrap();
    let s = stamped(vec![f.clone()]);
    assert_eq!(s, vec![(f.clone(), stamp(&f))]);
}

fn abs(name: &str) -> PathBuf {
    std::env::temp_dir().join("docs").join(name)
}

#[test]
fn the_same_path_keeps_its_id_across_views() {
    let (p1, p2) = (abs("1.pdf"), abs("2.pdf"));
    let mut h = Home::load(None);
    let v1 = h.view(Listing::Files(vec![(p1.clone(), "1".into()), (p2.clone(), "2".into())]), &HashSet::new());
    let v2 = h.view(Listing::Files(vec![(p2.clone(), "3".into())]), &HashSet::new());
    assert_eq!(v2.items[0].id, v1.items[1].id);
    assert_eq!(v2.items[0].stamp, "3");
    assert_eq!(h.path_of(v1.items[0].id), Some(p1));
    assert_eq!(h.path_of(999_999), None);
}

#[test]
fn views_say_source_state_and_folder_name_never_a_path() {
    let dir = TempDir::new();
    let mut h = Home::load(None);
    assert_eq!(
        h.view(Listing::RecentOff, &HashSet::new()),
        HomeView { source: HomeSource::Recent, folder_name: None, state: HomeState::Off, items: vec![] }
    );
    h.set_folder(Some(dir.join("Invoices"))).unwrap();
    let v = h.view(Listing::Missing, &HashSet::new());
    assert_eq!((v.source, v.state, v.folder_name.as_deref()), (HomeSource::Folder, HomeState::Missing, Some("Invoices")));
    let json = serde_json::to_string(&h.view(Listing::Files(vec![(dir.join("Invoices/x.pdf"), "s".into())]), &HashSet::new())).unwrap();
    assert!(!json.contains(&*dir.to_string_lossy()));
    assert!(json.contains("\"fileName\":\"x.pdf\"") && json.contains("\"folderName\":\"Invoices\""));
    assert!(json.contains("\"state\":\"ok\"") && json.contains("\"source\":\"folder\""));
}

#[test]
fn set_folder_none_goes_back_to_recent() {
    let mut h = Home::load(None);
    h.set_folder(Some(abs("Invoices"))).unwrap();
    h.set_folder(None).unwrap();
    assert_eq!(h.folder(), None);
    assert_eq!(h.view(Listing::RecentOff, &HashSet::new()).source, HomeSource::Recent);
}

#[test]
fn the_folder_survives_a_reload_and_a_bad_store_is_ignored() {
    let dir = TempDir::new();
    let folder = dir.join("Invoices");
    let file = dir.join("home.json");
    Home::load(Some(file.clone())).set_folder(Some(folder.clone())).unwrap();
    assert_eq!(Home::load(Some(file.clone())).folder(), Some(folder));
    for bad in [
        &br#"{"v":1,"folder":"relative/path"}"#[..],
        b"not json",
        br#"{"v":2,"folder":"/abs"}"#,
        br#"{"v":1,"folder":"/a\u0000b"}"#,
    ] {
        std::fs::write(&file, bad).unwrap();
        assert_eq!(Home::load(Some(file.clone())).folder(), None);
    }
    std::fs::write(&file, vec![b' '; 70 * 1024]).unwrap();
    assert_eq!(Home::load(Some(file)).folder(), None);
}

#[test]
fn a_folder_over_the_length_cap_is_refused() {
    let mut h = Home::load(None);
    let long = std::env::temp_dir().join("a".repeat(5000));
    assert!(h.set_folder(Some(long)).is_err());
    assert!(h.set_folder(Some(PathBuf::from("relative"))).is_err());
    // Refused, so nothing changed.
    assert_eq!(h.folder(), None);
    h.set_folder(Some(abs("Invoices"))).unwrap();
    assert!(h.set_folder(Some(PathBuf::from("relative"))).is_err());
    assert_eq!(h.folder(), Some(abs("Invoices")));
}

/// Like the recent list: a store that can't be written still changes the setting for
/// this session, and the caller gets the error to log.
#[test]
fn a_setting_that_cannot_be_stored_still_applies_for_the_session() {
    let dir = TempDir::new();
    let file = dir.join("home.json");
    let mut h = Home::load(Some(file.clone()));
    h.set_folder(Some(abs("Invoices"))).unwrap();
    std::fs::remove_file(&file).unwrap();
    std::fs::create_dir_all(file.join("blocker")).unwrap();
    assert!(h.set_folder(None).unwrap_err().contains("Couldn't save"));
    assert_eq!(h.folder(), None);
    assert!(h.set_folder(Some(abs("Scans"))).is_err());
    assert_eq!(h.folder(), Some(abs("Scans")));
}

#[test]
fn ids_reset_past_the_cap_without_reusing_numbers() {
    let mut h = Home::load(None);
    let first = abs("first.pdf");
    let v1 = h.view(Listing::Files(vec![(first.clone(), "s".into())]), &HashSet::new());
    let old = v1.items[0].id;
    let many: Vec<_> = (0..MAX_HOME_IDS).map(|i| (abs(&format!("m{i}.pdf")), String::new())).collect();
    h.view(Listing::Files(many), &HashSet::new());
    assert_eq!(h.path_of(old), None);
    let v3 = h.view(Listing::Files(vec![(first, "s".into())]), &HashSet::new());
    assert!(v3.items[0].id > old);
}
