import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CALLOUT_W, Inspector, LinkEditor, TextCallout, placeTextCallout } from "./Inspector";
import type { LooseText } from "../lib/types";
import { block, paragraph } from "../test/fixtures";

const base = () => ({
  fonts: ["Helvetica", "Times"],
  pageNumber: 3,
  block: null,
  linked: null,
  paragraph: null,
  loose: null,
  onUpdateBlock: vi.fn(),
  onDelete: vi.fn(),
  onUnlink: vi.fn(),
  onLinkNext: null as (() => void) | null,
  onLinkPrev: null as (() => void) | null,
  onRemoveEverywhere: vi.fn(),
});

/** Types a value into a NumberField and commits it with Enter. */
async function commit(label: string, value: string) {
  const input = screen.getByLabelText(label);
  await userEvent.clear(input);
  if (value) await userEvent.type(input, value);
  fireEvent.keyDown(input, { key: "Enter" });
  fireEvent.blur(input);
}

describe("Inspector: nothing selected", () => {
  it("shows nothing: no help text, no panel", () => {
    const { container } = render(<Inspector {...base()} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe("Inspector: text block", () => {
  it("names an edited paragraph as a paragraph, a placed box as a text box", () => {
    const { rerender } = render(<Inspector {...base()} block={block("para-1")} />);
    expect(screen.getByRole("heading", { name: "Paragraph" })).toBeInTheDocument();
    rerender(<Inspector {...base()} block={block("text-1")} />);
    expect(screen.getByRole("heading", { name: "Text box" })).toBeInTheDocument();
  });

  it("updates style properties", async () => {
    const p = base();
    const b = block("b1", { font: { family: "Custom", bold: false, italic: false } });
    render(<Inspector {...p} block={b} />);
    expect(screen.getByRole("heading", { name: "Text box" })).toBeInTheDocument();
    expect(screen.getByRole("combobox")).toHaveValue("Custom");

    await userEvent.selectOptions(screen.getByRole("combobox"), "Times");
    expect(p.onUpdateBlock).toHaveBeenLastCalledWith({ ...b, font: { ...b.font, family: "Times" } });
    await userEvent.click(screen.getByRole("button", { name: "Bold" }));
    expect(p.onUpdateBlock).toHaveBeenLastCalledWith({ ...b, font: { ...b.font, bold: true } });
    await userEvent.click(screen.getByRole("button", { name: "Italic" }));
    expect(p.onUpdateBlock).toHaveBeenLastCalledWith({ ...b, font: { ...b.font, italic: true } });
    await userEvent.click(screen.getByRole("button", { name: "Align justify" }));
    expect(p.onUpdateBlock).toHaveBeenLastCalledWith({ ...b, align: "justify" });
    // The alignments and swatches are inline in row 2.
    await userEvent.click(screen.getByRole("button", { name: "Red" }));
    expect(p.onUpdateBlock).toHaveBeenLastCalledWith({ ...b, color: [192, 0, 0] });
    fireEvent.change(screen.getByLabelText("Custom colour"), { target: { value: "#102030" } });
    expect(p.onUpdateBlock).toHaveBeenLastCalledWith({ ...b, color: [16, 32, 48] });
  });

  it("shows the on state of bold and italic and the picked colour", () => {
    const b = block("b1", { font: { family: "Helvetica", bold: true, italic: false }, color: [0, 0, 0] });
    render(<Inspector {...base()} block={b} />);
    expect(screen.getByRole("button", { name: "Bold" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Italic" })).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("button", { name: "Black" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByLabelText("Custom colour")).toHaveValue("#000000");
  });

  it("Up and Down step a number field; a non-number reverts", async () => {
    const p = base();
    const b = block("b1");
    render(<Inspector {...p} block={b} more />);
    const size = screen.getByLabelText("Size");
    fireEvent.keyDown(size, { key: "ArrowUp" });
    expect(size).toHaveValue("12.5");
    fireEvent.keyDown(size, { key: "ArrowDown" });
    fireEvent.keyDown(size, { key: "ArrowDown" });
    expect(size).toHaveValue("11.5");
    expect(p.onUpdateBlock).not.toHaveBeenCalled();
    fireEvent.keyDown(size, { key: "Enter" });
    fireEvent.blur(size);
    expect(p.onUpdateBlock).toHaveBeenLastCalledWith({ ...b, size: 11.5 });

    const x = screen.getByLabelText("X");
    await userEvent.clear(x);
    await userEvent.type(x, "abc");
    fireEvent.blur(x);
    expect(x).toHaveValue("72");
    // Stepping from a field that holds no number starts at the current value.
    await userEvent.clear(x);
    fireEvent.keyDown(x, { key: "ArrowUp" });
    expect(x).toHaveValue("72.5");
  });

  it("number fields commit clamped values on Enter/blur, not while typing", async () => {
    const p = base();
    const b = block("b1");
    render(<Inspector {...p} block={b} />);
    // The rarely used rows wait behind More.
    expect(screen.queryByLabelText("First-line indent")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "More" }));
    expect(screen.getByRole("button", { name: "More" })).toHaveAttribute("aria-expanded", "true");
    const size = screen.getByLabelText("Size");
    await userEvent.clear(size);
    await userEvent.type(size, "9999");
    expect(p.onUpdateBlock).not.toHaveBeenCalled();
    fireEvent.keyDown(size, { key: "Enter" });
    fireEvent.blur(size);
    expect(p.onUpdateBlock).toHaveBeenLastCalledWith({ ...b, size: 500 });

    await commit("Line height", "1.5");
    expect(p.onUpdateBlock).toHaveBeenLastCalledWith({ ...b, lineHeight: 1.5 });
    await commit("First-line indent", "12");
    expect(p.onUpdateBlock).toHaveBeenLastCalledWith({ ...b, indent: 12 });
    await commit("Letter width", "90");
    expect(p.onUpdateBlock).toHaveBeenLastCalledWith({ ...b, hScale: 0.9 });
    await commit("X", "10");
    expect(p.onUpdateBlock).toHaveBeenLastCalledWith({ ...b, x: 10 });
    await commit("Baseline", "20");
    expect(p.onUpdateBlock).toHaveBeenLastCalledWith({ ...b, baseline: 20 });
  });

  it("wrap width: empty means no wrapping; unchanged values do not commit", async () => {
    const p = base();
    const b = block("b1", { width: 200 });
    render(<Inspector {...p} block={b} more />);
    await commit("Wrap width", "");
    expect(p.onUpdateBlock).toHaveBeenLastCalledWith({ ...b, width: null });
    p.onUpdateBlock.mockClear();
    await commit("Size", "12");
    expect(p.onUpdateBlock).not.toHaveBeenCalled();
  });

  it("clearing a field that has no blank meaning reverts it instead of committing 0", () => {
    const p = base();
    // X sits under More.
    render(<Inspector {...p} block={block("b1")} more onMore={vi.fn()} />);
    for (const label of ["Size", "X"]) {
      const field = screen.getByLabelText(label) as HTMLInputElement;
      const before = field.value;
      fireEvent.change(field, { target: { value: "  " } });
      fireEvent.blur(field);
      expect(field.value).toBe(before);
    }
    expect(p.onUpdateBlock).not.toHaveBeenCalled();
  });

  it("More: the rarely used rows show only while it's open; the view can keep it", async () => {
    const onMore = vi.fn();
    const { rerender } = render(<Inspector {...base()} block={block("b1")} more={false} onMore={onMore} />);
    for (const label of ["Line height", "Wrap width", "First-line indent", "Letter width", "X", "Baseline"]) expect(screen.queryByLabelText(label)).toBeNull();
    // Always shown: font, size, style, alignment, colour.
    for (const label of ["Font", "Size", "Custom colour"]) expect(screen.getByLabelText(label)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Align center" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "More" }));
    expect(onMore).toHaveBeenCalledWith(true);
    rerender(<Inspector {...base()} block={block("b1")} more onMore={onMore} />);
    for (const label of ["Line height", "Wrap width", "First-line indent", "Letter width", "X", "Baseline"]) expect(screen.getByLabelText(label)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "More" }));
    expect(onMore).toHaveBeenLastCalledWith(false);
  });

  it("while typing, Enter in a field goes back to the typing box instead of leaving the field", () => {
    const onFieldDone = vi.fn();
    render(<Inspector {...base()} block={block("b1")} onFieldDone={onFieldDone} />);
    const size = screen.getByLabelText("Size");
    size.focus();
    fireEvent.keyDown(size, { key: "Enter" });
    expect(onFieldDone).toHaveBeenCalledTimes(1);
    expect(size).toHaveFocus();
  });

  it("a text box has no Edit text or Delete buttons: it is typed into and emptied on the page", () => {
    render(<Inspector {...base()} block={block("b1")} />);
    expect(screen.queryByRole("button", { name: "Edit text" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Unlink" })).not.toBeInTheDocument();
  });

  it("linked paragraph: the heading names both pages, and it offers unlink", async () => {
    const p = base();
    render(<Inspector {...p} block={block("b1")} linked={{ pageA: 2, pageB: 3 }} />);
    expect(screen.getByRole("heading", { name: "Linked paragraph (pages 2–3)" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Unlink" }));
    expect(p.onUnlink).toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Delete paragraph" })).toBeInTheDocument();
  });
});

describe("Inspector: paragraph", () => {
  it("is the text box toolbar on its draft: the mixed-styles line always, linking behind More", async () => {
    const p = { ...base(), onLinkNext: vi.fn(), onLinkPrev: null };
    const para = paragraph(1, { text: "x".repeat(400), mixedStyles: true, font: { family: "Times", bold: true, italic: true } });
    const draft = block("para-1");
    render(<Inspector {...p} paragraph={para} block={draft} />);
    expect(screen.getByRole("heading", { name: "Paragraph" })).toBeInTheDocument();
    // No quote of the text: the paragraph is on the page beside the callout.
    expect(screen.queryByText(/^x+/)).toBeNull();
    // No font names of the file: nobody acts on them.
    expect(screen.queryByText("ABCDEF+Helvetica")).toBeNull();
    expect(screen.getByText(/Mixed styles: an edit gives the whole paragraph one style/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Edit text" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();
    // The draft's controls work as a text box's.
    await userEvent.click(screen.getByRole("button", { name: "Bold" }));
    expect(p.onUpdateBlock).toHaveBeenLastCalledWith({ ...draft, font: { ...draft.font, bold: true } });

    expect(screen.queryByRole("button", { name: "Link to next page…" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "More" }));
    expect(screen.getByText("Split across pages")).toBeInTheDocument();
    // The mixed-styles line stays where it was, under the two rows.
    expect(screen.getByText(/Mixed styles/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Link to next page…" }));
    expect(p.onLinkNext).toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Link to previous page…" })).toBeDisabled();
  });

  it("a paragraph whose runs are listed says each part keeps its style", () => {
    const lines = [{ start: 0, baseline: 100, objects: [10, 11], runs: [{ start: 0, object: 10 }, { start: 5, object: 11 }] }];
    const para = paragraph(1, { mixedStyles: true, lines });
    render(<Inspector {...base()} onLinkNext={null} onLinkPrev={null} paragraph={para} block={block("para-1")} />);
    expect(screen.getByText(/Mixed styles: each part keeps its own\. A new font, size or colour gives the paragraph one style/)).toBeInTheDocument();
    expect(screen.queryByText(/an edit gives the whole paragraph one style/)).toBeNull();
  });

  it("one style and a one-page document: no mixed-styles line and no link row under More", async () => {
    render(<Inspector {...base()} onLinkNext={null} onLinkPrev={null} paragraph={paragraph(1)} block={block("para-1")} />);
    expect(screen.queryByText(/Mixed styles/)).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "More" }));
    expect(screen.queryByText("Split across pages")).toBeNull();
    expect(screen.queryByRole("button", { name: "Link to next page…" })).toBeNull();
  });
});

describe("Inspector: loose text", () => {
  const loose = (extra: Partial<LooseText> = {}): LooseText => ({
    objectIndex: 1,
    bounds: { x: 0, y: 0, width: 1, height: 1 },
    text: "DRAFT",
    rotated: true,
    transparent: true,
    watermarkMark: true,
    ...extra,
  });

  it("one row: the text (whole as tooltip), then Delete and Delete from all pages as icons", async () => {
    const p = base();
    const text = "CONFIDENTIAL ".repeat(10).trim();
    render(<Inspector {...p} loose={loose({ text })} />);
    // The title is for screen readers.
    expect(screen.getByRole("heading", { name: "Watermark" })).toHaveClass("sr-only");
    expect(screen.getByText(text).closest(".quote")).toHaveAttribute("data-tip", text);
    // No tags: the object is on the page beside the callout.
    expect(screen.queryByText("Rotated")).toBeNull();
    expect(screen.queryByText("Transparent")).toBeNull();
    const all = screen.getByRole("button", { name: "Delete from all pages" });
    expect(all).toHaveAttribute("data-tip", "Delete from all pages");
    expect(all.textContent).toBe("");
    await userEvent.click(all);
    expect(p.onRemoveEverywhere).toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(p.onDelete).toHaveBeenCalled();
  });

  it("text-less objects cannot be removed everywhere", () => {
    render(<Inspector {...base()} loose={loose({ text: "", watermarkMark: false, rotated: false, transparent: false })} />);
    expect(screen.getByRole("heading", { name: "Text object" })).toBeInTheDocument();
    expect(screen.getByText("(no text)")).toBeInTheDocument();
    expect(screen.queryByRole("listitem")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /all pages/ })).not.toBeInTheDocument();
  });
});

describe("LinkEditor", () => {
  const props = () => ({
    pageA: 4,
    pageB: 5,
    text: "Some text",
    split: { partA: "Some", partB: "text", linesA: 1, linesB: 1, overflow: 0 },
    capacityA: 1,
    capacityB: 3,
    busy: false,
    error: null as string | null,
    isNew: true,
    onChange: vi.fn(),
    onDone: vi.fn(),
    onCancel: vi.fn(),
  });

  it("shows the flow meter and applies", async () => {
    const p = props();
    render(<LinkEditor {...p} />);
    expect(screen.getByRole("textbox")).toHaveFocus();
    expect(screen.getByText("Page 4: 1 / 1 lines")).toBeInTheDocument();
    expect(screen.getByText("Page 5: 1 / 3 lines")).toBeInTheDocument();
    await userEvent.type(screen.getByRole("textbox"), "!");
    expect(p.onChange).toHaveBeenCalledWith("Some text!");
    await userEvent.click(screen.getByRole("button", { name: "Link and apply" }));
    expect(p.onDone).toHaveBeenCalled();
  });

  it("keyboard: Ctrl+Enter applies, Escape cancels", () => {
    const p = props();
    render(<LinkEditor {...p} isNew={false} />);
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter", ctrlKey: true });
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Escape" });
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });
    expect(p.onDone).toHaveBeenCalledTimes(1);
    expect(p.onCancel).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Apply" })).toBeInTheDocument();
  });

  it("blocks apply on overflow, while measuring, and before the first split", () => {
    const p = props();
    const { rerender } = render(<LinkEditor {...p} split={{ ...p.split, linesB: 5, overflow: 2 }} />);
    expect(screen.getByText("2 lines too long")).toBeInTheDocument();
    expect(screen.getByText(/Page 5 is full/)).toBeInTheDocument();
    expect(screen.getByText("Page 5: 5 / 3 lines")).toHaveClass("text-danger-text");
    expect(screen.getByRole("button", { name: "Link and apply" })).toBeDisabled();
    rerender(<LinkEditor {...p} busy />);
    expect(screen.getByLabelText("Measuring")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Link and apply" })).toBeDisabled();
    rerender(<LinkEditor {...p} split={null} error="layout failed" />);
    expect(screen.getByText("Page 4: … / 1 lines")).toBeInTheDocument();
    expect(screen.getByText("layout failed")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Link and apply" })).toBeDisabled();
    rerender(<LinkEditor {...p} split={{ ...p.split, overflow: 1 }} />);
    expect(screen.getByText("1 line too long")).toBeInTheDocument();
  });

  it("cancel button", async () => {
    const p = props();
    render(<LinkEditor {...p} capacityA={2} />);
    expect(screen.getByText(/^Page \d+: .* \/ 2 lines$/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(p.onCancel).toHaveBeenCalled();
  });
});

describe("placeTextCallout", () => {
  const view = { x: 0, y: 1000, width: 900, height: 700 };
  const anchor = { x: 300, y: 1400, width: 200, height: 40 };

  it("sits 12px above the text, centred on it, the triangle under the box pointing down", () => {
    const pos = placeTextCallout(anchor, view, 300, 200);
    expect(pos).toEqual({ left: 250, top: 1400 - 12 - 200, side: "bottom", tip: 150 });
  });

  it("flips below the text when there's no room above it on screen", () => {
    const near = { ...anchor, y: 1150 };
    expect(placeTextCallout(near, view, 300, 200)).toMatchObject({ top: 1150 + 40 + 12, side: "top" });
    // Exactly enough room (8px kept to the edge): still above.
    const fits = { ...anchor, y: 1000 + 8 + 200 + 12 };
    expect(placeTextCallout(fits, view, 300, 200).side).toBe("bottom");
  });

  it("text taller than the screen: the side with more room on screen", () => {
    // 1100 to 1690: 100px above it on screen, 10 below; kept 8px inside the view.
    const tall = { ...anchor, y: 1100, height: 590 };
    expect(placeTextCallout(tall, view, 300, 200)).toMatchObject({ top: 1000 + 8, side: "bottom" });
    // 1020 to 1600: 20px above, 100 below; the bottom 8px inside the view.
    const lower = { ...anchor, y: 1020, height: 580 };
    expect(placeTextCallout(lower, view, 300, 200)).toMatchObject({ top: 1700 - 8 - 200, side: "top" });
  });

  it("stays 8px inside the document area from side to side; the triangle stays on the box", () => {
    const right = placeTextCallout({ ...anchor, x: 880, width: 10 }, view, 300, 200);
    expect(right.left).toBe(900 - 300 - 8);
    expect(right.tip).toBe(300 - 16);
    const left = placeTextCallout({ ...anchor, x: 0, width: 10 }, view, 300, 200);
    expect(left.left).toBe(8);
    expect(left.tip).toBe(16);
    // Scrolled sideways: the part on screen counts.
    expect(placeTextCallout({ ...anchor, x: 0, width: 10 }, { ...view, x: 400 }, 300, 200).left).toBe(408);
  });
});

describe("TextCallout", () => {
  const anchor = { x: 300, y: 1400, width: 200, height: 40 };
  const view = { x: 0, y: 1000, width: 900, height: 700 };
  const props = () => ({ anchor, view, typing: true, onLeave: vi.fn(), onRefocus: vi.fn() });
  const box = () => document.querySelector<HTMLElement>(".text-callout")!;

  it("is a Nova callout panel with its triangle, CALLOUT_W wide, above the text", () => {
    render(
      <TextCallout {...props()}>
        <p>content</p>
      </TextCallout>,
    );
    expect(box()).toHaveClass("bg-elevated", "ring-1", "ring-inset", "ring-line", "rounded-lg", "p-2.5", "absolute", "z-[5]");
    expect(box().style.width).toBe(`${CALLOUT_W}px`);
    // Not measured yet (jsdom has no layout): placed with its 96px estimate.
    expect(box().style.top).toBe(`${1400 - 12 - 96}px`);
    expect(box().querySelector("svg")).not.toBeNull();
  });

  it("is placed by its real height once drawn", () => {
    const spy = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(150);
    try {
      render(
        <TextCallout {...props()}>
          <p>content</p>
        </TextCallout>,
      );
      expect(box().style.top).toBe(`${1400 - 12 - 150}px`);
    } finally {
      spy.mockRestore();
    }
  });

  it("while typing, points at the typing box as drawn (it grows with the text)", () => {
    const rect = (x: number, y: number, w: number, h: number) =>
      ({ left: x, top: y, width: w, height: h, right: x + w, bottom: y + h, x, y, toJSON: () => ({}) }) as DOMRect;
    // The content as drawn at 2x (the interface size): client px are halved back.
    const rects = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      if (this.classList.contains("editor-box")) return rect(600, 2760, 400, 180);
      if (this.classList.contains("content")) return rect(0, 0, 2000, 6000);
      return rect(0, 0, 0, 0);
    });
    const width = vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(1000);
    // Starts 20px higher than the estimate (a taller box, the pill under it).
    const ui = (extra: Partial<ReturnType<typeof props>> = {}) => (
      <div className="content">
        <div className="editor-box" />
        <TextCallout {...props()} {...extra}>
          <p>content</p>
        </TextCallout>
      </div>
    );
    try {
      const { rerender } = render(ui());
      expect(box().style.top).toBe(`${1380 - 12 - 96}px`);
      // Near the top of the view: below the whole typing box, pill included.
      rerender(ui({ view: { ...view, y: 1300 } }));
      expect(box().style.top).toBe(`${1380 + 90 + 12}px`);
      // Not typing: the picked text's own box.
      rerender(ui({ typing: false }));
      expect(box().style.top).toBe(`${1400 - 12 - 96}px`);
    } finally {
      rects.mockRestore();
      width.mockRestore();
    }
  });

  it("buttons keep focus where it is; text fields and the font select take it", () => {
    render(
      <TextCallout {...props()}>
        <button type="button">Bold</button>
        <input type="text" aria-label="Size" />
        <select aria-label="Font" />
        <input type="color" aria-label="Custom colour" />
      </TextCallout>,
    );
    const down = (el: Element) => !fireEvent.mouseDown(el);
    expect(down(screen.getByRole("button", { name: "Bold" }))).toBe(true);
    expect(down(screen.getByLabelText("Custom colour"))).toBe(true);
    expect(down(box())).toBe(true);
    expect(down(screen.getByLabelText("Size"))).toBe(false);
    expect(down(screen.getByLabelText("Font"))).toBe(false);
  });

  it("a font pick while typing goes back to the typing box; not while only picked", () => {
    const p = props();
    const { rerender } = render(
      <TextCallout {...p}>
        <select aria-label="Font">
          <option>A</option>
          <option>B</option>
        </select>
        <input type="text" aria-label="Size" />
      </TextCallout>,
    );
    fireEvent.change(screen.getByLabelText("Size"), { target: { value: "3" } });
    expect(p.onRefocus).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("Font"), { target: { value: "B" } });
    expect(p.onRefocus).toHaveBeenCalledTimes(1);
    rerender(
      <TextCallout {...p} typing={false}>
        <select aria-label="Font">
          <option>A</option>
          <option>B</option>
        </select>
      </TextCallout>,
    );
    fireEvent.change(screen.getByLabelText("Font"), { target: { value: "A" } });
    expect(p.onRefocus).toHaveBeenCalledTimes(1);
  });

  it("focus moving on from a field ends the typing, unless it goes to the typing box or stays inside", () => {
    const p = props();
    const outside = document.createElement("button");
    const typingBox = document.createElement("textarea");
    typingBox.className = "inline-editor";
    document.body.append(outside, typingBox);
    try {
      const { rerender } = render(
        <TextCallout {...p}>
          <input type="text" aria-label="Size" />
          <input type="text" aria-label="X" />
        </TextCallout>,
      );
      const size = screen.getByLabelText("Size");
      fireEvent.blur(size, { relatedTarget: screen.getByLabelText("X") });
      fireEvent.blur(size, { relatedTarget: typingBox });
      // Nowhere (a press: the press listener decides; the select letting go of focus).
      fireEvent.blur(size, { relatedTarget: null });
      expect(p.onLeave).not.toHaveBeenCalled();
      fireEvent.blur(size, { relatedTarget: outside });
      expect(p.onLeave).toHaveBeenCalledTimes(1);
      rerender(
        <TextCallout {...p} typing={false}>
          <input type="text" aria-label="Size" />
        </TextCallout>,
      );
      fireEvent.blur(screen.getByLabelText("Size"), { relatedTarget: outside });
      expect(p.onLeave).toHaveBeenCalledTimes(1);
    } finally {
      outside.remove();
      typingBox.remove();
    }
  });

  it("presses and clicks inside stay inside", () => {
    const outer = { click: vi.fn(), down: vi.fn() };
    render(
      <div onClick={outer.click} onPointerDown={outer.down}>
        <TextCallout {...props()}>
          <button type="button">Bold</button>
        </TextCallout>
      </div>,
    );
    fireEvent.pointerDown(screen.getByRole("button", { name: "Bold" }));
    fireEvent.click(screen.getByRole("button", { name: "Bold" }));
    expect(outer.click).not.toHaveBeenCalled();
    expect(outer.down).not.toHaveBeenCalled();
  });
});
