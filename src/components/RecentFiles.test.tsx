import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { OpenButton } from "./RecentFiles";
import type { RecentItem, RecentView } from "../lib/types";

const item = (id: number, fileName: string, folder = "/Users/me/Documents"): RecentItem => ({ id, fileName, folder, openedAt: Date.now() });
const actions = () => ({ onOpen: vi.fn(), onOpenRecent: vi.fn(), onRemoveRecent: vi.fn(), onClearRecent: vi.fn() });

/** The Open button over a list that Remove and Clear really change. */
function Harness(props: { items: RecentItem[]; a: ReturnType<typeof actions> }) {
  const [recent, setRecent] = useState<RecentView>({ enabled: true, items: props.items });
  return (
    <OpenButton
      recent={recent}
      onOpen={props.a.onOpen}
      onOpenRecent={props.a.onOpenRecent}
      onRemoveRecent={(id) => {
        props.a.onRemoveRecent(id);
        setRecent((r) => ({ ...r, items: r.items.filter((x) => x.id !== id) }));
      }}
      onClearRecent={() => {
        props.a.onClearRecent();
        setRecent((r) => ({ ...r, items: [] }));
      }}
    />
  );
}

const chevron = () => screen.getByRole("button", { name: "Recent files" });
const menu = () => screen.queryByRole("menu", { name: "Recent files" });
const rows = () => within(menu()!).getAllByRole("menuitem");

