import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { OrganizeBar } from "./OrganizeBar";

const props = () => ({
  selected: 3,
  onRotate: vi.fn(),
  onDelete: vi.fn(),
  thumbWidth: 170,
  onThumbWidth: vi.fn(),
  canUndo: false,
  canRedo: true,
  onUndo: vi.fn(),
  onRedo: vi.fn(),
});

describe("OrganizeBar", () => {
  afterEach(() => vi.restoreAllMocks());

  it("rotates and deletes the selection; the count rides on Delete", async () => {
    const p = props();
    const { rerender } = render(<OrganizeBar {...p} />);
    const bar = screen.getByRole("toolbar", { name: "Page tools" });
    await userEvent.click(within(bar).getByRole("button", { name: "Rotate left" }));
    expect(p.onRotate).toHaveBeenCalledWith(-90);
    await userEvent.click(within(bar).getByRole("button", { name: "Rotate right" }));
    expect(p.onRotate).toHaveBeenCalledWith(90);
    const del = within(bar).getByRole("button", { name: "Delete 3 pages" });
    expect(del).toHaveTextContent("3");
    await userEvent.click(del);
    expect(p.onDelete).toHaveBeenCalled();
    rerender(<OrganizeBar {...p} selected={1} />);
    expect(within(bar).getByRole("button", { name: "Delete 1 page" })).toBeEnabled();
  });

  it("shows the selection count once, on the Delete badge, with no text line beside it", () => {
    render(<OrganizeBar {...props()} />);
    const bar = screen.getByRole("toolbar", { name: "Page tools" });
    expect(within(bar).queryAllByText(/selected/)).toHaveLength(0);
  });

  it("with nothing selected, rotate and delete are off; no Edit page or Deselect", () => {
    render(<OrganizeBar {...props()} selected={0} />);
    const bar = screen.getByRole("toolbar", { name: "Page tools" });
    for (const name of ["Rotate left", "Rotate right", "Delete pages"]) expect(within(bar).getByRole("button", { name })).toBeDisabled();
    expect(within(bar).queryByRole("button", { name: /Edit page/ })).not.toBeInTheDocument();
    expect(within(bar).queryByRole("button", { name: /Deselect/ })).not.toBeInTheDocument();
  });

  it("Undo and Redo, their own group at the left end, off when there is nothing to step to", async () => {
    const p = props();
    render(<OrganizeBar {...p} />);
    const bar = screen.getByRole("toolbar", { name: "Page tools" });
    const live = [...bar.children].filter((c) => !c.hasAttribute("aria-hidden"));
    expect(live.map((g) => within(g as HTMLElement).queryAllByRole("button").map((b) => b.getAttribute("aria-label")))).toEqual([
      ["Undo", "Redo"],
      ["Rotate left", "Rotate right", "Delete 3 pages"],
      [],
    ]);
    expect(live[1]).toHaveClass("ml-10");
    expect(within(bar).getByRole("button", { name: "Undo" })).toBeDisabled();
    await userEvent.click(within(bar).getByRole("button", { name: "Redo" }));
    expect(p.onRedo).toHaveBeenCalled();
  });

  it("the slider sets the thumbnail size", () => {
    const p = props();
    render(<OrganizeBar {...p} />);
    fireEvent.change(within(screen.getByRole("toolbar", { name: "Page tools" })).getByRole("slider", { name: "Thumbnail size" }), {
      target: { value: "300" },
    });
    expect(p.onThumbWidth).toHaveBeenCalledWith(300);
  });

  it("with no room, the slider folds into a Thumbnail size button", async () => {
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (this: HTMLElement) {
      return this.dataset.measure ? 300 : 0;
    });
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (this: HTMLElement) {
      return this.getAttribute("role") === "toolbar" ? 100 : 0;
    });
    render(<OrganizeBar {...props()} />);
    const bar = screen.getByRole("toolbar", { name: "Page tools" });
    expect(within(bar).queryByRole("slider")).not.toBeInTheDocument();
    await userEvent.click(within(bar).getByRole("button", { name: "Thumbnail size" }));
    expect(screen.getByRole("slider", { name: "Thumbnail size" })).toBeInTheDocument();
  });
});
