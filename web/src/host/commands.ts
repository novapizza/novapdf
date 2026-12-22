// The web version's answers to the commands the UI sends (src/lib/api.ts), in the
// role src-tauri/src/commands.rs plays on the desktop: the same names, arguments,
// results and messages. PDF work goes to the engine worker (./engine.ts).

import type {
  DocId,
  HomeView,
  OpenOutcome,
  PageInfo,
  RecentView,
  UpdateStatus,
} from "../../../src/lib/types";
import { NEEDS_PASSWORD } from "../../../src/lib/types";
import * as engine from "./engine";
import { SHIPPED_FAMILIES } from "./fonts";
import { chooseSaveTarget, pickFiles, takeGrant } from "./files";

declare const __APP_VERSION__: string;

type Args = Record<string, unknown>;

/** Every byte of an open file is held in the page and copied into the engine, inside
 *  WebAssembly's 4 GB, so the browser takes smaller files than the desktop (512 MB). */
const MAX_FILE_BYTES = 256 * 1024 * 1024;
const MAX_IMAGE_BYTES = 25 * 1024 * 1024;
/** How far into a file "%PDF-" is looked for (PDF readers allow junk before it). */
const HEAD = 1024;
const PDF_KIND = { description: "PDF document", mime: "application/pdf", extensions: [".pdf"] };
const PICTURE_KIND = { description: "Picture", mime: "image/png", extensions: [".png", ".jpg", ".jpeg"] };

let nextDoc = 1;
let nextLocked = 1;
let nextPicture = 1;

/** Each page's turn from the file's /Rotate, by document, as the open reported it. */
const turns = new Map<DocId, number[]>();
/** Files open this session, so opening the same file again gives the same document. */
const openFiles = new Map<string, { docId: DocId; pages: PageInfo[] }>();
/** Files waiting for their password, by the id the UI was given. */
const locked = new Map<number, File>();

const identity = (f: File) => `${f.name}\u0000${f.size}\u0000${f.lastModified}`;

const failed = (fileName: string, error: string): OpenOutcome => ({ fileName, document: null, error });

function isPdf(head: Uint8Array): boolean {
  for (let i = 0; i + 5 <= head.length; i++) {
    if (head[i] === 0x25 && head[i + 1] === 0x50 && head[i + 2] === 0x44 && head[i + 3] === 0x46 && head[i + 4] === 0x2d) return true;
  }
  return false;
}

/** Opens a file, with its password when `unlock` names the entry waiting for one. */
async function openFile(file: File, unlock?: { id: number; password: string }): Promise<OpenOutcome> {
  const fileName = file.name || "document.pdf";
  const opened = (docId: DocId, pages: PageInfo[]): OpenOutcome => ({
    fileName,
    document: { docId, fileName, pages, protected: engine.passwordOf(docId) !== null },
    error: null,
  });
  const key = identity(file);
  const known = openFiles.get(key);
  if (known) {
    if (unlock) locked.delete(unlock.id);
    return opened(known.docId, known.pages);
  }
  if (file.size > MAX_FILE_BYTES) return failed(fileName, "Files over 256 MB can't be opened in the browser.");
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await file.arrayBuffer());
  } catch (e) {
    return failed(fileName, `Could not read the file: ${e instanceof Error ? e.message : e}`);
  }
  if (!isPdf(bytes.subarray(0, HEAD))) return failed(fileName, "This file isn't a PDF.");
  const docId = nextDoc++;
  try {
    const pages = (await engine.openDocument(docId, bytes, unlock?.password ?? null)) as PageInfo[];
    turns.set(docId, pages.map((p) => p.rotation ?? 0));
    openFiles.set(key, { docId, pages });
    if (unlock) locked.delete(unlock.id);
    return opened(docId, pages);
  } catch (e) {
    const message = String(e);
    // Needs a password: hold the file and give the UI an id to send it with. A wrong
    // password keeps the same id, so the user can try again.
    if (message === NEEDS_PASSWORD) {
      if (unlock) return { fileName, document: null, error: "Wrong password", locked: unlock.id };
      const id = nextLocked++;
      locked.set(id, file);
      return { fileName, document: null, error: null, locked: id };
    }
    if (unlock) locked.delete(unlock.id);
    return failed(fileName, message);
  }
}

/** The rotation the engine takes for a page the UI shows turned `shown`: the engine
 *  turns pages on top of their own /Rotate, which the UI's rotation includes. */
