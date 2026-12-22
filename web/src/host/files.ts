// Files in the browser: picking, dropping and saving. Where the browser has the File
// System Access API (Chrome, Edge) the system dialogs are used; elsewhere a file
// input and a download. Dropped and picked files become grants, as on the desktop:
// the UI gets an id ("web:N") it sends back to open the file, never the file itself.

// Through the alias the UI imports it by, so both share one module (on Windows a
// relative path can resolve with another drive-letter case and load a second copy).
import { emit } from "@tauri-apps/api/event";

interface PickerWindow {
  showOpenFilePicker?(options: object): Promise<{ getFile(): Promise<File> }[]>;
  showSaveFilePicker?(options: object): Promise<{
    name: string;
    createWritable(): Promise<{ write(data: Blob): Promise<void>; close(): Promise<void>; abort?(): Promise<void> }>;
  }>;
}

const picker = window as unknown as PickerWindow;
const grants = new Map<string, File>();
let nextGrant = 1;

export function grant(file: File): string {
  const id = `web:${nextGrant++}`;
  grants.set(id, file);
  return id;
}

/** The file behind a grant, once: a grant is used up by opening it. */
export function takeGrant(id: string): File | null {
  const file = grants.get(id) ?? null;
  grants.delete(id);
  return file;
}

function isAbort(e: unknown): boolean {
  return e instanceof DOMException && e.name === "AbortError";
}

/** Asks for files. Resolves with none when the user cancels. */
export async function pickFiles(kind: { description: string; mime: string; extensions: string[] }, multiple: boolean): Promise<File[]> {
  if (picker.showOpenFilePicker) {
    try {
      const handles = await picker.showOpenFilePicker({
        multiple,
        types: [{ description: kind.description, accept: { [kind.mime]: kind.extensions } }],
      });
      return Promise.all(handles.map((h) => h.getFile()));
    } catch (e) {
      if (isAbort(e)) return [];
      throw e;
    }
  }
  return new Promise<File[]>((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = multiple;
    input.accept = [kind.mime, ...kind.extensions].join(",");
    input.addEventListener("change", () => resolve([...(input.files ?? [])]));
    input.addEventListener("cancel", () => resolve([]));
    input.click();
  });
}

/** Where a save goes: a file the user picked, or a download where the browser can't
 *  ask. Asked before the PDF is built, as on the desktop, and because the browser
 *  only lets a page show the dialog shortly after a click. */
export type SaveTarget =
  | { kind: "file"; name: string; write(bytes: Uint8Array): Promise<void> }
  | { kind: "download"; name: string; write(bytes: Uint8Array): Promise<void> };

const pdfBlob = (bytes: Uint8Array) => new Blob([bytes as BlobPart], { type: "application/pdf" });

/** Asks where to save. Null when the user cancels. */
export async function chooseSaveTarget(suggestedName: string): Promise<SaveTarget | null> {
  if (picker.showSaveFilePicker) {
    let handle;
    try {
      handle = await picker.showSaveFilePicker({
        suggestedName,
        types: [{ description: "PDF document", accept: { "application/pdf": [".pdf"] } }],
      });
    } catch (e) {
      if (isAbort(e)) return null;
      throw e;
    }
    return {
      kind: "file",
      name: handle.name,
      // The browser writes to a temporary file and moves it over the target on
      // close, so a failed save never leaves half a PDF behind.
      async write(bytes) {
        const out = await handle.createWritable();
        try {
          await out.write(pdfBlob(bytes));
          await out.close();
        } catch (e) {
          await out.abort?.();
          throw e;
        }
      },
    };
  }
  return {
    kind: "download",
    name: suggestedName,
    async write(bytes) {
      const url = URL.createObjectURL(pdfBlob(bytes));
      const a = document.createElement("a");
      a.href = url;
      a.download = suggestedName;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    },
  };
}

/** Files dropped anywhere on the page reach the UI as the desktop app's "files-dropped"
 *  event, and dragging over the page as "drag-hover". */
export function watchDrops(): void {
  let depth = 0;
  const hasFiles = (e: DragEvent) => [...(e.dataTransfer?.types ?? [])].includes("Files");
  window.addEventListener("dragenter", (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    if (depth++ === 0) emit("drag-hover", true);
  });
  window.addEventListener("dragover", (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
  });
  window.addEventListener("dragleave", (e) => {
    if (!hasFiles(e)) return;
    if (--depth <= 0) {
      depth = 0;
      emit("drag-hover", false);
    }
  });
  window.addEventListener("drop", (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    depth = 0;
    emit("drag-hover", false);
    const ids = [...(e.dataTransfer?.files ?? [])].map(grant);
    if (ids.length) emit("files-dropped", ids);
  });
}
