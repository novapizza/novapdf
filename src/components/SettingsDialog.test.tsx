import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SettingsDialog, type SettingsDialogProps } from "./SettingsDialog";
import { DEFAULT_PREFS } from "../lib/prefs";
import { APP_NAME } from "../lib/brand";
import { tauriMock } from "../test/tauri";

const props = (extra: Partial<SettingsDialogProps> = {}): SettingsDialogProps => ({
  prefs: DEFAULT_PREFS,
  onPrefs: vi.fn(),
  theme: "system",
  onTheme: vi.fn(),
  recentEnabled: true,
  recentCount: 2,
  onRecentEnabled: vi.fn(),
  onClearRecent: vi.fn(),
  author: "",
  onAuthor: vi.fn(),
  autoUpdate: true,
  onAutoUpdate: vi.fn(),
  update: null,
  onCheckUpdates: vi.fn(),
  onInstallUpdate: vi.fn(),
  onClose: vi.fn(),
  ...extra,
});
const goTo = (name: string) =>
  userEvent.click(within(screen.getByRole("navigation", { name: "Settings pages" })).getByRole("button", { name }));
const choice = (group: string, option: string) =>
  within(screen.getByRole("radiogroup", { name: group })).getByRole("radio", { name: option });

describe("SettingsDialog", () => {
  it("General: startup, opening files, sanitize and the recent list", async () => {
    const p = props();
    render(<SettingsDialog {...p} />);
    expect(screen.getByRole("dialog", { name: "Settings" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /General/ })).toHaveAttribute("aria-current", "page");
    expect(choice("When the app starts", "Library")).toHaveAttribute("aria-checked", "true");
    await userEvent.click(choice("When the app starts", "Last file"));
    expect(p.onPrefs).toHaveBeenCalledWith({ startup: "last" });
    await userEvent.click(choice("Open files in", "Replace tab"));
    expect(p.onPrefs).toHaveBeenCalledWith({ openIn: "replace" });
    await userEvent.click(screen.getByRole("checkbox", { name: "Sanitize on save" }));
    expect(p.onPrefs).toHaveBeenCalledWith({ sanitize: false });
    await userEvent.click(screen.getByRole("checkbox", { name: "Remember recent files" }));
    expect(p.onRecentEnabled).toHaveBeenCalledWith(false);
    expect(screen.getByText("2 files on the list")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Clear list" }));
    expect(p.onClearRecent).toHaveBeenCalled();
  });

  it("General: with recent files off, the last file cannot be reopened and there is nothing to clear", () => {
    render(<SettingsDialog {...props({ recentEnabled: false, recentCount: 0 })} />);
    expect(choice("When the app starts", "Last file")).toBeDisabled();
    expect(screen.getByText(/needs Remember recent files/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Clear list" })).toBeDisabled();
    expect(screen.getByText("The list is empty")).toBeInTheDocument();
  });

  it("General: one recent file", () => {
    render(<SettingsDialog {...props({ recentCount: 1 })} />);
    expect(screen.getByText("1 file on the list")).toBeInTheDocument();
  });

  it("Viewing: theme, zoom, the view files open in, and thumbnails", async () => {
    const p = props();
    render(<SettingsDialog {...p} />);
    await goTo("Viewing");
    expect(choice("Theme", "System")).toHaveAttribute("aria-checked", "true");
    await userEvent.click(choice("Theme", "Dark"));
    expect(p.onTheme).toHaveBeenCalledWith("dark");
    await userEvent.click(choice("Default zoom", "Fit page"));
    expect(p.onPrefs).toHaveBeenCalledWith({ zoom: "page" });
    await userEvent.click(choice("Open documents in", "Organize"));
    expect(p.onPrefs).toHaveBeenCalledWith({ openView: "grid" });
    await userEvent.click(screen.getByRole("checkbox", { name: "Show page thumbnails" }));
    expect(p.onPrefs).toHaveBeenCalledWith({ showStrip: false });
  });

  it("Comments: the author name", async () => {
    const p = props();
    render(<SettingsDialog {...p} />);
    await goTo("Comments");
    fireEvent.change(screen.getByRole("textbox", { name: "Your name" }), { target: { value: "Linh" } });
    expect(p.onAuthor).toHaveBeenCalledWith("Linh");
  });

  it("Updates: version, check, automatic updates, and an update waiting", async () => {
    tauriMock.handle("plugin:app|version", () => "1.2.3");
    const p = props();
    const { rerender } = render(<SettingsDialog {...p} />);
    await goTo("Updates");
    expect(await screen.findByText("Version 1.2.3")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Check for updates" }));
    expect(p.onCheckUpdates).toHaveBeenCalled();
    await userEvent.click(screen.getByRole("checkbox", { name: "Automatic updates" }));
    expect(p.onAutoUpdate).toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Install" })).not.toBeInTheDocument();

    const update = { currentVersion: "1.2.3", configured: true, available: true, version: "1.3.0", notes: null, downloaded: false };
    rerender(<SettingsDialog {...p} update={update} />);
    expect(screen.getByText(`${APP_NAME} 1.3.0 is available`)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Install" }));
    expect(p.onInstallUpdate).toHaveBeenCalled();
    rerender(<SettingsDialog {...p} update={{ ...update, downloaded: true }} />);
    expect(screen.getByRole("button", { name: "Restart to install" })).toBeInTheDocument();
  });

  it("the version is left out when it cannot be read", async () => {
    render(<SettingsDialog {...props()} />);
    await goTo("Updates");
    expect(screen.getByText("Version unknown")).toBeInTheDocument();
  });

  it("closes with Esc, the close button and a click outside, but not a click inside", async () => {
    const p = props();
    render(<SettingsDialog {...p} />);
    const dialog = screen.getByRole("dialog", { name: "Settings" });
    fireEvent.keyDown(dialog, { key: "a" });
    fireEvent.mouseDown(dialog);
    expect(p.onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(p.onClose).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByRole("button", { name: "Close settings" }));
    expect(p.onClose).toHaveBeenCalledTimes(2);
    fireEvent.mouseDown(document.querySelector(".modal-backdrop")!);
    expect(p.onClose).toHaveBeenCalledTimes(3);
  });
});