function engineRotation(docId: DocId, pageIndex: number, shown: number): number {
  const file = turns.get(docId)?.[pageIndex] ?? 0;
  return ((((shown - file) % 360) + 360) % 360 / 90 | 0) * 90;
}

function isImage(b: Uint8Array): boolean {
  const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((v, i) => b[i] === v);
  const jpeg = b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
  return png || jpeg;
}

function startsWithPdf(b: Uint8Array): boolean {
  return b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46 && b[4] === 0x2d;
}

/** Like the desktop's `safe_file_name`: no path characters, not hidden, not empty. */
function safeFileName(name: string): string {
  const cleaned = [...name]
    .filter((c) => !'/\\:*?"<>|'.includes(c) && c.charCodeAt(0) >= 0x20)
    .slice(0, 150)
    .join("")
    .trim()
    .replace(/^\.+/, "");
  const named = cleaned || "document.pdf";
  return /\.pdf$/i.test(named) ? named : `${named}.pdf`;
}

let recentEnabled = localStorage.getItem("novapdf.web.recent") !== "off";
const recentView = (): RecentView => ({ enabled: recentEnabled, items: [] });

interface OutputPage {
  docId: DocId;
  pageIndex: number;
  rotation: number;
  edits: unknown;
}

export const commands = {
  // ---------- opening ----------
  async open_with_dialog(): Promise<OpenOutcome[]> {
    const files = await pickFiles(PDF_KIND, true);
    const out: OpenOutcome[] = [];
    for (const f of files) out.push(await openFile(f));
    return out;
  },
  async open_dropped({ paths }: Args): Promise<OpenOutcome[]> {
    const out: OpenOutcome[] = [];
    for (const id of paths as string[]) {
      const file = takeGrant(id);
      out.push(file ? await openFile(file) : failed("document.pdf", "This file is no longer available."));
    }
    return out;
  },
  async unlock_file({ lockedId, password }: Args): Promise<OpenOutcome> {
    const file = locked.get(lockedId as number);
    if (!file) throw "This file is no longer waiting for a password.";
    return openFile(file, { id: lockedId as number, password: password as string });
  },
  discard_locked({ lockedId }: Args): void {
    locked.delete(lockedId as number);
  },
  async close_document({ docId }: Args): Promise<void> {
    for (const [key, v] of openFiles) if (v.docId === docId) openFiles.delete(key);
    turns.delete(docId as DocId);
    await engine.closeDocument(docId as DocId);
  },
  take_launch_files: (): string[] => [],

  // Word import needs docxide-pdf in WebAssembly; not in the web version yet.
  word_import_available: () => false,
  pick_word_files: (): string[] => [],
  import_word(): never {
    throw "Word files can't be opened in the web version yet.";
  },

  // ---------- recent files and Home ----------
  // A browser can't open a file again by its path. Recent files and Home folders
  // need the File System Access handles kept in IndexedDB: not yet.
  list_recent: recentView,
  open_recent(): never {
    throw "This file is no longer available.";
  },
  remove_recent: recentView,
  clear_recent: recentView,
  set_recent_enabled({ enabled }: Args): RecentView {
    recentEnabled = Boolean(enabled);
    localStorage.setItem("novapdf.web.recent", recentEnabled ? "on" : "off");
    return recentView();
  },
  list_home: (): HomeView => ({ source: "recent", folderName: null, state: recentEnabled ? "ok" : "off", items: [] }),
  set_home_recent: (): HomeView => commands.list_home(),
  choose_home_folder: (): HomeView | null => null,
  open_home(): never {
    throw "This file is no longer available.";
  },
  render_cover(): never {
    throw "This file is no longer available.";
  },
  release_cover_hold(): void {},

  // ---------- reading ----------
  async render_page({ args }: Args): Promise<ArrayBuffer> {
    const a = args as { docId: DocId; pageIndex: number; width: number; format: string; rotation: number; edits: unknown; watermark: unknown };
    const { bytes } = await engine.call({
      op: "render",
      docId: a.docId,
      pageIndex: a.pageIndex,
      width: a.width,
      format: a.format,
      rotation: engineRotation(a.docId, a.pageIndex, a.rotation),
      edits: a.edits,
      watermark: a.watermark,
    });
    if (!isImage(bytes)) throw "The PDF engine returned an invalid image.";
    return bytes.slice().buffer;
  },
  extract_page: async ({ docId, pageIndex }: Args) => (await engine.call({ op: "extract", docId, pageIndex })).result,
  layout_text: async ({ args }: Args) => (await engine.call({ op: "layout", ...(args as object) })).result,
  find_watermarks: async ({ docId, text, first, count }: Args) =>
    (await engine.call({ op: "findWatermarks", docId, text, first, count })).result,
  list_annotations: async ({ docId, first, count }: Args) => (await engine.call({ op: "annotations", docId, first, count })).result,
  list_fields: async ({ docId, first, count }: Args) => (await engine.call({ op: "fields", docId, first, count })).result,
  text_chars: async ({ docId, pageIndex }: Args) => (await engine.call({ op: "textChars", docId, pageIndex })).result,
  get_outline: async ({ docId }: Args) => (await engine.call({ op: "outline", docId })).result,
  // The engine's standard fonts, then the ones the site ships (./fonts.ts).
  list_fonts: (): string[] => ["Helvetica", "Times", "Courier", ...SHIPPED_FAMILIES],

  // ---------- pictures ----------
  async pick_image(): Promise<number | null> {
    const [file] = await pickFiles(PICTURE_KIND, false);
    if (!file) return null;
    if (file.size > MAX_IMAGE_BYTES) throw "Pictures over 25 MB can't be used.";
    const id = nextPicture++;
    await engine.addPicture(id, new Uint8Array(await file.arrayBuffer()));
    return id;
  },
  release_images({ ids }: Args): void {
    engine.releasePictures(ids as number[]);
  },

  // ---------- saving ----------
  async save_with_dialog({ args }: Args) {
    const a = args as { pages: OutputPage[]; watermark: unknown; sanitize: boolean; suggestedName: string; compress?: string };
    if (a.pages.length === 0) throw "There are no pages to save.";
    const target = await chooseSaveTarget(safeFileName(a.suggestedName));
    if (!target) return null;
    // Encrypted with the password of the first page (in page order) from a protected
    // file; pages from files with other passwords get a warning, as on the desktop.
    const passwords: string[] = [];
    const seen = new Set<DocId>();
    for (const p of a.pages) {
      if (seen.has(p.docId)) continue;
      seen.add(p.docId);
      const pw = engine.passwordOf(p.docId);
      if (pw !== null && !passwords.includes(pw)) passwords.push(pw);
    }
    const encrypt = passwords.length ? { password: passwords[0], key: [...crypto.getRandomValues(new Uint8Array(32))] } : undefined;
    const originalSize = a.compress ? [...seen].reduce((n, id) => n + (engine.sizeOf(id) ?? 0), 0) : undefined;
    const pages = a.pages.map((p) => ({ ...p, rotation: engineRotation(p.docId, p.pageIndex, p.rotation) }));
    const { result, bytes } = await engine.call({
      op: "save",
      pages,
      watermark: a.watermark,
      sanitize: a.sanitize,
      ...(encrypt ? { encrypt } : {}),
      ...(a.compress ? { compress: a.compress } : {}),
    });
    if (!startsWithPdf(bytes)) throw "The PDF engine produced an invalid file.";
    const warnings = (((result as { warnings?: unknown[] })?.warnings ?? []) as unknown[])
      .filter((w): w is string => typeof w === "string")
      .slice(0, 10)
      .map((w) => w.slice(0, 300));
    await target.write(bytes);
    const mixedPasswords = passwords.length > 1;
    if (mixedPasswords) warnings.push("Opens with the first page's password (the files had different ones)");
    return { path: target.name, warnings, protected: Boolean(encrypt), mixedPasswords, size: bytes.length, ...(originalSize !== undefined ? { originalSize } : {}) };
  },

  // ---------- the app ----------
  check_update: (): UpdateStatus => ({
    currentVersion: __APP_VERSION__,
    // The web version is always the latest: there is nothing to install.
    configured: false,
    available: false,
    version: null,
    notes: null,
    downloaded: false,
  }),
  download_update(): void {},
  discard_update(): void {},
  install_update(): void {},
  set_menu_state(): void {},
  quit_app(): void {},
  // The browser's own zoom sizes the page; the desktop's window zoom has no stand-in.
  interface_size_get: () => 1,
  interface_size_set: () => 1,
};
