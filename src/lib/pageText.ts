// Cache of extracted page text, shared by the page surfaces and paragraph linking.

import { api } from "./api";
import { movedText } from "./moves";
import type { PageEdits, PageText } from "./types";

const MAX_ENTRIES = 500;
const cache = new Map<string, Promise<PageText>>(); // insertion order = LRU order
/** The text of the entries in `cache` that have arrived. */
const arrived = new Map<string, PageText>();

export function loadPageText(docId: number, pageIndex: number): Promise<PageText> {
  const key = `${docId}:${pageIndex}`;
  let p = cache.get(key);
  if (p) {
    cache.delete(key);
    cache.set(key, p);
    return p;
  }
  const asked = api.extractPage(docId, pageIndex);
  p = asked;
  asked.then(
    (t) => {
      if (cache.get(key) === asked) arrived.set(key, t);
    },
    () => cache.delete(key),
  );
  cache.set(key, p);
  while (cache.size > MAX_ENTRIES) {
    const oldest = cache.keys().next().value as string;
    cache.delete(oldest);
    arrived.delete(oldest);
  }
  return p;
}

/** A page's text as it is shown with `edits` (what they moved, where it went), when
 *  it has already been loaded; it is not asked for. */
export function shownPageText(docId: number, pageIndex: number, edits: PageEdits): PageText | undefined {
  const t = arrived.get(`${docId}:${pageIndex}`);
  return t && movedText(t, edits);
}
