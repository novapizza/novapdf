import { afterEach, describe, expect, it } from "vitest";
import {
  cachedPageFields,
  clearFieldCache,
  fieldChecked,
  fieldEdited,
  fieldFontSize,
  fieldSelected,
  fieldText,
  loadPageFields,
  withField,
} from "./forms";
import { EMPTY_EDITS, type PageEdits, editsAreEmpty, viewEdits } from "./types";
import { tauriMock } from "../test/tauri";
import { block, fieldInfo } from "../test/fixtures";

afterEach(() => clearFieldCache());

describe("loading form fields", () => {
  it("asks for one page on a thumbnail worker, and caches it", async () => {
    tauriMock.handle("list_fields", (a) => [{ pageIndex: a.first, fields: [fieldInfo(3)], more: 0 }]);
    expect(cachedPageFields(1, 2)).toBeUndefined();
    const [a, b] = await Promise.all([loadPageFields(1, 2), loadPageFields(1, 2)]);
    expect(a.fields[0].index).toBe(3);
    expect(b).toBe(a);
    expect(tauriMock.calls("list_fields")).toEqual([{ docId: 1, first: 2, count: 1, background: true }]);
    expect(await loadPageFields(1, 2)).toBe(a);
    expect(cachedPageFields(1, 2)).toBe(a);
    expect(tauriMock.calls("list_fields")).toHaveLength(1);
  });

  it("a document without a form is asked once, for all its pages", async () => {
    tauriMock.handle("list_fields", () => []);
    expect(await loadPageFields(4, 0)).toEqual({ pageIndex: 0, fields: [], more: 0 });
    expect(await loadPageFields(4, 7)).toEqual({ pageIndex: 7, fields: [], more: 0 });
    expect(cachedPageFields(4, 9)?.fields).toEqual([]);
    expect(tauriMock.calls("list_fields")).toHaveLength(1);
  });

  it("a reply for another page lists nothing for this one", async () => {
    tauriMock.handle("list_fields", () => [{ pageIndex: 5, fields: [fieldInfo(0)], more: 0 }]);
    expect(await loadPageFields(6, 0)).toEqual({ pageIndex: 0, fields: [], more: 0 });
    expect(cachedPageFields(6, 5)?.fields).toHaveLength(1);
  });

  it("a failed load is tried again next time", async () => {
    let fail = true;
    tauriMock.handle("list_fields", (a) => {
      if (fail) throw new Error("worker gone");
      return [{ pageIndex: a.first, fields: [], more: 0 }];
    });
    await expect(loadPageFields(8, 0)).rejects.toThrow("worker gone");
    fail = false;
    expect((await loadPageFields(8, 0)).pageIndex).toBe(0);
  });
});

describe("field values", () => {
  const name = fieldInfo(1, { value: "Old" });
  const box = fieldInfo(2, { kind: "checkbox", checked: true });
  const m = fieldInfo(3, { kind: "radio", name: "sex", checked: true });
  const f = fieldInfo(4, { kind: "radio", name: "sex" });
  const other = fieldInfo(5, { kind: "radio", name: "other" });
  const country = fieldInfo(6, { kind: "combo", options: ["VN", "JP"], selected: 0 });
  const all = [name, box, m, f, other, country];

  it("show the file's value until the field is filled in", () => {
    expect(fieldText(name, EMPTY_EDITS)).toBe("Old");
    expect(fieldChecked(box, all, EMPTY_EDITS)).toBe(true);
    expect(fieldSelected(country, EMPTY_EDITS)).toBe(0);
    expect(fieldEdited(name, all, EMPTY_EDITS)).toBe(false);
    const edits: PageEdits = {
      ...EMPTY_EDITS,
      fields: [{ index: 1, text: "" }, { index: 2, checked: false }, { index: 6, selected: 1 }],
    };
    expect(fieldText(name, edits)).toBe("");
    expect(fieldChecked(box, all, edits)).toBe(false);
    expect(fieldSelected(country, edits)).toBe(1);
    expect(fieldEdited(name, all, edits)).toBe(true);
    expect(fieldEdited(m, all, edits)).toBe(false);
  });

  it("turning a radio button on turns the rest of its group off, and no other group", () => {
    const edits = withField(EMPTY_EDITS, all, f, { checked: true });
    expect(edits.fields).toEqual([{ index: 4, checked: true }]);
    expect(fieldChecked(f, all, edits)).toBe(true);
    expect(fieldChecked(m, all, edits)).toBe(false);
    expect(fieldChecked(other, all, edits)).toBe(false);
    // The whole group is drawn by the form layer; another group is not.
    expect(fieldEdited(m, all, edits)).toBe(true);
    expect(fieldEdited(other, all, edits)).toBe(false);
    // Back to the button the file has on: nothing is left to save.
    const back = withField(edits, all, m, { checked: true });
    expect(back.fields).toBeUndefined();
    expect(editsAreEmpty(back)).toBe(true);
  });

  it("keep an edit only while it differs from the file", () => {
    let edits = withField(EMPTY_EDITS, all, name, { text: "New" });
    edits = withField(edits, all, box, { checked: false });
    edits = withField(edits, all, country, { selected: 1 });
    expect(edits.fields).toEqual([{ index: 1, text: "New" }, { index: 2, checked: false }, { index: 6, selected: 1 }]);
    edits = withField(edits, all, name, { text: "Newer" });
    expect(edits.fields?.find((e) => e.index === 1)).toEqual({ index: 1, text: "Newer" });
    expect(edits.fields).toHaveLength(3);
    edits = withField(edits, all, name, { text: "Old" });
    edits = withField(edits, all, box, { checked: true });
    expect(edits.fields).toEqual([{ index: 6, selected: 1 }]);
    edits = withField(edits, all, country, { selected: 0 });
    expect(edits).toEqual(EMPTY_EDITS);
  });

  it("leave the page's other edits alone", () => {
    const start: PageEdits = { ...EMPTY_EDITS, blocks: [block("b1")] };
    const edits = withField(start, all, name, { text: "x" });
    expect(edits.blocks).toBe(start.blocks);
    expect(editsAreEmpty(edits)).toBe(false);
    expect(editsAreEmpty({ ...EMPTY_EDITS, fields: [{ index: 1, text: "x" }] })).toBe(false);
    expect(editsAreEmpty({ ...EMPTY_EDITS, fields: [] })).toBe(true);
  });

  it("are left out of the page-view render: the form layer draws them", () => {
    const edits = withField({ ...EMPTY_EDITS, blocks: [block("b1")] }, all, name, { text: "x" });
    expect(viewEdits(edits)).toEqual({ ...EMPTY_EDITS, blocks: edits.blocks });
    expect(viewEdits(EMPTY_EDITS)).toBe(EMPTY_EDITS);
  });

  it("font size: the file's, or one that fits the box", () => {
    expect(fieldFontSize(fieldInfo(0, { fontSize: 9 }))).toBe(9);
    expect(fieldFontSize(fieldInfo(0, { multiline: true }))).toBe(10);
    expect(fieldFontSize(fieldInfo(0, { rect: { x: 0, y: 0, width: 50, height: 10 } }))).toBeCloseTo(6.2);
    expect(fieldFontSize(fieldInfo(0, { rect: { x: 0, y: 0, width: 50, height: 40 } }))).toBe(12);
    expect(fieldFontSize(fieldInfo(0, { rect: { x: 0, y: 0, width: 50, height: 4 } }))).toBe(6);
  });
});
