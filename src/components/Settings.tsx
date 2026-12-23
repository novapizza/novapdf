import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Icon, type IconName } from "./nova/Icon";
import { Kbd } from "./nova/Kbd";
import { Segmented } from "./nova/Segmented";
import { ColorSwatches } from "./nova/ColorSwatches";
import { Group, Row, Toggle } from "./nova/SettingsRows";
import { ACCENT_BUTTON, BUTTON, ICON_BUTTON, TEXT_FIELD } from "./nova/button-classes";
import { useTheme } from "../hooks/use-theme";
import { useShowThemeButton } from "../hooks/use-theme-button";
import { previewPicks, savePicks, useThemePicks } from "../hooks/use-theme-picks";
import {
  ACCENT_PRESETS, DARK_BASE_PRESETS, DEFAULTS, LIGHT_BASE_PRESETS, PRESET_NAMES, clampAccent, clampBase,
  type Theme, type ThemePicks,
} from "../lib/nova/theme-colors";
import { INTERFACE_SIZES, setInterfaceSize, useInterfaceSize } from "../lib/interfaceSize";
import { isWeb } from "../lib/platform";
import { saveAuthor, useAuthor } from "../lib/annotations";
import { SHORTCUTS } from "../lib/shortcuts";
import { keyText } from "../lib/keys";
import { APP_NAME } from "../lib/brand";
import type { Prefs } from "../lib/prefs";

/* Settings (Nova › Settings; design/STYLEGUIDE.md › Settings): one page in
   place of everything under the top bar. Built like NovaCirrus's
   SettingsPage (itself NovaFinder's and Lumia's): a nav column at the left,
   every section on one scrolling column centred beside it, each under a
   heading at the Section rank. The nav jumps to a section and marks the one
   in view. */

/** What the updater is doing, as About shows it. App.tsx maps the updater
 *  onto it. */
export type UpdateView =
  | { state: "idle" }
  | { state: "checking" }
  | { state: "current" }
  | { state: "unsupported" }
  | { state: "available"; version: string }
  | { state: "downloading"; version: string }
  | { state: "downloaded"; version: string }
  | { state: "installing"; version: string }
  | { state: "error"; message: string };

export interface SettingsProps {
  version: string;
  /** Sanitize on save, what the app opens at launch, and how files open
   *  (lib/prefs.ts); `onPrefs` takes a change and stores it. */
  prefs: Prefs;
  onPrefs(change: Partial<Prefs>): void;
  recentEnabled: boolean;
  onRecentEnabled(v: boolean): void;
  /** Files on the recent list, for the Clear list row. */
  recentCount: number;
  onClearRecent(): void;
  /** What Home shows, and the chosen folder's name (null on Recent files). */
  homeSource: "recent" | "folder";
  homeFolder: string | null;
  onHomeRecent(): void;
  /** Opens the folder dialog. Home switches only if a folder comes back; the
   *  returned promise settles when the dialog closes. */
  onChooseHomeFolder(): unknown;
  autoUpdate: boolean;
  onAutoUpdate(v: boolean): void;
  update: UpdateView;
  onCheckUpdate(): void;
  onDownloadUpdate(): void;
  onRestartToUpdate(): void;
  /** Commands › Settings: …: a new `n` scrolls to `page`, as its nav button does. */
  jump?: { page: SettingsPage; n: number } | null;
  /** The section the nav marks as in view, as it changes. */
  onSection?: (page: SettingsPage) => void;
}

export type SettingsPage = "general" | "documents" | "comments" | "appearance" | "shortcuts" | "about";
type Page = SettingsPage;

export const SETTINGS_PAGES: { key: Page; label: string; icon: IconName }[] = [
  { key: "general", label: "General", icon: "general" },
  { key: "documents", label: "Documents", icon: "file_text" },
  { key: "comments", label: "Comments", icon: "comment" },
  { key: "appearance", label: "Appearance", icon: "appearance" },
  { key: "shortcuts", label: "Shortcuts", icon: "keyboard" },
  { key: "about", label: "About", icon: "info" },
];

/** An update waiting on the user: the new-things dot on About and its button. */
const hasNews = (u: UpdateView) => u.state === "available" || u.state === "downloaded";

/** The segmented pill's slide (`.segmented-pill-slide` in index.css). */
const PILL_SLIDE_MS = 160;

