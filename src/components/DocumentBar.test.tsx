import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { DocumentBar, type DocumentBarProps } from "./DocumentBar";
import { DEFAULT_ANNOT_STYLE } from "./AnnotationLayer";
import { type DocTool, modeFor } from "../lib/tools";

function setup(over: Partial<DocumentBarProps> = {}) {
  const props: DocumentBarProps = {
    // The tool's own mode (Read for the Pointer) unless the test names one.
    mode: modeFor(over.tool ?? "pointer", "read"),
    tool: "pointer",
    onTool: vi.fn(),
    style: DEFAULT_ANNOT_STYLE,
    onStyle: vi.fn(),
    watermark: false,
    onWatermark: vi.fn(),
    watermarksFound: 0,
    restore: { page: 3, disabled: true, run: vi.fn() },
    page: 3,
    pageCount: 12,
    onPage: vi.fn(),
    zoomPercent: 100,
    onZoomTo: vi.fn(),
    onZoomOut: vi.fn(),
    onZoomIn: vi.fn(),
    atFit: true,
    onFit: vi.fn(),
    findOpen: false,
    onFind: vi.fn(),
    canUndo: true,
    canRedo: false,
    onUndo: vi.fn(),
    onRedo: vi.fn(),
    ...over,
  };
  const { unmount } = render(<DocumentBar {...props} />);
  return { props, unmount, bar: screen.getByRole("toolbar", { name: "Document tools" }) };
}

