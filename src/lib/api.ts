import { invoke } from "@tauri-apps/api/core";
import type {
  CompressLevel,
  DocId,
  FontSpec,
  LayoutResult,
  OpenOutcome,
  Outline,
  RecentView,
  PageAnnots,
  PageEdits,
  PageText,
  Rotation,
  TextChars,
  UpdateStatus,
  Watermark,
  WatermarkScan,
} from "./types";
import { editsAreEmpty } from "./types";

export interface SaveOutcome {
  path: string;
  warnings: string[];
  /** The saved file needs a password to open. */
  protected?: boolean;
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

  /** Opens a file that needs a password, by the id its open outcome gave. */
  unlockFile: (lockedId: number, password: string) => invoke<OpenOutcome>("unlock_file", { lockedId, password }),
  /** The user chose not to enter the password. */
  discardLocked: (lockedId: number) => invoke<void>("discard_locked", { lockedId }),

  async renderPage(req: RenderRequest): Promise<Blob> {
    const args = { ...req, edits: req.edits && !editsAreEmpty(req.edits) ? req.edits : null };
    const bytes = await invoke<ArrayBuffer>("render_page", { args });
    return new Blob([bytes], { type: req.format === "png" ? "image/png" : "image/jpeg" });
  },

  extractPage: (docId: DocId, pageIndex: number) =>
    invoke<PageText>("extract_page", { docId, pageIndex }),

  findWatermarks: (docId: DocId, text: string | null) =>
    invoke<WatermarkScan>("find_watermarks", { docId, text }),

  /** Comments in the file on pages `first .. first + count` (at most 50). May return
   *  fewer pages than asked when the text is large: ask again from the next page. */
  listAnnotations: (docId: DocId, first: number, count: number, background: boolean) =>
    invoke<PageAnnots[]>("list_annotations", { docId, first, count, background }),

  textChars: (docId: DocId, pageIndex: number) => invoke<TextChars>("text_chars", { docId, pageIndex }),

  /** The document's bookmarks, flat in document order (read on a thumbnail worker). */
  outline: (docId: DocId) => invoke<Outline>("get_outline", { docId }),

  saveWithDialog: (args: {
    pages: { docId: DocId; pageIndex: number; rotation: Rotation; edits: PageEdits | null }[];
    watermark: Watermark | null;
    sanitize: boolean;
    suggestedName: string;
    /** Compresses the saved file. */
    compress?: CompressLevel;
  }) => invoke<SaveOutcome | null>("save_with_dialog", { args }),

  layoutText: (args: {
    text: string;
    font: FontSpec;
    size: number;
    width: number | null;
    indent?: number;
    hScale?: number;
  }) =>
    invoke<LayoutResult>("layout_text", { args }),

  listFonts: () => invoke<string[]>("list_fonts"),

  /** The running app's version (Tauri's app plugin, allowed by `core:default`). */
  appVersion: () => invoke<string>("plugin:app|version"),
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
  return "Something went wrong.";
}