export function Settings(props: SettingsProps) {
  const [active, setActive] = useState<Page>("general");
  // "A folder" shows picked while the folder dialog is open, and slides back if
  // it's cancelled (Jasper, 2026-12-14).
  const [pickingFolder, setPickingFolder] = useState(false);
  const chooseFolder = () => {
    setPickingFolder(true);
    // Ask for the dialog only once the slider has finished its slide: macOS
    // builds its folder panel on the main thread, which stalls the window for a
    // moment. A stall mid-slide froze the pill's width (laid out on the main
    // thread) while its move (composited) went on, so it stuck out of the track.
    setTimeout(() => {
      void Promise.resolve(props.onChooseHomeFolder()).finally(() => setPickingFolder(false));
    }, PILL_SLIDE_MS + 40);
  };
  const scrollRef = useRef<HTMLElement>(null);
  // Set by a jump so the scroll it causes doesn't move the mark; a wheel,
  // key or press in the page hands the mark back to the scroll position.
  const jumpLock = useRef(false);

  // Instant, no smooth scroll (Nova › Motion).
  const jumpTo = (key: Page) => {
    setActive(key);
    jumpLock.current = true;
    // Scroll the column alone: scrollIntoView would also scroll the clipped
    // ancestors and drag the nav up out of the window. 20px is the column's
    // top padding (pt-5), so the heading lands where the first one sits.
    const area = scrollRef.current;
    const el = document.getElementById(`settings-${key}`);
    if (area && el) area.scrollTop = Math.max(0, area.scrollTop + el.getBoundingClientRect().top - area.getBoundingClientRect().top - 20);
  };

  // The last section whose heading has reached the top of the area, or the
  // last one once the area is scrolled to the bottom.
  const onScroll = () => {
    const area = scrollRef.current;
    if (jumpLock.current || !area) return;
    const top = area.getBoundingClientRect().top;
    let current: Page = SETTINGS_PAGES[0].key;
    if (area.scrollTop + area.clientHeight >= area.scrollHeight - 2) {
      current = SETTINGS_PAGES[SETTINGS_PAGES.length - 1].key;
    } else {
      for (const { key } of SETTINGS_PAGES) {
        const el = document.getElementById(`settings-${key}`);
        if (el && el.getBoundingClientRect().top - top <= 48) current = key;
      }
    }
    setActive(current);
  };
  const release = () => {
    jumpLock.current = false;
  };
  const onSection = props.onSection;
  useEffect(() => onSection?.(active), [active, onSection]);
  // Before paint, so a Settings opened from Commands shows the section at once.
  useLayoutEffect(() => {
    if (props.jump) jumpTo(props.jump.page);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.jump]);

  return (
    <div className="flex h-full min-h-0 flex-1">
      <nav className="w-48 flex-shrink-0 bg-toolbar border-r border-line px-3 pt-3 flex flex-col gap-1" aria-label="Settings sections">
        {SETTINGS_PAGES.map((p) => {
          const on = p.key === active;
          const dot = p.key === "about" && hasNews(props.update);
          return (
            <button
              key={p.key}
              type="button"
              onClick={() => jumpTo(p.key)}
              aria-current={on ? "true" : undefined}
              // Lumia's nav: no hover fill, the label turns fg under the pointer.
              className={`h-8 px-2.5 flex-shrink-0 flex items-center gap-2 rounded-lg text-xs font-medium text-left ${
                on ? "bg-accent text-on-accent" : "text-fg-secondary hover:text-fg"
              }`}
            >
              <Icon name={p.icon} className="text-[16px]" />
              {p.label}
              {dot && (
                <span aria-hidden className={`ml-auto w-1.5 h-1.5 rounded-full ${on ? "bg-on-accent" : "bg-accent"}`} />
              )}
            </button>
          );
        })}
      </nav>
      <main
        ref={scrollRef}
        className="flex-1 min-w-0 overflow-y-auto bg-content"
        onScroll={onScroll}
        onWheel={release}
        onKeyDown={release}
        onPointerDown={release}
      >
        <div className="max-w-xl mx-auto px-5 pt-5 pb-8 space-y-6">
          <Section page="general">
            <Group>
              <Row label="Sanitize on save" description="Removes scripts, media, attachments and unsafe links from saved files">
                <Toggle label="Sanitize on save" checked={props.prefs.sanitize} onChange={(sanitize) => props.onPrefs({ sanitize })} />
              </Row>
              <Row label="Remember recent files" description="The Open menu shows the last files you opened">
                <Toggle label="Remember recent files" checked={props.recentEnabled} onChange={props.onRecentEnabled} />
              </Row>
              {props.recentEnabled && (
                <Row
                  label="Recent files"
                  description={props.recentCount ? `${props.recentCount} ${props.recentCount === 1 ? "file" : "files"} on the list` : "The list is empty"}
                >
                  <button type="button" className={BUTTON} onClick={props.onClearRecent} disabled={!props.recentCount}>
                    Clear list
                  </button>
                </Row>
              )}
              <Row
                label="At launch"
                description={props.recentEnabled ? "Show Home, or open the file you opened last" : "Opening the last file needs recent files on"}
              >
                <Segmented<Prefs["startup"]>
                  value={props.recentEnabled ? props.prefs.startup : "home"}
                  onChange={(startup) => props.onPrefs({ startup })}
                  options={[
                    { key: "home", label: "Home" },
                    { key: "last", label: "Last file", disabled: !props.recentEnabled },
                  ]}
                />
              </Row>
              <Row label="Home shows" description="Recent files, or every PDF in a folder">
                <Segmented<"recent" | "folder">
                  value={pickingFolder ? "folder" : props.homeSource}
                  onChange={(k) => (k === "folder" ? chooseFolder() : props.onHomeRecent())}
                  options={[
                    { key: "recent", label: "Recent files" },
                    { key: "folder", label: "A folder" },
                  ]}
                />
              </Row>
              {props.homeSource === "folder" && props.homeFolder && (
                <Row label={props.homeFolder}>
                  <button type="button" className={BUTTON} onClick={chooseFolder}>
                    Choose…
                  </button>
                </Row>
              )}
            </Group>
          </Section>
          <Section page="documents">
            <DocumentsSection prefs={props.prefs} onPrefs={props.onPrefs} />
          </Section>
          <Section page="comments">
            <CommentsSection />
          </Section>
          <Section page="appearance">
            <AppearanceSection />
          </Section>
          <Section page="shortcuts">
            <ShortcutsSection />
          </Section>
          <Section page="about">
            <AboutSection {...props} />
          </Section>
        </div>
      </main>
    </div>
  );
}

