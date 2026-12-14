//! The Home page's source and listing.
//!
//! Home shows file covers either for the recent files or for one chosen folder.
//! The choice is stored as JSON in the app's data folder. Like `recent.rs`, the UI
//! never gets a path: it gets an id per file plus a name to show, and asks for a
//! file by id.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::{Deserialize, Serialize};

/// Files shown from a folder.
pub const HOME_FOLDER_CAP: usize = 500;
/// Directory entries read from a folder before giving up on the rest.
pub const HOME_SCAN_CAP: usize = 20_000;
/// Ids kept; past this the table clears.
const MAX_HOME_IDS: usize = 5000;
/// A stored setting larger than this is not read (it was not written by us).
const MAX_STORE_BYTES: u64 = 64 * 1024;
/// A stored path longer than this is dropped.
const MAX_PATH_BYTES: usize = 4096;
const STORE_VERSION: u32 = 1;

#[derive(Serialize, Debug, PartialEq, Clone, Copy)]
#[serde(rename_all = "lowercase")]
pub enum HomeSource {
    Recent,
    Folder,
}

#[derive(Serialize, Debug, PartialEq, Clone, Copy)]
#[serde(rename_all = "lowercase")]
pub enum HomeState {
    Ok,
    Off,
    Missing,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HomeItem {
    pub id: u32,
    pub file_name: String,
    /// Changes when the file does, so a cached cover can be told apart.
    pub stamp: String,
    /// The file is open in a tab right now.
    pub open: bool,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HomeView {
    pub source: HomeSource,
    pub folder_name: Option<String>,
    pub state: HomeState,
    pub items: Vec<HomeItem>,
}

/// What the caller found for the current source.
pub enum Listing {
    RecentOff,
    Missing,
    Files(Vec<(PathBuf, String)>),
}

#[derive(Serialize, Deserialize)]
struct Stored {
    v: u32,
    folder: Option<String>,
}

pub struct Home {
    /// Where the setting is stored; `None` keeps it in memory only.
    file: Option<PathBuf>,
    folder: Option<PathBuf>,
    ids: HashMap<PathBuf, u32>,
    paths: HashMap<u32, PathBuf>,
    next_id: u32,
}

/// `"{len}-{mtime ms}"`, or `""` when the file's metadata can't be read.
pub fn stamp(path: &Path) -> String {
    let Ok(meta) = std::fs::metadata(path) else {
        return String::new();
    };
    let ms = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_millis());
    format!("{}-{}", meta.len(), ms)
}

pub fn stamped(paths: Vec<PathBuf>) -> Vec<(PathBuf, String)> {
    paths
        .into_iter()
        .map(|p| {
            let s = stamp(&p);
            (p, s)
        })
        .collect()
}

/// The PDFs directly inside `dir`, newest modified first (ties by name).
pub fn list_folder(dir: &Path) -> std::io::Result<Vec<(PathBuf, String)>> {
    let mut found: Vec<(std::time::SystemTime, PathBuf, String)> = Vec::new();
    for entry in std::fs::read_dir(dir)?.take(HOME_SCAN_CAP) {
        let Ok(entry) = entry else { continue };
        let path = entry.path();
        let is_pdf = path
            .extension()
            .is_some_and(|e| e.to_string_lossy().eq_ignore_ascii_case("pdf"));
        if !is_pdf {
            continue;
        }
        // `metadata` follows links, so a link to a file counts and a link to a folder does not.
        let Ok(meta) = std::fs::metadata(&path) else { continue };
        if !meta.is_file() {
            continue;
        }
        let mtime = meta.modified().unwrap_or(UNIX_EPOCH);
        let ms = mtime.duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis());
        found.push((mtime, path, format!("{}-{}", meta.len(), ms)));
    }
    found.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.file_name().cmp(&b.1.file_name())));
    found.truncate(HOME_FOLDER_CAP);
    Ok(found.into_iter().map(|(_, p, s)| (p, s)).collect())
}

