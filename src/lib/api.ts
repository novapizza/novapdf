import { invoke } from "@tauri-apps/api/core";
import type {
  CompressLevel,
  DocId,
  FontSpec,
  HomeView,
  LayoutResult,
  OpenOutcome,
  Outline,
  MenuState,
  RecentView,
  PageAnnots,
  PageFields,
  PageEdits,
  PageText,
  Rotation,
  SourceFont,
  TextChars,
  UpdateStatus,
  Watermark,
  WatermarkScan,
} from "./types";
import { editsAreEmpty } from "./types";
import { editsWithMath, mathOf } from "./inlineMath";

export interface CoverRequest {
  id: number;
  /** Kept for the caller's cache key; not sent. */
  stamp: string;
  pageIndex: number;
  width: number;
  /** The user is flipping through pages: keep the file loaded. */
  hold: boolean;
}

export interface SaveOutcome {
  path: string;
  warnings: string[];
  /** The saved file needs a password to open. */
  protected?: boolean;
  /** The pages came from files with different passwords (a warning says which one). */
  mixedPasswords?: boolean;
  /** Size of the saved file, in bytes. */
  size: number;
  /** For a compressed save: the size of the source files together, in bytes. */
  originalSize?: number;
}

export interface RenderRequest {
  docId: DocId;
  pageIndex: number;
  width: number;
  format: "jpeg" | "png";
  rotation: Rotation;
  edits: PageEdits | null;
  watermark: Watermark | null;
  /** view: the interactive worker; thumb: the thumbnail workers; print: any free worker. */
  priority: "view" | "thumb" | "print";
}

