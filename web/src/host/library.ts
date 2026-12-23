// Recent files and the Home folder, in the role src-tauri/src/recent.rs and home.rs
// play on the desktop. A browser can't open a file again by its path, but where it
// has the File System Access API (Chrome, Edge) it hands out file and folder handles
// that can be kept in IndexedDB and opened again later, once the user allows it.
// Elsewhere there are no handles: nothing is recorded, and Home stays empty.
//
// The UI gets names and ids, never handles, as it gets names and ids, never paths,
// on the desktop.

/** The desktop's `MAX_RECENT`, `HOME_FOLDER_CAP` and `HOME_SCAN_CAP`. */
export const MAX_RECENT = 10;
export const HOME_FOLDER_CAP = 500;
export const HOME_SCAN_CAP = 20_000;

/** What the browser gives for a file or a folder (the parts used here). */
export interface FileHandle {
  kind: "file";
  name: string;
  getFile(): Promise<File>;
  isSameEntry(other: FileHandle): Promise<boolean>;
  queryPermission?(d: { mode: "read" }): Promise<PermissionState>;
  requestPermission?(d: { mode: "read" }): Promise<PermissionState>;
}

export interface FolderHandle {
  kind: "directory";
  name: string;
  values(): AsyncIterable<FileHandle | FolderHandle>;
  queryPermission?(d: { mode: "read" }): Promise<PermissionState>;
  requestPermission?(d: { mode: "read" }): Promise<PermissionState>;
}

interface RecentEntry {
  id: number;
  handle: FileHandle;
  openedAt: number;
}

// ---------- IndexedDB: one store of named values ----------

const DB = "novaquire";
const STORE = "library";

