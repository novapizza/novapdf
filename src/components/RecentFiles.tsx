import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import type { RecentItem, RecentView } from "../lib/types";
import { withKey } from "../lib/keys";
import { useModalEsc } from "../hooks/use-modal-esc";
import { Icon } from "./nova/Icon";
import { Callout } from "./nova/Callout";
import { OnStrip } from "./nova/OnStrip";
import { GROUP, GROUP_CHEVRON, GROUP_DIVIDER, GROUP_PART, ICON_BUTTON } from "./nova/button-classes";
import { MENU_DIVIDER, MENU_ROW } from "./nova/menu-classes";

/* Recent files (design/STYLEGUIDE.md › Top bar; Jasper, 2026-12-14): the
   Open button's chevron menu. The list lives in Rust (recent.rs); the UI gets
   names and ids. On macOS File › Open Recent shows the same list
   (src-tauri/src/menu.rs). */

/** The most entries shown (Rust keeps no more). */
export const MAX_RECENT_SHOWN = 10;

export interface RecentActions {
  onOpenRecent: (id: number) => void;
  onRemoveRecent: (id: number) => void;
  onClearRecent: () => void;
}

/** A row's remove ×, laid over the row's end and shown under the pointer. On
 *  the menu's elevated fill its hover is the menu row's. */
const MENU_REMOVE =
  "w-6 h-6 inline-flex items-center justify-center rounded-md border border-transparent text-fg-secondary hover:bg-elevated-hover hover:border-line-subtle hover:text-fg";

/** Open, and beside it in one framed group a chevron with the recent files
 *  (Nova › Callouts and menus) and, in builds that can import Word files,
 *  "Import Word file…" under them. Arrow keys, Home and End move through the
 *  menu, Delete takes the entry off the list, Esc or Tab closes it and puts
 *  focus back on the chevron. With the list turned off and no Word import,
 *  Open stands alone. */
export function OpenButton(
  props: {
    recent: RecentView | null;
    onOpen: () => void;
    /** Converts Word files to PDF; absent in builds without Word import. */
    onImportWord?: () => void;
  } & RecentActions,
) {
  const chevron = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  /** After a removal from the keyboard: the row to focus once the list is back. */
  const refocus = useRef<number | null>(null);
  const back = () => {
    setOpen(false);
    chevron.current?.focus();
  };
  useModalEsc(open, back);

  const items = props.recent?.items.slice(0, MAX_RECENT_SHOWN) ?? [];
  const rows = () => [...(menu.current?.querySelectorAll<HTMLButtonElement>("[role=menuitem]:enabled") ?? [])];
  useEffect(() => {
    if (open) rows()[0]?.focus({ preventScroll: true });
  }, [open]);
  useEffect(() => {
    const at = refocus.current;
    if (at === null || !open) return;
    refocus.current = null;
    const r = rows().filter((b) => b.dataset.recent);
    (r[Math.min(at, r.length - 1)] ?? chevron.current)?.focus();
  }, [props.recent, open]);

  const onKey = (e: KeyboardEvent) => {
    const list = rows();
    const at = list.indexOf(document.activeElement as HTMLButtonElement);
    const to =
      e.key === "ArrowDown" ? (at + 1) % list.length
      : e.key === "ArrowUp" ? (at - 1 + list.length) % list.length
      : e.key === "Home" ? 0
      : e.key === "End" ? list.length - 1
      : null;
    if (to !== null && list.length) {
      e.preventDefault();
      list[to].focus();
    } else if ((e.key === "Delete" || e.key === "Backspace") && list[at]?.dataset.recent) {
      e.preventDefault();
      refocus.current = at;
      props.onRemoveRecent(Number(list[at].dataset.recent));
    } else if (e.key === "Tab") {
      e.preventDefault();
      back();
    }
  };

  // One tree either way, so the Open button stays the same element when the
  // list loads or turns off.
  const recentOn = !!props.recent?.enabled;
  const importWord = props.onImportWord;
  const chevronShown = recentOn || !!importWord;
  // The chevron says what its menu holds: the recent files, or with the list
  // off only the Word import.
  const menuName = recentOn ? "Recent files" : "Import Word file";
  return (
    <div
      className={chevronShown ? `${GROUP} flex-shrink-0` : "contents"}
      role={chevronShown ? "group" : undefined}
      aria-label={chevronShown ? "Open" : undefined}
    >
      <button
        type="button"
        className={chevronShown ? `${GROUP_PART} w-[30px]` : ICON_BUTTON}
        onClick={props.onOpen}
        data-tip={withKey("Open", "Mod+O")}
        aria-label="Open"
      >
        <Icon name="open" className="text-[16px]" />
      </button>
      {chevronShown && (
        <>
          <span className={GROUP_DIVIDER} />
          <button
            ref={chevron}
            type="button"
            className={`${GROUP_CHEVRON} relative group/on`}
            onClick={() => setOpen((o) => !o)}
            data-tip={open ? undefined : menuName}
            aria-label={menuName}
            aria-haspopup="menu"
            aria-expanded={open}
          >
            <Icon name="chevron_down" className="text-[14px]" />
            {open && <OnStrip rounded="rounded-md" />}
          </button>
        </>
      )}
      {chevronShown && open && (
        <Callout anchor={chevron.current} onClose={close}>
          <div ref={menu} role="menu" aria-label={menuName} className="w-[300px]" onKeyDown={onKey}>
            {!recentOn ? null : items.length === 0 ? (
              <button type="button" role="menuitem" className={MENU_ROW} disabled>
                No recent files
              </button>
            ) : (
              <>
                {items.map((r) => (
                  <div key={r.id} role="none" className="group relative">
                    <button
                      type="button"
                      role="menuitem"
                      data-recent={r.id}
                      className={`${MENU_ROW} pr-8`}
                      onClick={() => {
                        setOpen(false);
                        props.onOpenRecent(r.id);
                      }}
                    >
                      <RowText item={r} />
                    </button>
                    <button
                      type="button"
                      tabIndex={-1}
                      className={`${MENU_REMOVE} absolute right-0.5 top-0.5 invisible group-hover:visible`}
                      onClick={() => props.onRemoveRecent(r.id)}
                      data-tip="Remove"
                      aria-label={`Remove ${r.fileName} from the list`}
                    >
                      <Icon name="close" className="text-[14px]" />
                    </button>
                  </div>
                ))}
                <div role="separator" className={MENU_DIVIDER} />
                <button
                  type="button"
                  role="menuitem"
                  className={MENU_ROW}
                  onClick={() => {
                    setOpen(false);
                    props.onClearRecent();
                  }}
                >
                  Clear list
                </button>
              </>
            )}
            {importWord && (
              <>
                {recentOn && <div role="separator" className={MENU_DIVIDER} />}
                <button
                  type="button"
                  role="menuitem"
                  className={MENU_ROW}
                  onClick={() => {
                    setOpen(false);
                    importWord();
                  }}
                >
                  <Icon name="import_word" className="text-[16px] flex-shrink-0" />
                  Import Word file…
                </button>
              </>
            )}
          </div>
        </Callout>
      )}
    </div>
  );
}

/** A row's text: the file icon, the name, its folder at the Meta rank. */
function RowText(props: { item: RecentItem }) {
  return (
    <>
      <Icon name="file_text" className="text-[16px] flex-shrink-0" />
      <span className="flex-shrink-0 max-w-[55%] truncate">{props.item.fileName}</span>
      <span className="flex-1 min-w-0 truncate text-[10px] font-medium text-fg-secondary">{props.item.folder}</span>
    </>
  );
}
