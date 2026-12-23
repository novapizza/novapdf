// Files the system opens with the installed app ("Open with", a double-click on a
// PDF when NovaQuire is the default), in the role of the desktop's launch queue
// (`queue_launch` in commands.rs). The browser hands them to `launchQueue`, perhaps
// before the UI listens, so they wait here as grants until the UI takes them with
// `take_launch_files`, nudged by "launch-files" as on the desktop.

import { emit } from "@tauri-apps/api/event";
import { grant } from "./files";
import type { FileHandle } from "./library";

interface LaunchParams {
  files?: readonly { kind: string; getFile?(): Promise<File> }[];
}

const queued: string[] = [];

/** The grants waiting for the UI, once. */
export function takeLaunch(): string[] {
  return queued.splice(0);
}

export function watchLaunches(): void {
  const lq = (window as unknown as { launchQueue?: { setConsumer(f: (p: LaunchParams) => void): void } }).launchQueue;
  lq?.setConsumer(async (params) => {
    const handles = (params.files ?? []).filter((h): h is FileHandle => h.kind === "file" && typeof h.getFile === "function");
    if (!handles.length) return;
    for (const handle of handles) {
      try {
        queued.push(grant({ file: await handle.getFile(), handle }));
      } catch {
        // Gone before it could be read: nothing to open.
      }
    }
    void emit("launch-files");
  });
}
