import { useEffect, useState } from "react";

/** How the document view sizes its pages when it opens. */
export type ZoomPref = "width" | "page" | "actual";
/** The view a newly opened file shows in: the document in Read or Edit, or Organize. */
export type OpenView = "read" | "edit" | "grid";

/** Preferences set on the Settings page. Theme, automatic updates, the comment
 *  author, the interface size and Home's source keep their own storage. */
export interface Prefs {
  /** Strip scripts, launch links, media and attachments when saving. */
  sanitize: boolean;
  /** At launch: Home, or the file opened last (from the recent list). */
  startup: "home" | "last";
  /** Opening a file: always a new tab, or in place of the front tab when it has no unsaved changes. */
  openIn: "tab" | "replace";
  zoom: ZoomPref;
  openView: OpenView;
}

export const DEFAULT_PREFS: Prefs = {
  sanitize: true,
  startup: "home",
  openIn: "tab",
  zoom: "width",
  openView: "read",
};

/** The same key upstream's Settings dialog stored under, so a setting made before
 *  the restyle carries over. */
const KEY = "novapdf.prefs";

const oneOf = <T extends string>(v: unknown, allowed: readonly T[], fallback: T): T =>
  allowed.includes(v as T) ? (v as T) : fallback;
const bool = (v: unknown, fallback: boolean) => (typeof v === "boolean" ? v : fallback);

/** The stored preferences. Anything missing or not understood takes its default.
 *  Values from before the restyle map onto its screens: the Library is Home now.
 *  "doc" was the merged Read and Edit view (0.5.x), which opened files ready to read. */
export function loadPrefs(): Prefs {
  let raw: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) raw = parsed as Record<string, unknown>;
  } catch {
    /* unreadable or blocked storage: defaults */
  }
  const d = DEFAULT_PREFS;
  const view = raw.openView === "doc" ? "read" : raw.openView;
  return {
    sanitize: bool(raw.sanitize, d.sanitize),
    startup: oneOf(raw.startup === "library" ? "home" : raw.startup, ["home", "last"], d.startup),
    openIn: oneOf(raw.openIn, ["tab", "replace"], d.openIn),
    zoom: oneOf(raw.zoom, ["width", "page", "actual"], d.zoom),
    openView: oneOf(view, ["read", "edit", "grid"], d.openView),
  };
}

/** Preferences state, persisted on every change. */
export function usePrefs(): [Prefs, (change: Partial<Prefs>) => void] {
  const [prefs, setPrefs] = useState<Prefs>(loadPrefs);
  useEffect(() => {
    try {
      localStorage.setItem(KEY, JSON.stringify(prefs));
    } catch {
      /* not persisted this time */
    }
  }, [prefs]);
  return [prefs, (change) => setPrefs((p) => ({ ...p, ...change }))];
}

/**
 * The document view's zoom for a preference. Zoom there is relative to fit-width,
 * so "width" is 1. `fit` is the fit-width scale (pixels per point), `page` the size
 * of the first page shown, in points, and `room` the space available, in pixels.
 * "page" never goes larger than fit-width. "actual" is the printed size, `pxPerPt`
 * pixels per point (the interface size already taken out).
 */
export function zoomFor(
  pref: ZoomPref,
  fit: number,
  page: { width: number; height: number },
  room: { width: number; height: number },
  pxPerPt: number,
): number {
  if (pref === "width" || fit <= 0) return 1;
  if (pref === "actual") return pxPerPt / fit;
  const whole = Math.min(room.width / page.width, room.height / page.height);
  return whole > 0 ? Math.min(1, whole / fit) : 1;
}