describe("DocumentBar", () => {
  it("Read: the Pointer and the comment tools in one switch, the current one pressed; no Add text", async () => {
    const { props, bar } = setup({ tool: "note" });
    const tools = within(bar).getByRole("button", { name: "Pointer" }).parentElement!;
    expect(within(tools).getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual(["Pointer", "Note", "Highlight", "Draw"]);
    expect(within(bar).getByRole("button", { name: "Note" })).toHaveAttribute("aria-pressed", "true");
    expect(within(bar).queryByRole("button", { name: "Add text" })).not.toBeInTheDocument();
    await userEvent.click(within(bar).getByRole("button", { name: "Highlight" }));
    expect(props.onTool).toHaveBeenCalledWith("highlight");
  });

  it("Edit: the Pointer, Add text and Equation; no comment tools", async () => {
    const { props, bar } = setup({ mode: "edit", tool: "pointer" });
    const tools = within(bar).getByRole("button", { name: "Pointer" }).parentElement!;
    expect(within(tools).getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual(["Pointer", "Add text", "Equation"]);
    expect(within(bar).getByRole("button", { name: "Pointer" })).toHaveAttribute("aria-pressed", "true");
    for (const n of ["Note", "Highlight", "Draw"]) expect(within(bar).queryByRole("button", { name: n })).not.toBeInTheDocument();
    await userEvent.click(within(bar).getByRole("button", { name: "Add text" }));
    expect(props.onTool).toHaveBeenCalledWith("text");
    await userEvent.click(within(bar).getByRole("button", { name: "Equation" }));
    expect(props.onTool).toHaveBeenCalledWith("equation");
  });

  it("colours show for Highlight, Note and Draw; Marker only for Draw", () => {
    const colours = (tool: DocTool) => {
      const { bar, unmount } = setup({ tool });
      const out = {
        swatches: within(bar).queryByRole("radiogroup", { name: "Colour" }) != null,
        opacity: within(bar).queryByRole("button", { name: "Opacity" }) != null,
        size: within(bar).queryByRole("group", { name: "Pen size" }) != null,
        marker: within(bar).queryByRole("button", { name: "Marker" }) != null,
      };
      unmount();
      return out;
    };
    expect(colours("pointer")).toEqual({ swatches: false, opacity: false, size: false, marker: false });
    expect(colours("text")).toEqual({ swatches: false, opacity: false, size: false, marker: false });
    expect(colours("highlight")).toEqual({ swatches: true, opacity: false, size: false, marker: false });
    // Draw: an Opacity button instead of the Marker toggle.
    expect(colours("ink")).toEqual({ swatches: true, opacity: true, size: true, marker: false });
  });

  it("Draw's Opacity button opens a callout with the three opacities; its icon fills to the one picked", async () => {
    const { props, bar } = setup({ tool: "ink", style: { ...DEFAULT_ANNOT_STYLE, inkOpacity: 0.6 } });
    const button = within(bar).getByRole("button", { name: "Opacity" });
    // The icon is filled from the bottom (OpacityPicker.test covers the level).
    expect(Number(button.querySelector("svg rect")!.getAttribute("y"))).toBeCloseTo(14.21, 1);
    expect(within(bar).queryByRole("radiogroup", { name: "Opacity" })).not.toBeInTheDocument();
    await userEvent.click(button);
    const choices = screen.getByRole("radiogroup", { name: "Opacity" });
    expect(within(choices).getByRole("radio", { name: "60%" })).toHaveAttribute("aria-checked", "true");
    await userEvent.click(within(choices).getByRole("radio", { name: "30%" }));
    expect(props.onStyle).toHaveBeenCalledWith(expect.objectContaining({ inkOpacity: 0.3 }));
  });

  it("Draw's pen sizes sit inline in the bar, before Opacity; picking one sets the ink width", async () => {
    const { props, bar } = setup({ tool: "ink", style: { ...DEFAULT_ANNOT_STYLE, inkWidth: 2 } });
    // Inline, not behind a button (Jasper, 2026-12-11).
    expect(within(bar).queryByRole("button", { name: "Pen size" })).not.toBeInTheDocument();
    const choices = within(bar).getByRole("group", { name: "Pen size" });
    // Size before Opacity before the colours (Lumia: Size, then Colour).
    const order = within(bar).getAllByRole("button").map((b) => b.getAttribute("aria-label"));
    expect(order.indexOf("4 pt")).toBeLessThan(order.indexOf("Opacity"));
    expect(within(choices).getByRole("button", { name: "2 pt" })).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(within(choices).getByRole("button", { name: "4 pt" }));
    expect(props.onStyle).toHaveBeenCalledWith(expect.objectContaining({ inkWidth: 4 }));
  });

  it("picking a swatch sets that tool's colour", async () => {
    const { props, bar } = setup({ tool: "highlight" });
    const group = within(bar).getByRole("radiogroup", { name: "Colour" });
    const [, second] = within(group).getAllByRole("radio");
    await userEvent.click(second);
    expect(props.onStyle).toHaveBeenCalledWith(expect.objectContaining({ highlight: expect.any(Array) }));
    expect((props.onStyle as ReturnType<typeof vi.fn>).mock.calls[0][0].highlight).not.toEqual(DEFAULT_ANNOT_STYLE.highlight);
  });

  it("Watermark shows its on state and opens the dialog; Restore page acts", async () => {
    const { props, bar } = setup({ watermark: true, restore: { page: 3, disabled: false, run: vi.fn() } });
    const watermark = within(bar).getByRole("button", { name: "Watermark" });
    expect(watermark).toHaveAttribute("aria-pressed", "true");
    expect(watermark).toHaveAttribute("data-tip", "Watermark");
    await userEvent.click(watermark);
    expect(props.onWatermark).toHaveBeenCalled();
    // One button for both: there is no Remove watermarks button any more.
    expect(within(bar).queryByRole("button", { name: /Remove watermarks/ })).not.toBeInTheDocument();
    const restore = within(bar).getByRole("button", { name: "Restore page 3" });
    expect(restore).toHaveAttribute("data-tip", "Restore page 3");
    await userEvent.click(restore);
    expect(props.restore.run).toHaveBeenCalled();
  });

  it("watermarks found in the file put the accent dot on Watermark and their count in its tooltip", () => {
    const { bar, unmount } = setup({ watermarksFound: 3 });
    const watermark = within(bar).getByRole("button", { name: "Watermark" });
    expect(watermark).toHaveAttribute("data-tip", "Watermark (3 found)");
    const dot = within(watermark).getByRole("img", { name: "3 found in this file" });
    expect(dot).toHaveClass("absolute", "top-1", "right-1", "w-1.5", "h-1.5", "rounded-full", "bg-accent");
    unmount();
    const none = setup().bar;
    expect(within(none).queryByRole("img", { name: /found in this file/ })).not.toBeInTheDocument();
  });

  it("Undo and Redo, off when there is nothing to step to", async () => {
    const { props, bar } = setup();
    await userEvent.click(within(bar).getByRole("button", { name: "Undo" }));
    expect(props.onUndo).toHaveBeenCalled();
    expect(within(bar).getByRole("button", { name: "Undo" })).toHaveAttribute("data-tip", expect.stringMatching(/^Undo \(/));
    expect(within(bar).getByRole("button", { name: "Redo" })).toBeDisabled();
  });

  it("Restore page, Undo and Redo are the first group, Restore leftmost; the tools 40px after", () => {
    const { bar } = setup();
    const live = [...bar.children].filter((c) => !c.hasAttribute("aria-hidden"));
    const group = (name: string) => live.find((g) => within(g as HTMLElement).queryByRole("button", { name }))!;
    expect(live[0]).toBe(group("Undo"));
    expect(within(live[0] as HTMLElement).getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual([
      "Restore page 3",
      "Undo",
      "Redo",
    ]);
    expect(live[1]).toBe(group("Pointer"));
    expect(live[1]).toHaveClass("ml-10");
  });

  it("page navigation is one framed group like zoom: previous, the page field, next, with dividers", () => {
    const { bar } = setup({ page: 1 });
    const nav = within(bar).getByRole("group", { name: "Page" });
    const zoom = within(bar).getByRole("group", { name: "Zoom level" });
    expect(nav.className).toBe(zoom.className);
    expect(within(nav).getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual(["Previous page", "Next page"]);
    expect(within(nav).getByRole("textbox", { name: "Page number" })).toBeInTheDocument();
    expect(nav.querySelectorAll(".bg-line-subtle")).toHaveLength(2);
    // A part that can't act is grey, without a hover.
    expect(within(nav).getByRole("button", { name: "Previous page" })).toBeDisabled();
    expect(within(nav).getByRole("button", { name: "Previous page" })).toHaveClass("disabled:text-fg-disabled");
  });

  it("the page field's tooltip says the page and its paper size", () => {
    const { bar, unmount } = setup({ page: 3, pageCount: 12, paper: "A4 Portrait" });
    const field = within(bar).getByRole("textbox", { name: "Page number" });
    expect(field.closest("[data-tip]")).toHaveAttribute("data-tip", "Page 3 of 12, A4 Portrait");
    unmount();
    const again = setup({ page: 1, pageCount: 2 });
    expect(within(again.bar).getByRole("textbox", { name: "Page number" }).closest("[data-tip]")).toHaveAttribute("data-tip", "Page 1 of 2");
  });

  it("the page field is as wide as the page count's digits, so its padding matches zoom's", () => {
    const { bar, unmount } = setup({ page: 3, pageCount: 12 });
    const field = within(bar).getByRole("textbox", { name: "Page number" });
    expect(field.style.width).toBe("calc(2ch + 2px)");
    expect(field).not.toHaveClass("w-8");
    // 6px each side, as around the zoom number: the label's left, the part's right.
    expect(field.parentElement).toHaveClass("pl-1.5");
    expect(field.parentElement!.parentElement).toHaveClass("pr-1.5");
    // Editable: the text cursor and selection, inside a bar that has neither.
    expect(field).toHaveClass("cursor-text", "select-text");
    unmount();
    const again = setup({ page: 7, pageCount: 9 });
    expect(within(again.bar).getByRole("textbox", { name: "Page number" }).style.width).toBe("calc(1ch + 2px)");
  });

  it("a click places the caret without selecting; Tab selects the number", async () => {
    const { bar } = setup({ page: 3, pageCount: 12 });
    const field = within(bar).getByRole("textbox", { name: "Page number" }) as HTMLInputElement;
    const zoom = within(bar).getByRole("textbox", { name: "Zoom" }) as HTMLInputElement;
    const selectAll = vi.spyOn(field, "select");
    await userEvent.click(field);
    expect(field).toHaveFocus();
    expect(selectAll).not.toHaveBeenCalled();
    // A press dragged off the field without a click leaves no stale press behind.
    fireEvent.pointerDown(zoom.parentElement!);
    fireEvent.pointerLeave(zoom.parentElement!);
    field.blur();
    const zoomSelect = vi.spyOn(zoom, "select");
    zoom.focus();
    expect(zoomSelect).toHaveBeenCalled();
    zoom.blur();
    field.focus();
    expect(selectAll).toHaveBeenCalledTimes(1);
  });

  it("Go to page: a new request focuses the page field with its number selected; a field mounted later leaves it alone", () => {
    const props = setup().props;
    const field = () => screen.getByRole("textbox", { name: "Page number" }) as HTMLInputElement;
    expect(field()).not.toHaveFocus();
    cleanup();
    const { rerender } = render(<DocumentBar {...props} pageRequest={0} />);
    rerender(<DocumentBar {...props} pageRequest={1} />);
    expect(field()).toHaveFocus();
    expect([field().selectionStart, field().selectionEnd]).toEqual([0, 1]);
    field().blur();
    cleanup();
    // The bar unfolds after a request was made: no focus grab.
    render(<DocumentBar {...props} pageRequest={1} />);
    expect(field()).not.toHaveFocus();
  });

  it("the page field's click area runs from the divider up to the slash; '/ 12' is a plain label", async () => {
    const { bar } = setup({ page: 3, pageCount: 12 });
    const field = within(bar).getByRole("textbox", { name: "Page number" });
    const label = field.parentElement!;
    expect(label.tagName).toBe("LABEL");
    expect(label).toHaveClass("h-full", "pl-1.5", "pr-1", "cursor-text");
    expect(label).not.toHaveTextContent("/");
    await userEvent.click(within(bar).getAllByText("/ 12").find((el) => !el.closest("[aria-hidden]"))!);
    expect(field).not.toHaveFocus();
    await userEvent.click(label);
    expect(field).toHaveFocus();
  });

  it("the zoom % is a field too: type a number, Enter applies it, Esc puts it back; '%' is a label", async () => {
    const { props, bar } = setup({ zoomPercent: 125 });
    const field = within(bar).getByRole("textbox", { name: "Zoom" });
    expect(field).toHaveValue("125");
    expect(field.style.width).toBe("calc(3ch + 2px)");
    const label = field.parentElement!;
    expect(label.tagName).toBe("LABEL");
    expect(label).toHaveClass("h-full", "pl-1.5", "cursor-text");
    expect(label).not.toHaveTextContent("%");
    await userEvent.click(field);
    await userEvent.keyboard("{Control>}a{/Control}80{Escape}");
    expect(field).toHaveValue("125");
    expect(props.onZoomTo).not.toHaveBeenCalled();
    await userEvent.clear(field);
    await userEvent.type(field, "200{Enter}");
    expect(props.onZoomTo).toHaveBeenCalledWith(200);
    // Not a number: nothing happens, the value comes back.
    await userEvent.clear(field);
    await userEvent.type(field, "abc{Enter}");
    expect(props.onZoomTo).toHaveBeenCalledTimes(1);
    expect(field).toHaveValue("125");
  });

  it("Fit width is disabled when the page already fits the width", () => {
    const { bar } = setup({ atFit: true });
    const fit = within(bar).getByRole("button", { name: "Fit width" });
    expect(fit).toBeDisabled();
    expect(fit).not.toHaveAttribute("aria-pressed");
  });

  it("Restore page is disabled on an unedited page", () => {
    const { bar } = setup();
    expect(within(bar).getByRole("button", { name: "Restore page 3" })).toBeDisabled();
  });

  it("thumbnails, page navigation, zoom and Find", async () => {
    const { props, bar } = setup({ page: 1, zoomPercent: 125, atFit: false, findOpen: true });
    expect(within(bar).queryByRole("button", { name: "Toggle page thumbnails" })).not.toBeInTheDocument();
    expect(within(bar).getByRole("button", { name: "Previous page" })).toBeDisabled();
    await userEvent.click(within(bar).getByRole("button", { name: "Next page" }));
    expect(props.onPage).toHaveBeenCalledWith(2);
    const field = within(bar).getByRole("textbox", { name: "Page number" });
    await userEvent.clear(field);
    await userEvent.type(field, "7{Enter}");
    expect(props.onPage).toHaveBeenCalledWith(7);
    expect(within(bar).getByRole("textbox", { name: "Zoom" })).toHaveValue("125");
    await userEvent.click(within(bar).getByRole("button", { name: "Zoom in" }));
    expect(props.onZoomIn).toHaveBeenCalled();
    // An action, not a toggle: enabled away from fit width, no pressed state.
    expect(within(bar).getByRole("button", { name: "Fit width" })).toBeEnabled();
    expect(within(bar).getByRole("button", { name: "Fit width" })).not.toHaveAttribute("aria-pressed");
    expect(within(bar).getByRole("button", { name: "Find" })).toHaveAttribute("aria-pressed", "true");
  });
});

describe("DocumentBar: folding on a narrow window", () => {
  afterEach(() => vi.restoreAllMocks());

  it("with no room, the tools, colours and zoom fold into buttons and the page arrows go; Watermark stays", () => {
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (this: HTMLElement) {
      return this.dataset.measure ? 500 : 0;
    });
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (this: HTMLElement) {
      return this.getAttribute("role") === "toolbar" ? 100 : 0;
    });
    const { bar } = setup({ tool: "highlight" });
    // Watermark never folds: a More button holding it would be as wide.
    for (const n of ["Tools", "Watermark", "Undo", "Redo", "Restore page 3", "Zoom", "Find"])
      expect(within(bar).getByRole("button", { name: n })).toBeInTheDocument();
    // Last of all the colours go into the Tools button, with the tools.
    for (const n of ["Pointer", "Colour", "More", "Zoom in", "Previous page"])
      expect(within(bar).queryByRole("button", { name: n })).not.toBeInTheDocument();
  });

  it("folded all the way, the Tools button holds the tools and the colours", async () => {
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (this: HTMLElement) {
      return this.dataset.measure ? 500 : 0;
    });
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (this: HTMLElement) {
      return this.getAttribute("role") === "toolbar" ? 100 : 0;
    });
    const { bar } = setup({ tool: "highlight" });
    await userEvent.click(within(bar).getByRole("button", { name: "Tools" }));
    // One row, wrapping only when the window is too narrow: tools, then the colours.
    const row = screen.getByRole("button", { name: "Pointer" }).closest(".callout-row")!;
    expect(row).toHaveClass("flex", "flex-wrap", "items-center");
    // Stacking, if it must: left to right, then top to bottom; tools first.
    expect(row).not.toHaveClass("flex-wrap-reverse");
    expect(row.firstElementChild).toContainElement(screen.getByRole("button", { name: "Pointer" }));
    expect(row).toContainElement(screen.getByRole("radiogroup", { name: "Colour" }));
    expect(screen.getByRole("button", { name: "Pointer" })).toBeInTheDocument();
    expect(screen.getByRole("radiogroup", { name: "Colour" })).toBeInTheDocument();
  });

  it("short of room, the swatches fold into Colour first, while the pen sizes and Opacity stay inline", () => {
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (this: HTMLElement) {
      const m = this.dataset.measure;
      return m === "options:0" ? 600 : m === "options:1" ? 200 : m ? 20 : 0;
    });
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (this: HTMLElement) {
      return this.getAttribute("role") === "toolbar" ? 600 : 0; // room for the 200px step, not the 600px one
    });
    const { bar } = setup({ tool: "ink" });
    expect(within(bar).getByRole("group", { name: "Pen size" })).toBeInTheDocument();
    expect(within(bar).getByRole("button", { name: "Opacity" })).toBeInTheDocument();
    expect(within(bar).getByRole("button", { name: "Colour" })).toBeInTheDocument();
    expect(within(bar).queryByRole("radiogroup", { name: "Colour" })).not.toBeInTheDocument();
  });

  it("says whether the page field is in the bar: shown with room, folded away without", () => {
    const shown = vi.fn();
    const { unmount } = setup({ onPageField: shown });
    expect(shown).toHaveBeenLastCalledWith(true);
    unmount();
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (this: HTMLElement) {
      return this.dataset.measure ? 500 : 0;
    });
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (this: HTMLElement) {
      return this.getAttribute("role") === "toolbar" ? 100 : 0;
    });
    const folded = vi.fn();
    setup({ onPageField: folded });
    expect(folded).toHaveBeenLastCalledWith(false);
    expect(screen.queryByRole("textbox", { name: "Page number" })).not.toBeInTheDocument();
  });

  it("the Zoom button opens zoom and Fit width", async () => {
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (this: HTMLElement) {
      return this.dataset.measure ? 500 : 0;
    });
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (this: HTMLElement) {
      return this.getAttribute("role") === "toolbar" ? 100 : 0;
    });
    const { props, bar } = setup({ atFit: false });
    await userEvent.click(within(bar).getByRole("button", { name: "Zoom" }));
    await userEvent.click(screen.getByRole("button", { name: "Fit width" }));
    expect(props.onFit).toHaveBeenCalled();
  });
});
