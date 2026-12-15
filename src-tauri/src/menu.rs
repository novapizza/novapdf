//! The native menu bar on macOS: Tauri's default menu with a real File menu
//! (Open, Open Recent, Merge, Close Tab, Save As) and View menu, and Quit and
//! Close Window routed through the UI's unsaved-changes prompt. Windows has no
//! menu bar; the UI's buttons and shortcuts cover the same commands there.
//!
//! The menu is a consumer of the recent files list like the UI: it shows names,
//! never paths, and a click sends the entry's id to the UI, which opens it with
//! `open_recent` exactly as its own list does. Every other item also goes to the
//! UI ("menu" event), so a menu click and the matching button or shortcut run
//! the same code. The UI says which commands can run (`set_menu_state`), and the
//! items follow.
//!
//! Shortcuts: the items show their keys, and the page handles them first. WebKit
//! hands a key equivalent to the page before the menu; when the page's keydown
//! handler takes it (`preventDefault`), the menu never sees it. Only a key the
//! page lets through (a dialog has the keyboard) reaches the menu, where the
//! items are disabled while a dialog is open. So each key runs once.
//!
//! The model (which items, labels, enabled state) is plain data built by pure
//! functions, tested in `menu/tests.rs`; only `native` touches AppKit.

use std::sync::Mutex;

use serde::{Deserialize, Serialize};

use crate::recent::{RecentItem, RecentView};

/// The app menu's Quit, replaced so a quit asks about unsaved changes first:
/// the UI hears "quit-requested" and calls `quit_app` once it may go. The
/// system's own Quit ends the process without an event the app can stop.
pub const MENU_QUIT: &str = "quit";
/// Window › Close Window, replaced by one without ⌘W (File › Close Tab owns it).
pub const MENU_CLOSE_WINDOW: &str = "window.close";
const OPEN: &str = "file.open";
const IMPORT_WORD: &str = "file.importWord";
const MERGE: &str = "file.merge";
const CLOSE_TAB: &str = "file.close";
const SAVE: &str = "file.save";
const COMPRESS: &str = "file.compress";
const PRINT: &str = "file.print";
const CLEAR_RECENT: &str = "file.recent.clear";
const RECENT_PREFIX: &str = "file.recent.";
const SHOW_HOME: &str = "view.home";
const SHOW_READ: &str = "view.read";
const SHOW_EDIT: &str = "view.edit";
const SHOW_GRID: &str = "view.grid";

/// The view in front, for View's check marks.
#[derive(Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum View {
    Home,
    Read,
    Edit,
    Grid,
}

/// What the UI reports: which commands can run now.
#[derive(Deserialize, Clone, Copy, Debug, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MenuState {
    /// A document tab is open (Close Tab, the views).
    pub has_tab: bool,
    /// Save As can run (a document with pages, nothing busy).
    pub can_save: bool,
    /// A dialog has the keyboard: every File and View item is off, as under a sheet.
    pub modal: bool,
    /// The view on screen; `None` while there is none (no tab, Settings).
    pub view: Option<View>,
}

