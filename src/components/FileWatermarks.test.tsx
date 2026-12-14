import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { FileWatermarks } from "./FileWatermarks";
import type { WatermarkScan } from "../lib/types";
import { ensureWatermarkScan, watermarkRemovals, type ScanResult } from "../lib/watermarkScan";
import type { DocInfo, PageItem } from "../state/workspace";
import { tauriMock } from "../test/tauri";
import { doc, page } from "../test/fixtures";

const scan = (extra: Partial<WatermarkScan> = {}): WatermarkScan => ({
  pages: [],
  markedObjects: 0,
  annotations: 0,
  matchingText: 0,
  ...extra,
});

const pagesOf = (...docs: DocInfo[]): PageItem[] =>
  docs.flatMap((d) => d.pages.map((_, i) => page(`${d.docId}-${i}`, d.docId, i)));

/** The section with a workspace behind it: Remove applies like App does. */
function Harness(props: { docs: DocInfo[]; initialText?: string; onRemove?: (r: ScanResult[]) => void; pages?: PageItem[] }) {
  const [pages, setPages] = useState(props.pages ?? pagesOf(...props.docs));
  return (
    <FileWatermarks
      docs={props.docs}
      pages={pages}
      initialText={props.initialText ?? ""}
      onRemove={(results) => {
        props.onRemove?.(results);
        const updates = watermarkRemovals(results, pages);
        setPages(pages.map((p) => ({ ...p, edits: updates.find((u) => u.id === p.id)?.edits ?? p.edits })));
      }}
    />
  );
}

const field = () => screen.getByRole("textbox", { name: "Text to find" });
const findByText = () => userEvent.click(screen.getByRole("button", { name: "Find by text" }));

