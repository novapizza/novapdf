import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TopBar, fitCommands } from "./TopBar";
import { APP_NAME } from "../lib/brand";

const props = () => ({
  view: "read" as "read" | "edit" | "grid",
  hasTab: true,
  onNavigate: vi.fn(),
  onOpen: vi.fn(),
  recent: { enabled: true, items: [] },
  onOpenRecent: vi.fn(),
  onRemoveRecent: vi.fn(),
  onClearRecent: vi.fn(),
  onSave: vi.fn(),
  saveDisabled: false,
  onPrint: vi.fn(),
  printDisabled: false,
  unsaved: false,
  onCommands: vi.fn(),
  theme: "dark" as const,
  onToggleTheme: vi.fn(),
  showThemeButton: true,
  settingsOpen: false,
  onSettings: vi.fn(),
  updateDot: false,
});

describe("TopBar", () => {
  it("the name, Commands, the view switch and the page's buttons", async () => {
    const p = props();
    render(<TopBar {...p} />);
    expect(screen.getByText(APP_NAME)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Commands" }));
    expect(p.onCommands).toHaveBeenCalled();
    const view = screen.getByRole("group", { name: "View" });
    // Three icon segments: the document in Read or Edit, and Organize.
    expect(within(view).getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual(["Read", "Edit", "Organize"]);
    expect(within(view).getByRole("button", { name: "Read" })).toHaveAttribute("aria-pressed", "true");
    expect(view).not.toHaveTextContent(/\w/);
    await userEvent.click(within(view).getByRole("button", { name: "Edit" }));
    expect(p.onNavigate).toHaveBeenCalledWith("edit");
    await userEvent.click(within(view).getByRole("button", { name: "Organize" }));
    expect(p.onNavigate).toHaveBeenCalledWith("grid");
    // Undo and Redo live in the floating bars now.
    expect(screen.queryByRole("button", { name: "Undo" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Redo" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Open" }));
    expect(p.onOpen).toHaveBeenCalled();
    // Open and its recent files chevron are one group (RecentFiles.test.tsx has the menu).
    expect(within(screen.getByRole("group", { name: "Open" })).getByRole("button", { name: "Recent files" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Save as…" }));
    expect(p.onSave).toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Save as…" })).toHaveAttribute("data-tip", expect.stringMatching(/^Save as… \(/));
    await userEvent.click(screen.getByRole("button", { name: "Print" }));
    expect(p.onPrint).toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Print" })).toHaveAttribute("data-tip", expect.stringMatching(/^Print \(/));
  });

  it("Print is off while it can't run", () => {
    render(<TopBar {...props()} printDisabled />);
    expect(screen.getByRole("button", { name: "Print" })).toBeDisabled();
  });

  it("Save is the accent button only while the document has unsaved changes", () => {
    const { rerender } = render(<TopBar {...props()} />);
    const save = () => screen.getByRole("button", { name: "Save as…" });
    expect(save()).not.toHaveClass("enabled:bg-accent");
    expect(save()).toHaveClass("bg-elevated");
    rerender(<TopBar {...props()} unsaved />);
    expect(save()).toHaveClass("enabled:bg-accent");
    rerender(<TopBar {...props()} saveDisabled />);
    expect(save()).toBeDisabled();
    expect(save()).not.toHaveClass("enabled:bg-accent");
  });

  it("no view switch without a document; theme and settings", async () => {
    const p = props();
    const { rerender } = render(<TopBar {...p} hasTab={false} />);
    expect(screen.queryByRole("group", { name: "View" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Switch to light theme" }));
    expect(p.onToggleTheme).toHaveBeenCalled();
    rerender(<TopBar {...p} theme="light" />);
    expect(screen.getByRole("button", { name: "Switch to dark theme" })).toBeInTheDocument();
    rerender(<TopBar {...p} showThemeButton={false} />);
    expect(screen.queryByRole("button", { name: /theme/ })).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Settings" }));
    expect(p.onSettings).toHaveBeenCalled();
    expect(screen.queryByRole("img", { name: "Update downloaded" })).not.toBeInTheDocument();
    rerender(<TopBar {...p} settingsOpen updateDot />);
    const gear = screen.getByRole("button", { name: "Close settings" });
    expect(gear).toHaveAttribute("aria-pressed", "true");
    expect(gear).toHaveAttribute("data-tip", "Close");
    expect(within(gear).getByRole("img", { name: "Update downloaded" })).toBeInTheDocument();
    // Settings has no views to switch.
    expect(screen.queryByRole("group", { name: "View" })).not.toBeInTheDocument();
  });

  it("folds Commands to an icon button when the bar measures short", () => {
    const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const w = this.tagName === "HEADER" ? 700 : 150;
      return { left: 0, top: 0, width: w, height: 32, right: w, bottom: 32, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
    });
    try {
      render(<TopBar {...props()} />);
      expect(screen.getByRole("button", { name: "Commands" })).toHaveAttribute("data-tip", expect.stringMatching(/^Commands/));
    } finally {
      rect.mockRestore();
    }
  });
});

describe("fitCommands", () => {
  const m = { barLeft: 0, barWidth: 1200, midLeft: 200, midWidth: 500, nameWidth: 100, nameShown: true };
  it("a field up to 440px, centred on the window where it can be", () => {
    // Centred would need 180px; the room leaves 60.
    expect(fitCommands(m)).toEqual({ mode: "field", width: 440, margin: 60 });
    expect(fitCommands({ ...m, midLeft: 100, midWidth: 800 })).toEqual({ mode: "field", width: 440, margin: 280 });
    expect(fitCommands({ ...m, midWidth: 250 }).width).toBe(250);
  });
  it("an icon below 200px, then without the name", () => {
    expect(fitCommands({ ...m, midWidth: 150 }).mode).toBe("icon");
    expect(fitCommands({ ...m, midWidth: 20 }).mode).toBe("bare");
    // The name hidden: the room counts as if it came back.
    expect(fitCommands({ ...m, midWidth: 140, nameShown: false })).toMatchObject({ mode: "bare", width: 32 });
    expect(fitCommands({ ...m, midWidth: 400, nameShown: false })).toMatchObject({ mode: "field" });
    expect(fitCommands({ ...m, midWidth: 200, nameShown: false })).toMatchObject({ mode: "icon" });
  });
});
