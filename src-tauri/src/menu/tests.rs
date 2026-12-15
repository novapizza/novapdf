//! Unit tests for `menu.rs`. Kept in their own file so coverage reports can exclude test code.

use super::*;

fn item(id: u32, name: &str, folder: &str) -> RecentItem {
    RecentItem { id, file_name: name.into(), folder: folder.into(), opened_at: 0 }
}

fn list(items: Vec<RecentItem>) -> RecentView {
    RecentView { enabled: true, items }
}

/// Each entry as one line, for whole-menu comparisons.
fn lines(entries: &[Entry]) -> Vec<String> {
    entries
        .iter()
        .flat_map(|e| match e {
            Entry::Item { id, text, enabled, accel } => {
                vec![format!("{text} [{id}]{}{}", if *enabled { "" } else { " off" }, accel.map(|a| format!(" {a}")).unwrap_or_default())]
            }
            Entry::Check { id, text, enabled, checked } => {
                vec![format!("{}{text} [{id}]{}", if *checked { "✓ " } else { "" }, if *enabled { "" } else { " off" })]
            }
            Entry::Separator => vec!["---".into()],
            Entry::FullScreen => vec!["(full screen)".into()],
            Entry::Submenu { text, enabled, items } => {
                let mut v = vec![format!("{text} ▸{}", if *enabled { "" } else { " off" })];
                v.extend(lines(items).into_iter().map(|l| format!("  {l}")));
                v
            }
        })
        .collect()
}

/// The menu's lines without Import Word File…, after checking it is there exactly
/// in builds that can import Word files, right after Open Recent's items.
fn without_word(mut lines: Vec<String>) -> Vec<String> {
    let at = lines.iter().position(|l| l.starts_with("Import Word File… [file.importWord]"));
    assert_eq!(at.is_some(), cfg!(feature = "docx"));
    if let Some(i) = at {
        assert!(lines[i - 1].starts_with("  "), "after Open Recent");
        assert!(!lines[i].contains(" off"), "{}", lines[i]);
        lines.remove(i);
    }
    lines
}

const READY: MenuState = MenuState { has_tab: true, can_save: true, modal: false, view: Some(View::Edit) };

#[test]
fn file_menu_lists_the_commands_and_the_recent_files_newest_first() {
    let recent = list(vec![item(7, "b.pdf", "/docs"), item(3, "a.pdf", "/docs")]);
    assert_eq!(
        without_word(lines(&file_menu(&READY, &recent))),
        [
            "Open… [file.open] CmdOrCtrl+O",
            "Open Recent ▸",
            "  b.pdf [file.recent.7]",
            "  a.pdf [file.recent.3]",
            "  ---",
            "  Clear Menu [file.recent.clear]",
            "---",
            "Merge PDFs… [file.merge] CmdOrCtrl+Shift+O",
            "---",
            "Close Tab [file.close] CmdOrCtrl+W",
            "Save As… [file.save] CmdOrCtrl+S",
            "Compress PDF… [file.compress]",
            "---",
            "Print… [file.print] CmdOrCtrl+P",
        ]
    );
}

#[test]
fn file_menu_with_nothing_open_and_no_recent_files() {
    let empty = list(vec![]);
    assert_eq!(
        without_word(lines(&file_menu(&MenuState::default(), &empty))),
        [
            "Open… [file.open] CmdOrCtrl+O",
            "Open Recent ▸ off",
            "  Clear Menu [file.recent.clear] off",
            "---",
            "Merge PDFs… [file.merge] CmdOrCtrl+Shift+O",
            "---",
            "Close Tab [file.close] off CmdOrCtrl+W",
            "Save As… [file.save] off CmdOrCtrl+S",
            "Compress PDF… [file.compress] off",
            "---",
            "Print… [file.print] off CmdOrCtrl+P",
        ]
    );
    // The list turned off in Settings is empty too.
    let off = RecentView { enabled: false, items: vec![] };
    assert_eq!(file_menu(&READY, &off)[1], file_menu(&READY, &empty)[1]);
}

#[test]
fn a_dialog_turns_every_item_off() {
    let modal = MenuState { modal: true, ..READY };
    let recent = list(vec![item(1, "a.pdf", "/docs")]);
    for l in lines(&file_menu(&modal, &recent)).iter().chain(&lines(&view_menu(&modal))) {
        assert!(l == "---" || l.starts_with("  ---") || l == "(full screen)" || l.contains(" off"), "{l}");
    }
}

#[test]
fn save_follows_the_ui() {
    let busy = MenuState { can_save: false, ..READY };
    assert!(lines(&file_menu(&busy, &list(vec![]))).contains(&"Save As… [file.save] off CmdOrCtrl+S".to_string()));
    assert!(lines(&file_menu(&busy, &list(vec![]))).contains(&"Compress PDF… [file.compress] off".to_string()));
}

#[test]
fn print_needs_a_document_on_screen() {
    let print = |state: MenuState| lines(&file_menu(&state, &list(vec![]))).last().cloned().unwrap();
    assert_eq!(print(READY), "Print… [file.print] CmdOrCtrl+P");
    for view in [View::Read, View::Edit, View::Grid] {
        assert_eq!(print(MenuState { view: Some(view), ..READY }), "Print… [file.print] CmdOrCtrl+P");
    }
    for view in [Some(View::Home), None] {
        assert_eq!(print(MenuState { view, ..READY }), "Print… [file.print] off CmdOrCtrl+P");
    }
    assert_eq!(print(MenuState { can_save: false, ..READY }), "Print… [file.print] off CmdOrCtrl+P");
}

