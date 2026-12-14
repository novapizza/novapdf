import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { WatermarkDialog } from "./WatermarkDialog";
import type { Watermark } from "../lib/types";
import { tauriMock } from "../test/tauri";
import { JPEG_BYTES, block, doc, page } from "../test/fixtures";

const props = (extra: Partial<Parameters<typeof WatermarkDialog>[0]> = {}) => ({
  current: null,
  fonts: ["Helvetica", "Times", "Courier"],
  previewPage: null,
  pageCount: 5,
  docs: [],
  pages: [],
  onApply: vi.fn(),
  onRemoveFound: vi.fn(),
  onClose: vi.fn(),
  ...extra,
});

const EXISTING: Watermark = {
  text: "OLD",
  font: { family: "Fancy Font", bold: false, italic: true },
  size: 30,
  color: [1, 2, 3],
  opacity: 0.5,
  angle: 10,
};

describe("WatermarkDialog", () => {
  it("starts from the default stamp and applies the edited settings", async () => {
    const p = props();
    render(<WatermarkDialog {...p} />);
    const input = screen.getByPlaceholderText("Watermark text");
    expect(input).toHaveValue("CONFIDENTIAL");
    expect(input).toHaveFocus();
    expect(screen.getByRole("dialog", { name: "Watermark" })).toBeInTheDocument();
    expect(screen.getByText("Text on every page, tagged so you can remove it later.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Remove watermark" })).not.toBeInTheDocument();

    // The presets sit in a menu behind the field's chevron; a pick closes it and
    // puts the cursor back in the field.
    await userEvent.click(screen.getByRole("button", { name: "Presets" }));
    expect(screen.getByRole("menuitemradio", { name: "CONFIDENTIAL" })).toHaveAttribute("aria-checked", "true");
    await userEvent.click(screen.getByRole("menuitemradio", { name: "DRAFT" }));
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(input).toHaveValue("DRAFT");
    expect(input).toHaveFocus();
    await userEvent.click(screen.getByRole("button", { name: "Italic" }));
    await userEvent.click(screen.getByRole("button", { name: "Bold" })); // default is bold → off
    await userEvent.click(screen.getByRole("button", { name: "Blue" }));
    expect(screen.getByRole("button", { name: "Blue" })).toHaveAttribute("aria-pressed", "true");
    await userEvent.selectOptions(screen.getByRole("combobox"), "Times");
    const [size, angle, opacity] = screen.getAllByRole("slider");
    fireEvent.change(size, { target: { value: "100" } });
    fireEvent.change(angle, { target: { value: "-30" } });
    fireEvent.change(opacity, { target: { value: "50" } });
    expect(screen.getByText("100pt")).toBeInTheDocument();
    expect(screen.getByText("-30°")).toBeInTheDocument();
    expect(screen.getByText("50%")).toBeInTheDocument();
    expect(screen.getByLabelText("Size")).toHaveValue("100");

    await userEvent.click(screen.getByRole("button", { name: "Add watermark" }));
    expect(p.onApply).toHaveBeenCalledWith({
      text: "DRAFT",
      font: { family: "Times", bold: false, italic: true },
      size: 100,
      color: [9, 76, 178],
      opacity: 0.5,
      angle: -30,
    });
  });

  it("the presets menu works from the keyboard; Esc closes it and leaves the dialog open", async () => {
    const p = props({ pageCount: 1 });
    render(<WatermarkDialog {...p} />);
    expect(screen.getByText("Text on every page, tagged so you can remove it later.")).toBeInTheDocument();
    const chevron = screen.getByRole("button", { name: "Presets" });
    await userEvent.click(chevron);
    expect(chevron).toHaveAttribute("aria-expanded", "true");
    const row = (name: string) => screen.getByRole("menuitemradio", { name });
    // It opens on the current text.
    expect(row("CONFIDENTIAL")).toHaveFocus();
    await userEvent.keyboard("{ArrowUp}");
    expect(row("PREVIEW ONLY")).toHaveFocus();
    await userEvent.keyboard("{ArrowDown}");
    expect(row("CONFIDENTIAL")).toHaveFocus();
    await userEvent.keyboard("{End}");
    expect(row("PREVIEW ONLY")).toHaveFocus();
    await userEvent.keyboard("{Home}{ArrowDown}");
    expect(row("DRAFT")).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(chevron).toHaveFocus();
    expect(p.onClose).not.toHaveBeenCalled();

    // Text that is no preset: the first row takes focus. Tab closes the menu.
    await userEvent.clear(screen.getByRole("textbox", { name: "Watermark text" }));
    await userEvent.type(screen.getByRole("textbox", { name: "Watermark text" }), "MINE");
    await userEvent.click(chevron);
    expect(row("CONFIDENTIAL")).toHaveFocus();
    expect(screen.getAllByRole("menuitemradio").every((r) => r.getAttribute("aria-checked") === "false")).toBe(true);
    await userEvent.keyboard("{Enter}");
    expect(screen.getByRole("textbox", { name: "Watermark text" })).toHaveValue("CONFIDENTIAL");
    await userEvent.click(chevron);
    await userEvent.keyboard("x{Tab}");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(chevron).toHaveFocus();
    // A second click on the chevron closes it too.
    await userEvent.click(chevron);
    await userEvent.click(chevron);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("cannot apply empty text", async () => {
    render(<WatermarkDialog {...props()} />);
    await userEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(screen.getByRole("button", { name: "Add watermark" })).toBeDisabled();
    // Nothing left to clear.
    expect(screen.queryByRole("button", { name: "Clear" })).not.toBeInTheDocument();
    await userEvent.type(screen.getByPlaceholderText("Watermark text"), "   ");
    expect(screen.getByRole("button", { name: "Add watermark" })).toBeDisabled();
  });

  it("edits an existing watermark: keeps its unknown font, custom colour, and can remove it", async () => {
    const p = props({ current: EXISTING });
    render(<WatermarkDialog {...p} />);
    expect(screen.getByRole("combobox")).toHaveValue("Fancy Font");
    expect(screen.getByLabelText("Custom colour")).toHaveValue("#010203");
    fireEvent.change(screen.getByLabelText("Custom colour"), { target: { value: "#ff8000" } });
    await userEvent.click(screen.getByRole("button", { name: "Change watermark" }));
    expect(p.onApply).toHaveBeenLastCalledWith(expect.objectContaining({ color: [255, 128, 0] }));
    await userEvent.click(screen.getByRole("button", { name: /Remove watermark/ }));
    expect(p.onApply).toHaveBeenLastCalledWith(null);
  });

  it("renders a live PDFium preview of the selected page", async () => {
    tauriMock.handle("render_page", () => JPEG_BYTES);
    const pg = page("p1", 4, 2, { rotation: 90, edits: { removedObjects: [], removedAnnots: [], blocks: [block("b")] } });
    render(<WatermarkDialog {...props({ previewPage: pg })} />);
    expect(await screen.findByAltText("Watermark preview")).toHaveAttribute("src", expect.stringMatching(/^blob:/));
    const args = tauriMock.calls("render_page")[0].args as Record<string, unknown>;
    expect(args).toMatchObject({ docId: 4, pageIndex: 2, rotation: 90, width: 420, priority: "view" });
    expect(args.watermark).toMatchObject({ text: "CONFIDENTIAL" });
  });

  it("the preview follows a moving slider: one render at a time, then straight on to the latest values", async () => {
    const waiting: Array<() => void> = [];
    tauriMock.handle("render_page", () => new Promise((resolve) => waiting.push(() => resolve(JPEG_BYTES))));
    render(<WatermarkDialog {...props({ previewPage: page("p1", 7, 0) })} />);
    await waitFor(() => expect(tauriMock.calls("render_page")).toHaveLength(1));
    const opacity = screen.getAllByRole("slider")[2];
    // Dragged while the first render runs: nothing more is asked for yet.
    for (const v of ["20", "40", "60"]) fireEvent.change(opacity, { target: { value: v } });
    expect(tauriMock.calls("render_page")).toHaveLength(1);
    // It lands and shows, and the next render starts at once with where the slider is now.
    act(() => waiting.shift()!());
    expect(await screen.findByAltText("Watermark preview")).toBeInTheDocument();
    await waitFor(() => expect(tauriMock.calls("render_page")).toHaveLength(2));
    expect((tauriMock.calls("render_page")[1].args as { watermark: { opacity: number } }).watermark.opacity).toBe(0.6);
    act(() => waiting.shift()!());
    await new Promise((r) => setTimeout(r, 0));
    expect(tauriMock.calls("render_page")).toHaveLength(2);
  });

  it("shows a preview error", async () => {
    tauriMock.handle("render_page", () => {
      throw "engine restarted";
    });
    render(<WatermarkDialog {...props({ previewPage: page("p1", 9, 0) })} />);
    expect(await screen.findByText("engine restarted")).toBeInTheDocument();
    expect(screen.getByText("Couldn't show preview")).toBeInTheDocument();
  });

  it("over the form, finds other apps' watermarks; Remove applies them at once and the dialog stays", async () => {
    tauriMock.handle("find_watermarks", () =>
      ({ pages: [{ pageIndex: 0, objects: [2], text: [], annots: [] }], markedObjects: 1, annotations: 0, matchingText: 0 }),
    );
    const p = props({ docs: [doc(1, 1)], pages: [page("p1", 1, 0)], findText: "SAMPLE" });
    render(<WatermarkDialog {...p} />);
    expect(screen.getByRole("region", { name: "Watermarks from other apps" })).toBeInTheDocument();
    expect(await screen.findByText("1 watermark from other apps")).toBeInTheDocument();
    expect(tauriMock.calls("find_watermarks")[0]).toMatchObject({ text: "SAMPLE" });
    await userEvent.click(await screen.findByRole("button", { name: "Remove 1" }));
    expect(p.onRemoveFound).toHaveBeenCalledWith([{ docId: 1, scan: expect.objectContaining({ markedObjects: 1 }) }]);
    expect(p.onClose).not.toHaveBeenCalled();
    // Independent of the app's watermark: Cancel closes without applying one.
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(p.onClose).toHaveBeenCalled();
    expect(p.onApply).not.toHaveBeenCalled();
  });

  it("closes with Escape, Cancel and the backdrop, and has no X", async () => {
    const p = props();
    const { container } = render(<WatermarkDialog {...p} />);
    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.keyDown(window, { key: "a" });
    expect(screen.queryByRole("button", { name: "Close" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.mouseDown(screen.getByRole("dialog"));
    fireEvent.mouseDown(container.querySelector(".modal-backdrop")!);
    expect(p.onClose).toHaveBeenCalledTimes(3);
  });
});
