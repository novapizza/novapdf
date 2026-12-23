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

/** Stores a value. A failed write is not an error for the caller: what is in memory
 *  is still right for this visit, as a failed write of recent.json is on the desktop. */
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

const RECENT_KEY = "novapdf.web.recent";
let enabled = localStorage.getItem(RECENT_KEY) !== "off";
let recent: RecentEntry[] = [];
let nextRecent = 1;
/** The list as stored, read once. */
const loaded: Promise<void> = (async () => {
  const kept = await stored<{ handle: FileHandle; openedAt: number }[]>("recent");
  if (!Array.isArray(kept)) return;
  recent = kept
    .filter((e) => e && typeof e.handle?.getFile === "function" && typeof e.openedAt === "number")
    .slice(0, MAX_RECENT)
    .map((e) => ({ id: nextRecent++, handle: e.handle, openedAt: e.openedAt }));
})();

const saveRecent = () => store("recent", recent.map(({ handle, openedAt }) => ({ handle, openedAt })));

export async function recentView() {
  await loaded;
  return {
    enabled,
    // The browser gives no folder for a file: the column stays empty.
    items: enabled ? recent.map((e) => ({ id: e.id, fileName: e.handle.name, folder: "", openedAt: e.openedAt })) : [],
  };
}

/** A file that opened: it goes to the top of the list. */
export async function recordOpened(handle: FileHandle): Promise<void> {
  await loaded;
  if (!enabled) return;
  const same = await Promise.all(recent.map((e) => e.handle.isSameEntry(handle).catch(() => false)));
  const kept = recent.filter((_, i) => !same[i]);
  const id = recent.find((_, i) => same[i])?.id ?? nextRecent++;
  recent = [{ id, handle, openedAt: Date.now() }, ...kept].slice(0, MAX_RECENT);
  await saveRecent();
}

export async function recentHandle(id: number): Promise<FileHandle | null> {
  await loaded;
  return recent.find((e) => e.id === id)?.handle ?? null;
}

export async function removeRecent(id: number): Promise<void> {
  await loaded;
  const before = recent.length;
  recent = recent.filter((e) => e.id !== id);
  if (recent.length !== before) await saveRecent();
}

export async function clearRecent(): Promise<void> {
  await loaded;
  recent = [];
  await saveRecent();
}

/** Off also clears the list, as on the desktop. */
export async function setRecentEnabled(on: boolean): Promise<void> {
  await loaded;
  enabled = on;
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
  await loaded;
  if (!enabled) return [];
  return Promise.all(recent.map(async (e) => ((await mayRead(e.handle, false)) ? stamped(e.handle) : { handle: e.handle, stamp: "", file: null })));
}
