import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { type Command, CommandPalette } from "./CommandPalette";

const cmds = (): Command[] => [
  { id: "off", title: "Redact content", description: "Needs a document", icon: "eraser" },
  { id: "open", title: "Open PDF", description: "Replace the workspace", icon: "open", shortcut: "Mod+O", run: vi.fn() },
  { id: "save", title: "Save as new PDF", description: "Write a new file", icon: "save", shortcut: "Mod+S", run: vi.fn() },
  { id: "wm", title: "Watermark Studio", description: "Text stamp", icon: "stamp", run: vi.fn() },
];

const options = () => screen.getAllByRole("option");

describe("CommandPalette", () => {
  it("lists only commands that can run now, and focuses the search field", () => {
    const { container } = render(<CommandPalette commands={cmds()} onClose={vi.fn()} />);
    expect(options().map((o) => o.textContent)).toEqual([
      expect.stringContaining("Open PDF"),
      expect.stringContaining("Save as new PDF"),
      expect.stringContaining("Watermark Studio"),
    ]);
    expect(screen.queryByText("Redact content")).toBeNull();
    expect(options()[0]).toHaveClass("bg-elevated-hover", "text-fg"); // keyboard highlight
    expect(options()[1]).toHaveClass("text-fg-secondary");
    const field = screen.getByRole("textbox", { name: "Search commands" });
    expect(field).toHaveFocus();
    expect(field).toHaveClass("query");
    expect(field).toHaveAttribute("placeholder", "Commands");
    expect(container.querySelector(".modal-backdrop")).toHaveClass("bg-scrim");
    expect(screen.getByRole("dialog", { name: "Command palette" })).toBeInTheDocument();
  });

  it("shows the description after the title and as the row's description", () => {
    render(<CommandPalette commands={cmds()} onClose={vi.fn()} />);
    expect(options()[0]).toHaveAttribute("aria-description", "Replace the workspace");
    expect(within(options()[0]).getByText("Replace the workspace")).toHaveClass("text-[10px]");
  });

  it("a command without a description shows its title alone, still found by its title", async () => {
    const plain: Command = { id: "undo", title: "Undo", icon: "undo", run: vi.fn() };
    render(<CommandPalette commands={[...cmds(), plain]} onClose={vi.fn()} />);
    const row = options()[3];
    expect(row).not.toHaveAttribute("aria-description");
    // The title's span is the only text: no empty description span left to hold a gap.
    expect(row.querySelectorAll("span.leading-7")).toHaveLength(1);
    await userEvent.type(screen.getByRole("textbox"), "undo");
    expect(options().map((o) => o.textContent)).toEqual(["Undo"]);
  });

  it("shows shortcuts as key caps", () => {
    render(<CommandPalette commands={cmds()} onClose={vi.fn()} />);
    const caps = [...options()[0].querySelectorAll("kbd")].map((k) => k.textContent);
    expect(caps).toEqual(["Ctrl", "O"]);
    expect(options()[2].querySelector("kbd")).toBeNull();
  });

  it("filters by title or description", async () => {
    render(<CommandPalette commands={cmds()} onClose={vi.fn()} />);
    await userEvent.type(screen.getByRole("textbox"), "new pdf");
    expect(options()).toHaveLength(1);
    expect(options()[0]).toHaveTextContent("Save as new PDF");
    await userEvent.clear(screen.getByRole("textbox"));
    await userEvent.type(screen.getByRole("textbox"), "stamp");
    expect(options()[0]).toHaveTextContent("Watermark Studio"); // matched on description
    await userEvent.type(screen.getByRole("textbox"), "zzz");
    expect(screen.queryAllByRole("option")).toHaveLength(0);
    expect(screen.getByText("No commands found")).toHaveClass("text-xs", "font-medium", "text-fg-secondary");
  });

  it("navigates with arrows and runs with Enter, closing first", () => {
    const list = cmds();
    const onClose = vi.fn();
    render(<CommandPalette commands={list} onClose={onClose} />);
    const box = screen.getByRole("textbox");
    fireEvent.keyDown(box, { key: "ArrowDown" });
    fireEvent.keyDown(box, { key: "ArrowDown" });
    fireEvent.keyDown(box, { key: "ArrowDown" }); // clamps at the end
    fireEvent.keyDown(box, { key: "ArrowUp" });
    expect(options()[1]).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(box, { key: "Enter" });
    expect(onClose).toHaveBeenCalled();
    expect(list[2].run).toHaveBeenCalled();
  });

  it("ArrowUp stops at the first item", () => {
    render(<CommandPalette commands={cmds()} onClose={vi.fn()} />);
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "ArrowUp" });
    expect(options()[0]).toHaveAttribute("aria-selected", "true");
  });

  it("a search that only matches commands that can't run now finds nothing", async () => {
    render(<CommandPalette commands={cmds()} onClose={vi.fn()} />);
    await userEvent.type(screen.getByRole("textbox"), "redact");
    expect(screen.queryAllByRole("option")).toHaveLength(0);
    expect(screen.getByText("No commands found")).toBeInTheDocument();
  });

  it("browse-only rows show with no search, search-only rows only while searching; a search row fills the field", async () => {
    const extra: Command[] = [
      ...cmds(),
      { id: "deep", title: "Open recent: old.pdf", description: "", icon: "file", run: vi.fn(), when: "search" },
      { id: "more", title: "More recent files", description: "", icon: "file", run: vi.fn(), when: "browse", search: "recent" },
    ];
    const onClose = vi.fn();
    render(<CommandPalette commands={extra} onClose={onClose} />);
    expect(screen.queryByText("Open recent: old.pdf")).toBeNull();
    await userEvent.click(screen.getByText("More recent files"));
    expect(onClose).not.toHaveBeenCalled();
    expect(extra[5].run).not.toHaveBeenCalled();
    expect(screen.getByRole("textbox")).toHaveValue("recent");
    expect(screen.getByText("Open recent: old.pdf")).toBeInTheDocument();
    expect(screen.queryByText("More recent files")).toBeNull();
  });

  it("runs on click and highlights on hover", async () => {
    const list = cmds();
    render(<CommandPalette commands={list} onClose={vi.fn()} />);
    fireEvent.mouseMove(screen.getByText("Save as new PDF"));
    expect(options()[1]).toHaveAttribute("aria-selected", "true");
    expect(options()[1]).toHaveClass("bg-elevated-hover");
    expect(options()[0]).not.toHaveClass("bg-elevated-hover");
    await userEvent.click(screen.getByText("Save as new PDF"));
    expect(list[2].run).toHaveBeenCalled();
  });

  it("closes on Escape, Mod+K and a backdrop click (not a click inside)", () => {
    const onClose = vi.fn();
    const { container } = render(<CommandPalette commands={cmds()} onClose={onClose} />);
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Escape" });
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "k", ctrlKey: true });
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "K", metaKey: true });
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "x" });
    fireEvent.mouseDown(screen.getByRole("dialog"));
    expect(onClose).toHaveBeenCalledTimes(3);
    fireEvent.mouseDown(container.querySelector(".modal-backdrop")!);
    expect(onClose).toHaveBeenCalledTimes(4);
  });
});