describe("OpenButton", () => {
  it("Open and the chevron are one group; the chevron opens the recent files", async () => {
    const a = actions();
    render(<Harness items={[item(4, "report.pdf"), item(2, "old.pdf", "/Users/me/Taxes")]} a={a} />);
    const group = screen.getByRole("group", { name: "Open" });
    await userEvent.click(within(group).getByRole("button", { name: "Open" }));
    expect(a.onOpen).toHaveBeenCalledTimes(1);
    expect(chevron()).toHaveAttribute("data-tip", "Recent files");
    expect(chevron()).toHaveAttribute("aria-expanded", "false");

    await userEvent.click(chevron());
    expect(chevron()).toHaveAttribute("aria-expanded", "true");
    // No tooltip while open; the on strip shows instead.
    expect(chevron()).not.toHaveAttribute("data-tip");
    expect(chevron().querySelector(".bg-accent")).not.toBeNull();
    expect(rows().map((r) => r.textContent)).toEqual(["report.pdf/Users/me/Documents", "old.pdf/Users/me/Taxes", "Clear list"]);
    expect(within(menu()!).getByRole("separator")).toBeInTheDocument();
    // The first entry has focus, so the keyboard works at once.
    expect(rows()[0]).toHaveFocus();

    await userEvent.click(rows()[1]);
    expect(a.onOpenRecent).toHaveBeenCalledWith(2);
    expect(menu()).not.toBeInTheDocument();

    // A second click on the chevron closes it again.
    await userEvent.click(chevron());
    await userEvent.click(chevron());
    expect(menu()).not.toBeInTheDocument();
  });

  it("the × under the pointer takes an entry off; Clear list empties it", async () => {
    const a = actions();
    render(<Harness items={[item(1, "a.pdf"), item(2, "b.pdf")]} a={a} />);
    await userEvent.click(chevron());
    const remove = screen.getByRole("button", { name: "Remove a.pdf from the list" });
    expect(remove).toHaveClass("invisible", "group-hover:visible");
    expect(remove).toHaveAttribute("tabindex", "-1");
    await userEvent.click(remove);
    expect(a.onRemoveRecent).toHaveBeenCalledWith(1);
    expect(a.onOpenRecent).not.toHaveBeenCalled();
    expect(rows().map((r) => r.textContent)).toEqual(["b.pdf/Users/me/Documents", "Clear list"]);

    await userEvent.click(within(menu()!).getByRole("menuitem", { name: "Clear list" }));
    expect(a.onClearRecent).toHaveBeenCalled();
    expect(menu()).not.toBeInTheDocument();
    await userEvent.click(chevron());
    expect(within(menu()!).getByRole("menuitem", { name: "No recent files" })).toBeDisabled();
    expect(within(menu()!).queryByRole("menuitem", { name: "Clear list" })).not.toBeInTheDocument();
  });

  it("arrow keys, Home and End move; Enter opens; Delete removes; Esc and Tab go back to the chevron", async () => {
    const a = actions();
    render(<Harness items={[item(1, "a.pdf"), item(2, "b.pdf"), item(3, "c.pdf")]} a={a} />);
    await userEvent.click(chevron());
    const key = (k: string) => fireEvent.keyDown(document.activeElement!, { key: k });
    key("ArrowDown");
    expect(rows()[1]).toHaveFocus();
    key("ArrowUp");
    key("ArrowUp");
    // Round the end to Clear list.
    expect(rows()[3]).toHaveTextContent("Clear list");
    expect(rows()[3]).toHaveFocus();
    key("Home");
    expect(rows()[0]).toHaveFocus();
    key("End");
    expect(rows()[3]).toHaveFocus();
    // Delete on Clear list does nothing.
    key("Delete");
    expect(a.onRemoveRecent).not.toHaveBeenCalled();
    key("Home");
    key("ArrowDown");
    // Delete takes b.pdf off and focus moves to the entry now in its place.
    key("Delete");
    expect(a.onRemoveRecent).toHaveBeenCalledWith(2);
    expect(rows()[1]).toHaveTextContent("c.pdf");
    expect(rows()[1]).toHaveFocus();
    // The last entry: focus stays on the last one left.
    key("Backspace");
    expect(rows()[0]).toHaveFocus();
    key("Backspace");
    expect(within(menu()!).getByRole("menuitem", { name: "No recent files" })).toBeInTheDocument();
    expect(chevron()).toHaveFocus();

    await userEvent.click(chevron());
    await userEvent.click(chevron());
    expect(within(menu()!).getByRole("menuitem", { name: "No recent files" })).toBeInTheDocument();
    // Nothing to move to in an empty menu.
    key("ArrowDown");
    act(() => {
      fireEvent.keyDown(window, { key: "Escape" });
    });
    expect(menu()).not.toBeInTheDocument();
    expect(chevron()).toHaveFocus();
  });

  it("Enter on an entry opens it, Tab closes the menu", async () => {
    const a = actions();
    render(<Harness items={[item(1, "a.pdf")]} a={a} />);
    await userEvent.click(chevron());
    await userEvent.keyboard("{Enter}");
    expect(a.onOpenRecent).toHaveBeenCalledWith(1);
    await userEvent.click(chevron());
    fireEvent.keyDown(document.activeElement!, { key: "Tab" });
    expect(menu()).not.toBeInTheDocument();
    expect(chevron()).toHaveFocus();
    // Any other key leaves the menu as it is.
    await userEvent.click(chevron());
    fireEvent.keyDown(document.activeElement!, { key: "x" });
    expect(menu()).toBeInTheDocument();
  });

  it("with the list turned off, or not loaded yet, Open stands alone", async () => {
    const a = actions();
    const { rerender } = render(<OpenButton recent={{ enabled: false, items: [] }} {...a} />);
    expect(screen.queryByRole("group", { name: "Open" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Recent files" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Open" }));
    expect(a.onOpen).toHaveBeenCalled();
    rerender(<OpenButton recent={null} {...a} />);
    expect(screen.queryByRole("button", { name: "Recent files" })).not.toBeInTheDocument();
  });

  it("shows at most 10", async () => {
    const many = Array.from({ length: 12 }, (_, i) => item(i + 1, `f${i + 1}.pdf`));
    render(<OpenButton recent={{ enabled: true, items: many }} {...actions()} />);
    await userEvent.click(chevron());
    expect(within(menu()!).getAllByRole("menuitem")).toHaveLength(11);
  });
});