describe("FileWatermarks", () => {
  it("scans every document when it opens and offers to remove what it found", async () => {
    tauriMock.handle("find_watermarks", (a) =>
      a.docId === 1
        ? scan({ pages: [{ pageIndex: 0, objects: [3], text: [], annots: [] }], markedObjects: 1 })
        : scan({ pages: [{ pageIndex: 2, objects: [], text: [], annots: [1] }], annotations: 1 }),
    );
    const onRemove = vi.fn();
    render(<Harness docs={[doc(1, 1), doc(2, 3)]} onRemove={onRemove} />);
    expect(screen.getByRole("region", { name: "Watermarks from other apps" })).toBeInTheDocument();
    expect(screen.getByText("Looking for other watermarks…")).toBeInTheDocument();
    expect(await screen.findByText("2 watermarks from other apps")).toBeInTheDocument();
    expect(screen.getByText("1 tagged, 1 comment (2 pages)")).toBeInTheDocument();
    expect(tauriMock.calls("find_watermarks")).toEqual([
      { docId: 1, text: null, first: 0, count: 1 },
      { docId: 2, text: null, first: 0, count: 3 },
    ]);

    await userEvent.click(screen.getByRole("button", { name: "Remove 2" }));
    expect(onRemove).toHaveBeenCalledWith([
      { docId: 1, scan: expect.objectContaining({ markedObjects: 1 }) },
      { docId: 2, scan: expect.objectContaining({ annotations: 1 }) },
    ]);
    // The pages no longer hold them: the row says what it removed.
    expect(screen.getByText("Removed 2 watermarks from other apps")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Remove/ })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Find by text" })).toBeInTheDocument();
  });

  it("uses the background scan instead of scanning again", async () => {
    tauriMock.handle("find_watermarks", () => scan({ pages: [{ pageIndex: 0, objects: [1], text: [], annots: [] }], markedObjects: 1 }));
    ensureWatermarkScan(1, 1);
    await waitFor(() => expect(tauriMock.calls("find_watermarks")).toHaveLength(1));
    render(<Harness docs={[doc(1, 1)]} />);
    expect(await screen.findByText("1 watermark from other apps")).toBeInTheDocument();
    expect(screen.getByText("1 tagged (1 page)")).toBeInTheDocument();
    expect(tauriMock.calls("find_watermarks")).toHaveLength(1);
  });

  it("finds large untagged text that repeats across pages, and removes it", async () => {
    const wm = (object: number, key = "- preview -") => ({ object, key, lone: true });
    // Chunks of 20 pages: the same text on pages 1 and 21 only adds up over the whole
    // document. A title on one page of many is not a watermark.
    tauriMock.handle("find_watermarks", (a) =>
      scan({
        pages: [
          { pageIndex: a.first as number, objects: [], text: [], annots: [], candidates: [wm(0), wm(4, `title ${a.first}`)] },
          ...(a.first === 0 ? [{ pageIndex: 1, objects: [], text: [], annots: [1], candidates: [] }] : []),
        ],
        annotations: a.first === 0 ? 1 : 0,
      }),
    );
    const onRemove = vi.fn();
    render(<Harness docs={[doc(1, 25)]} onRemove={onRemove} />);
    expect(await screen.findByText("3 watermarks from other apps")).toBeInTheDocument();
    expect(screen.getByText("1 comment, 2 in large text (3 pages)")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Remove 3" }));
    const pages = onRemove.mock.calls[0][0][0].scan.pages;
    expect(pages.map((p: { candidates: unknown[] }) => p.candidates)).toEqual([[wm(0)], [], [wm(0)]]);
    expect(screen.getByText("Removed 3 watermarks from other apps")).toBeInTheDocument();
  });

  it("counts only what the pages still hold", async () => {
    tauriMock.handle("find_watermarks", () =>
      scan({ pages: [{ pageIndex: 1, objects: [1], text: [], annots: [] }], markedObjects: 1 }),
    );
    // Page 2 was deleted from the workspace.
    render(<Harness docs={[doc(1, 2)]} pages={[page("a", 1, 0)]} />);
    expect(await screen.findByText("No other watermarks in this file")).toBeInTheDocument();
  });

  it("Find by text turns the row into the search field; Find or Enter scans for the trimmed text", async () => {
    tauriMock.handle("find_watermarks", (a) =>
      a.text
        ? scan({ pages: [{ pageIndex: 0, objects: [1], text: [2, 3], annots: [] }], markedObjects: 1, matchingText: 2 })
        : scan(),
    );
    render(<Harness docs={[doc(1, 1)]} />);
    expect(await screen.findByText("No other watermarks in this file")).toBeInTheDocument();
    await findByText();
    expect(field()).toHaveFocus();
    expect(screen.getByText("Removes only rotated or see-through text, so body text stays.")).toBeInTheDocument();
    await userEvent.type(field(), "  DRAFT  ");
    await userEvent.click(screen.getByRole("button", { name: "Find" }));
    // The field closes; the row shows the phrase's result.
    expect(screen.queryByRole("textbox", { name: "Text to find" })).not.toBeInTheDocument();
    expect(await screen.findByText("3 watermarks from other apps")).toBeInTheDocument();
    expect(screen.getByText("1 tagged, 2 with matching text (1 page)")).toBeInTheDocument();
    expect(tauriMock.calls("find_watermarks").at(-1)).toEqual({ docId: 1, text: "DRAFT", first: 0, count: 1 });

    // The search icon opens the field again, with the phrase.
    await findByText();
    expect(field()).toHaveValue("DRAFT");
    // Enter with nothing new closes it and scans nothing.
    fireEvent.keyDown(field(), { key: "Enter" });
    expect(screen.getByText("3 watermarks from other apps")).toBeInTheDocument();
    expect(tauriMock.calls("find_watermarks")).toHaveLength(2);

    // No text: back to the plain scan, which is kept.
    await findByText();
    await userEvent.click(screen.getByRole("button", { name: "Clear text to find" }));
    expect(field()).toHaveValue("");
    fireEvent.keyDown(field(), { key: "Enter" });
    expect(await screen.findByText("No other watermarks in this file")).toBeInTheDocument();
    expect(tauriMock.calls("find_watermarks")).toHaveLength(2);
  });

  it("the search field's close button and Esc drop what was typed", async () => {
    tauriMock.handle("find_watermarks", () => scan());
    render(<Harness docs={[doc(1, 1)]} initialText="SAMPLE" />);
    expect(await screen.findByText("No watermarks found for “SAMPLE”")).toBeInTheDocument();
    await findByText();
    await userEvent.type(field(), "X");
    await userEvent.click(screen.getByRole("button", { name: "Close find" }));
    expect(screen.getByText("No watermarks found for “SAMPLE”")).toBeInTheDocument();
    await findByText();
    expect(field()).toHaveValue("SAMPLE");
    await userEvent.type(field(), "Y");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("textbox", { name: "Text to find" })).not.toBeInTheDocument();
    await findByText();
    expect(field()).toHaveValue("SAMPLE");
    expect(tauriMock.calls("find_watermarks")).toHaveLength(1);
  });

  it("starts with the phrase it was given", async () => {
    tauriMock.handle("find_watermarks", () => scan());
    render(<Harness docs={[doc(1, 1), doc(2, 1)]} initialText="SAMPLE" />);
    expect(screen.getByText("Looking for “SAMPLE”…")).toBeInTheDocument();
    expect(await screen.findByText("No watermarks found for “SAMPLE”")).toBeInTheDocument();
    expect(tauriMock.calls("find_watermarks")).toEqual([
      { docId: 1, text: "SAMPLE", first: 0, count: 1 },
      { docId: 2, text: "SAMPLE", first: 0, count: 1 },
    ]);
  });

  it("shows errors; Try again scans again", async () => {
    tauriMock.handle("find_watermarks", () => {
      throw "Document is not open";
    });
    render(<Harness docs={[doc(1, 1)]} />);
    expect(await screen.findByText("Document is not open")).toBeInTheDocument();
    expect(screen.getByText("Couldn't look for watermarks")).toBeInTheDocument();
    tauriMock.handle("find_watermarks", () => scan());
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("No other watermarks in this file")).toBeInTheDocument();
  });

  it("a phrase's error, and trying again from the search field", async () => {
    tauriMock.handle("find_watermarks", (a) => {
      if (a.text) throw "Search text is too long.";
      return scan();
    });
    render(<Harness docs={[doc(1, 1)]} initialText="X" />);
    expect(await screen.findByText("Search text is too long.")).toBeInTheDocument();
    tauriMock.handle("find_watermarks", () => scan());
    await findByText();
    fireEvent.keyDown(field(), { key: "Enter" });
    expect(await screen.findByText("No watermarks found for “X”")).toBeInTheDocument();
  });

  it("closing while a phrase is scanned stops the scan", async () => {
    let finish: (s: WatermarkScan) => void = () => {};
    tauriMock.handle("find_watermarks", () => new Promise<WatermarkScan>((r) => (finish = r)));
    const { unmount } = render(<Harness docs={[doc(1, 45)]} initialText="X" />);
    expect(screen.getByText("Looking for “X”…")).toBeInTheDocument();
    unmount();
    finish(scan());
    await new Promise((r) => setTimeout(r, 0));
    expect(tauriMock.calls("find_watermarks")).toHaveLength(1);
  });
});