/** A section of the page: its heading at the Section rank, then its groups. */
function Section({ page, children }: { page: Page; children: ReactNode }) {
  const label = SETTINGS_PAGES.find((p) => p.key === page)!.label;
  return (
    <section id={`settings-${page}`} aria-label={label} className="scroll-mt-5">
      <h2 className="mb-2 px-1 text-sm font-semibold text-fg">{label}</h2>
      {children}
    </section>
  );
}

/** The framed rotate-back button a row gets once it differs from its
 *  default, left of its control (Nova › Settings › Controls). */
function ResetButton({ onClick, what }: { onClick: () => void; what: string }) {
  return (
    <button type="button" onClick={onClick} data-tip="Reset" aria-label={`Reset ${what}`} className={ICON_BUTTON}>
      <Icon name="reset" className="text-[16px]" />
    </button>
  );
}

/** How a file opens: in which tab, in which view and at which zoom. */
function DocumentsSection({ prefs, onPrefs }: Pick<SettingsProps, "prefs" | "onPrefs">) {
  return (
    <Group>
      <Row label="Open files in" description="Replace tab puts the file in the tab in front, unless that tab has unsaved changes">
        <Segmented<Prefs["openIn"]>
          value={prefs.openIn}
          onChange={(openIn) => onPrefs({ openIn })}
          options={[
            { key: "tab", label: "New tab" },
            { key: "replace", label: "Replace tab" },
          ]}
        />
      </Row>
      <Row label="Start in" description="The view a file shows when it opens">
        <Segmented<Prefs["openView"]>
          value={prefs.openView}
          onChange={(openView) => onPrefs({ openView })}
          equal
          options={[
            { key: "read", label: "Read" },
            { key: "edit", label: "Edit" },
            { key: "grid", label: "Organize" },
          ]}
        />
      </Row>
      <Row label="Default zoom" description="How pages are sized when a document opens">
        <Segmented<Prefs["zoom"]>
          value={prefs.zoom}
          onChange={(zoom) => onPrefs({ zoom })}
          options={[
            { key: "width", label: "Fit width" },
            { key: "page", label: "Fit page" },
            { key: "actual", label: "100%" },
          ]}
        />
      </Row>
    </Group>
  );
}

function CommentsSection() {
  const author = useAuthor();
  return (
    <Group>
      <Row label="Sign new comments">
        <input
          className={`${TEXT_FIELD} w-48`}
          value={author}
          maxLength={256}
          placeholder="Your name"
          aria-label="Sign new comments"
          spellCheck={false}
          onChange={(e) => saveAuthor(e.target.value)}
        />
      </Row>
    </Group>
  );
}