export const api = {
  openWithDialog: () => invoke<OpenOutcome[]>("open_with_dialog"),
  openDropped: (paths: string[]) => invoke<OpenOutcome[]>("open_dropped", { paths }),
  /** Whether this build can import Word files. */
  wordImportAvailable: () => invoke<boolean>("word_import_available"),
  /** Asks which Word files to import; returns them granted for `importWord`. */
  pickWordFiles: () => invoke<string[]>("pick_word_files"),
  /** Converts one picked or dropped Word file to PDF and opens it. */
  importWord: (path: string) => invoke<OpenOutcome>("import_word", { path }),
  /** Files the OS launched the app with (a double-clicked PDF), already granted for `openDropped`. */
  takeLaunchFiles: () => invoke<string[]>("take_launch_files"),
  closeDocument: (docId: DocId) => invoke<void>("close_document", { docId }),

  /** Recently opened files. Entries open by id; the UI never sees a path it could send. */
  listRecent: () => invoke<RecentView>("list_recent"),
  openRecent: (id: number) => invoke<OpenOutcome>("open_recent", { id }),
  removeRecent: (id: number) => invoke<RecentView>("remove_recent", { id }),
  clearRecent: () => invoke<RecentView>("clear_recent"),
  /** Off also clears the list. */
  setRecentEnabled: (enabled: boolean) => invoke<RecentView>("set_recent_enabled", { enabled }),
  /** Which File and View menu items can run (macOS menu bar; a no-op elsewhere). */
  setMenuState: (state: MenuState) => invoke<void>("set_menu_state", { state }),

  /** Opens a file that needs a password, by the id its open outcome gave. */
  unlockFile: (lockedId: number, password: string) => invoke<OpenOutcome>("unlock_file", { lockedId, password }),
  /** The user chose not to enter the password. */
  discardLocked: (lockedId: number) => invoke<void>("discard_locked", { lockedId }),

  async renderPage(req: RenderRequest): Promise<Blob> {
    // Mathematics in a text box (`$…$`) is typeset here, on its way to the worker.
    const args = { ...req, edits: req.edits && !editsAreEmpty(req.edits) ? await editsWithMath(req.edits) : null };
    const bytes = await invoke<ArrayBuffer>("render_page", { args });
    return new Blob([bytes], { type: req.format === "png" ? "image/png" : "image/jpeg" });
  },

  /** `ask`: the user clicked to allow Home's folder (the web version asks the browser). */
  listHome: (ask = false) => invoke<HomeView>("list_home", ask ? { ask } : undefined),
  setHomeRecent: () => invoke<HomeView>("set_home_recent"),
  chooseHomeFolder: () => invoke<HomeView | null>("choose_home_folder"),
  openHome: (id: number) => invoke<OpenOutcome>("open_home", { id }),
  releaseCoverHold: () => invoke<void>("release_cover_hold"),

  /** The reply is a little-endian u32 page count, then the JPEG. */
  async renderCover(req: CoverRequest): Promise<{ blob: Blob; pages: number }> {
    const { id, pageIndex, width, hold } = req;
    const bytes = await invoke<ArrayBuffer>("render_cover", { args: { id, pageIndex, width, hold } });
    const pages = new DataView(bytes).getUint32(0, true);
    return { blob: new Blob([bytes.slice(4)], { type: "image/jpeg" }), pages };
  },

  extractPage: (docId: DocId, pageIndex: number) =>
    invoke<PageText>("extract_page", { docId, pageIndex }),

  /** Watermarks on pages `first .. first + count` (at most 50), on a thumbnail worker. */
  findWatermarks: (docId: DocId, text: string | null, first: number, count: number) =>
    invoke<WatermarkScan>("find_watermarks", { docId, text, first, count }),

  /** Comments in the file on pages `first .. first + count` (at most 50). May return
   *  fewer pages than asked when the text is large: ask again from the next page. */
  listAnnotations: (docId: DocId, first: number, count: number, background: boolean) =>
    invoke<PageAnnots[]>("list_annotations", { docId, first, count, background }),

  /** Form fields on pages `first .. first + count` (at most 50); empty when the file
   *  has no form. May return fewer pages than asked: ask again from the next page. */
  listFields: (docId: DocId, first: number, count: number, background: boolean) =>
    invoke<PageFields[]>("list_fields", { docId, first, count, background }),

  textChars: (docId: DocId, pageIndex: number) => invoke<TextChars>("text_chars", { docId, pageIndex }),

  /** The document's bookmarks, flat in document order (read on a thumbnail worker). */
  outline: (docId: DocId) => invoke<Outline>("get_outline", { docId }),

  async saveWithDialog(args: {
    pages: { docId: DocId; pageIndex: number; rotation: Rotation; edits: PageEdits | null }[];
    watermark: Watermark | null;
    sanitize: boolean;
    suggestedName: string;
    /** Compresses the saved file. */
    compress?: CompressLevel;
  }): Promise<SaveOutcome | null> {
    const pages = await Promise.all(args.pages.map(async (p) => ({ ...p, edits: await editsWithMath(p.edits) })));
    return invoke<SaveOutcome | null>("save_with_dialog", { args: { ...args, pages } });
  },

  async layoutText(args: {
    text: string;
    font: FontSpec;
    size: number;
    width: number | null;
    indent?: number;
    hScale?: number;
    /** Measure in this page's font, as a block with `source` is drawn. */
    source?: SourceFont & { docId: DocId; pageIndex: number };
  }): Promise<LayoutResult> {
    // Each `$…$` takes the room it is drawn in, and no line breaks inside one.
    const math = (await mathOf(args.text)).map((m) => ({ latex: m.latex, width: m.width }));
    return invoke<LayoutResult>("layout_text", { args: math.length ? { ...args, math } : args });
  },

  listFonts: () => invoke<string[]>("list_fonts"),

  /** Asks for a picture to replace one with; its id, or null when nothing was picked. */
  pickImage: () => invoke<number | null>("pick_image"),
  /** Forgets picked pictures no document uses any more. */
  releaseImages: (ids: number[]) => invoke<void>("release_images", { ids }),

  checkUpdate: () => invoke<UpdateStatus>("check_update"),
  /** Downloads the update the last check found; it installs when the app quits. */
  downloadUpdate: () => invoke<void>("download_update"),
  /** Keeps a downloaded update from installing on quit. */
  discardUpdate: () => invoke<void>("discard_update"),
  /** On success the app restarts, so this only settles if the install failed. */
  installUpdate: () => invoke<void>("install_update"),
};

export function errorMessage(e: unknown): string {
  if (typeof e === "string") return e;
  if (e instanceof Error) return e.message;
  return "No details";
}