fn valid_folder(path: &Path) -> bool {
    path.is_absolute() && path.as_os_str().len() <= MAX_PATH_BYTES && !path.to_string_lossy().contains('\0')
}

impl Home {
    /// Reads the stored setting. A missing, oversized or unreadable file means recent files.
    pub fn load(file: Option<PathBuf>) -> Self {
        let folder = file
            .as_deref()
            .and_then(read_store)
            .and_then(|s| s.folder)
            .map(PathBuf::from)
            .filter(|p| valid_folder(p));
        Home { file, folder, ids: HashMap::new(), paths: HashMap::new(), next_id: 1 }
    }

    pub fn folder(&self) -> Option<PathBuf> {
        self.folder.clone()
    }

    /// `None` means recent files. A folder that can't be used is refused and nothing
    /// changes. Otherwise the setting changes, then is stored atomically; like the
    /// recent list, a failed write still keeps the change for this session, and the
    /// error is returned for the caller to log.
    pub fn set_folder(&mut self, folder: Option<PathBuf>) -> Result<(), String> {
        if let Some(f) = &folder {
            if !valid_folder(f) {
                return Err("That folder can't be used.".into());
            }
        }
        self.folder = folder;
        let Some(file) = &self.file else { return Ok(()) };
        let stored = Stored {
            v: STORE_VERSION,
            folder: self.folder.as_ref().map(|f| f.to_string_lossy().into_owned()),
        };
        let bytes = serde_json::to_vec(&stored).map_err(|e| e.to_string())?;
        write_atomically(file, &bytes).map_err(|e| format!("Couldn't save the Home setting: {e}"))
    }

    /// `open` holds the canonical paths of the files open in tabs.
    pub fn view(&mut self, listing: Listing, open: &HashSet<PathBuf>) -> HomeView {
        let source = if self.folder.is_some() { HomeSource::Folder } else { HomeSource::Recent };
        let folder_name = self.folder.as_ref().map(|f| {
            f.file_name().map_or_else(|| f.to_string_lossy().into_owned(), |n| n.to_string_lossy().into_owned())
        });
        let (state, files) = match listing {
            Listing::RecentOff => (HomeState::Off, Vec::new()),
            Listing::Missing => (HomeState::Missing, Vec::new()),
            Listing::Files(files) => (HomeState::Ok, files),
        };
        // Clear before adding, never mid-view, so ids in one view stay valid together.
        if self.ids.len() + files.len() > MAX_HOME_IDS {
            self.ids.clear();
            self.paths.clear();
        }
        let items = files
            .into_iter()
            .map(|(path, stamp)| HomeItem {
                id: self.id_for(&path),
                file_name: path.file_name().map_or_else(|| path.to_string_lossy().into_owned(), |n| n.to_string_lossy().into_owned()),
                open: open.contains(&path),
                stamp,
            })
            .collect();
        HomeView { source, folder_name, state, items }
    }

    pub fn path_of(&self, id: u32) -> Option<PathBuf> {
        self.paths.get(&id).cloned()
    }

    fn id_for(&mut self, path: &Path) -> u32 {
        if let Some(id) = self.ids.get(path) {
            return *id;
        }
        let id = self.next_id;
        self.next_id += 1;
        self.ids.insert(path.to_path_buf(), id);
        self.paths.insert(id, path.to_path_buf());
        id
    }
}

fn read_store(file: &Path) -> Option<Stored> {
    let meta = std::fs::metadata(file).ok()?;
    if !meta.is_file() || meta.len() > MAX_STORE_BYTES {
        return None;
    }
    let stored: Stored = serde_json::from_slice(&std::fs::read(file).ok()?).ok()?;
    (stored.v == STORE_VERSION).then_some(stored)
}

fn write_atomically(file: &Path, bytes: &[u8]) -> std::io::Result<()> {
    if let Some(dir) = file.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let tmp = file.with_extension("json.tmp");
    let result = std::fs::write(&tmp, bytes).and_then(|_| std::fs::rename(&tmp, file));
    if result.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    result
}

#[cfg(test)]
mod tests;