/// One menu entry, before it becomes an AppKit item.
#[derive(Debug, PartialEq)]
pub enum Entry {
    Item { id: String, text: String, enabled: bool, accel: Option<&'static str> },
    Check { id: String, text: String, enabled: bool, checked: bool },
    Separator,
    Submenu { text: String, enabled: bool, items: Vec<Entry> },
    /// The system's Toggle Full Screen item (⌃⌘F).
    FullScreen,
}

/// What a click asks the UI to do. Sent as the "menu" event's payload.
#[derive(Serialize, Debug, PartialEq, Eq, Clone, Copy)]
#[serde(tag = "action", rename_all = "camelCase")]
pub enum MenuAction {
    Open,
    ImportWord,
    Merge,
    Close,
    Save,
    Compress,
    Print,
    OpenRecent { id: u32 },
    ClearRecent,
    ShowHome,
    ShowRead,
    ShowEdit,
    ShowGrid,
}

/// The UI's action for a menu item id; `None` for items Rust handles itself
/// (Quit, Close Window) or does not know.
pub fn action_for(id: &str) -> Option<MenuAction> {
    Some(match id {
        OPEN => MenuAction::Open,
        IMPORT_WORD => MenuAction::ImportWord,
        MERGE => MenuAction::Merge,
        CLOSE_TAB => MenuAction::Close,
        SAVE => MenuAction::Save,
        COMPRESS => MenuAction::Compress,
        PRINT => MenuAction::Print,
        CLEAR_RECENT => MenuAction::ClearRecent,
        SHOW_HOME => MenuAction::ShowHome,
        SHOW_READ => MenuAction::ShowRead,
        SHOW_EDIT => MenuAction::ShowEdit,
        SHOW_GRID => MenuAction::ShowGrid,
        _ => MenuAction::OpenRecent { id: id.strip_prefix(RECENT_PREFIX)?.parse().ok()? },
    })
}

/// The last part of a folder path, as people name it ("Invoices").
fn folder_name(folder: &str) -> &str {
    folder.trim_end_matches(['/', '\\']).rsplit(['/', '\\']).find(|s| !s.is_empty()).unwrap_or(folder)
}

/// The names the menu shows, one per entry: the file name, and for a name that
/// is on the list more than once, its folder after it ("report.pdf (Invoices)"),
/// or the whole folder path when the folder names match too.
pub fn recent_labels(items: &[RecentItem]) -> Vec<String> {
    let count = |f: &dyn Fn(&RecentItem) -> bool| items.iter().filter(|x| f(x)).count();
    items
        .iter()
        .map(|it| {
            if count(&|x| x.file_name == it.file_name) == 1 {
                return it.file_name.clone();
            }
            let folder = folder_name(&it.folder);
            let shared = count(&|x| x.file_name == it.file_name && folder_name(&x.folder) == folder) > 1;
            format!("{} ({})", it.file_name, if shared { it.folder.as_str() } else { folder })
        })
        .collect()
}

/// File: Open…, Open Recent ▸, Import Word File… (builds with the `docx`
/// feature), Merge PDFs…, Close Tab, Save As…, Compress PDF…, Print…, as Preview
/// lays them out. Print needs a document on screen (not Home or Settings). Open
/// Recent lists the files newest first (the list keeps at most 10), then "Clear
/// Menu"; with none it is off.
pub fn file_menu(state: &MenuState, recent: &RecentView) -> Vec<Entry> {
    let on = !state.modal;
    let item = |id: &str, text: &str, enabled: bool, accel| Entry::Item { id: id.into(), text: text.into(), enabled, accel };
    let mut entries: Vec<Entry> = recent_labels(&recent.items)
        .into_iter()
        .zip(&recent.items)
        .map(|(text, it)| item(&format!("{RECENT_PREFIX}{}", it.id), &text, on, None))
        .collect();
    let any = !entries.is_empty();
    if any {
        entries.push(Entry::Separator);
    }
    entries.push(item(CLEAR_RECENT, "Clear Menu", on && any, None));
    let mut menu = vec![
        item(OPEN, "Open…", on, Some("CmdOrCtrl+O")),
        Entry::Submenu { text: "Open Recent".into(), enabled: on && any, items: entries },
    ];
    if cfg!(feature = "docx") {
        menu.push(item(IMPORT_WORD, "Import Word File…", on, None));
    }
    menu.extend([
        Entry::Separator,
        item(MERGE, "Merge PDFs…", on, Some("CmdOrCtrl+Shift+O")),
        Entry::Separator,
        item(CLOSE_TAB, "Close Tab", on && state.has_tab, Some("CmdOrCtrl+W")),
        item(SAVE, "Save As…", on && state.can_save, Some("CmdOrCtrl+S")),
        item(COMPRESS, "Compress PDF…", on && state.can_save, None),
        Entry::Separator,
        item(PRINT, "Print…", on && state.can_save && matches!(state.view, Some(View::Read | View::Edit | View::Grid)), Some("CmdOrCtrl+P")),
    ]);
    menu
}

/// View: Home, then the three views of the document in front (the one on screen
/// checked), then Full Screen. Home needs no tab.
pub fn view_menu(state: &MenuState) -> Vec<Entry> {
    let on = !state.modal && state.has_tab;
    let check = |id: &str, text: &str, view| Entry::Check { id: id.into(), text: text.into(), enabled: on, checked: state.view == Some(view) };
    vec![
        Entry::Check { id: SHOW_HOME.into(), text: "Home".into(), enabled: !state.modal, checked: state.view == Some(View::Home) },
        Entry::Separator,
        check(SHOW_READ, "Read Document", View::Read),
        check(SHOW_EDIT, "Edit Document", View::Edit),
        check(SHOW_GRID, "Organize Pages", View::Grid),
        Entry::Separator,
        Entry::FullScreen,
    ]
}

/// What the UI last reported. Kept on every platform; only macOS draws it.
#[derive(Default)]
pub struct MenuBar {
    state: Mutex<MenuState>,
    #[cfg(target_os = "macos")]
    native: std::sync::OnceLock<native::Menus>,
}

impl MenuBar {
    /// Stores the UI's state; returns whether it changed.
    pub fn set(&self, state: MenuState) -> bool {
        let mut s = self.state.lock().unwrap();
        let changed = *s != state;
        *s = state;
        changed
    }

