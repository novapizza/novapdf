import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { getVersion } from "@tauri-apps/api/app";

import { api } from "./lib/api";
import type { CompressLevel, HomeItem, HomeView, MenuAction, OpenOutcome, OpenedDocument, PageEdits, RecentView, UpdateStatus, Watermark } from "./lib/types";
import { editsAreEmpty } from "./lib/types";
import {
  type Action,
  type DocInfo,
  type ParagraphLink,
  initialHistory,
  pagesFromDoc,
} from "./state/workspace";
import { type Tab, activeTab, initialTabs, isDirty, neighbourTab, referencedDocs, referencedImages, tabsReducer } from "./state/tabs";
import { PageGrid } from "./components/PageGrid";
import { DocumentView, type ViewAction, type ViewRequest, type ViewState } from "./components/DocumentView";
import { type AnnotStyle, DEFAULT_ANNOT_STYLE } from "./components/AnnotationLayer";
import { type DocMode, type DocTool, modeFor } from "./lib/tools";
import { WatermarkDialog } from "./components/WatermarkDialog";
import {
  WM_SCAN_DELAY,
  doneScans,
  dropWatermarkScan,
  ensureWatermarkScan,
  pendingCount,
  pendingWatermarks,
  useWatermarkScans,
  scanWatermarks,
  textRemovals,
  watermarkRemovals,
  type ScanResult,
} from "./lib/watermarkScan";
import { PasswordDialog } from "./components/PasswordDialog";
import { type Command, CommandPalette } from "./components/CommandPalette";
import { SETTINGS_PAGES, Settings, type SettingsPage, type UpdateView } from "./components/Settings";
import { DropOverlay, Placeholder, type Section, type View } from "./components/Shell";
import { Home } from "./components/Home";
import { TopBar } from "./components/TopBar";
import { MAX_RECENT_SHOWN } from "./components/RecentFiles";
import { TabBar } from "./components/TabBar";
import { OrganizeBar } from "./components/OrganizeBar";
import { Toasts } from "./components/Toasts";
import { useUnsavedPrompt } from "./components/UnsavedDialog";
import { BottomBar } from "./components/nova/BottomBar";
import { TooltipLayer } from "./components/nova/TooltipLayer";
import { TOAST_ACTION, ToastBox, ToastSlot } from "./components/nova/Toast";
import { dismissToast, toast, useToast } from "./lib/nova/toast";
import { useTheme } from "./hooks/use-theme";
import { useShowThemeButton } from "./hooks/use-theme-button";
import { useNativeFocus } from "./hooks/use-native-focus";
import { initInterfaceSize, setInterfaceSize, stepInterfaceSize, useInterfaceSize } from "./lib/interfaceSize";
import { isWeb } from "./lib/platform";
import { UPDATE_CHECK_INTERVAL_MS, useAutoUpdate } from "./lib/autoUpdate";
import { APP_NAME } from "./lib/brand";
import { usePrefs } from "./lib/prefs";
import { baseName, convertedNotice, isWordFile, runsByKind } from "./lib/converted";
import { sizeChange } from "./lib/fileSize";
import { PrintCanceled, type PrintPage, printPages, renderForPrint } from "./lib/print";
import { CompressDialog } from "./components/CompressDialog";
import { PrintingDialog } from "./components/PrintingDialog";

/** The document view ("doc") shows the whole document as one scroll; Organize ("grid") is the page grid. */
/** The Watermark dialog may look for a phrase in one document ("Remove everywhere"). */
type Dialog = null | { kind: "watermark"; text: string; docIds: number[] | null } | { kind: "compress" } | { kind: "palette" };

/** How picked files open: each in its own tab; appended to the tab in front (a new
 *  tab with none open); or always combined into a new tab (Merge from Home). */
type OpenMode = "tabs" | "merge" | "mergeNew";

/** What the updater is doing, beside what the last check found. */
type UpdatePhase =
  | { s: "idle" }
  | { s: "checking" }
  | { s: "current" }
  | { s: "unsupported" }
  | { s: "downloading" }
  | { s: "installing" }
  | { s: "error"; message: string };

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** The folder a saved file went to, by name: "Saved to Documents". */
export function folderName(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts.length > 1 ? parts[parts.length - 2] : path;
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : typeof e === "string" ? e : "No details");

/** Recent files shown as rows in Commands before the rest go behind "More recent files…". */
const RECENT_ROWS = 3;

/** Open recent commands: the newest few as rows, the rest only in searches, with one
 *  row that searches for them all. */
function recentCommands(items: { id: number; fileName: string; folder: string }[], open: (id: number) => void): Command[] {
  const rows = items.map((r, i): Command => ({
    id: `recent-${r.id}`,
    title: `Open recent: ${r.fileName}`,
    description: r.folder,
    icon: "file",
    run: () => open(r.id),
    when: i < RECENT_ROWS ? undefined : "search",
  }));
  const more = items.length - RECENT_ROWS;
  if (more <= 0) return rows;
  const all: Command = {
    id: "recent-more",
    title: "More recent files…",
    description: `${more} more`,
    icon: "file",
    run: () => {},
    when: "browse",
    search: "open recent",
  };
  return [...rows.slice(0, RECENT_ROWS), all, ...rows.slice(RECENT_ROWS)];
}

