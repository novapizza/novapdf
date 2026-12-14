import { useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

/* Settings › Appearance › Interface size (Nova › Settings › Interface
   size). Rust keeps the factor and zooms the window
   (src-tauri/src/interface_size.rs); this mirrors it for the row and for
   the reader, which divides its zoom by it so "100%" stays the printed
   size. Copied from NovaCirrus's src/lib/cirrus/interface-size.ts
   (feat/interface-size) on 2026-12-11, without its keys: NovaQuire's
   Cmd+Plus / Minus / 0 zoom the document, so the setting is the row alone. */

export const INTERFACE_SIZES = [1, 1.1, 1.25, 1.5] as const;

let current = 1;
let started = false;
const listeners = new Set<() => void>();
const emit = (z: number) => {
  current = z;
  listeners.forEach((l) => l());
};

/** Reads the factor from Rust and follows its changes. Once per window. */
export function initInterfaceSize() {
  if (started) return;
  started = true;
  invoke<number>("interface_size_get").then(emit, () => {});
  listen<number>("interface-size", (e) => emit(e.payload)).catch(() => {});
}

/** The next step up (`dir` 1) or down (-1) from `z`, as Settings offers them;
 *  null at either end (Commands: Make interface larger / smaller). */
export function stepInterfaceSize(z: number, dir: 1 | -1): number | null {
  const steps = dir === 1 ? INTERFACE_SIZES.filter((s) => s > z + 0.001) : INTERFACE_SIZES.filter((s) => s < z - 0.001);
  return steps.length ? (dir === 1 ? steps[0] : steps[steps.length - 1]) : null;
}

export function setInterfaceSize(z: number) {
  invoke<number>("interface_size_set", { factor: z }).then(emit, () => {});
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};

/** The current factor: 1, 1.1, 1.25 or 1.5. */
export function useInterfaceSize(): number {
  return useSyncExternalStore(subscribe, () => current);
}
