import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TabBar } from "./TabBar";
import { tabsReducer, initialTabs } from "../state/tabs";
import { doc } from "../test/fixtures";

function setup() {
  const a = { ...doc(1, 2, "a.pdf"), protected: true };
  const b = doc(2, 1, "b.pdf");
  let s = tabsReducer(initialTabs, { type: "open", doc: a });
  s = tabsReducer(s, { type: "openMerged", docs: [b, doc(3, 1, "c.pdf")] });
  // b.pdf's tab gets a change, so it is unsaved.
  s = tabsReducer(s, { type: "edit", id: s.active!, action: { type: "rotate", ids: [s.tabs[1].history.present.pages[0].id], delta: 90 } });
  const docs = new Map([a, b].map((d) => [d.docId, d]));
  return { s, docs };
}

const handlers = () => ({ onActivate: vi.fn(), onClose: vi.fn(), onNew: vi.fn(), onHome: vi.fn(), homeShown: false, homeSource: "recent" as "recent" | "folder" });

describe("TabBar", () => {
  it("the tabs with their marks, and New tab", async () => {
    const { s, docs } = setup();
    const h = handlers();
    render(<TabBar tabs={s.tabs} activeId={s.active} docs={docs} {...h} />);
    const tabs = within(screen.getByRole("tablist", { name: "Open documents" })).getAllByRole("tab");
    expect(tabs.map((t) => t.querySelector(".name")!.textContent)).toEqual(["a.pdf", "b.pdf"]);
    expect(tabs[1]).toHaveClass("doc-tab", "active");
    expect(tabs[1]).toHaveAttribute("aria-selected", "true");
    expect(within(tabs[0]).getByRole("img", { name: "Protected" })).toBeInTheDocument();
    expect(tabs[1].querySelector(".count")).toHaveTextContent("+1");
    expect(within(tabs[1]).getByRole("img", { name: "Unsaved" })).toBeInTheDocument();
    expect(within(tabs[0]).queryByRole("img", { name: "Unsaved" })).not.toBeInTheDocument();

    await userEvent.click(tabs[0]);
    expect(h.onActivate).toHaveBeenCalledWith(s.tabs[0].id);
    fireEvent.keyDown(tabs[0], { key: "Enter" });
    expect(h.onActivate).toHaveBeenCalledTimes(2);
    // The ×'s press area reaches the tab's right edge (5px: the 4px padding and the
    // 1px edge) and its top and bottom, so leaving it rightwards leaves the tab.
    expect(screen.getByRole("button", { name: "Close b.pdf" })).toHaveClass("before:-right-[5px]", "before:-top-1", "before:-bottom-1");
    await userEvent.click(screen.getByRole("button", { name: "Close b.pdf" }));
    expect(h.onClose).toHaveBeenCalledWith(s.tabs[1].id);
    expect(h.onActivate).toHaveBeenCalledTimes(2); // the close doesn't also activate
    fireEvent(tabs[0], new MouseEvent("auxclick", { bubbles: true, button: 1 }));
    expect(h.onClose).toHaveBeenLastCalledWith(s.tabs[0].id);

    // Home comes first in the bar; the first tab ends where the sidebar does:
    // 246px in, after the bar's 10px padding, the 28px Home button and the 8px gap.
    const home = screen.getByRole("button", { name: "Home" });
    expect(home.parentElement!.firstElementChild).toBe(home);
    expect(home.compareDocumentPosition(tabs[0]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(tabs[0]).toHaveStyle({ maxWidth: "200px" });
    await userEvent.click(home);
    expect(h.onHome).toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Open in new tab" }));
    expect(h.onNew).toHaveBeenCalled();
  });

  it("the tab in front carries the on state, the others don't", () => {
    const { s, docs } = setup();
    render(<TabBar tabs={s.tabs} activeId={s.active} docs={docs} {...handlers()} />);
    const [back, front] = within(screen.getByRole("tablist")).getAllByRole("tab");
    expect(front).toHaveClass("text-fg");
    expect(front.querySelector(".bg-accent")).not.toBeNull();
    expect(back).toHaveClass("text-fg-secondary");
    expect(back.querySelector(".bg-accent")).toBeNull();
  });

  it("a name too long for its tab fades out instead of ending in an ellipsis, with the full name as its tooltip", () => {
    const { s, docs } = setup();
    // jsdom has no layout: a.pdf's name is wider than its box, b.pdf's fits.
    const width = (el: HTMLElement, scroll: boolean) => (el.textContent === "a.pdf" ? (scroll ? 300 : 198) : 40);
    const sw = vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockImplementation(function (this: HTMLElement) {
      return width(this, true);
    });
    const cw = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (this: HTMLElement) {
      return width(this, false);
    });
    render(<TabBar tabs={s.tabs} activeId={s.active} docs={docs} {...handlers()} />);
    const names = within(screen.getByRole("tablist")).getAllByRole("tab").map((t) => t.querySelector(".name")!);
    expect(names[0].className).toContain("mask-image");
    expect(names[1].className).not.toContain("mask-image");
    expect(names[0]).not.toHaveClass("truncate");
    // The faded one shows its full name in a tooltip; one that fits has none.
    const tabs = within(screen.getByRole("tablist")).getAllByRole("tab");
    expect(tabs[0]).toHaveAttribute("data-tip", "a.pdf");
    expect(tabs[1]).not.toHaveAttribute("data-tip");
    sw.mockRestore();
    cw.mockRestore();
  });

  it("a shadow on each side that has tabs scrolled out of view", () => {
    const { s, docs } = setup();
    let left = 0;
    const strip = (el: HTMLElement) => el.getAttribute("role") === "tablist";
    const spies = [
      vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockImplementation(function (this: HTMLElement) {
        return strip(this) ? 500 : 0;
      }),
      vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (this: HTMLElement) {
        return strip(this) ? 200 : 0;
      }),
      vi.spyOn(Element.prototype, "scrollLeft", "get").mockImplementation(() => left),
    ];
    const { container } = render(<TabBar tabs={s.tabs} activeId={s.active} docs={docs} {...handlers()} />);
    const shadows = () => [".tabs-clip-left", ".tabs-clip-right"].map((c) => container.querySelector(c) !== null);
    expect(shadows()).toEqual([false, true]);
    left = 150;
    fireEvent.scroll(screen.getByRole("tablist"));
    expect(shadows()).toEqual([true, true]);
    left = 300;
    fireEvent.scroll(screen.getByRole("tablist"));
    expect(shadows()).toEqual([true, false]);
    spies.forEach((sp) => sp.mockRestore());
  });

  it("while Home shows, the button has the on strip and the tab in front keeps aria-selected without it", () => {
    const { s, docs } = setup();
    render(<TabBar tabs={s.tabs} activeId={s.active} docs={docs} {...handlers()} homeShown />);
    const home = screen.getByRole("button", { name: "Home" });
    expect(home).toHaveAttribute("aria-pressed", "true");
    expect(home.querySelector(".bg-accent")).not.toBeNull();
    const front = within(screen.getByRole("tablist")).getAllByRole("tab")[1];
    expect(front).toHaveAttribute("aria-selected", "true");
    expect(front.querySelector(".bg-accent")).toBeNull();
  });

  it("the Home icon follows the source", () => {
    const { rerender } = render(<TabBar tabs={[]} activeId={null} docs={new Map()} {...handlers()} />);
    const home = screen.getByRole("button", { name: "Home" });
    expect(home).toHaveAttribute("aria-pressed", "false");
    expect(home.querySelector("svg")).toHaveClass("lucide-list-clock");
    rerender(<TabBar tabs={[]} activeId={null} docs={new Map()} {...handlers()} homeSource="folder" />);
    expect(screen.getByRole("button", { name: "Home" }).querySelector("svg")).toHaveClass("lucide-folder");
  });

  it("with no tabs: Home and New tab", () => {
    render(<TabBar tabs={[]} activeId={null} docs={new Map()} {...handlers()} />);
    expect(screen.queryByRole("tablist")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open in new tab" })).toBeInTheDocument();
  });
});