    pub fn get(&self) -> MenuState {
        *self.state.lock().unwrap()
    }
}

/// The UI reports which File and View commands can run.
#[tauri::command]
pub fn set_menu_state(app: tauri::AppHandle, bar: tauri::State<'_, MenuBar>, state: MenuState) {
    if bar.set(state) {
        refresh(&app);
    }
}

/// Redraws File and View from the current state and recent list. Runs on the
/// main thread, queued, so a caller holding a lock never waits for AppKit.
pub fn refresh(app: &tauri::AppHandle) {
    #[cfg(target_os = "macos")]
    {
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || {
            if let Err(e) = native::rebuild(&handle) {
                eprintln!("Could not update the menu: {e}");
            }
        });
    }
    #[cfg(not(target_os = "macos"))]
    let _ = app;
}

/// A click on one of the app's own items.
pub fn on_event(app: &tauri::AppHandle, id: &str) {
    use tauri::{Emitter, Manager};
    let main = app.get_webview_window("main");
    match (id, main) {
        (MENU_QUIT, Some(main)) => {
            let _ = main.emit("quit-requested", ());
        }
        (MENU_QUIT, None) => app.exit(0),
        // The window's own close: the UI's close handler asks about unsaved work.
        (MENU_CLOSE_WINDOW, Some(main)) => {
            let _ = main.close();
        }
        (id, Some(main)) => {
            if let Some(action) = action_for(id) {
                let _ = main.emit("menu", action);
            }
        }
        _ => {}
    }
}

#[cfg(target_os = "macos")]
mod native {
    use tauri::menu::{
        CheckMenuItem, Menu, MenuItem, MenuItemKind, PredefinedMenuItem, Submenu, HELP_SUBMENU_ID, WINDOW_SUBMENU_ID,
    };
    use tauri::{AppHandle, Manager, Wry};

    use super::{Entry, MenuBar, MENU_CLOSE_WINDOW, MENU_QUIT};
    use crate::commands::AppState;

    pub struct Menus {
        file: Submenu<Wry>,
        view: Submenu<Wry>,
    }

    fn is_predefined(item: &MenuItemKind<Wry>, prefix: &str) -> bool {
        matches!(item, MenuItemKind::Predefined(p) if p.text().map(|t| t.starts_with(prefix)).unwrap_or(false))
    }

    /// Swaps a predefined item for one of ours, in the same place.
    fn replace(menu: &Submenu<Wry>, prefix: &str, with: &MenuItem<Wry>) -> tauri::Result<()> {
        if let Some(at) = menu.items()?.iter().position(|i| is_predefined(i, prefix)) {
            menu.remove_at(at)?;
            menu.insert(with, at)?;
        }
        Ok(())
    }

