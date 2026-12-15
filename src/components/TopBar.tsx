import { useLayoutEffect, useRef, useState } from "react";
import { Icon, type IconName } from "./nova/Icon";
import { Kbd } from "./nova/Kbd";
import { OnStrip } from "./nova/OnStrip";
import { Segmented } from "./nova/Segmented";
import { ACCENT_ICON_BUTTON, ICON_BUTTON } from "./nova/button-classes";
import { isMac, withKey } from "../lib/keys";
import { APP_NAME } from "../lib/brand";
import type { View } from "./Shell";
import { OpenButton, type RecentActions } from "./RecentFiles";
import type { RecentView } from "../lib/types";

/* The top bar (Nova › Window chrome › Top bar; design/STYLEGUIDE.md › Top
   bar): 53px with its edge, the window's drag region. Left the app's name,
   middle the Commands field, right the page's controls, then the app's own
   buttons. On macOS the window has an overlay title bar with the traffic
   lights at (20, 19), so the content starts at x 96. */

/** The document in Read or Edit, and its pages, as icons (Lumia's Grid / List switch). */
const VIEWS: { key: View; icon: IconName; title: string }[] = [
  { key: "read", icon: "read", title: "Read" },
  { key: "edit", icon: "edit", title: "Edit" },
  { key: "grid", icon: "grid", title: "Organize" },
];

/** The field's widest size and the room below which it folds to an icon button. */
const FIELD_MAX = 440;
const FIELD_MIN = 200;
const ICON = 32;
const GAP = 12;

type Fit = { mode: "field" | "icon" | "bare"; width: number; margin: number };

/** How the Commands field fits between the name and the right-hand buttons:
 *  measured, no breakpoints. First it shrinks, then folds to an icon button,
 *  then the app's name goes. Centred on the window where the room allows. */
export function fitCommands(m: { barLeft: number; barWidth: number; midLeft: number; midWidth: number; nameWidth: number; nameShown: boolean }): Fit {
  // The room the middle would have with the name shown.
  const room = m.nameShown ? m.midWidth : m.midWidth - m.nameWidth - GAP;
  const mode = room >= FIELD_MIN ? "field" : room >= ICON ? "icon" : "bare";
  const midLeft = m.nameShown || mode === "bare" ? m.midLeft : m.midLeft + m.nameWidth + GAP;
  const midWidth = mode === "bare" ? m.midWidth : room;
  const width = mode === "field" ? Math.min(FIELD_MAX, midWidth) : ICON;
  const ideal = m.barLeft + m.barWidth / 2 - width / 2 - midLeft;
  const margin = Math.max(0, Math.min(ideal, midWidth - width));
  return { mode, width, margin };
}

