import { api } from "./api";

// One Home card at a time holds its file open in the Rust side, so hovering
// through its pages doesn't re-read the file. The hold is let go 3 s after the
// pointer leaves, or at once when Home hides.
export const HOLD_LINGER_MS = 3000;

let held: number | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;

function cancel() {
  if (timer !== null) clearTimeout(timer);
  timer = null;
}

function release() {
  cancel();
  if (held === null) return;
  held = null;
  void api.releaseCoverHold();
}

export function takeHold(id: number): void {
  cancel();
  held = id;
}

export function letGo(id: number): void {
  if (held !== id) return;
  cancel();
  timer = setTimeout(() => {
    timer = null;
    // takeHold and release both cancel this timer, so `id` still holds.
    release();
  }, HOLD_LINGER_MS);
}

export function releaseNow(): void {
  release();
}

export function holder(): number | null {
  return held;
}
