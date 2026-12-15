// Form fields: loading the ones in a file, and the pure logic of filling them in.
//
// The fields of a file are source data: they never change for a document id, so
// they are cached per page for as long as the app runs. What the reader fills in is
// an edit (`PageEdits.fields`), kept only while it differs from the file's value, so
// a field set back to what the file says leaves no edit behind.

import { api } from "./api";
import type { DocId, FieldEdit, FieldInfo, PageEdits, PageFields } from "./types";

const cache = new Map<string, PageFields>();
const inflight = new Map<string, Promise<PageFields>>();
/** Documents the worker said have no form: their pages are never asked about. */
const formless = new Set<DocId>();
const key = (docId: DocId, pageIndex: number) => `${docId}:${pageIndex}`;
const none = (pageIndex: number): PageFields => ({ pageIndex, fields: [], more: 0 });

export function cachedPageFields(docId: DocId, pageIndex: number): PageFields | undefined {
  return formless.has(docId) ? none(pageIndex) : cache.get(key(docId, pageIndex));
}

/** Form fields on one page (cached). Loads go to a thumbnail worker. */
export function loadPageFields(docId: DocId, pageIndex: number): Promise<PageFields> {
  const hit = cachedPageFields(docId, pageIndex);
  if (hit) return Promise.resolve(hit);
  const k = key(docId, pageIndex);
  let p = inflight.get(k);
  if (!p) {
    p = api.listFields(docId, pageIndex, 1, true).then(
      (pages) => {
        inflight.delete(k);
        // No pages at all: the document has no form.
        if (pages.length === 0) formless.add(docId);
        for (const page of pages) cache.set(key(docId, page.pageIndex), page);
        return cachedPageFields(docId, pageIndex) ?? none(pageIndex);
      },
      (e) => {
        inflight.delete(k);
        throw e;
      },
    );
    inflight.set(k, p);
  }
  return p;
}

/** For tests. */
export function clearFieldCache() {
  cache.clear();
  inflight.clear();
  formless.clear();
}

// ---------- values ----------

const editOf = (edits: PageEdits, index: number): FieldEdit | undefined =>
  edits.fields?.find((e) => e.index === index);

/** The other radio buttons of `f`'s group on the page. */
function groupOf(f: FieldInfo, fields: FieldInfo[]): FieldInfo[] {
  return f.kind === "radio" ? fields.filter((o) => o.kind === "radio" && o.name === f.name && o.index !== f.index) : [];
}

/** The text a text field holds now. */
export function fieldText(f: FieldInfo, edits: PageEdits): string {
  return editOf(edits, f.index)?.text ?? f.value;
}

/** Whether a check box or radio button is on now. Turning a radio button on turns
 *  the rest of its group off. */
export function fieldChecked(f: FieldInfo, fields: FieldInfo[], edits: PageEdits): boolean {
  const own = editOf(edits, f.index)?.checked;
  if (own != null) return own;
  if (groupOf(f, fields).some((o) => editOf(edits, o.index)?.checked)) return false;
  return f.checked;
}

/** The option a dropdown or list has picked now. */
export function fieldSelected(f: FieldInfo, edits: PageEdits): number | null {
  return editOf(edits, f.index)?.selected ?? f.selected;
}

/** Whether the field shows something else than the page image does: it, or for a
 *  radio button its group, was filled in. */
export function fieldEdited(f: FieldInfo, fields: FieldInfo[], edits: PageEdits): boolean {
  return !!editOf(edits, f.index) || groupOf(f, fields).some((o) => !!editOf(edits, o.index));
}

export type FieldValue = { text: string } | { checked: boolean } | { selected: number };

/** The page's edits with `f` set to `value`. A value equal to the file's takes the
 *  field's edit away. */
export function withField(edits: PageEdits, fields: FieldInfo[], f: FieldInfo, value: FieldValue): PageEdits {
  // Turning a radio button on replaces whatever the group had.
  const dropped = new Set([f.index, ...groupOf(f, fields).map((o) => o.index)]);
  const list = (edits.fields ?? []).filter((e) => !dropped.has(e.index));
  const same =
    "text" in value
      ? value.text === f.value
      : "checked" in value
        ? value.checked === f.checked
        : value.selected === f.selected;
  if (!same) list.push({ index: f.index, ...value });
  const { fields: _, ...rest } = edits;
  return list.length ? { ...rest, fields: list } : rest;
}

/** Font size of a field's text in points: the file's, or one that fits the box. */
export function fieldFontSize(f: FieldInfo): number {
  if (f.fontSize > 0) return f.fontSize;
  return f.multiline ? 10 : Math.max(6, Math.min(12, f.rect.height * 0.62));
}