    /// Tauri's default menu, with Quit and Close Window going through the UI and
    /// the app's own File and View menus. Called once, at setup.
    ///
    /// File and View are new submenus in place of the default ones, not the
    /// default ones emptied: AppKit adds a hidden "Close All" (⌥⌘W) next to the
    /// default File's Close Window, and removing Tauri's items leaves it behind.
    pub fn install(app: &tauri::App) -> tauri::Result<()> {
        let handle = app.handle();
        let menu = Menu::default(handle)?;
        let name = &app.package_info().name;
        let mut file = None;
        let mut view = None;
        for (i, kind) in menu.items()?.into_iter().enumerate() {
            let MenuItemKind::Submenu(sub) = kind else { continue };
            if i == 0 {
                let quit = MenuItem::with_id(handle, MENU_QUIT, format!("Quit {name}"), true, Some("CmdOrCtrl+Q"))?;
                replace(&sub, "Quit", &quit)?;
            } else if sub.id() == WINDOW_SUBMENU_ID {
                // No key: ⌘W is File › Close Tab. Two items on one key would
                // leave which one runs to AppKit.
                let close = MenuItem::with_id(handle, MENU_CLOSE_WINDOW, "Close Window", true, None::<&str>)?;
                replace(&sub, "Close", &close)?;
            } else if sub.id() != HELP_SUBMENU_ID {
                let text = sub.text()?;
                let slot = match text.as_str() {
                    "File" => &mut file,
                    "View" => &mut view,
                    _ => continue,
                };
                let own = Submenu::new(handle, &text, true)?;
                menu.remove_at(i)?;
                menu.insert(&own, i)?;
                *slot = Some(own);
            }
        }
        if let (Some(file), Some(view)) = (file, view) {
            let _ = app.state::<MenuBar>().native.set(Menus { file, view });
            rebuild(handle)?;
        }
        app.set_menu(menu)?;
        Ok(())
    }

    /// Fills File and View from the model.
    pub fn rebuild(app: &AppHandle) -> tauri::Result<()> {
        let bar = app.state::<MenuBar>();
        let Some(menus) = bar.native.get() else { return Ok(()) };
        let state = bar.get();
        let recent = app.state::<AppState>().recent_view();
        fill(app, &menus.file, &super::file_menu(&state, &recent))?;
        fill(app, &menus.view, &super::view_menu(&state))
    }

    fn fill(app: &AppHandle, menu: &Submenu<Wry>, entries: &[Entry]) -> tauri::Result<()> {
        while menu.remove_at(0)?.is_some() {}
        for e in entries {
            append(app, menu, e)?;
        }
        Ok(())
    }

    fn submenu(app: &AppHandle, e: &Entry) -> tauri::Result<Submenu<Wry>> {
        let Entry::Submenu { text, enabled, items } = e else { unreachable!() };
        let sub = Submenu::new(app, text, *enabled)?;
        for item in items {
            append(app, &sub, item)?;
        }
        Ok(sub)
    }

    fn append(app: &AppHandle, menu: &Submenu<Wry>, e: &Entry) -> tauri::Result<()> {
        match e {
            Entry::Item { id, text, enabled, accel } => menu.append(&MenuItem::with_id(app, id, text, *enabled, *accel)?),
            Entry::Check { id, text, enabled, checked } => {
                menu.append(&CheckMenuItem::with_id(app, id, text, *enabled, *checked, None::<&str>)?)
            }
            Entry::Separator => menu.append(&PredefinedMenuItem::separator(app)?),
            Entry::FullScreen => menu.append(&PredefinedMenuItem::fullscreen(app, None)?),
            Entry::Submenu { .. } => menu.append(&submenu(app, e)?),
        }
    }
}

#[cfg(target_os = "macos")]
pub use native::install;

#[cfg(test)]
mod tests;