export function TopBar(props: {
  /** The view on screen: the document's mode, or Organize. */
  view: View;
  /** A document is open in a tab: show the view switch. */
  hasTab: boolean;
  /** Home shows: the view switch is hidden (Jasper, 2026-12-14). */
  viewsHidden?: boolean;
  onNavigate: (v: View) => void;
  onOpen: () => void;
  /** The recent files for the Open button's menu; `null` until loaded. */
  recent: RecentView | null;
  /** Import Word file… in the Open button's menu; absent without Word import. */
  onImportWord?: () => void;
  onSave: () => void;
  saveDisabled: boolean;
  /** Prints the document in front (Ctrl+P). */
  onPrint: () => void;
  printDisabled: boolean;
  /** The current document has unsaved changes (the same isDirty the
   *  unsaved-changes prompts use): only then is Save the accent button,
   *  since accent means something is waiting. */
  unsaved: boolean;
  onCommands: () => void;
  theme: "light" | "dark";
  onToggleTheme: () => void;
  showThemeButton: boolean;
  settingsOpen: boolean;
  onSettings: () => void;
  /** An update is downloaded: the new-things dot on the gear. */
  updateDot: boolean;
} & RecentActions) {
  const mac = isMac();
  const bar = useRef<HTMLElement>(null);
  const mid = useRef<HTMLDivElement>(null);
  const name = useRef<HTMLSpanElement>(null);
  const nameWidth = useRef(0);
  const [fit, setFit] = useState<Fit>({ mode: "field", width: FIELD_MAX, margin: 0 });
  const shown = useRef(true);
  shown.current = fit.mode !== "bare";

  useLayoutEffect(() => {
    const b = bar.current;
    const m = mid.current;
    if (!b || !m) return;
    const measure = () => {
      const br = b.getBoundingClientRect();
      const mr = m.getBoundingClientRect();
      // Nothing laid out yet (or a test without layout): leave the field as it is.
      if (br.width === 0) return;
      if (name.current && shown.current) nameWidth.current = name.current.offsetWidth;
      const next = fitCommands({
        barLeft: br.left,
        barWidth: br.width,
        midLeft: mr.left,
        midWidth: mr.width,
        nameWidth: nameWidth.current,
        nameShown: shown.current,
      });
      setFit((f) => (f.mode === next.mode && f.width === next.width && f.margin === next.margin ? f : next));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(b);
    ro.observe(m);
    return () => ro.disconnect();
  }, []);

  const views = props.hasTab && !props.settingsOpen && !props.viewsHidden;
  return (
    <header
      ref={bar}
      data-tauri-drag-region
      className={`app-drag h-[53px] pb-px ${mac ? "pl-[96px]" : "pl-2.5"} pr-2.5 flex-shrink-0 flex items-center gap-3 bg-toolbar edge-b`}
    >
      {fit.mode !== "bare" && (
        <span ref={name} data-tauri-drag-region className="flex-shrink-0 text-[21px] font-extrabold text-fg whitespace-nowrap">
          {APP_NAME}
        </span>
      )}
      <div ref={mid} data-tauri-drag-region className="flex-1 min-w-0 flex items-center">
        {fit.mode === "field" ? (
          <button
            type="button"
            onClick={props.onCommands}
            aria-label="Commands"
            className="h-8 min-w-0 pl-[7px] pr-1.5 flex items-center gap-2 rounded-lg bg-elevated border border-line text-xs font-medium text-fg-tertiary hover:bg-elevated-hover"
            style={{ width: fit.width, marginLeft: fit.margin }}
          >
            <Icon name="search" className="text-[16px] text-fg-secondary" />
            <span className="flex-1 min-w-0 truncate text-left">Commands</span>
            <Kbd shortcut="Mod+K" small />
          </button>
        ) : (
          <button
            type="button"
            onClick={props.onCommands}
            aria-label="Commands"
            data-tip={withKey("Commands", "Mod+K")}
            className={ICON_BUTTON}
            style={{ marginLeft: fit.margin }}
          >
            <Icon name="search" className="text-[16px]" />
          </button>
        )}
      </div>
      <div className="flex-shrink-0 flex items-center gap-10">
        <div className="flex items-center gap-3">
          {views && (
            <div role="group" aria-label="View">
              <Segmented<View>
                value={props.view}
                onChange={(k) => props.onNavigate(k)}
                options={VIEWS}
              />
            </div>
          )}
          <OpenButton
            recent={props.recent}
            onOpen={props.onOpen}
            onImportWord={props.onImportWord}
            onOpenRecent={props.onOpenRecent}
            onRemoveRecent={props.onRemoveRecent}
            onClearRecent={props.onClearRecent}
          />
          <button
            type="button"
            className={props.unsaved ? ACCENT_ICON_BUTTON : ICON_BUTTON}
            onClick={props.onSave}
            disabled={props.saveDisabled}
            data-tip={withKey("Save as…", "Mod+S")}
            aria-label="Save as…"
          >
            <Icon name="save" className="text-[16px]" />
          </button>
          <button
            type="button"
            className={ICON_BUTTON}
            onClick={props.onPrint}
            disabled={props.printDisabled}
            data-tip={withKey("Print", "Mod+P")}
            aria-label="Print"
          >
            <Icon name="printer" className="text-[16px]" />
          </button>
        </div>
        <div className="flex items-center gap-3">
          {props.showThemeButton && (
            <button
              type="button"
              className={ICON_BUTTON}
              onClick={props.onToggleTheme}
              data-tip="Theme"
              aria-label={props.theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
            >
              <Icon name={props.theme === "dark" ? "dark_mode" : "light_mode"} className="text-[16px]" />
            </button>
          )}
          <button
            type="button"
            className={`${ICON_BUTTON} relative group/on`}
            onClick={props.onSettings}
            aria-pressed={props.settingsOpen}
            data-tip={props.settingsOpen ? "Close" : "Settings"}
            aria-label={props.settingsOpen ? "Close settings" : "Settings"}
          >
            <Icon name="settings" className="text-[16px]" />
            {props.settingsOpen && <OnStrip />}
            {props.updateDot && (
              <span className="absolute top-1 right-1 w-1.5 h-1.5 rounded-full bg-accent" role="img" aria-label="Update downloaded" />
            )}
          </button>
        </div>
      </div>
    </header>
  );
}
