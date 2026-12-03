import { type ReactNode, useEffect, useRef, useState } from "react";
import { api } from "../lib/api";
import { APP_NAME } from "../lib/brand";
import type { OpenView, Prefs, ZoomPref } from "../lib/prefs";
import type { ThemePref } from "../lib/theme";
import type { UpdateStatus } from "../lib/types";
import { Icon, type IconName } from "./Icon";

type Page = "general" | "viewing" | "comments" | "updates";

const PAGES: { key: Page; label: string; icon: IconName }[] = [
  { key: "general", label: "General", icon: "sliders" },
  { key: "viewing", label: "Viewing", icon: "fileText" },
  { key: "comments", label: "Comments", icon: "edit" },
  { key: "updates", label: "Updates", icon: "download" },
];

const THEMES: { key: ThemePref; label: string }[] = [
  { key: "system", label: "System" },
  { key: "light", label: "Light" },
  { key: "dark", label: "Dark" },
];
const ZOOMS: { key: ZoomPref; label: string }[] = [
  { key: "width", label: "Fit width" },
  { key: "page", label: "Fit page" },
  { key: "actual", label: "100%" },
];
const VIEWS: { key: OpenView; label: string }[] = [
  { key: "read", label: "Read" },
  { key: "grid", label: "Organize" },
  { key: "edit", label: "Edit" },
];
const STARTUP: { key: Prefs["startup"]; label: string }[] = [
  { key: "library", label: "Library" },
  { key: "last", label: "Last file" },
];
const OPEN_IN: { key: Prefs["openIn"]; label: string }[] = [
  { key: "tab", label: "New tab" },
  { key: "replace", label: "Replace tab" },
];

export interface SettingsDialogProps {
  prefs: Prefs;
  onPrefs: (change: Partial<Prefs>) => void;
  theme: ThemePref;
  onTheme: (t: ThemePref) => void;
  /** Whether opened files are remembered in the Library's recent list. */
  recentEnabled: boolean;
  recentCount: number;
  onRecentEnabled: (on: boolean) => void;
  onClearRecent: () => void;
  /** The name written on new comments. */
  author: string;
  onAuthor: (name: string) => void;
  autoUpdate: boolean;
  onAutoUpdate: () => void;
  /** A newer version the last check found, or null. */
  update: UpdateStatus | null;
  onCheckUpdates: () => void;
  onInstallUpdate: () => void;
  onClose: () => void;
}

