// The web version's answers to the commands the UI sends (src/lib/api.ts), in the
// role src-tauri/src/commands.rs plays on the desktop: the same names, arguments,
// results and messages. PDF work goes to the engine worker (./engine.ts).

import type {
  DocId,
  HomeItem,
  HomeView,
  OpenOutcome,
  PageInfo,
  RecentView,
  UpdateStatus,
} from "../../../src/lib/types";
import { NEEDS_PASSWORD } from "../../../src/lib/types";
import * as engine from "./engine";
import { SHIPPED_FAMILIES } from "./fonts";
import { type Picked, chooseSaveTarget, keepsFiles, pickFiles, pickFolder, takeGrant } from "./files";
import * as library from "./library";
import type { FileHandle } from "./library";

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
const locked = new Map<number, Picked>();
/** The handle each open document came from, where the browser gave one: saves start
 *  in its folder. */
const handles = new Map<DocId, FileHandle>();

const identity = (f: File) => `${f.name}\u0000${f.size}\u0000${f.lastModified}`;

const failed = (fileName: string, error: string): OpenOutcome => ({ fileName, document: null, error });

function isPdf(head: Uint8Array): boolean {
  for (let i = 0; i + 5 <= head.length; i++) {
    if (head[i] === 0x25 && head[i + 1] === 0x50 && head[i + 2] === 0x44 && head[i + 3] === 0x46 && head[i + 4] === 0x2d) return true;
  }
  return false;
}

/** Opens a file, with its password when `unlock` names the entry waiting for one.
 *  A file that opens goes to the top of the recent files, when it has a handle. */
