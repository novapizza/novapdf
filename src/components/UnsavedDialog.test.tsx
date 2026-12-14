import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { UnsavedDialog, type UnsavedPrompt, useUnsavedPrompt } from "./UnsavedDialog";
import { APP_NAME } from "../lib/brand";

const box = () => screen.getByRole("dialog");

describe("UnsavedDialog", () => {
  it.each<[UnsavedPrompt, string, string, string]>([
    [{ kind: "quit", count: 1 }, "Quit without saving?", "1 document has unsaved changes.", "Quit without saving"],
    [{ kind: "quit", count: 3 }, "Quit without saving?", "3 documents have unsaved changes.", "Quit without saving"],
    [{ kind: "restart", count: 2 }, "Restart without saving?", `2 documents have unsaved changes. ${APP_NAME} restarts to install the update.`, "Restart without saving"],
  ])("%o: says what is lost and names the discard", async (prompt, title, body, discard) => {
    const onAnswer = vi.fn();
    render(<UnsavedDialog prompt={prompt} onAnswer={onAnswer} />);
    expect(screen.getByRole("dialog", { name: title })).toHaveTextContent(body);
    await userEvent.click(screen.getByRole("button", { name: discard }));
    expect(onAnswer).toHaveBeenLastCalledWith(true);
    await userEvent.click(screen.getByRole("button", { name: "Keep editing" }));
    expect(onAnswer).toHaveBeenLastCalledWith(false);
  });

  it("closing a tab has no body: the title and the button say it", async () => {
    const onAnswer = vi.fn();
    render(<UnsavedDialog prompt={{ kind: "close", name: "a.pdf" }} onAnswer={onAnswer} />);
    expect(screen.getByRole("dialog", { name: "Close a.pdf without saving?" })).toHaveTextContent(
      /^Close a\.pdf without saving\?Close without savingKeep editing$/,
    );
    await userEvent.click(screen.getByRole("button", { name: "Close without saving" }));
    expect(onAnswer).toHaveBeenLastCalledWith(true);
  });

  it("the box takes focus on open, so Enter discards nothing", () => {
    const onAnswer = vi.fn();
    render(<UnsavedDialog prompt={{ kind: "close", name: "a.pdf" }} onAnswer={onAnswer} />);
    expect(box()).toHaveFocus();
    fireEvent.keyDown(box(), { key: "Enter" });
    expect(onAnswer).not.toHaveBeenCalled();
  });

  it("Esc and a click on the scrim keep editing", () => {
    const onAnswer = vi.fn();
    render(<UnsavedDialog prompt={{ kind: "quit", count: 1 }} onAnswer={onAnswer} />);
    fireEvent.keyDown(box(), { key: "Escape" });
    expect(onAnswer).toHaveBeenLastCalledWith(false);
    fireEvent.mouseDown(box().parentElement!);
    expect(onAnswer).toHaveBeenCalledTimes(2);
    expect(onAnswer).not.toHaveBeenCalledWith(true);
  });

  it("no key reaches the window behind it", () => {
    const onKey = vi.fn();
    window.addEventListener("keydown", onKey);
    render(<UnsavedDialog prompt={{ kind: "quit", count: 1 }} onAnswer={() => {}} />);
    fireEvent.keyDown(box(), { key: "Delete" });
    window.removeEventListener("keydown", onKey);
    expect(onKey).not.toHaveBeenCalled();
  });
});

describe("useUnsavedPrompt", () => {
  function Harness({ onResult }: { onResult: (r: string) => void }) {
    const [element, ask, open] = useUnsavedPrompt();
    const [n, setN] = useState(0);
    return (
      <>
        <button
          onClick={() => {
            setN(n + 1);
            ask({ kind: "close", name: `f${n}.pdf` }).then((d) => onResult(`f${n}:${d}`));
          }}
        >
          ask
        </button>
        <span>{open ? "open" : "closed"}</span>
        {element}
      </>
    );
  }

  it("resolves with the answer; a second prompt answers the first one keep", async () => {
    const onResult = vi.fn();
    render(<Harness onResult={onResult} />);
    expect(screen.getByText("closed")).toBeInTheDocument();
    await act(async () => fireEvent.click(screen.getByText("ask")));
    expect(screen.getByText("open")).toBeInTheDocument();
    await act(async () => fireEvent.click(screen.getByText("ask")));
    expect(onResult).toHaveBeenCalledWith("f0:false");
    expect(screen.getByRole("dialog", { name: "Close f1.pdf without saving?" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Close without saving" }));
    expect(onResult).toHaveBeenCalledWith("f1:true");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});