/** Preferences, in four pages. Every change applies at once; there is nothing to confirm. */
export function SettingsDialog(props: SettingsDialogProps) {
  const [page, setPage] = useState<Page>("general");
  const [version, setVersion] = useState<string | null>(null);
  const first = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    first.current?.focus();
    api.appVersion().then(setVersion, () => {});
  }, []);

  const { prefs, onPrefs } = props;
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && props.onClose()}>
      <div
        className="modal settings-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-title"
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            props.onClose();
          }
        }}
      >
        <nav className="settings-nav" aria-label="Settings pages">
          <h2 id="settings-title">Settings</h2>
          {PAGES.map((p, i) => (
            <button
              key={p.key}
              ref={i === 0 ? first : undefined}
              className={page === p.key ? "active" : undefined}
              aria-current={page === p.key ? "page" : undefined}
              onClick={() => setPage(p.key)}
            >
              <Icon name={p.icon} size={16} /> {p.label}
            </button>
          ))}
          <div className="spacer" />
          <p className="settings-note">Files are processed on this computer. Nothing is uploaded.</p>
        </nav>

        <div className="settings-body">
          <button className="ghost icon-btn settings-close" onClick={props.onClose} aria-label="Close settings" title="Close (Esc)">
            <Icon name="x" />
          </button>

          {page === "general" && (
            <Group title="General">
              <Row title="When the app starts" sub={props.recentEnabled ? "Show the Library, or reopen the file you opened last" : "Reopening the last file needs Remember recent files"}>
                <Choice label="When the app starts" options={STARTUP} value={prefs.startup} onChange={(startup) => onPrefs({ startup })} disabled={!props.recentEnabled} />
              </Row>
              <Row title="Open files in" sub="Replace tab swaps out the front tab when it has no unsaved changes">
                <Choice label="Open files in" options={OPEN_IN} value={prefs.openIn} onChange={(openIn) => onPrefs({ openIn })} />
              </Row>
              <Switch
                title="Sanitize on save"
                sub="Remove scripts, launch links, media and attachments"
                checked={prefs.sanitize}
                onChange={(sanitize) => onPrefs({ sanitize })}
              />
              <Switch
                title="Remember recent files"
                sub="Shown in the Library. Turning it off clears the list"
                checked={props.recentEnabled}
                onChange={props.onRecentEnabled}
              />
              <Row title="Recent files" sub={props.recentCount ? `${props.recentCount} file${props.recentCount === 1 ? "" : "s"} on the list` : "The list is empty"}>
                <button className="secondary" onClick={props.onClearRecent} disabled={!props.recentCount}>
                  Clear list
                </button>
              </Row>
            </Group>
          )}

          {page === "viewing" && (
            <Group title="Viewing">
              <Row title="Theme" sub="System follows your computer's light or dark setting">
                <Choice label="Theme" options={THEMES} value={props.theme} onChange={props.onTheme} />
              </Row>
              <Row title="Default zoom" sub="How pages are sized when a document opens">
                <Choice label="Default zoom" options={ZOOMS} value={prefs.zoom} onChange={(zoom) => onPrefs({ zoom })} />
              </Row>
              <Row title="Open documents in" sub="The view a newly opened file starts in">
                <Choice label="Open documents in" options={VIEWS} value={prefs.openView} onChange={(openView) => onPrefs({ openView })} />
              </Row>
              <Switch
                title="Show page thumbnails"
                sub="The strip of pages beside the document. You can still hide it while reading"
                checked={prefs.showStrip}
                onChange={(showStrip) => onPrefs({ showStrip })}
              />
            </Group>
          )}

          {page === "comments" && (
            <Group title="Comments">
              <label className="field">
                <span>Your name</span>
                <input
                  value={props.author}
                  maxLength={256}
                  placeholder="Shown on comments you add"
                  spellCheck={false}
                  onChange={(e) => props.onAuthor(e.target.value)}
                />
              </label>
              <p className="settings-sub">Written into new comments, so others who open the file can see who added them. Never taken from your computer's account.</p>
            </Group>
          )}

          {page === "updates" && (
            <Group title="Updates">
              <Row title={APP_NAME} sub={version ? `Version ${version}` : "Version unknown"}>
                <button className="secondary" onClick={props.onCheckUpdates}>
                  Check for updates
                </button>
              </Row>
              {props.update && (
                <Row
                  title={`${APP_NAME} ${props.update.version} is available`}
                  sub={props.update.downloaded ? `Downloaded. It installs when ${APP_NAME} quits` : "Not downloaded yet"}
                >
                  <button className="primary" onClick={props.onInstallUpdate}>
                    {props.update.downloaded ? "Restart to install" : "Install"}
                  </button>
                </Row>
              )}
              <Switch
                title="Automatic updates"
                sub={`Download new versions in the background and install them when ${APP_NAME} quits`}
                checked={props.autoUpdate}
                onChange={props.onAutoUpdate}
              />
            </Group>
          )}
        </div>
      </div>
    </div>
  );
}

function Group(props: { title: string; children: ReactNode }) {
  return (
    <section className="settings-group" aria-label={props.title}>
      <h3>{props.title}</h3>
      {props.children}
    </section>
  );
}

function Row(props: { title: string; sub: string; children: ReactNode }) {
  return (
    <div className="settings-row">
      <span>
        <span className="settings-title">{props.title}</span>
        <span className="settings-sub">{props.sub}</span>
      </span>
      {props.children}
    </div>
  );
}

function Switch(props: { title: string; sub: string; checked: boolean; onChange: (on: boolean) => void }) {
  return (
    <label className="settings-row">
      <span>
        <span className="settings-title">{props.title}</span>
        <span className="settings-sub">{props.sub}</span>
      </span>
      <input
        type="checkbox"
        className="switch"
        aria-label={props.title}
        checked={props.checked}
        onChange={(e) => props.onChange(e.target.checked)}
      />
    </label>
  );
}

function Choice<T extends string>(props: {
  label: string;
  options: { key: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
  disabled?: boolean;
}) {
  return (
    <div className="segmented" role="radiogroup" aria-label={props.label}>
      {props.options.map((o) => (
        <button
          key={o.key}
          role="radio"
          aria-checked={props.value === o.key}
          className={props.value === o.key ? "active" : undefined}
          disabled={props.disabled}
          onClick={() => props.onChange(o.key)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