/* Appearance: Nova's Custom themes as built in NovaCirrus
   (src/components/cirrus/settings/AppearanceSection.tsx): an accent for
   both modes, then the base of the mode on screen. Light or dark stays on
   the top bar's moon / sun unless that button is hidden. Last, the
   interface size (lib/interfaceSize.ts), the row alone: Cmd+Plus / Minus /
   0 zoom the document. */

const named = (values: string[]) => values.map((value, i) => ({ value, name: PRESET_NAMES[i] }));
const ACCENT_SWATCHES = named(ACCENT_PRESETS);
const LIGHT_BASE_SWATCHES = named(LIGHT_BASE_PRESETS);
const DARK_BASE_SWATCHES = named(DARK_BASE_PRESETS);
const clampLight = (hex: string) => clampBase(hex, "light");
const clampDark = (hex: string) => clampBase(hex, "dark");
const SIZE_OPTIONS = INTERFACE_SIZES.map((z) => ({ key: String(z), label: `${Math.round(z * 100)}%` }));

function AppearanceSection() {
  const { theme, setTheme } = useTheme();
  const [showThemeButton, setShowThemeButton] = useShowThemeButton();
  const picks = useThemePicks();
  const size = useInterfaceSize();

  // Saved raw; the window restyles. A base for the mode that isn't showing
  // never switches the mode.
  const pick = (key: keyof ThemePicks, value: string | null) => savePicks({ ...picks, [key]: value });
  // The Custom picker's drag: restyle live, at most once a frame, nothing
  // saved; the release saves.
  const frame = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (frame.current !== null) cancelAnimationFrame(frame.current);
    },
    [],
  );
  const preview = (key: keyof ThemePicks) => (hex: string) => {
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      frame.current = null;
      previewPicks({ ...picks, [key]: hex });
    });
  };
  const save = (key: keyof ThemePicks) => (value: string | null) => {
    if (frame.current !== null) {
      cancelAnimationFrame(frame.current);
      frame.current = null;
    }
    pick(key, value);
  };

  const base =
    theme === "light"
      ? { key: "lightBase" as const, kind: "light" as const, label: "light base", presets: LIGHT_BASE_SWATCHES, clamp: clampLight }
      : { key: "darkBase" as const, kind: "dark" as const, label: "dark base", presets: DARK_BASE_SWATCHES, clamp: clampDark };

  return (
    <Group>
      <Row label="Show theme button" description="Adds a light and dark switch to the top bar">
        <div className="flex items-center gap-3 flex-shrink-0">
          {!showThemeButton && <ResetButton what="theme button" onClick={() => setShowThemeButton(true)} />}
          <Toggle label="Show theme button" checked={showThemeButton} onChange={setShowThemeButton} />
        </div>
      </Row>
      {!showThemeButton && (
        <Row label="Choose theme">
          <Segmented<Theme>
            value={theme}
            onChange={setTheme}
            equal
            options={[
              { key: "light", label: "Light" },
              { key: "dark", label: "Dark" },
            ]}
          />
        </Row>
      )}
      <Row label="Choose accent" description="Colours selected items and main buttons">
        <div className="flex items-center gap-3 flex-shrink-0">
          {picks.accent !== null && <ResetButton what="accent" onClick={() => pick("accent", null)} />}
          <ColorSwatches
            kind="accent"
            label="accent"
            value={picks.accent}
            defaultColor={DEFAULTS.dark.accent}
            presets={ACCENT_SWATCHES}
            clamp={clampAccent}
            onChange={save("accent")}
            onPreview={preview("accent")}
          />
        </div>
      </Row>
      <Row
        label={theme === "light" ? "Choose light base" : "Choose dark base"}
        description={`Tints the window in ${theme} mode`}
      >
        <div className="flex items-center gap-3 flex-shrink-0">
          {picks[base.key] !== null && <ResetButton what={base.label} onClick={() => pick(base.key, null)} />}
          <ColorSwatches
            key={base.kind}
            kind={base.kind}
            label={base.label}
            value={picks[base.key]}
            defaultColor={DEFAULTS[base.kind].background}
            presets={base.presets}
            clamp={base.clamp}
            onChange={save(base.key)}
            onPreview={preview(base.key)}
          />
        </div>
      </Row>
      {/* The web version: the browser's own zoom does this. */}
      {!isWeb() && (
        <Row label="Choose interface size" description="Makes text, icons and controls larger">
          <div className="flex items-center gap-3 flex-shrink-0">
            {size !== 1 && <ResetButton what="interface size" onClick={() => setInterfaceSize(1)} />}
            <Segmented value={String(size)} onChange={(k) => setInterfaceSize(Number(k))} options={SIZE_OPTIONS} equal />
          </div>
        </Row>
      )}
    </Group>
  );
}

