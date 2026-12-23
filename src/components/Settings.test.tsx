import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Settings, type SettingsProps, type UpdateView } from "./Settings";
import { tauriMock } from "../test/tauri";
import { loadAuthor } from "../lib/annotations";
import { PICKS_KEY } from "../hooks/use-theme-picks";
import { initInterfaceSize } from "../lib/interfaceSize";
import { DEFAULT_PREFS, type Prefs } from "../lib/prefs";

const props = (over: Partial<SettingsProps> = {}): SettingsProps => ({
  version: "0.4.0",
  prefs: DEFAULT_PREFS,
  onPrefs: vi.fn(),
  recentEnabled: true,
  onRecentEnabled: vi.fn(),
  recentCount: 2,
  onClearRecent: vi.fn(),
  homeSource: "recent",
  homeFolder: null,
  onHomeRecent: vi.fn(),
  onChooseHomeFolder: vi.fn(),
  autoUpdate: true,
  onAutoUpdate: vi.fn(),
  update: { state: "idle" },
  onCheckUpdate: vi.fn(),
  onDownloadUpdate: vi.fn(),
  onRestartToUpdate: vi.fn(),
  ...over,
});

const section = (name: string) => screen.getByRole("region", { name });
const nav = () => screen.getByRole("navigation", { name: "Settings sections" });
const current = () => within(nav()).getAllByRole("button").find((b) => b.getAttribute("aria-current") === "true");

afterEach(() => {
  document.documentElement.classList.remove("light");
});