async function openFile(picked: Picked, unlock?: { id: number; password: string }): Promise<OpenOutcome> {
  const { file, handle } = picked;
  const fileName = file.name || "document.pdf";
  const opened = (docId: DocId, pages: PageInfo[]): OpenOutcome => {
    if (handle) {
      if (!handles.has(docId)) handles.set(docId, handle);
      void library.recordOpened(handle);
    }
    return { fileName, document: { docId, fileName, pages, protected: engine.passwordOf(docId) !== null }, error: null };
  };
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
      locked.set(id, picked);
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

const recentView = (): Promise<RecentView> => library.recentView();

/** Home's ids, as the desktop's `Home` keeps them: stable for a file while it is
 *  listed (by its name in the folder, or its place in the recent files), so a card
 *  keeps its cover between views. */
const homeIds = new Map<string, number>();
const homeHandles = new Map<number, FileHandle>();
let nextHome = 1;
/** The desktop's `MAX_HOME_IDS`. */
const MAX_HOME_IDS = 5000;

function homeId(key: string, handle: FileHandle): number {
  let id = homeIds.get(key);
  if (id === undefined) {
    id = nextHome++;
    homeIds.set(key, id);
  }
  homeHandles.set(id, handle);
  return id;
}

/** Reads a file Home or the recent files name, asking for permission when the user
 *  just clicked. A file that is gone comes off the recent files. */
async function readKept(handle: FileHandle, ask: boolean, recentId?: number): Promise<Picked | OpenOutcome> {
  if (!(await library.mayRead(handle, ask))) return failed(handle.name, "The browser didn't allow opening this file again.");
  try {
    return { file: await handle.getFile(), handle };
  } catch (e) {
    if (e instanceof DOMException && e.name === "NotFoundError") {
      if (recentId !== undefined) await library.removeRecent(recentId);
      return failed(handle.name, recentId !== undefined ? "It was moved or deleted, so it's off the list now" : "It was moved or deleted");
    }
    return failed(handle.name, `Could not read the file: ${e instanceof Error ? e.message : e}`);
  }
}

const isOutcome = (r: Picked | OpenOutcome): r is OpenOutcome => "error" in r;

/** What Home shows. `ask`: the user just clicked, so the browser may ask to allow
 *  the folder again; without a click a folder not allowed yet shows "ask". */
async function homeView(ask = false): Promise<HomeView> {
  if (homeIds.size > MAX_HOME_IDS) {
    homeIds.clear();
    homeHandles.clear();
  }
  const open = new Set(openFiles.keys());
  const items = (listed: library.Listed[], keyOf: (l: library.Listed, i: number) => string): HomeItem[] =>
    listed.map((l, i) => ({
      id: homeId(keyOf(l, i), l.handle),
      fileName: l.handle.name,
      stamp: l.stamp,
      open: l.file !== null && open.has(identity(l.file)),
    }));
  const dir = await library.homeFolder();
  if (dir) {
    const base = { source: "folder" as const, folderName: dir.name };
    if (!(await library.mayRead(dir, ask))) return { ...base, state: "ask", items: [] };
    try {
      return { ...base, state: "ok", items: items(await library.listFolder(dir), (l) => `f:${l.handle.name}`) };
    } catch {
      return { ...base, state: "missing", items: [] };
    }
  }
  const view = await library.recentView();
  if (!view.enabled) return { source: "recent", folderName: null, state: "off", items: [] };
  const listed = await library.listRecent();
  return { source: "recent", folderName: null, state: "ok", items: items(listed, (_, i) => `r:${view.items[i]?.id}`) };
}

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
      const picked = takeGrant(id);
      out.push(picked ? await openFile(picked) : failed("document.pdf", "This file is no longer available."));
    }
    return out;
  },
  async unlock_file({ lockedId, password }: Args): Promise<OpenOutcome> {
    const picked = locked.get(lockedId as number);
    if (!picked) throw "This file is no longer waiting for a password.";
    return openFile(picked, { id: lockedId as number, password: password as string });
  },
  discard_locked({ lockedId }: Args): void {
    locked.delete(lockedId as number);
  },
  async close_document({ docId }: Args): Promise<void> {
    for (const [key, v] of openFiles) if (v.docId === docId) openFiles.delete(key);
    turns.delete(docId as DocId);
    handles.delete(docId as DocId);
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
  // Kept as File System Access handles (./library.ts): Chrome and Edge. Other
  // browsers give no handles, so nothing is recorded there.
  list_recent: recentView,
  async open_recent({ id }: Args): Promise<OpenOutcome> {
    const handle = await library.recentHandle(id as number);
    if (!handle) return failed("", "It's no longer in recent files.");
    const read = await readKept(handle, true, id as number);
    return isOutcome(read) ? read : openFile(read);
  },
  async remove_recent({ id }: Args): Promise<RecentView> {
    await library.removeRecent(id as number);
    return recentView();
  },
  async clear_recent(): Promise<RecentView> {
    await library.clearRecent();
    return recentView();
  },
  async set_recent_enabled({ enabled }: Args): Promise<RecentView> {
    await library.setRecentEnabled(Boolean(enabled));
    return recentView();
  },
  // A click on "Allow access" lists Home again with the user's gesture behind it.
  list_home: ({ ask }: Args = {}): Promise<HomeView> => homeView(Boolean(ask)),
  async set_home_recent(): Promise<HomeView> {
    await library.setHomeFolder(null);
    return homeView();
  },
  async choose_home_folder(): Promise<HomeView | null> {
    if (!keepsFiles()) throw "This browser can't keep a folder for Home. Chrome and Edge can.";
    const dir = await pickFolder(await library.homeFolder());
    if (!dir) return null;
    await library.setHomeFolder(dir);
    homeIds.clear();
    homeHandles.clear();
    return homeView();
  },
  async open_home({ id }: Args): Promise<OpenOutcome> {
    const handle = homeHandles.get(id as number);
    if (!handle) return failed("", "It's no longer on Home.");
    const read = await readKept(handle, true);
    return isOutcome(read) ? read : openFile(read);
  },
  /** One page of a Home file: `[page count, u32 LE][JPEG]`, as on the desktop. */
  async render_cover({ args }: Args): Promise<ArrayBuffer> {
    const a = args as { id: number; pageIndex: number; width: number; hold: boolean };
    if (!(a.pageIndex >= 0) || !(a.width >= 16 && a.width <= 1200)) throw "Cover page or size is invalid.";
    const handle = homeHandles.get(a.id);
    if (!handle) throw "It's no longer on Home.";
    const bytes = async () => {
      const read = await readKept(handle, false);
      if (isOutcome(read)) throw read.error;
      if (read.file.size > MAX_FILE_BYTES) throw "Files over 256 MB can't be opened in the browser.";
      const b = new Uint8Array(await read.file.arrayBuffer());
      if (!isPdf(b.subarray(0, HEAD))) throw "This file isn't a PDF.";
      return b;
    };
    const { pages, jpeg } = await engine.cover(a.id, bytes, a.pageIndex, a.width, a.hold);
    if (!(jpeg[0] === 0xff && jpeg[1] === 0xd8 && jpeg[2] === 0xff)) throw "The PDF engine returned an invalid image.";
    const out = new Uint8Array(4 + jpeg.length);
    new DataView(out.buffer).setUint32(0, pages, true);
    out.set(jpeg, 4);
    return out.buffer;
  },
  release_cover_hold: (): Promise<void> => engine.releaseCover(),

  // ---------- reading ----------
  async render_page({ args }: Args): Promise<ArrayBuffer> {
    const a = args as { docId: DocId; pageIndex: number; width: number; format: string; rotation: number; edits: unknown; watermark: unknown; priority?: string };
    // The page view has its own worker; thumbnails and prints share the other.
    const lane = a.priority === "view" || a.priority === undefined ? "view" : "background";
    const { bytes } = await engine.call({
      op: "render",
      docId: a.docId,
      pageIndex: a.pageIndex,
      width: a.width,
      format: a.format,
      rotation: engineRotation(a.docId, a.pageIndex, a.rotation),
      edits: a.edits,
      watermark: a.watermark,
    }, undefined, lane);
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
    const [picked] = await pickFiles(PICTURE_KIND, false);
    if (!picked) return null;
    const { file } = picked;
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
    const target = await chooseSaveTarget(safeFileName(a.suggestedName), handles.get(a.pages[0].docId));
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
