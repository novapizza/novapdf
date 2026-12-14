import { useSyncExternalStore } from "react";

/* Settings › Appearance › Show theme button (Nova › Custom themes: a setting
   can hide the top bar's moon / sun; Appearance then shows "Choose theme").
   One store for the window, so the top bar and Settings never disagree. */

export const SHOW_THEME_BUTTON_KEY = "novapdf.showThemeButton";

const listeners = new Set<() => void>();

function read(): boolean {
  try {
    return localStorage.getItem(SHOW_THEME_BUTTON_KEY) !== "false";
  } catch {
    return true;
  }
}

function write(v: boolean) {
  try {
    localStorage.setItem(SHOW_THEME_BUTTON_KEY, String(v));
  } catch {
    // Storage blocked: nothing to keep, and read() falls back to shown.
  }
  listeners.forEach((l) => l());
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};

/** Whether the top bar shows the theme button (default true), and its setter. */
export function useShowThemeButton(): [boolean, (v: boolean) => void] {
  return [useSyncExternalStore(subscribe, read), write];
}