describe("Settings", () => {
  it("Home shows: recent files or a folder", async () => {
    const p = props();
    const { rerender } = render(<Settings {...p} />);
    expect(screen.queryByRole("button", { name: "Choose…" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "A folder" }));
    // Asked for once the slider has finished its slide.
    await waitFor(() => expect(p.onChooseHomeFolder).toHaveBeenCalledTimes(1));
    const q = props({ homeSource: "folder", homeFolder: "Invoices" });
    rerender(<Settings {...q} />);
    expect(screen.getByText("Invoices")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Choose…" }));
    await waitFor(() => expect(q.onChooseHomeFolder).toHaveBeenCalledTimes(1));
    await userEvent.click(screen.getByRole("button", { name: "Recent files" }));
    expect(q.onHomeRecent).toHaveBeenCalledTimes(1);
  });

  it("Home shows: A folder shows picked while the folder dialog is open, and slides back if it's cancelled", async () => {
    let close!: () => void;
    const p = props({ onChooseHomeFolder: vi.fn(() => new Promise<void>((r) => (close = r))) });
    render(<Settings {...p} />);
    const folder = () => screen.getByRole("button", { name: "A folder" });
    expect(folder()).toHaveAttribute("aria-pressed", "false");
    await userEvent.click(folder());
    expect(folder()).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Recent files" })).toHaveAttribute("aria-pressed", "false");
    // The slider moved before the dialog was asked for.
    await waitFor(() => expect(p.onChooseHomeFolder).toHaveBeenCalledTimes(1));
    // Cancelled: nothing changed in the props, so it slides back to Recent files.
    await act(async () => close());
    expect(folder()).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("button", { name: "Recent files" })).toHaveAttribute("aria-pressed", "true");
  });

  it("lists the sections in the nav, General current, and stacks them in one column", () => {
    render(<Settings {...props()} />);
    expect(within(nav()).getAllByRole("button").map((b) => b.textContent)).toEqual([
      "General",
      "Documents",
      "Comments",
      "Appearance",
      "Shortcuts",
      "About",
    ]);
    expect(current()).toHaveTextContent("General");
    expect(current()).toHaveClass("bg-accent", "text-on-accent");
    for (const name of ["General", "Comments", "Appearance", "Shortcuts", "About"]) {
      expect(within(section(name)).getByRole("heading", { name })).toHaveClass("text-sm", "font-semibold");
    }
  });

  it("jumps to a section from the nav by scrolling the column alone, without a smooth scroll", async () => {
    render(<Settings {...props()} />);
    const main = screen.getByRole("main");
    vi.spyOn(main, "getBoundingClientRect").mockReturnValue({ top: 53 } as DOMRect);
    vi.spyOn(section("About"), "getBoundingClientRect").mockReturnValue({ top: 900 } as DOMRect);
    await userEvent.click(within(nav()).getByRole("button", { name: "About" }));
    expect(main.scrollTop).toBe(900 - 53 - 20);
    expect(current()).toHaveTextContent("About");
    // The scroll the jump causes keeps the mark where the jump put it.
    fireEvent.scroll(screen.getByRole("main"));
    expect(current()).toHaveTextContent("About");
  });

  it("Commands › Settings: … opens at that section, and jumps again on each new request", () => {
    const { rerender } = render(<Settings {...props({ jump: { page: "comments", n: 1 } })} />);
    expect(current()).toHaveTextContent("Comments");
    rerender(<Settings {...props({ jump: { page: "about", n: 2 } })} />);
    expect(current()).toHaveTextContent("About");
    // No request: it stays where it is.
    rerender(<Settings {...props({ jump: null })} />);
    expect(current()).toHaveTextContent("About");
  });

  it("marks the section in view while scrolling", () => {
    render(<Settings {...props()} />);
    const main = screen.getByRole("main");
    const tops: Record<string, number> = { General: -400, Comments: -200, Appearance: 30, Shortcuts: 600, About: 1400 };
    for (const [name, top] of Object.entries(tops)) {
      vi.spyOn(section(name), "getBoundingClientRect").mockReturnValue({ top } as DOMRect);
    }
    vi.spyOn(main, "getBoundingClientRect").mockReturnValue({ top: 0 } as DOMRect);
    Object.defineProperty(main, "scrollHeight", { value: 3000, configurable: true });
    Object.defineProperty(main, "clientHeight", { value: 500, configurable: true });
    fireEvent.pointerDown(main); // a press hands the mark back to the scroll position
    main.scrollTop = 600;
    fireEvent.scroll(main);
    expect(current()).toHaveTextContent("Appearance");
    // Scrolled to the bottom: the last section, however short.
    main.scrollTop = 2500;
    fireEvent.scroll(main);
    expect(current()).toHaveTextContent("About");
  });

  it("General toggles call back", async () => {
    const p = props({ prefs: { ...DEFAULT_PREFS, sanitize: false } });
    render(<Settings {...p} />);
    const sanitize = screen.getByRole("switch", { name: "Sanitize on save" });
    expect(sanitize).toHaveAttribute("aria-checked", "false");
    expect(screen.getByText("Removes scripts, media, attachments and unsafe links from saved files")).toBeInTheDocument();
    await userEvent.click(sanitize);
    expect(p.onPrefs).toHaveBeenCalledWith({ sanitize: true });
    await userEvent.click(screen.getByRole("switch", { name: "Remember recent files" }));
    expect(p.onRecentEnabled).toHaveBeenCalledWith(false);
    expect(screen.getByText("The Open menu shows the last files you opened")).toBeInTheDocument();
  });

  it("General: clear the recent list and choose what opens at launch", async () => {
    const p = props();
    const { rerender } = render(<Settings {...p} />);
    const box = section("General");
    expect(within(box).getByText("2 files on the list")).toBeInTheDocument();
    await userEvent.click(within(box).getByRole("button", { name: "Clear list" }));
    expect(p.onClearRecent).toHaveBeenCalledTimes(1);
    await userEvent.click(within(box).getByRole("button", { name: "Last file" }));
    expect(p.onPrefs).toHaveBeenCalledWith({ startup: "last" });

    rerender(<Settings {...props({ recentCount: 1 })} />);
    expect(within(box).getByText("1 file on the list")).toBeInTheDocument();
    rerender(<Settings {...props({ recentCount: 0 })} />);
    expect(within(box).getByText("The list is empty")).toBeInTheDocument();
    expect(within(box).getByRole("button", { name: "Clear list" })).toBeDisabled();

    // Recent files off: no list row, and Last file can't be picked (Home shows as picked).
    const off = props({ recentEnabled: false, prefs: { ...DEFAULT_PREFS, startup: "last" } });
    rerender(<Settings {...off} />);
    expect(within(box).queryByRole("button", { name: "Clear list" })).toBeNull();
    expect(within(box).getByText("Opening the last file needs recent files on")).toBeInTheDocument();
    await userEvent.click(within(box).getByRole("button", { name: "Last file" }));
    expect(off.onPrefs).not.toHaveBeenCalled();
  });

  it("Documents: the tab, the view and the zoom a file opens with", async () => {
    const p = props();
    render(<Settings {...p} />);
    const box = section("Documents");
    const picks: [string, Partial<Prefs>][] = [
      ["Replace tab", { openIn: "replace" }],
      ["Organize", { openView: "grid" }],
      ["Edit", { openView: "edit" }],
      ["Fit page", { zoom: "page" }],
      ["100%", { zoom: "actual" }],
    ];
    for (const [name, change] of picks) {
      await userEvent.click(within(box).getByRole("button", { name }));
      expect(p.onPrefs).toHaveBeenLastCalledWith(change);
    }
  });

  it("Comments signs new comments with the saved author name", async () => {
    localStorage.setItem("novapdf.author", "Ada");
    render(<Settings {...props()} />);
    const field = within(section("Comments")).getByRole("textbox", { name: "Sign new comments" });
    expect(field).toHaveValue("Ada");
    expect(field).toHaveAttribute("placeholder", "Your name");
    await userEvent.clear(field);
    await userEvent.type(field, "Grace");
    expect(field).toHaveValue("Grace");
    expect(loadAuthor()).toBe("Grace");
  });

  describe("Appearance", () => {
    it("hides the theme button and offers Choose theme instead, with a Reset", async () => {
      render(<Settings {...props()} />);
      const box = section("Appearance");
      expect(within(box).queryByText("Choose theme")).toBeNull();
      await userEvent.click(within(box).getByRole("switch", { name: "Show theme button" }));
      expect(localStorage.getItem("novapdf.showThemeButton")).toBe("false");
      expect(within(box).getByText("Choose theme")).toBeInTheDocument();
      await userEvent.click(within(box).getByRole("button", { name: "Light" }));
      expect(document.documentElement).toHaveClass("light");
      expect(within(box).getByText("Choose light base")).toBeInTheDocument();
      await userEvent.click(within(box).getByRole("button", { name: "Reset theme button" }));
      expect(within(box).queryByText("Choose theme")).toBeNull();
    });

    it("shows the dark base in dark mode, the light base in light mode", () => {
      const { unmount } = render(<Settings {...props()} />);
      expect(within(section("Appearance")).getByText("Choose dark base")).toBeInTheDocument();
      expect(within(section("Appearance")).getByText("Tints the window in dark mode")).toBeInTheDocument();
      unmount();
      document.documentElement.classList.add("light");
      render(<Settings {...props()} />);
      expect(within(section("Appearance")).getByText("Choose light base")).toBeInTheDocument();
    });

    it("saves an accent pick and resets it", async () => {
      render(<Settings {...props()} />);
      const box = section("Appearance");
      expect(within(box).queryByRole("button", { name: "Reset accent" })).toBeNull();
      await userEvent.click(within(box).getByRole("button", { name: "Blue accent" }));
      expect(JSON.parse(localStorage.getItem(PICKS_KEY)!)).toMatchObject({ accent: "#2563eb" });
      await userEvent.click(within(box).getByRole("button", { name: "Reset accent" }));
      expect(JSON.parse(localStorage.getItem(PICKS_KEY)!)).toMatchObject({ accent: null });
    });

    it("saves a base pick and resets it", async () => {
      render(<Settings {...props()} />);
      const box = section("Appearance");
      await userEvent.click(within(box).getByRole("button", { name: "Green dark base" }));
      expect(JSON.parse(localStorage.getItem(PICKS_KEY)!)).toMatchObject({ darkBase: "#111d12" });
      await userEvent.click(within(box).getByRole("button", { name: "Reset dark base" }));
      expect(JSON.parse(localStorage.getItem(PICKS_KEY)!)).toMatchObject({ darkBase: null });
    });

    it("previews a Custom drag once a frame and saves on release", async () => {
      vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
      const frames: FrameRequestCallback[] = [];
      vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => frames.push(cb));
      const cancel = vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
      const { unmount } = render(<Settings {...props()} />);
      const box = section("Appearance");
      await userEvent.click(within(box).getByRole("button", { name: "Custom accent" }));
      const field = within(box).getByLabelText("Strength and brightness");
      vi.spyOn(field, "getBoundingClientRect").mockReturnValue({ left: 0, top: 0, width: 200, height: 120 } as DOMRect);
      fireEvent.pointerDown(field, { clientX: 100, clientY: 60, pointerId: 1 });
      fireEvent.pointerMove(field, { clientX: 120, clientY: 60, buttons: 1 });
      expect(cancel).toHaveBeenCalled(); // the second move replaces the first frame
      act(() => frames.at(-1)!(0));
      expect(localStorage.getItem("novapdf.themeCss")).toContain("--color-accent");
      fireEvent.pointerMove(field, { clientX: 130, clientY: 60, buttons: 1 });
      fireEvent.pointerUp(field, { clientX: 130, clientY: 60 });
      expect(JSON.parse(localStorage.getItem(PICKS_KEY)!).accent).toMatch(/^#[0-9a-f]{6}$/);
      fireEvent.pointerDown(field, { clientX: 10, clientY: 10, pointerId: 1 });
      unmount(); // a frame still waiting is dropped
      expect(cancel.mock.calls.length).toBeGreaterThanOrEqual(3);
    });

    it("sets the interface size and resets it", async () => {
      tauriMock.handle("interface_size_set", (a) => a.factor);
      tauriMock.handle("interface_size_get", () => 1);
      initInterfaceSize();
      render(<Settings {...props()} />);
      const box = section("Appearance");
      expect(within(box).getByText("Makes text, icons and controls larger")).toBeInTheDocument();
      expect(within(box).getByRole("button", { name: "100%" })).toHaveAttribute("aria-pressed", "true");
      await userEvent.click(within(box).getByRole("button", { name: "125%" }));
      expect(tauriMock.calls("interface_size_set")).toEqual([{ factor: 1.25 }]);
      expect(await within(box).findByRole("button", { name: "Reset interface size" })).toBeInTheDocument();
      expect(within(box).getByRole("button", { name: "125%" })).toHaveAttribute("aria-pressed", "true");
      await userEvent.click(within(box).getByRole("button", { name: "Reset interface size" }));
      expect(tauriMock.calls("interface_size_set").at(-1)).toEqual({ factor: 1 });
      await vi.waitFor(() => expect(within(box).queryByRole("button", { name: "Reset interface size" })).toBeNull());
    });
  });

  it("Shortcuts lists the fixed keys as caps, grouped", () => {
    render(<Settings {...props()} />);
    const box = section("Shortcuts");
    for (const g of ["Files", "Views", "Pages", "Comments", "Edit"]) expect(within(box).getByText(g)).toBeInTheDocument();
    const row = within(box).getByText("Merge PDFs").closest("div.min-h-\\[50px\\]") as HTMLElement;
    expect([...row.querySelectorAll("kbd")].map((k) => k.textContent)).toEqual(["Ctrl", "Shift", "O"]);
    expect(within(row).getByText("Ctrl+Shift+O")).toHaveClass("sr-only");
    const redo = within(box).getByText("Redo").closest("div.min-h-\\[50px\\]") as HTMLElement;
    expect(within(redo).getByText("Ctrl+Y or Ctrl+Shift+Z")).toBeInTheDocument();
  });

  describe("the web version", () => {
    afterEach(() => vi.unstubAllEnvs());

    it("About has the version and the privacy line, and no updates", () => {
      vi.stubEnv("VITE_PLATFORM", "web");
      render(<Settings {...props()} />);
      const box = section("About");
      expect(within(box).getByText("Version 0.4.0")).toBeInTheDocument();
      expect(within(box).getByText("Files stay on this device. Nothing is uploaded.")).toBeInTheDocument();
      expect(within(box).queryByRole("button", { name: "Check for updates" })).toBeNull();
      expect(within(box).queryByRole("switch", { name: "Auto-update NovaQuire" })).toBeNull();
    });

    it("Appearance has no interface size: the browser zooms", () => {
      vi.stubEnv("VITE_PLATFORM", "web");
      render(<Settings {...props()} />);
      expect(within(section("Appearance")).queryByText("Choose interface size")).toBeNull();
      expect(within(section("Appearance")).getByText("Choose accent")).toBeInTheDocument();
    });
  });

  describe("About", () => {
    const about = (update: UpdateView, over: Partial<SettingsProps> = {}) => {
      const p = props({ update, ...over });
      const r = render(<Settings {...p} />);
      return { p, box: section("About"), ...r };
    };

    it("shows the version, the privacy line and the auto-update toggle", async () => {
      const { p, box } = about({ state: "idle" });
      expect(within(box).getByText("Version 0.4.0")).toBeInTheDocument();
      expect(within(box).getByText("Files stay on this computer.")).toBeInTheDocument();
      expect(within(box).getByText("Downloads updates and installs them when NovaQuire quits")).toBeInTheDocument();
      await userEvent.click(within(box).getByRole("switch", { name: "Auto-update NovaQuire" }));
      expect(p.onAutoUpdate).toHaveBeenCalledWith(false);
      await userEvent.click(within(box).getByRole("button", { name: "Check for updates" }));
      expect(p.onCheckUpdate).toHaveBeenCalled();
      expect(within(box).queryByRole("button", { name: "Update" })).toBeNull();
      expect(within(box).queryByRole("button", { name: "Restart" })).toBeNull();
    });

    it.each<[UpdateView, string]>([
      [{ state: "checking" }, "Checking…"],
      [{ state: "unsupported" }, "This build can't update itself"],
      [{ state: "available", version: "0.4.0" }, "Version 0.4.0 is available"],
      [{ state: "downloading", version: "0.4.0" }, "Downloading…"],
      [{ state: "downloaded", version: "0.4.0" }, "Version 0.4.0 is ready to install"],
      [{ state: "installing", version: "0.4.0" }, "Installing…"],
    ])("describes %o", (update, text) => {
      const { box } = about(update);
      expect(within(box).getByText(text)).toBeInTheDocument();
    });

    it("says up to date with a check", () => {
      const { box } = about({ state: "current" });
      const line = within(box).getByText("NovaQuire is up to date");
      expect(line.querySelector("svg")).toHaveClass("text-success-text", "text-[14px]");
    });

    it("shows a failure in danger-text", () => {
      const { box } = about({ state: "error", message: "Couldn't check for updates" });
      expect(within(box).getByText("Couldn't check for updates")).toHaveClass("text-danger-text");
    });

    it("offers Update with the dot while a version is available, and the dot on About", async () => {
      const { p, box } = about({ state: "available", version: "0.4.0" });
      const update = within(box).getByRole("button", { name: "Update" });
      expect(update.querySelector(".bg-accent.rounded-full")).not.toBeNull();
      expect(within(nav()).getByRole("button", { name: "About" }).querySelector(".rounded-full")).not.toBeNull();
      await userEvent.click(update);
      expect(p.onDownloadUpdate).toHaveBeenCalled();
    });

    it("disables Check and Update while downloading", () => {
      const { box } = about({ state: "downloading", version: "0.4.0" });
      expect(within(box).getByRole("button", { name: "Check for updates" })).toBeDisabled();
      const update = within(box).getByRole("button", { name: "Update" });
      expect(update).toBeDisabled();
      expect(update.querySelector(".rounded-full")).toBeNull();
    });

    it("offers Restart once downloaded", async () => {
      const { p, box } = about({ state: "downloaded", version: "0.4.0" });
      expect(within(box).queryByRole("button", { name: "Update" })).toBeNull();
      await userEvent.click(within(box).getByRole("button", { name: "Restart" }));
      expect(p.onRestartToUpdate).toHaveBeenCalled();
    });

    it("disables Restart while installing", () => {
      const { box } = about({ state: "installing", version: "0.4.0" });
      expect(within(box).getByRole("button", { name: "Restart" })).toBeDisabled();
    });
  });
});