export default function App() {
  const [tabState, tabsDispatch] = useReducer(tabsReducer, initialTabs);
  const tab = activeTab(tabState);
  const tabId = tab?.id ?? null;
  const history = tab?.history ?? initialHistory;
  const ws = history.present;
  const dirty = tab ? isDirty(tab) : false;
  /** Page shown in the document view (kept per tab, and when switching views). */
  const currentPageId = tab?.currentPageId ?? null;

  /** Applies a workspace action to the front tab. */
  const dispatch = useCallback(
    (action: Action) => tabId && tabsDispatch({ type: "edit", id: tabId, action }),
    [tabId],
  );
  const setCurrentPageId = useCallback(
    (pageId: string | null) => tabId && tabsDispatch({ type: "setCurrentPage", id: tabId, pageId }),
    [tabId],
  );

  /** Every open document, shared by the tabs (a merged file can appear in several). */
  const [docs, setDocs] = useState<Map<number, DocInfo>>(new Map());
  const [selection, setSelection] = useState<Set<string>>(new Set());
  const [anchor, setAnchor] = useState<string | null>(null);
  const [section, setSection] = useState<Section>("doc");
  const [settingsOpen, setSettingsOpen] = useState(false);
  /** Home over the tab in front (the Home button). With no tab, Home shows anyway. */
  const [homeOpen, setHomeOpen] = useState(false);
  /** Home's cards, from Rust; `null` until loaded. */
  const [home, setHome] = useState<HomeView | null>(null);
  const homeShown = !settingsOpen && (homeOpen || !tab);
  /** Commands › Settings: …: the section to scroll to; null opens at the top. */
  const [settingsJump, setSettingsJump] = useState<{ page: SettingsPage; n: number } | null>(null);
  /** The Settings section the nav marks as in view. */
  const [settingsSection, setSettingsSection] = useState<SettingsPage | null>(null);
  /** Settings › About is on screen: its version row shows what an update toast would
   *  say, so update news stays off the toasts (no toast for what the screen shows).
   *  A ref, as the update callbacks outlive renders. */
  const aboutOnScreen = useRef(false);
  aboutOnScreen.current = settingsOpen && settingsSection === "about";
  /** Commands › zoom and Go to page, for the document view, and what it says can run. */
  const [viewRequest, setViewRequest] = useState<ViewRequest | null>(null);
  const [viewState, setViewState] = useState<ViewState>({ atFit: true, atActual: false, pageField: true });
  const interfaceSize = useInterfaceSize();
  /** The document view's mode: Read until Edit is picked, kept across tabs and views. */
  const [docMode, setDocMode] = useState<DocMode>("read");
  /** Each mode's tool, so going back to a mode picks up where it was left. */
  const [modeTools, setModeTools] = useState<Record<DocMode, DocTool>>({ read: "pointer", edit: "pointer" });
  const tool = modeTools[docMode];
  /** A tool from the bar or a key: Add text goes to Edit, the comment tools to Read. */
  const pickTool = (t: DocTool) => {
    const m = modeFor(t, docMode);
    setModeTools((x) => (x[m] === t ? x : { ...x, [m]: t }));
    setDocMode(m);
  };
  const [annotStyle, setAnnotStyle] = useState<AnnotStyle>(DEFAULT_ANNOT_STYLE);
  const inDoc = section === "doc";
  const [thumbWidth, setThumbWidth] = useState(170);
  /** Settings › General and Documents (lib/prefs.ts); stored on every change. */
  const [prefs, setPrefs] = usePrefs();
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;
  const sanitize = prefs.sanitize;
  const setSanitize = (on: boolean) => setPrefs({ sanitize: on });
  /** This build can import Word files (read from Rust once). Drops and launch files
   *  wait for the answer, so a .docx that arrives first is not sent down the PDF path. */
  const [wordImport, setWordImport] = useState(false);
  const wordImportReady = useRef<Promise<boolean>>(Promise.resolve(false));
  /** Recently opened files, from Rust; `null` until loaded. */
  const [recent, setRecent] = useState<RecentView | null>(null);
  const { theme, setTheme, toggle: toggleTheme } = useTheme();
  const [showThemeButton] = useShowThemeButton();
  /** Find in document: 0 while closed, otherwise a number that changes on each request. */
  const [findRequest, setFindRequest] = useState(0);
  const [fonts, setFonts] = useState<string[]>(["Helvetica", "Times", "Courier"]);
  /** A file drag is over the window: show the drop overlay. */
  const [dragging, setDragging] = useState(false);
  /** Opening, saving or installing: Save as waits. Each shows a progress toast. */
  const [busy, setBusy] = useState<string | null>(null);
  const [dialog, setDialog] = useState<Dialog>(null);
  /** Files waiting for a password, in the order they were opened. */
  const [locked, setLocked] = useState<{ id: number; fileName: string; mode: OpenMode }[]>([]);
  const [unlock, setUnlock] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null });
  const [version, setVersion] = useState("");
  const [prompt, askUnsaved, promptOpen] = useUnsavedPrompt();

  useNativeFocus();
  useEffect(() => {
    initInterfaceSize();
    getVersion().then(setVersion, () => {});
    api.listFonts().then(setFonts).catch(() => {});
    wordImportReady.current = api.wordImportAvailable().catch(() => false);
    void wordImportReady.current.then(setWordImport);
  }, []);

  /** The toast on screen, so a wait's progress toast can be taken down when no
   *  result replaced it (a cancelled pick). */
  const shownToast = useToast();
  const shownToastRef = useRef(shownToast);
  shownToastRef.current = shownToast;
  /** The last toast App put up: a wait's toast goes only while nothing replaced it. */
  const lastToast = useRef(0);
  const say: typeof toast = (message, opts) => (lastToast.current = toast(message, opts));
  const sayError = (message: string, reason?: unknown) => void say(message, { kind: "error", detail: reason });
  const progress = (message: string) => say(message, { kind: "progress" });
  const endProgress = (id: number) => {
    const shown = shownToastRef.current;
    if (lastToast.current === id && (!shown || shown.id <= id)) dismissToast();
  };

  /** The list is a convenience: if it cannot be read, the Open menu simply has none. */
  const refreshRecent = useCallback(() => {
    api.listRecent().then(setRecent, () => {});
  }, []);
  useEffect(refreshRecent, [refreshRecent]);
  /** Home's list is read each time Home shows (no file watching), and again on a
   *  change only while it shows: a folder scan is not free. */
  const homeShownRef = useRef(homeShown);
  homeShownRef.current = homeShown;
  /** Counts Home requests, so a slow reply never overwrites a newer one. */
  const homeSeq = useRef(0);
  const latestHome = useCallback(() => {
    const n = ++homeSeq.current;
    return (v: HomeView | null) => {
      if (v && n === homeSeq.current) setHome(v);
    };
  }, []);
  const refreshHome = useCallback(() => {
    if (homeShownRef.current) api.listHome().then(latestHome(), () => {});
  }, [latestHome]);
  useEffect(() => {
    if (homeShown) refreshHome();
  }, [homeShown, refreshHome]);
  /** Remove, clear and on/off hand back the new list; a failure is reported. Home
   *  may show the recent files, so it is read again too. */
  const changeRecent = (change: Promise<RecentView>) =>
    change.then(
      (v) => {
        setRecent(v);
        refreshHome();
      },
      (e) => sayError("Couldn't update recent files", e),
    );
  const showHome = () => {
    setSettingsOpen(false);
    setHomeOpen(true);
  };
  /** Settings › Home shows: a folder, picked with the native dialog (null when cancelled). */
  const chooseHomeFolder = () =>
    api.chooseHomeFolder().then(latestHome(), (e) => sayError("Couldn't choose the folder", e));
  const homeRecent = () => api.setHomeRecent().then(latestHome(), (e) => sayError("Couldn't change Home", e));
  /** The web version: the browser asks to let the page read Home's folder again. */
  const allowHome = () => api.listHome(true).then(latestHome(), (e) => sayError("Couldn't open the folder", e));

  // ---------- updates ----------
  // Released builds check at launch and every few hours. With automatic updates on
  // (the default) a found version downloads in the background and installs when
  // the app quits. Off, the user downloads and installs it from Settings › About
  // or Commands.
  const [autoUpdate, setAutoUpdate] = useAutoUpdate();
  const autoUpdateRef = useRef(autoUpdate);
  autoUpdateRef.current = autoUpdate;
  const [update, setUpdate] = useState<UpdateStatus | null>(null);
  const [phase, setPhase] = useState<UpdatePhase>({ s: "idle" });
  /** The version whose "New update downloaded" toast shows; null once closed. */
  const [updateToast, setUpdateToast] = useState<string | null>(null);
  /** What was last announced, so a periodic check does not repeat it. */
  const announced = useRef<string | null>(null);

  /** Folds in a check result. `quiet` keeps a failed background download silent. */
  const takeUpdate = useCallback(async (found: UpdateStatus, quiet: boolean) => {
    if (!found.available) {
      setUpdate(null);
      return;
    }
    let s = found;
    let failed = false;
    if (autoUpdateRef.current && !s.downloaded) {
      setPhase({ s: "downloading" });
      try {
        await api.downloadUpdate();
        s = { ...s, downloaded: true };
      } catch (err) {
        failed = !quiet;
        if (failed) sayError("Couldn't download update", err);
      }
    }
    setPhase({ s: "idle" });
    setUpdate(s);
    const key = `${s.version}:${s.downloaded}`;
    // A failed download the user asked for has said so already.
    if (announced.current === key || failed) return;
    announced.current = key;
    if (aboutOnScreen.current) return;
    if (s.downloaded) setUpdateToast(s.version);
    else say(`${APP_NAME} ${s.version} available`, { kind: "info", detail: "Update from “Settings › About”" });
  }, []);

  // A failed or unconfigured background check stays quiet; unconfigured builds stop checking.
  useEffect(() => {
    const check = () =>
      api
        .checkUpdate()
        .then((s) => {
          if (!s.configured) {
            clearInterval(timer);
            setPhase({ s: "unsupported" });
          }
          return takeUpdate(s, true);
        })
        .catch(() => {});
    const timer = setInterval(check, UPDATE_CHECK_INTERVAL_MS);
    void check();
    return () => clearInterval(timer);
  }, [takeUpdate]);

  // Keep refs for event handlers registered once.
  // With no tab open, no card is "open", whatever the host still holds (a document
  // freed a moment late, or kept for an undo that no longer exists).
  const noTabs = tabState.tabs.length === 0;
  const homeShownView = useMemo(
    () => (home && noTabs ? { ...home, items: home.items.map((i) => (i.open ? { ...i, open: false } : i)) } : home),
    [home, noTabs],
  );
  const stateRef = useRef({ ws, tabs: tabState.tabs, tabId, section });
  stateRef.current = { ws, tabs: tabState.tabs, tabId, section };
  const askRef = useRef(askUnsaved);
  askRef.current = askUnsaved;
  const drops = useRef({ pending: 0, chain: Promise.resolve(), toast: 0 });

  // Selection belongs to the tab in front: switching tabs clears it.
  useEffect(() => {
    setSelection(new Set());
    setAnchor(null);
  }, [tabId]);

  /** Frees the documents `gone` used that no tab in `kept` needs (not even through
   *  undo), and those in `alsoKeep` stay too. Home marks the files open in tabs, so
   *  it reads its list again once Rust has let them go. */
  const releaseDocs = useCallback(
    (gone: Tab[], kept: Tab[], alsoKeep: number[] = []) => {
      const keep = referencedDocs(kept);
      for (const d of alsoKeep) keep.add(d);
      // Picked pictures no remaining tab uses, not even through undo.
      const keepImages = referencedImages(kept);
      const images = [...referencedImages(gone)].filter((i) => !keepImages.has(i));
      if (images.length) void api.releaseImages(images).catch(() => {});
      const release = [...referencedDocs(gone)].filter((d) => !keep.has(d));
      if (!release.length) return;
      const closing = release.map((d) => {
        dropWatermarkScan(d);
        return api.closeDocument(d).catch(() => {});
      });
      setDocs((prev) => {
        const next = new Map(prev);
        for (const d of release) next.delete(d);
        return next;
      });
      void Promise.all(closing).then(refreshHome);
    },
    [refreshHome],
  );

  // ---------- opening ----------

  /** "tabs" opens each file in its own tab (or switches to it if it is already
   *  open); "merge" appends the files' pages to the front tab, or with no tab open,
   *  combines them into one new tab; "mergeNew" always combines them into a new tab.
   *  Either way the result shows in the document view, and Home goes. */
  const addOutcomes = useCallback(
    (outcomes: OpenOutcome[], mode: OpenMode) => {
      // One toast: a failure first, as it says what didn't happen.
      const failed = outcomes.filter((o) => o.error);
      if (failed.length) {
        // Rust leaves the name empty when it doesn't know the file.
        const what = failed.length === 1 ? failed[0].fileName || "file" : plural(failed.length, "file");
        const part = outcomes.length > 1 && failed.length < outcomes.length ? ` (${failed.length} of ${outcomes.length})` : "";
        const reason =
          failed.length === 1 ? failed[0].error : failed.map((o) => (o.fileName ? `${o.fileName}: ${o.error}` : o.error)).join(" ");
        sayError(`Couldn't open ${what}${part}`, reason);
      }
      // Protected files wait for their password; the rest open now.
      const waiting = outcomes.filter((o) => o.locked != null && !o.error);
      if (waiting.length) setLocked((q) => [...q, ...waiting.map((o) => ({ id: o.locked!, fileName: o.fileName, mode }))]);
      const opened: OpenedDocument[] = outcomes.flatMap((o) => (o.document ? [o.document] : []));
      // Rust has put opened files on the recent list, and taken off any that were gone.
      refreshRecent();
      // Home stays only when nothing opened; it reads its list again when it next shows.
      if (opened.length === 0) {
        refreshHome();
        return;
      }
      setDocs((prev) => new Map([...prev, ...opened.map((d) => [d.docId, d] as const)]));
      // Home over a tab: the tab in front isn't on screen, so it is never replaced.
      const overHome = homeShownRef.current;
      setSettingsOpen(false);
      setHomeOpen(false);
      const { tabs, tabId: front } = stateRef.current;
      // The first file opened shows in the view Settings › Documents names.
      if (tabs.length === 0) {
        const start = prefsRef.current.openView;
        if (start !== "grid") setDocMode(start);
        setSection(start === "grid" ? "grid" : "doc");
      }
      const count = (docs: DocInfo[]) => {
        const pages = docs.reduce((n, d) => n + d.pages.length, 0);
        return `${docs.length === 1 ? docs[0].fileName : plural(docs.length, "file")} (${plural(pages, "page")})`;
      };
      if (mode !== "tabs") {
        if (mode === "merge" && front) {
          tabsDispatch({ type: "edit", id: front, action: { type: "append", pages: opened.flatMap(pagesFromDoc) } });
        } else {
          tabsDispatch({ type: "openMerged", docs: opened });
        }
        if (!failed.length) say(`Merged ${count(opened)}`);
        return;
      }
      const again = opened.filter((d) => tabs.some((t) => t.docId === d.docId && !t.merged));
      const fresh = opened.filter((d) => !again.includes(d));
      // Settings › Documents, "Replace tab": the first new file takes the place of the
      // tab in front, unless it has unsaved changes. Further files get tabs of their own.
      const frontTab = tabs.find((t) => t.id === front);
      const replaced =
        prefsRef.current.openIn === "replace" && frontTab && !overHome && !isDirty(frontTab) && fresh.length ? frontTab : null;
      for (const d of opened) tabsDispatch({ type: "open", doc: d, replace: replaced && d === fresh[0] ? replaced.id : undefined });
      if (replaced) releaseDocs([replaced], tabs.filter((t) => t !== replaced), opened.map((d) => d.docId));
      if (failed.length) return;
      // The new tab says the file opened. Only when no tab appears (every file was
      // already open, its tab just comes to the front) is there something to say.
      if (again.length === opened.length) {
        say(`${again.length === 1 ? again[0].fileName : plural(again.length, "file")} already open`);
        return;
      }
      // A Word file converted to open it: the tab can't say the layout may differ,
      // or which fonts were replaced.
      const converted = fresh.filter((d) => d.converted);
      const last = converted[converted.length - 1];
      if (last?.converted) {
        const { message, detail, kind } = convertedNotice(last.fileName, last.converted.missingFonts);
        say(converted.length > 1 ? `Converted ${plural(converted.length, "file")} from Word` : message, { kind, detail });
      }
    },
    [refreshRecent, refreshHome, releaseDocs],
  );

  /** Sends the password for the first waiting file. A wrong one keeps the dialog open. */
  const submitPassword = async (password: string) => {
    const file = locked[0];
    if (!file) return;
    setUnlock({ busy: true, error: null });
    try {
      const outcome = await api.unlockFile(file.id, password);
      if (outcome.locked != null && !outcome.document) {
        setUnlock({ busy: false, error: outcome.error ?? "Wrong password" });
        return;
      }
      setLocked((q) => q.slice(1));
      setUnlock({ busy: false, error: null });
      addOutcomes([{ ...outcome, fileName: outcome.fileName || file.fileName }], file.mode);
    } catch (e) {
      setLocked((q) => q.slice(1));
      setUnlock({ busy: false, error: null });
      sayError(`Couldn't open ${file.fileName}`, e);
    }
  };
  const cancelPassword = () => {
    const file = locked[0];
    if (!file) return;
    api.discardLocked(file.id).catch(() => {});
    setLocked((q) => q.slice(1));
    setUnlock({ busy: false, error: null });
  };

  /** Runs opening and importing one batch at a time, in the order they were asked
   *  for (drops, launch files, Word imports, recent and Home files alike), so tabs
   *  appear in that order and one batch's progress toast is never taken down by
   *  another. `task` reports its own errors. */
  const enqueue = useCallback((label: string, task: () => Promise<void>) => {
    const d = drops.current;
    if (d.pending === 0) d.toast = say(label, { kind: "progress" });
    d.pending += 1;
    setBusy(label);
    d.chain = d.chain.then(async () => {
      try {
        await task();
      } finally {
        d.pending -= 1;
        if (d.pending === 0) {
          setBusy(null);
          endProgress(d.toast);
        }
      }
    });
    return d.chain;
    // say and endProgress read refs only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** The progress toast while a Word file converts: which file, and that it can
   *  take a while (a conversion can run up to 30 s). */
  const converting = (fileName: string, index: number, total: number) => {
    const wait = "Large files can take up to half a minute";
    drops.current.toast = say(`Converting ${fileName}…`, {
      kind: "progress",
      detail: total > 1 ? `${index} of ${total}. ${wait}` : wait,
    });
  };

  /** Opens one listed file (recent or Home) in a tab. A stale id comes back without
   *  a name; the list still has it (`known`). A Word file on the list is converted
   *  again, which the toast says. */
  const openListed = (open: () => Promise<OpenOutcome>, known: () => string) => {
    const word = isWordFile(known());
    return enqueue("Opening…", async () => {
      if (word) converting(known(), 1, 1);
      try {
        const outcome = await open();
        addOutcomes([{ ...outcome, fileName: outcome.fileName || known() }], "tabs");
      } catch (e) {
        sayError("Couldn't open file", e);
      }
    });
  };

  /** Converts granted Word files one at a time, each opening in its own tab when done. */
  const importWordFiles = (paths: string[]) =>
    enqueue("Converting…", async () => {
      for (const [i, path] of paths.entries()) {
        converting(baseName(path), i + 1, paths.length);
        try {
          addOutcomes([await api.importWord(path)], "tabs");
        } catch (err) {
          sayError(`Couldn't convert ${baseName(path)}`, err);
        }
      }
    });
  const importWordRef = useRef(importWordFiles);
  importWordRef.current = importWordFiles;

  /** Import Word file…: Word files picked in the native dialog. Open and Merge stay
   *  PDF-only (Rust's `Accept`). */
  const importWord = async () => {
    try {
      const paths = await api.pickWordFiles();
      if (paths.length) await importWordFiles(paths);
    } catch (e) {
      sayError("Couldn't import Word files", e);
    }
  };
  const openRecent = (id: number) =>
    openListed(() => api.openRecent(id), () => recent?.items.find((r) => r.id === id)?.fileName ?? "");
  const openHome = (item: HomeItem) => openListed(() => api.openHome(item.id), () => item.fileName);

  /** The recent files' actions, the same in the Open menu and (through "menu"
   *  events) the macOS File menu. */
  const recentActions = {
    onOpenRecent: openRecent,
    onRemoveRecent: (id: number) => changeRecent(api.removeRecent(id)),
    onClearRecent: () => changeRecent(api.clearRecent()),
  };

  /** Merge from Home never appends to a tab that isn't on screen: it makes a new one. */
  const openFiles = async (mode: "tabs" | "merge") => {
    const how: OpenMode = mode === "merge" && homeShown ? "mergeNew" : mode;
    const p = progress("Opening…");
    try {
      setBusy("Opening…");
      addOutcomes(await api.openWithDialog(), how);
    } catch (e) {
      sayError("Couldn't open files", e);
    } finally {
      setBusy(null);
      endProgress(p);
    }
  };

  /** Settings › General, "At launch: Last file". Only when the OS gave no file to open. */
  const startupDone = useRef(false);
  const reopenLast = () => {
    if (startupDone.current) return;
    startupDone.current = true;
    if (prefsRef.current.startup !== "last") return;
    api.listRecent().then(
      (r) => {
        const last = r.enabled ? r.items[0] : undefined;
        if (!last || stateRef.current.tabs.length) return;
        void openListed(() => api.openRecent(last.id), () => last.fileName);
      },
      () => {},
    );
  };
  const reopenLastRef = useRef(reopenLast);
  reopenLastRef.current = reopenLast;

  useEffect(() => {
    // Dropped files, and files the OS launched the app with, open in new tabs. Batches
    // that overlap (a second drop while the first is still opening) are applied in
    // arrival order, so tabs appear in that order.
    const openGranted = (all: string[]) => {
      if (all.length === 0) return;
      // Dropped Word files are imported (converted), the rest opened as PDFs. Files of
      // one kind that came together go together, so tabs keep the order of the drop.
      // Every call waits on the same promise, so drops stay in the order they came.
      void wordImportReady.current.then((wordOn) => {
        for (const run of runsByKind(all, (p) => wordOn && isWordFile(p))) {
          if (run.word) {
            void importWordRef.current(run.paths);
            continue;
          }
          // PDFs start opening at once; their tabs still appear in turn.
          const opening = api.openDropped(run.paths);
          void enqueue("Opening…", async () => {
            try {
              addOutcomes(await opening, "tabs");
            } catch (err) {
              sayError("Couldn't open files", err);
            }
          });
        }
      });
    };
    // Launch files wait in a queue on the Rust side, so none are lost before this
    // listener exists: take whatever is queued now, and again on each nudge. With
    // none at launch, Settings may ask for the last file.
    const takeLaunch = () =>
      api.takeLaunchFiles().then(
        (paths) => {
          openGranted(paths);
          if (paths.length === 0) reopenLastRef.current();
          else startupDone.current = true;
        },
        (err) => sayError("Couldn't open files", err),
      );
    const unDrop = listen<string[]>("files-dropped", (e) => openGranted(e.payload));
    const unHover = listen<boolean>("drag-hover", (e) => setDragging(e.payload));
    const unLaunch = listen("launch-files", takeLaunch);
    unLaunch.then(() => takeLaunch());
    return () => {
      unDrop.then((f) => f());
      unHover.then((f) => f());
      unLaunch.then((f) => f());
    };
  }, [addOutcomes, enqueue]);

  // Unsaved-changes guard on window close and on Quit (macOS: the menu's Quit
  // emits "quit-requested" instead of quitting). Each waits for the answer.
  useEffect(() => {
    const unsaved = () => stateRef.current.tabs.filter(isDirty).length;
    const un = getCurrentWindow().onCloseRequested(async (event) => {
      const count = unsaved();
      if (count && !(await askRef.current({ kind: "quit", count }))) event.preventDefault();
    });
    const unQuit = listen("quit-requested", async () => {
      const count = unsaved();
      if (count && !(await askRef.current({ kind: "quit", count }))) return;
      invoke("quit_app").catch(() => {});
    });
    // In a browser (the web version) closing the tab can only be stopped with the
    // browser's own prompt, asked for here.
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (unsaved()) event.preventDefault();
    };
    const inBrowser = !("__TAURI_INTERNALS__" in window);
    if (inBrowser) window.addEventListener("beforeunload", beforeUnload);
    return () => {
      un.then((f) => f());
      unQuit.then((f) => f());
      if (inBrowser) window.removeEventListener("beforeunload", beforeUnload);
    };
  }, []);

  // ---------- tabs ----------

  const closeTab = async (id: string) => {
    const t = stateRef.current.tabs.find((x) => x.id === id);
    if (!t) return;
    if (isDirty(t) && !(await askUnsaved({ kind: "close", name: t.title }))) return;
    const rest = stateRef.current.tabs.filter((x) => x.id !== id);
    tabsDispatch({ type: "close", id });
    // The next file opened shows in the view Settings names (addOutcomes).
    if (rest.length === 0) setSection("doc");
    releaseDocs([t], rest);
  };

  /** Clicking a tab brings its document up, in the view on screen, and leaves Home. */
  const activateTab = (id: string) => {
    setHomeOpen(false);
    tabsDispatch({ type: "activate", id });
  };

  const checkForUpdates = async () => {
    let s: UpdateStatus;
    setPhase({ s: "checking" });
    try {
      s = await api.checkUpdate();
    } catch (err) {
      setPhase({ s: "error", message: errorText(err) });
      sayError("Couldn't check for updates", err);
      return;
    }
    if (!s.configured) {
      setPhase({ s: "unsupported" });
      if (!aboutOnScreen.current) say("This build can't update itself", { kind: "warning", detail: `Download new versions from the ${APP_NAME} website` });
    } else if (!s.available) {
      setPhase({ s: "current" });
      if (!aboutOnScreen.current) say(`${APP_NAME} is up to date`);
    } else setPhase({ s: "idle" });
    announced.current = null; // a check the user asked for always says what it found
    await takeUpdate(s, false);
  };

  /** Settings › About's Update: downloads the version found; it then installs on
   *  Restart or when the app quits. */
  const downloadUpdate = async () => {
    if (!update || update.downloaded) return;
    setPhase({ s: "downloading" });
    try {
      await api.downloadUpdate();
      setUpdate({ ...update, downloaded: true });
      announced.current = `${update.version}:true`;
      if (!aboutOnScreen.current) setUpdateToast(update.version);
    } catch (err) {
      sayError("Couldn't download update", err);
    } finally {
      setPhase({ s: "idle" });
    }
  };

  const changeAutoUpdate = async (on: boolean, announce: boolean) => {
    setAutoUpdate(on);
    autoUpdateRef.current = on;
    if (announce) say(on ? "Automatic updates turned on" : "Automatic updates turned off");
    if (on) {
      if (update && !update.downloaded) await takeUpdate(update, false);
    } else if (update?.downloaded) {
      await api.discardUpdate().catch(() => {});
      setUpdate({ ...update, downloaded: false });
      setUpdateToast(null);
      announced.current = null;
    }
  };

  /** Installing restarts the app, so unsaved work is confirmed first, as on quit. */
  const installUpdate = async () => {
    if (busy) return;
    const count = stateRef.current.tabs.filter(isDirty).length;
    if (count && !(await askUnsaved({ kind: "restart", count }))) return;
    setUpdateToast(null);
    setPhase({ s: "installing" });
    const p = progress("Installing update…");
    try {
      setBusy("Installing update…");
      await api.installUpdate();
      endProgress(p);
    } catch (err) {
      setUpdate(null);
      sayError("Couldn't install update", err);
    } finally {
      setBusy(null);
      setPhase({ s: "idle" });
    }
  };

  // ---------- saving ----------

  /** Saves the workspace to a new file; `compress` saves a compressed copy (Compress PDF). */
  const save = async (compress?: CompressLevel) => {
    if (!tab || ws.pages.length === 0 || busy) return;
    const savingTab = tab.id; // the user may switch tabs while the dialog is open
    const suggestedName = tab.title.replace(/\.(pdf|docx)$/i, "") + (compress ? "-compressed.pdf" : "-edited.pdf");
    const label = compress ? "Compressing…" : "Saving…";
    const p = progress(label);
    try {
      setBusy(label);
      const saved = await api.saveWithDialog({
        pages: ws.pages.map((pg) => ({
          docId: pg.docId,
          pageIndex: pg.pageIndex,
          rotation: pg.rotation,
          edits: editsAreEmpty(pg.edits) ? null : pg.edits,
        })),
        watermark: ws.watermark,
        sanitize,
        suggestedName,
        ...(compress ? { compress } : {}),
      });
      if (saved) {
        tabsDispatch({ type: "edit", id: savingTab, action: { type: "markSaved" } });
        const notes = [
          compress ? sizeChange(saved.originalSize, saved.size) : "",
          saved.protected && !saved.mixedPasswords ? "Opens with the same password" : "",
          saved.warnings.join(" "),
        ]
          .filter(Boolean)
          .join(". ");
        say(`Saved to ${folderName(saved.path)}`, { kind: saved.warnings.length ? "warning" : "success", detail: notes || undefined });
      } else endProgress(p);
    } catch (e) {
      // A failed save can cost work: it stays until closed, with Retry.
      say("Couldn't save", {
        kind: "error",
        detail: e,
        duration: 0,
        onClose: dismissToast,
        action: (
          <button
            type="button"
            className={TOAST_ACTION}
            onClick={() => {
              dismissToast();
              void saveRef.current(compress);
            }}
          >
            Retry
          </button>
        ),
      });
    } finally {
      setBusy(null);
    }
  };
  const saveRef = useRef(save);
  saveRef.current = save;
  const compressAndSave = (level: CompressLevel) => {
    setDialog(null);
    void save(level);
  };

  // ---------- printing ----------

  /** Pages rendered for printing so far, while the print is being prepared. */
  const [printing, setPrinting] = useState<{ done: number; total: number } | null>(null);
  const printAbort = useRef<AbortController | null>(null);

  /** Prints the workspace as it stands (rotation, edits, comments, watermark) through
   *  the system print dialog. The PDF engine renders the pages first; the WebView only
   *  ever prints those images, never the app. Thumbnails and Home covers wait. */
  const printDocument = async () => {
    if (!tab || ws.pages.length === 0 || busy || printAbort.current) return;
    const pages: PrintPage[] = [];
    for (const pg of ws.pages) {
      const size = docs.get(pg.docId)?.pages[pg.pageIndex];
      if (size) pages.push({ docId: pg.docId, pageIndex: pg.pageIndex, rotation: pg.rotation, edits: pg.edits, size });
    }
    const abort = new AbortController();
    printAbort.current = abort;
    setPrinting({ done: 0, total: pages.length });
    try {
      const urls = await renderForPrint(pages, ws.watermark, {
        signal: abort.signal,
        onProgress: (done, total) => setPrinting({ done, total }),
      });
      setPrinting(null);
      await printPages(urls);
    } catch (e) {
      if (!(e instanceof PrintCanceled)) sayError("Couldn't print", e);
    } finally {
      printAbort.current = null;
      setPrinting(null);
    }
  };
  const cancelPrint = () => printAbort.current?.abort();

  // ---------- page operations ----------

  const selectedIds = useMemo(() => ws.pages.filter((p) => selection.has(p.id)).map((p) => p.id), [ws.pages, selection]);

  const onSelect = useCallback(
    (id: string, mode: "single" | "toggle" | "range") => {
      setSelection((prev) => {
        if (mode === "single") return new Set([id]);
        if (mode === "toggle") {
          const next = new Set(prev);
          if (next.has(id)) next.delete(id);
          else next.add(id);
          return next;
        }
        const ids = stateRef.current.ws.pages.map((p) => p.id);
        const a = anchor ? ids.indexOf(anchor) : -1;
        const b = ids.indexOf(id);
        if (a < 0) return new Set([id]);
        const [lo, hi] = a < b ? [a, b] : [b, a];
        return new Set(ids.slice(lo, hi + 1));
      });
      if (mode !== "range") setAnchor(id);
    },
    [anchor],
  );

  const deleteSelected = () => {
    if (selectedIds.length === 0) return;
    dispatch({ type: "delete", ids: selectedIds });
    setSelection(new Set());
  };
  const rotateSelected = (delta: 90 | -90) => selectedIds.length && dispatch({ type: "rotate", ids: selectedIds, delta });
  const openInDocument = (pageId: string | null) => {
    if (pageId) setCurrentPageId(pageId);
    setSection("doc");
  };
  const editSelected = () => selectedIds.length && openInDocument(selectedIds[0]);
  const showOrganize = () => {
    if (currentPageId) {
      setSelection(new Set([currentPageId]));
      setAnchor(currentPageId);
    }
    setSection("grid");
  };
  /** The top bar's Edit | Organize: picking either leaves Settings and Home, also the view already current. */
  const navigate = (target: Section) => {
    setSettingsOpen(false);
    setHomeOpen(false);
    if (target === section) return;
    if (target === "grid") return showOrganize();
    if (target === "doc" && section === "grid") return openInDocument(selectedIds[0] ?? currentPageId);
    setSection(target);
  };
  /** The top bar's Read | Edit | Organize, the View menu and Commands. */
  const showView = (v: View) => {
    if (v !== "grid") setDocMode(v);
    navigate(v === "grid" ? "grid" : "doc");
  };
  const changeEdits = useCallback(
    (updates: { id: string; edits: PageEdits }[], links?: ParagraphLink[], merge?: string) =>
      dispatch({ type: "setEdits", updates, links, merge }),
    [dispatch],
  );

  /** Removes found watermarks as page edits, one undo step. The dialog stays open and
   *  says what it removed, so no toast. */
  const removeFound = (results: ScanResult[]) => {
    const updates = watermarkRemovals(results, ws.pages);
    if (updates.length) dispatch({ type: "setEdits", updates });
  };

  /** The Inspector's "Delete from all pages" (Jasper, 2026-12-14: no dialog): finds
   *  the picked object's text on every page of its document and removes the matches
   *  and the picked object itself, as one undo step. Only the text matches go; other
   *  watermarks the search also finds stay for the Watermark dialog. */
  const removeEverywhere = async (text: string, docId: number, at: { pageId: string; objectIndex: number }) => {
    const wait = say("Removing…", { kind: "progress" });
    try {
      const scan = await scanWatermarks(docId, docs.get(docId)?.pages.length ?? 0, text);
      if (!scan) return;
      const updates = textRemovals(docId, scan, ws.pages, at);
      if (updates.length) dispatch({ type: "setEdits", updates });
      if (lastToast.current === wait) dismissToast();
      // Other pages aren't on screen, so say how many changed.
      if (updates.length > 1) say(`Deleted from ${updates.length} pages`);
    } catch (e) {
      say("Couldn't delete it from all pages", { kind: "error", detail: e });
    }
  };

  // ---------- keyboard ----------

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      const typing = !!target.closest("input, textarea, select");
      const mod = e.ctrlKey || e.metaKey;
      // Always taken, so the WebView never prints the app itself as a web page.
      if (mod && !e.altKey && e.key.toLowerCase() === "p") {
        e.preventDefault();
        if (!dialog && !locked.length && !promptOpen && !homeShown && !settingsOpen) void printDocument();
        return;
      }
      // A dialog (including the password prompt and printing) has the keyboard to itself.
      if (dialog || locked.length || printing) return;
      if (mod && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setDialog({ kind: "palette" });
      } else if (mod && e.key === ",") {
        e.preventDefault();
        openSettings(null);
      } else if (mod && e.key.toLowerCase() === "s") {
        e.preventDefault();
        save();
      } else if (mod && e.key.toLowerCase() === "o") {
        e.preventDefault();
        openFiles(e.shiftKey ? "merge" : "tabs");
      } else if (mod && e.key.toLowerCase() === "w") {
        e.preventDefault();
        if (tabId) closeTab(tabId);
      } else if (mod && e.key.toLowerCase() === "f") {
        // Always taken, so the WebView's own find box never opens. Home has no page to search.
        e.preventDefault();
        if (!homeShown) openFind();
      } else if (mod && e.key === "Tab") {
        e.preventDefault();
        const next = neighbourTab(tabState, e.shiftKey ? -1 : 1);
        if (next) activateTab(next);
      } else if (typing || target.isContentEditable) {
        return;
      } else if (settingsOpen) {
        // Esc leaves Settings, unless something open on it took the key first.
        if (e.key === "Escape" && !e.defaultPrevented) setSettingsOpen(false);
      } else if (homeShown) {
        // Undo and the Organize keys act on a page on screen; Home shows none.
        return;
      } else if (mod && e.key.toLowerCase() === "z") {
        e.preventDefault();
        dispatch({ type: e.shiftKey ? "redo" : "undo" });
      } else if (mod && e.key.toLowerCase() === "y") {
        e.preventDefault();
        dispatch({ type: "redo" });
      } else if (section === "grid" && hasDoc) {
        if (e.key === "Delete" || e.key === "Backspace") {
          e.preventDefault();
          deleteSelected();
        } else if (mod && e.key.toLowerCase() === "a") {
          e.preventDefault();
          setSelection(new Set(ws.pages.map((p) => p.id)));
        } else if (e.key === "Escape") {
          setSelection(new Set());
        } else if (e.key === "Enter") {
          editSelected();
        } else if (e.key.toLowerCase() === "r") {
          rotateSelected(e.shiftKey ? -90 : 90);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // ---------- native menu (macOS File and View) ----------

  const hasDoc = ws.pages.length > 0;
  /** A dialog has the keyboard: the menu's items are off, as its keys are. */
  const modal = !!dialog || locked.length > 0 || promptOpen || !!printing;
  /** A menu click runs what the button or key runs. */
  const onMenu = useRef<(a: MenuAction) => void>(() => {});
  onMenu.current = (a) => {
    if (modal) return; // a click that beat the menu's update
    switch (a.action) {
      case "open":
        return void openFiles("tabs");
      case "importWord":
        return void importWord();
      case "merge":
        return void openFiles("merge");
      case "close":
        if (tabId) void closeTab(tabId);
        return;
      case "save":
        return void save();
      case "print":
        return void printDocument();
      case "compress":
        if (hasDoc) setDialog({ kind: "compress" });
        return;
      case "openRecent":
        return void openRecent(a.id);
      case "clearRecent":
        return recentActions.onClearRecent();
      case "showHome":
        return showHome();
      case "showRead":
      case "showEdit":
      case "showGrid":
        if (hasDoc) showView(a.action === "showRead" ? "read" : a.action === "showEdit" ? "edit" : "grid");
    }
  };
  useEffect(() => {
    const un = listen<MenuAction>("menu", (e) => onMenu.current(e.payload));
    return () => {
      un.then((f) => f());
    };
  }, []);
  // Rust draws the items on or off from this (a no-op without a menu bar).
  const hasTab = !!tab;
  const canSave = hasDoc && !busy;
  const view: View = section === "grid" ? "grid" : docMode;
  const menuView = settingsOpen ? null : homeShown ? "home" : hasTab ? view : null;
  useEffect(() => {
    api.setMenuState({ hasTab, canSave, modal, view: menuView }).catch(() => {});
  }, [hasTab, canSave, modal, menuView]);

  // ---------- render ----------

  const currentIndex = currentPageId ? ws.pages.findIndex((p) => p.id === currentPageId) : -1;
  const previewPage =
    (inDoc ? ws.pages[currentIndex] : ws.pages.find((p) => selection.has(p.id))) ?? ws.pages[0] ?? null;
  const docsInUse = useMemo(() => {
    const ids = new Set(ws.pages.map((p) => p.docId));
    return [...docs.values()].filter((d) => ids.has(d.docId));
  }, [docs, ws.pages]);

  // Watermarks other tools left in the tab's documents, for the Watermark button's
  // badge: scanned once per document in the background, after the first pages render.
  const scans = useWatermarkScans();
  const docKey = docsInUse.map((d) => d.docId).join(",");
  useEffect(() => {
    if (!docKey) return;
    const t = setTimeout(() => {
      for (const d of docsInUse) ensureWatermarkScan(d.docId, d.pages.length);
    }, WM_SCAN_DELAY);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docKey]);
  const watermarksFound = pendingCount(pendingWatermarks(doneScans(scans, docsInUse.map((d) => d.docId)), ws.pages));

  const openWatermark = () => setDialog({ kind: "watermark", text: "", docIds: null });
  /** Find searches the file's text: it opens in the document view, with any tool. */
  const openFind = () => {
    if (!hasDoc) return;
    if (section !== "doc" || settingsOpen) navigate("doc");
    setFindRequest((n) => n + 1);
  };
  const inGrid = section === "grid" && hasDoc && !homeShown;
  const ifDoc = (f: () => void) => (hasDoc ? f : undefined);
  /** The document view is on screen: zoom and Go to page can run. */
  const inView = inDoc && hasDoc && !settingsOpen && !homeShown;
  const ifView = (on: boolean, action: ViewAction) =>
    inView && on ? () => setViewRequest((r) => ({ action, n: (r?.n ?? 0) + 1 })) : undefined;
  const openSettings = (page: SettingsPage | null) => {
    setSettingsJump((j) => (page ? { page, n: (j?.n ?? 0) + 1 } : null));
    setSettingsOpen(true);
  };
  const recentOn = recent?.enabled ?? true;
  /** Home's folder by name, when Home shows a folder. */
  const homeSource = home?.source ?? "recent";
  const homeFolder = homeSource === "folder" ? (home?.folderName ?? null) : null;
  const larger = stepInterfaceSize(interfaceSize, 1);
  const smaller = stepInterfaceSize(interfaceSize, -1);
  const pct = (z: number) => `${Math.round(z * 100)}%`;
  /** Commands › Settings: …, one per section, with what is in it. */
  const settingsAbout: Record<SettingsPage, string> = {
    general: "Sanitize on save, recent files, launch and Home",
    documents: "New tab or replace, first view and default zoom",
    comments: "Your name on new comments",
    appearance: isWeb() ? "Theme and accent" : "Theme, accent and interface size",
    shortcuts: "Every keyboard shortcut",
    about: isWeb() ? "Version" : "Version and updates",
  };
  /** What the web version can't do: the browser zooms the page, and a site is always
   *  the latest version. */
  const desktopOnly = new Set(["size-up", "size-down", "size-reset", "update-check", "update-install", "update-auto"]);
  const commands: Command[] = [
    { id: "open", title: "Open PDF…", description: "Each file opens in its own tab", icon: "open", shortcut: "Mod+O", run: () => openFiles("tabs") },
    ...(wordImport
      ? [{ id: "import-word", title: "Import Word file…", description: "Convert a .docx file to PDF and open it in a new tab", icon: "import_word" as const, run: () => void importWord() }]
      : []),
    { id: "add", title: "Merge PDFs…", description: hasDoc && !homeShown ? "Add pages from other files to this document" : "Combine files into one new tab", icon: "merge", shortcut: "Mod+Shift+O", run: () => openFiles("merge") },
    { id: "close", title: "Close tab", icon: "close", shortcut: "Mod+W", run: tabId ? () => closeTab(tabId) : undefined },
    { id: "next-tab", title: "Next tab", icon: "chevron_right", shortcut: "Ctrl+Tab", run: tabState.tabs.length > 1 ? () => activateTab(neighbourTab(tabState, 1)!) : undefined },
    { id: "prev-tab", title: "Previous tab", icon: "chevron_left", shortcut: "Ctrl+Shift+Tab", run: tabState.tabs.length > 1 ? () => activateTab(neighbourTab(tabState, -1)!) : undefined },
    { id: "save", title: "Save as…", icon: "save", shortcut: "Mod+S", run: ifDoc(() => void save()) },
    { id: "print", title: "Print…", description: "The document as it is now, with edits, comments and watermark", icon: "printer", shortcut: "Mod+P", run: hasDoc && !homeShown && !busy ? () => void printDocument() : undefined },
    { id: "compress", title: "Compress PDF…", description: "Save a smaller copy: shrink large pictures and pack the file", icon: "compress", run: ifDoc(() => setDialog({ kind: "compress" })) },
    { id: "wm", title: ws.watermark ? "Change watermark…" : "Add watermark…", description: "Text on every page", icon: "stamp", run: ifDoc(openWatermark) },
    { id: "clean", title: "Remove watermarks…", description: "Find watermarks other apps left in the file", icon: "eraser", run: ifDoc(openWatermark) },
    { id: "home", title: "Show Home", description: homeFolder ? `The PDFs in ${homeFolder}` : "Your recent files as covers", icon: homeSource === "folder" ? "home_folder" : "home_recent", run: homeShown ? undefined : showHome },
    { id: "v-read", title: "Read document", description: "Select text and add comments", icon: "read", run: ifDoc(() => showView("read")) },
    { id: "v-edit", title: "Edit document", description: "Change text and add text boxes", icon: "edit", run: ifDoc(() => showView("edit")) },
    { id: "v-grid", title: "Organize pages", description: "Reorder, rotate and delete pages", icon: "grid", run: ifDoc(() => showView("grid")) },
    { id: "rot-r", title: "Rotate selected pages right", description: "In Organize", icon: "rotate_right", shortcut: "R", run: inGrid && selectedIds.length ? () => rotateSelected(90) : undefined },
    { id: "rot-l", title: "Rotate selected pages left", description: "In Organize", icon: "rotate_left", shortcut: "Shift+R", run: inGrid && selectedIds.length ? () => rotateSelected(-90) : undefined },
    { id: "del", title: "Delete selected pages", description: "In Organize", icon: "trash", shortcut: "Delete", run: inGrid && selectedIds.length ? deleteSelected : undefined },
    { id: "undo", title: "Undo", icon: "undo", shortcut: "Mod+Z", run: !homeShown && history.past.length ? () => dispatch({ type: "undo" }) : undefined },
    { id: "redo", title: "Redo", icon: "redo", shortcut: "Mod+Y", run: !homeShown && history.future.length ? () => dispatch({ type: "redo" }) : undefined },
    { id: "sanitize", title: sanitize ? "Turn off sanitize on save" : "Turn on sanitize on save", description: sanitize ? "Keep everything in the file when saving" : "Remove scripts, media, attachments and unsafe links from saved files", icon: "shield", run: () => setSanitize(!sanitize) },
    { id: "find", title: "Find in document", icon: "search", shortcut: "Mod+F", run: hasDoc && !homeShown ? openFind : undefined },
    { id: "page", title: "Go to page…", description: "Jump to a page by its number", icon: "arrow_right", run: ifView(viewState.pageField, "page") },
    { id: "zoom-in", title: "Zoom in", icon: "zoom_in", shortcut: "Mod+Plus", run: ifView(true, "zoomIn") },
    { id: "zoom-out", title: "Zoom out", icon: "zoom_out", shortcut: "Mod+Minus", run: ifView(true, "zoomOut") },
    { id: "zoom-fit", title: "Fit width", icon: "fit_width", shortcut: "Mod+0", run: ifView(!viewState.atFit, "fit") },
    { id: "zoom-actual", title: "Actual size", description: "Show the pages at their printed size (100%)", icon: "search", run: ifView(!viewState.atActual, "actual") },
    theme === "dark"
      ? { id: "theme", title: "Switch to light theme", icon: "light_mode", run: () => setTheme("light") }
      : { id: "theme", title: "Switch to dark theme", icon: "dark_mode", run: () => setTheme("dark") },
    { id: "settings", title: "Open settings", description: isWeb() ? "Saving, recent files, documents, comments and appearance" : "Saving, recent files, documents, comments, appearance and updates", icon: "settings", shortcut: "Mod+,", run: () => openSettings(null) },
    ...SETTINGS_PAGES.map((p): Command => ({ id: `settings-${p.key}`, title: `Settings: ${p.label}`, description: settingsAbout[p.key], icon: p.icon, run: () => openSettings(p.key) })),
    { id: "size-up", title: "Make interface larger", description: larger ? `Text, icons and controls at ${pct(larger)}` : "", icon: "plus", run: larger ? () => setInterfaceSize(larger) : undefined },
    { id: "size-down", title: "Make interface smaller", description: smaller ? `Text, icons and controls at ${pct(smaller)}` : "", icon: "minus", run: smaller ? () => setInterfaceSize(smaller) : undefined },
    { id: "size-reset", title: "Reset interface size", description: "Text, icons and controls at 100%", icon: "reset", run: interfaceSize !== 1 ? () => setInterfaceSize(1) : undefined },
    { id: "recent-toggle", title: recentOn ? "Turn off recent files" : "Turn on recent files", description: recentOn ? "Clear the list and stop adding to it" : "Show the last files you opened in the Open menu", icon: "clock", run: () => changeRecent(api.setRecentEnabled(!recentOn)) },
    { id: "update-check", title: "Check for updates", icon: "download", run: checkForUpdates },
    { id: "update-install", title: update?.downloaded ? `Restart to install ${APP_NAME} ${update.version}` : `Install ${APP_NAME} ${update?.version ?? "update"}`, description: update?.downloaded ? `Install now, not when ${APP_NAME} quits` : `Download the update and restart ${APP_NAME}`, icon: "download", run: update ? installUpdate : undefined },
    { id: "update-auto", title: autoUpdate ? "Turn off automatic updates" : "Turn on automatic updates", description: autoUpdate ? "Check for and install updates yourself" : `Download updates and install them when ${APP_NAME} quits`, icon: "download", run: () => changeAutoUpdate(!autoUpdate, true) },
    // The Open menu's recent files, last so they don't push the rest down;
    // each runs what a click on its row runs.
    // The 3 newest as rows; the rest behind "More recent files…" and in searches (Jasper, 2026-12-14).
    ...recentCommands(recent?.enabled ? recent.items.slice(0, MAX_RECENT_SHOWN) : [], openRecent),
  ];

  const updateView: UpdateView =
    phase.s === "checking"
      ? { state: "checking" }
      : phase.s === "error"
        ? { state: "error", message: phase.message }
        : update?.available && update.version
          ? phase.s === "installing"
            ? { state: "installing", version: update.version }
            : phase.s === "downloading"
              ? { state: "downloading", version: update.version }
              : update.downloaded
                ? { state: "downloaded", version: update.version }
                : { state: "available", version: update.version }
          : phase.s === "current" || phase.s === "unsupported"
            ? { state: phase.s }
            : { state: "idle" };

  /** Undo and Redo for the floating bars. */
  const historyProps = {
    canUndo: history.past.length > 0,
    canRedo: history.future.length > 0,
    onUndo: () => dispatch({ type: "undo" }),
    onRedo: () => dispatch({ type: "redo" }),
  };

  return (
    <div className="app h-screen flex flex-col bg-background">
      <TopBar
        view={view}
        hasTab={!!tab}
        viewsHidden={homeShown}
        onNavigate={showView}
        onOpen={() => openFiles("tabs")}
        onImportWord={wordImport ? () => void importWord() : undefined}
        recent={recent}
        {...recentActions}
        onSave={() => void save()}
        saveDisabled={!hasDoc || !!busy}
        onPrint={() => void printDocument()}
        printDisabled={!hasDoc || !!busy || !!printing || homeShown || settingsOpen}
        unsaved={dirty}
        onCommands={() => setDialog({ kind: "palette" })}
        theme={theme}
        onToggleTheme={toggleTheme}
        showThemeButton={showThemeButton}
        settingsOpen={settingsOpen}
        onSettings={() => {
          setSettingsJump(null);
          setSettingsOpen((o) => !o);
        }}
        updateDot={!!update?.downloaded}
      />

      {!settingsOpen && (
        <TabBar
          tabs={tabState.tabs}
          activeId={tabId}
          docs={docs}
          onActivate={activateTab}
          onClose={closeTab}
          onNew={() => openFiles("tabs")}
          homeShown={homeShown}
          homeSource={homeSource}
          onHome={showHome}
        />
      )}


      <main className="flex-1 min-h-0 relative overflow-hidden bg-content">
        {settingsOpen ? (
          <Settings
            version={version}
            prefs={prefs}
            onPrefs={setPrefs}
            recentEnabled={recent?.enabled ?? true}
            recentCount={recent?.items.length ?? 0}
            onClearRecent={recentActions.onClearRecent}
            onRecentEnabled={(on) => changeRecent(api.setRecentEnabled(on))}
            autoUpdate={autoUpdate}
            onAutoUpdate={(on) => changeAutoUpdate(on, false)}
            update={updateView}
            onCheckUpdate={checkForUpdates}
            onDownloadUpdate={downloadUpdate}
            onRestartToUpdate={installUpdate}
            jump={settingsJump}
            onSection={setSettingsSection}
            homeSource={homeSource}
            homeFolder={homeFolder}
            onHomeRecent={homeRecent}
            onChooseHomeFolder={chooseHomeFolder}
          />
        ) : homeShown ? (
          <Home view={homeShownView} width={thumbWidth} onOpen={openHome} onChooseFolder={chooseHomeFolder} onAllow={allowHome} onOpenFile={() => openFiles("tabs")} />
        ) : !hasDoc ? (
          <Placeholder onOpen={() => openFiles("tabs")} />
        ) : inDoc ? (
          <DocumentView
            key={tabId}
            mode={docMode}
            tool={tool}
            onTool={pickTool}
            annotStyle={annotStyle}
            onAnnotStyle={setAnnotStyle}
            onFind={openFind}
            {...historyProps}
            pages={ws.pages}
            docs={docs}
            links={ws.links}
            watermark={ws.watermark}
            watermarksFound={watermarksFound}
            fonts={fonts}
            initialPageId={currentPageId}
            onCurrentPage={setCurrentPageId}
            onChangeEdits={changeEdits}
            onRemoveEverywhere={(text, docId, at) => void removeEverywhere(text, docId, at)}
            onWatermark={openWatermark}
            findRequest={findRequest}
            onFindClose={() => setFindRequest(0)}
            viewRequest={viewRequest}
            onViewState={setViewState}
            zoomPref={prefs.zoom}
          />
        ) : (
          <div className="relative h-full flex flex-col">
            <PageGrid
              key={tabId}
              pages={ws.pages}
              docs={docs}
              watermark={ws.watermark}
              selection={selection}
              thumbWidth={thumbWidth}
              onSelect={onSelect}
              onMove={(ids, overId) => dispatch({ type: "move", ids, overId })}
              onOpenEditor={(id) => openInDocument(id)}
              onSetSelection={setSelection}
            />
            <div className="absolute left-2.5 right-2.5 bottom-5 z-10">
              <OrganizeBar
                selected={selectedIds.length}
                onRotate={rotateSelected}
                onDelete={deleteSelected}
                thumbWidth={thumbWidth}
                onThumbWidth={setThumbWidth}
                {...historyProps}
              />
            </div>
          </div>
        )}
      </main>

      <BottomBar />

      {dialog?.kind === "watermark" && (
        <WatermarkDialog
          current={ws.watermark}
          fonts={fonts}
          previewPage={previewPage}
          pageCount={ws.pages.length}
          docs={dialog.docIds ? docsInUse.filter((d) => dialog.docIds!.includes(d.docId)) : docsInUse}
          pages={ws.pages}
          findText={dialog.text}
          onClose={() => setDialog(null)}
          onApply={(w: Watermark | null) => {
            dispatch({ type: "setWatermark", watermark: w });
            setDialog(null);
          }}
          onRemoveFound={removeFound}
        />
      )}
      {dialog?.kind === "compress" && <CompressDialog onCompress={compressAndSave} onClose={() => setDialog(null)} />}
      {dialog?.kind === "palette" && <CommandPalette commands={isWeb() ? commands.filter((c) => !desktopOnly.has(c.id)) : commands} onClose={() => setDialog(null)} />}
      {printing && <PrintingDialog {...printing} onCancel={cancelPrint} />}
      {locked.length > 0 && (
        <PasswordDialog
          key={locked[0].id}
          fileName={locked[0].fileName}
          error={unlock.error}
          busy={unlock.busy}
          waiting={locked.length - 1}
          onSubmit={submitPassword}
          onCancel={cancelPassword}
        />
      )}
      {prompt}
      <Toasts top={settingsOpen ? 53 : 94}>
        {updateToast && update?.downloaded && (
          <ToastSlot>
            <div className="toast info">
              <ToastBox
                kind="info"
                icon="info"
                message="New update downloaded"
                action={
                  <button type="button" className={TOAST_ACTION} onClick={installUpdate}>
                    Restart
                  </button>
                }
                onClose={() => setUpdateToast(null)}
              />
            </div>
          </ToastSlot>
        )}
      </Toasts>
      {dragging && <DropOverlay word={wordImport} />}
      <TooltipLayer />
    </div>
  );
}
