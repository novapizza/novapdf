import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import * as buttons from "./button-classes";
import * as menus from "./menu-classes";
import { BottomBar } from "./BottomBar";
import { CalloutArrow } from "./CalloutArrow";
import { Icon } from "./Icon";
import { Kbd } from "./Kbd";
import { MessageBox } from "./MessageBox";
import { OnStrip } from "./OnStrip";

describe("kit class strings", () => {
  it("every shared class is a non-empty Tailwind string with no motion or shadow", () => {
    for (const v of [...Object.values(buttons), ...Object.values(menus)]) {
      expect(typeof v).toBe("string");
      expect(v).not.toMatch(/transition|animate-|shadow|opacity/);
    }
    expect(buttons.ACCENT_BUTTON).toContain("bg-accent");
    expect(menus.MENU_ROW).toContain("h-7");
  });
});

describe("small kit parts", () => {
  it("BottomBar shows the sign-off", () => {
    render(<BottomBar />);
    expect(screen.getByText("Made with love by devs in Hanoi and a pixel pusher in Berlin")).toBeInTheDocument();
  });

  it("CalloutArrow points up or down", () => {
    const { container, rerender } = render(<CalloutArrow side="top" centre={20} className="x" />);
    const svg = container.querySelector("svg")!;
    expect(svg).toHaveClass("x");
    expect(svg.style.left).toBe("12px");
    expect(svg.style.bottom).toBe("calc(100% - 1px)");
    rerender(<CalloutArrow side="bottom" centre={20} />);
    expect(container.querySelector("svg")!.style.top).toBe("calc(100% - 1px)");
  });

  it("Icon is decoration unless titled", () => {
    const { container, rerender } = render(<Icon name="search" className="text-[16px]" />);
    expect(container.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
    rerender(<Icon name="dark_mode" title="Dark" />);
    expect(screen.getByRole("img", { name: "Dark" })).toHaveClass("icon");
  });

  it("Kbd draws one cap per key, small or full size", () => {
    const { container, rerender } = render(<Kbd shortcut="Mod+Shift+O" />);
    const caps = () => [...container.querySelectorAll("kbd")];
    expect(caps().map((k) => k.textContent)).toEqual(["Ctrl", "Shift", "O"]);
    expect(caps()[0]).toHaveClass("h-8");
    rerender(<Kbd small shortcut="Mod+K" />);
    expect(caps()[0]).toHaveClass("h-5");
  });

  it("MessageBox draws each kind, with or without a reason", () => {
    const { rerender } = render(<MessageBox kind="error" message="Couldn't open" detail="bad header" />);
    expect(screen.getByText("bad header")).toBeInTheDocument();
    for (const kind of ["warning", "info", "success", "progress", "plain"] as const) {
      rerender(<MessageBox kind={kind} message={kind} />);
      expect(screen.getByText(kind)).toBeInTheDocument();
    }
  });

  it("MessageBox takes actions inside, its own icon, and layout classes", () => {
    const { container, rerender } = render(<MessageBox kind="plain" message="Nothing" />);
    // A plain note has no icon; a wait's spinner turns.
    expect(container.querySelector("svg")).toBeNull();
    expect(container.firstChild).toHaveClass("px-3");
    rerender(<MessageBox kind="progress" message="Looking" />);
    expect(container.querySelector("svg")).toHaveClass("animate-spin");
    rerender(
      <MessageBox
        kind="info"
        message="Found"
        icon={<span data-testid="dot" />}
        actions={<button type="button">Remove</button>}
        className="min-h-[52px]"
      />,
    );
    expect(screen.getByTestId("dot")).toBeInTheDocument();
    expect(container.querySelector("svg")).toBeNull();
    expect(screen.getByRole("button", { name: "Remove" })).toBeInTheDocument();
    expect(container.firstChild).toHaveClass("pl-3", "pr-2", "min-h-[52px]");
  });

  it("OnStrip takes a corner", () => {
    const { container, rerender } = render(<OnStrip />);
    expect(container.firstChild).toHaveClass("rounded-[7px]");
    rerender(<OnStrip rounded="rounded-md" />);
    expect(container.firstChild).toHaveClass("rounded-md");
  });
});