function database(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

let db: Promise<IDBDatabase> | null = null;

async function stored<T>(key: string): Promise<T | undefined> {
  try {
    const d = await (db ??= database());
    return await new Promise<T | undefined>((resolve, reject) => {
      const req = d.transaction(STORE).objectStore(STORE).get(key);
      req.onsuccess = () => resolve(req.result as T | undefined);
      req.onerror = () => reject(req.error);
    });
  } catch {
    // No IndexedDB (a private window may refuse it): nothing was kept.
    return undefined;
  }
}

/** Stores a value. A failed write is logged, not returned, as a failed write of
 *  recent.json is on the desktop: the open or the setting it follows still stands. */
async function store(key: string, value: unknown): Promise<void> {
  try {
    const d = await (db ??= database());
    await new Promise<void>((resolve, reject) => {
      const tx = d.transaction(STORE, "readwrite");
      if (value === undefined) tx.objectStore(STORE).delete(key);
      else tx.objectStore(STORE).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch (e) {
    console.warn("Couldn't keep the recent files:", e);
  }
}

// ---------- permission ----------

/** Whether the page may read through `handle`, asking the user when the browser
 *  lets it ask: only during a click or a key press, so a request with no gesture
 *  behind it gets false rather than an error. */
export async function mayRead(handle: FileHandle | FolderHandle, ask: boolean): Promise<boolean> {
  if (!handle.queryPermission) return true;
  const now = await handle.queryPermission({ mode: "read" });
  if (now === "granted") return true;
  if (!ask || now === "denied" || !handle.requestPermission) return false;
  try {
    return (await handle.requestPermission({ mode: "read" })) === "granted";
  } catch {
    // No user gesture: the browser refuses to ask.
    return false;
  }
}

// ---------- recent files ----------
// The stored list and the setting are the truth, shared by every tab of the site: each
// read and each change starts from them, and changes run one at a time (across tabs,
// with a Web Lock where there is one), so a list cleared or turned off in one tab is
// never written back by another.

const RECENT_KEY = "novapdf.web.recent";
const LOCK = "novaquire-recent";

const isEnabled = () => localStorage.getItem(RECENT_KEY) !== "off";

/** The stored list. */
async function storedRecent(): Promise<RecentEntry[]> {
  const kept = await stored<RecentEntry[]>("recent");
  if (!Array.isArray(kept)) return [];
  return kept
    .filter((e) => e && Number.isInteger(e.id) && typeof e.handle?.getFile === "function" && typeof e.openedAt === "number")
    .slice(0, MAX_RECENT);
}

let queue: Promise<unknown> = Promise.resolve();

/** Changes the stored list: `f` gets it as stored now and returns the new list, or
 *  null to leave it. */
function change(f: (list: RecentEntry[]) => Promise<RecentEntry[] | null> | RecentEntry[] | null): Promise<void> {
  const run = async () => {
    const next = await f(await storedRecent());
    if (next) await store("recent", next.slice(0, MAX_RECENT));
  };
  const locks = (navigator as Navigator & { locks?: { request(name: string, cb: () => Promise<void>): Promise<void> } }).locks;
  const done = queue.then(() => (locks ? locks.request(LOCK, run) : run()));
  queue = done.catch(() => {});
  return done;
}

export async function recentView() {
  const enabled = isEnabled();
  const list = enabled ? await storedRecent() : [];
  // The browser gives no folder for a file: the column stays empty.
  return { enabled, items: list.map((e) => ({ id: e.id, fileName: e.handle.name, folder: "", openedAt: e.openedAt })) };
}

/** A file that opened: it goes to the top of the list. Nothing is kept while recent
 *  files are off, as the setting reads at that moment. */
export function recordOpened(handle: FileHandle): Promise<void> {
  return change(async (list) => {
    if (!isEnabled()) return null;
    const same = await Promise.all(list.map((e) => e.handle.isSameEntry(handle).catch(() => false)));
    // Read again after waiting: the setting may have changed meanwhile.
    if (!isEnabled()) return null;
    const id = list.find((_, i) => same[i])?.id ?? Math.max(0, ...list.map((e) => e.id)) + 1;
    return [{ id, handle, openedAt: Date.now() }, ...list.filter((_, i) => !same[i])];
  });
}

export async function recentHandle(id: number): Promise<FileHandle | null> {
  if (!isEnabled()) return null;
  return (await storedRecent()).find((e) => e.id === id)?.handle ?? null;
}

export function removeRecent(id: number): Promise<void> {
  return change((list) => (list.some((e) => e.id === id) ? list.filter((e) => e.id !== id) : null));
}

export function clearRecent(): Promise<void> {
  return change(() => []);
}

/** Off also clears the list, as on the desktop. */
export async function setRecentEnabled(on: boolean): Promise<void> {
  localStorage.setItem(RECENT_KEY, on ? "on" : "off");
  if (!on) await clearRecent();
}

// ---------- Home ----------

let folder: FolderHandle | null = null;
const folderLoaded: Promise<void> = (async () => {
  const kept = await stored<FolderHandle>("homeFolder");
  if (kept && typeof kept.values === "function") folder = kept;
})();

export async function homeFolder(): Promise<FolderHandle | null> {
  await folderLoaded;
  return folder;
}

/** Sets Home's folder, or null for the recent files. */
export async function setHomeFolder(next: FolderHandle | null): Promise<void> {
  await folderLoaded;
  folder = next;
  await store("homeFolder", next ?? undefined);
}

export interface Listed {
  handle: FileHandle;
  /** The recent file's id, for the recent files. */
  recentId?: number;
  /** Size and time of change, as the desktop's stamp: a cover is drawn again when
   *  it changes. Empty when the file can't be read yet. */
  stamp: string;
  file: File | null;
}

/** A file's stamp, and the file, when the page may read it. */
async function stamped(handle: FileHandle): Promise<Listed> {
  try {
    const file = await handle.getFile();
    return { handle, stamp: `${file.size}-${file.lastModified}`, file };
  } catch {
    return { handle, stamp: "", file: null };
  }
}

/** The PDFs directly in the folder, newest changed first (ties by name), as the
 *  desktop's `list_folder` gives them. */
export async function listFolder(dir: FolderHandle): Promise<Listed[]> {
  const found: Listed[] = [];
  let seen = 0;
  for await (const entry of dir.values()) {
    if (++seen > HOME_SCAN_CAP) break;
    if (entry.kind !== "file" || !/\.pdf$/i.test(entry.name)) continue;
    const listed = await stamped(entry);
    if (listed.file) found.push(listed);
  }
  found.sort((a, b) => b.file!.lastModified - a.file!.lastModified || a.handle.name.localeCompare(b.handle.name));
  return found.slice(0, HOME_FOLDER_CAP);
}

/** The recent files with their stamps. One that can't be read yet (the user hasn't
 *  allowed it again since the page loaded) is listed with no stamp. */
export async function listRecent(): Promise<Listed[]> {
  if (!isEnabled()) return [];
  return Promise.all(
    (await storedRecent()).map(async (e) => {
      const listed = (await mayRead(e.handle, false)) ? await stamped(e.handle) : { handle: e.handle, stamp: "", file: null };
      return { ...listed, recentId: e.id };
    }),
  );
}