/** The fixed keys, read-only (design/STYLEGUIDE.md › Settings › Shortcuts):
 *  nothing records, the list shows people the keys. */
function ShortcutsSection() {
  return (
    <div className="space-y-4">
      {SHORTCUTS.map((g) => (
        <Group key={g.group} title={g.group}>
          {g.items.map((item) => (
            <Row key={item.label} label={item.label}>
              <div className="flex items-center gap-3 flex-shrink-0">
                {item.keys.map((k) => (
                  <Kbd key={k} shortcut={k} />
                ))}
                <span className="sr-only">{item.keys.map((k) => keyText(k)).join(" or ")}</span>
              </div>
            </Row>
          ))}
        </Group>
      ))}
    </div>
  );
}

/** What the updater found, in the version row's description (Nova ›
 *  Settings › Status inside a row). */
function updateStatus(u: UpdateView): ReactNode {
  switch (u.state) {
    case "idle":
      return undefined;
    case "checking":
      return "Checking…";
    case "current":
      return (
        <span className="inline-flex items-center gap-1">
          <Icon name="check" className="text-[14px] text-success-text" />
          {APP_NAME} is up to date
        </span>
      );
    case "unsupported":
      return "This build can't update itself";
    case "available":
      return `Version ${u.version} is available`;
    case "downloading":
      return "Downloading…";
    case "downloaded":
      return `Version ${u.version} is ready to install`;
    case "installing":
      return "Installing…";
    case "error":
      return <span className="text-danger-text">{u.message}</span>;
  }
}

/** The new-things dot (Nova › Buttons and controls) on an accent button's
 *  corner, cut out of the row by a toolbar ring so it reads beside the fill. */
const Dot = () => (
  <span aria-hidden className="absolute -top-1 -right-1 w-1.5 h-1.5 rounded-full bg-accent ring-2 ring-toolbar pointer-events-none" />
);

/* About (Nova › Updates and release notes): the version with what the
   updater found under it, Check, then Update (downloads) or Restart
   (installs). The updater keeps today's behaviour (design/STYLEGUIDE.md ›
   Differs): automatic updates on by default, installed when the app quits. */
function AboutSection(props: SettingsProps) {
  // The web version: a site is always the latest version, so nothing to update.
  if (isWeb()) {
    return (
      <div className="space-y-4">
        <Group>
          <Row label={`Version ${props.version}`} />
        </Group>
        <p className="px-1 text-xs text-fg-secondary">Files stay on this device. Nothing is uploaded.</p>
      </div>
    );
  }
  const u = props.update;
  const busy = u.state === "checking" || u.state === "downloading" || u.state === "installing";
  return (
    <div className="space-y-4">
      <Group>
        <Row label={`Version ${props.version}`} description={updateStatus(u)}>
          <div className="flex items-center gap-3 flex-shrink-0">
            <button type="button" className={BUTTON} onClick={props.onCheckUpdate} disabled={busy} aria-label="Check for updates">
              Check
            </button>
            {(u.state === "available" || u.state === "downloading") && (
              <button
                type="button"
                className={`${ACCENT_BUTTON} relative`}
                onClick={props.onDownloadUpdate}
                disabled={u.state === "downloading"}
              >
                Update
                {u.state === "available" && <Dot />}
              </button>
            )}
            {(u.state === "downloaded" || u.state === "installing") && (
              <button
                type="button"
                className={`${ACCENT_BUTTON} relative`}
                onClick={props.onRestartToUpdate}
                disabled={u.state === "installing"}
              >
                Restart
                {u.state === "downloaded" && <Dot />}
              </button>
            )}
          </div>
        </Row>
        <Row label={`Auto-update ${APP_NAME}`} description={`Downloads updates and installs them when ${APP_NAME} quits`}>
          <Toggle label={`Auto-update ${APP_NAME}`} checked={props.autoUpdate} onChange={props.onAutoUpdate} />
        </Row>
      </Group>
      <p className="px-1 text-xs text-fg-secondary">Files stay on this computer.</p>
    </div>
  );
}