#[test]
fn view_menu_checks_the_view_on_screen() {
    assert_eq!(
        lines(&view_menu(&MenuState { view: Some(View::Grid), ..READY })),
        ["Home [view.home]", "---", "Read Document [view.read]", "Edit Document [view.edit]", "✓ Organize Pages [view.grid]", "---", "(full screen)"]
    );
    assert_eq!(
        lines(&view_menu(&MenuState { view: Some(View::Home), ..READY })),
        ["✓ Home [view.home]", "---", "Read Document [view.read]", "Edit Document [view.edit]", "Organize Pages [view.grid]", "---", "(full screen)"]
    );
    assert_eq!(
        lines(&view_menu(&MenuState::default())),
        ["Home [view.home]", "---", "Read Document [view.read] off", "Edit Document [view.edit] off", "Organize Pages [view.grid] off", "---", "(full screen)"]
    );
}

#[test]
fn equal_names_get_their_folder() {
    let items = vec![
        item(1, "report.pdf", "/Users/me/Invoices"),
        item(2, "report.pdf", "/Users/me/Taxes/"),
        item(3, "notes.pdf", "/Users/me/Taxes"),
        item(4, "scan.pdf", "/a/Inbox"),
        item(5, "scan.pdf", "/b/Inbox"),
        item(6, "x.pdf", r"C:\Users\me\Desktop"),
        item(7, "x.pdf", "/"),
    ];
    assert_eq!(
        recent_labels(&items),
        [
            "report.pdf (Invoices)",
            "report.pdf (Taxes)",
            "notes.pdf",
            // The folder names match too: the whole folder.
            "scan.pdf (/a/Inbox)",
            "scan.pdf (/b/Inbox)",
            "x.pdf (Desktop)",
            "x.pdf (/)",
        ]
    );
}

#[test]
fn menu_ids_map_to_ui_actions() {
    assert_eq!(action_for("file.open"), Some(MenuAction::Open));
    assert_eq!(action_for("file.importWord"), Some(MenuAction::ImportWord));
    assert_eq!(action_for("file.merge"), Some(MenuAction::Merge));
    assert_eq!(action_for("file.close"), Some(MenuAction::Close));
    assert_eq!(action_for("file.save"), Some(MenuAction::Save));
    assert_eq!(action_for("file.compress"), Some(MenuAction::Compress));
    assert_eq!(action_for("file.print"), Some(MenuAction::Print));
    assert_eq!(action_for("file.recent.clear"), Some(MenuAction::ClearRecent));
    assert_eq!(action_for("file.recent.12"), Some(MenuAction::OpenRecent { id: 12 }));
    assert_eq!(action_for("view.read"), Some(MenuAction::ShowRead));
    assert_eq!(action_for("view.edit"), Some(MenuAction::ShowEdit));
    assert_eq!(action_for("view.grid"), Some(MenuAction::ShowGrid));
    assert_eq!(action_for("view.home"), Some(MenuAction::ShowHome));
    // Rust's own items, and anything else, send nothing.
    for id in [MENU_QUIT, MENU_CLOSE_WINDOW, "file.recent.", "file.recent.x", "file.recent.-1", "other"] {
        assert_eq!(action_for(id), None, "{id}");
    }
}

#[test]
fn actions_serialize_as_the_ui_reads_them() {
    let json = |a| serde_json::to_string(&a).unwrap();
    assert_eq!(json(MenuAction::Open), r#"{"action":"open"}"#);
    assert_eq!(json(MenuAction::ClearRecent), r#"{"action":"clearRecent"}"#);
    assert_eq!(json(MenuAction::ShowGrid), r#"{"action":"showGrid"}"#);
    assert_eq!(json(MenuAction::ShowRead), r#"{"action":"showRead"}"#);
    assert_eq!(json(MenuAction::ShowEdit), r#"{"action":"showEdit"}"#);
    assert_eq!(json(MenuAction::ShowHome), r#"{"action":"showHome"}"#);
    assert_eq!(json(MenuAction::OpenRecent { id: 4 }), r#"{"action":"openRecent","id":4}"#);
}

#[test]
fn state_parses_as_the_ui_sends_it_and_reports_changes() {
    let s: MenuState = serde_json::from_str(r#"{"hasTab":true,"canSave":false,"modal":false,"view":"grid"}"#).unwrap();
    assert_eq!(s, MenuState { has_tab: true, can_save: false, modal: false, view: Some(View::Grid) });
    let none: MenuState = serde_json::from_str(r#"{"hasTab":false,"canSave":false,"modal":true,"view":null}"#).unwrap();
    assert_eq!(none.view, None);
    let home: MenuState = serde_json::from_str(r#"{"hasTab":false,"canSave":false,"modal":false,"view":"home"}"#).unwrap();
    assert_eq!(home.view, Some(View::Home));
    let read: MenuState = serde_json::from_str(r#"{"hasTab":true,"canSave":true,"modal":false,"view":"read"}"#).unwrap();
    assert_eq!(read.view, Some(View::Read));
    let edit: MenuState = serde_json::from_str(r#"{"hasTab":true,"canSave":true,"modal":false,"view":"edit"}"#).unwrap();
    assert_eq!(edit.view, Some(View::Edit));

    let bar = MenuBar::default();
    assert_eq!(bar.get(), MenuState::default());
    assert!(bar.set(s));
    assert!(!bar.set(s), "the same state again is no change");
    assert_eq!(bar.get(), s);
}
