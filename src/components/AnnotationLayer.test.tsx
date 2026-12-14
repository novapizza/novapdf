import { type Mock, afterEach, describe, expect, it, vi } from "vitest";
// The Highlight cursor is drawn on a canvas, which jsdom lacks: a stand-in that
// says which colour it was asked for.
vi.mock("../lib/cursors", () => ({ highlightCursor: (rgb: number[]) => (rgb.join() === "255,235,59" ? "cell" : "copy") }));
import { StrictMode } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  type AnnotActions,
  type AnnotRef,
  AnnotationLayer,
  DEFAULT_ANNOT_STYLE,
  type ReadTool,
  type TextSel,
  placeCallout,
  sameRef,
  styleSlot,
  tipText,
} from "./AnnotationLayer";
import { clearAnnotCache } from "../lib/annotations";
import { clearCharCache } from "../lib/textSelect";
import type { AnnotInfo, NewAnnot, PageEdits, Rotation } from "../lib/types";
import { EMPTY_EDITS } from "../lib/types";
import { tauriMock } from "../test/tauri";
import { annotInfo, newHighlight, newInk, newNote, page } from "../test/fixtures";

afterEach(() => {
  clearAnnotCache();
  clearCharCache();
});

/** "Hello world": 11 characters, 10 pt wide, on one line at y 100..112, from x 50. */
const HELLO = {
  codes: [..."Hello world"].map((c) => c.charCodeAt(0)),
  boxes: [..."Hello world"].flatMap((_, i) => [50 + i * 10, 100, 10, 12]),
};

function actions(): { [K in keyof AnnotActions]: Mock<AnnotActions[K]> } {
  return {
    select: vi.fn(),
    add: vi.fn(),
    placeNote: vi.fn(),
    selectText: vi.fn(),
    commitText: vi.fn(),
    commitDraft: vi.fn(),
    cancel: vi.fn(),
    dismiss: vi.fn(() => false),
    remove: vi.fn(),
    move: vi.fn(),
    highlightSelection: vi.fn(),
    copySelection: vi.fn(),
    error: vi.fn(),
  };
}

interface Opts {
  tool?: ReadTool;
  edits?: PageEdits;
  annots?: AnnotInfo[];
  selected?: AnnotRef | null;
  draft?: NewAnnot | null;
  textSel?: TextSel | null;
  interactive?: boolean;
  rotation?: Rotation;
  inkOpacity?: number;
  inkWidth?: number;
  docId?: number;
  under?: boolean;
  /** The page's paragraphs answer "is this text?" and take a click (PageSurface). */
  isText?: (pt: { x: number; y: number }) => boolean;
  onTextClick?: (pt: { x: number; y: number }) => boolean;
}

let docCounter = 1;

function setup(o: Opts = {}) {
  const docId = o.docId ?? docCounter++;
  tauriMock.handle("list_annotations", (a) => [{ pageIndex: a.first, annots: o.annots ?? [], more: 0 }]);
  tauriMock.handle("text_chars", () => HELLO);
  const act$ = actions();
  const props = (extra: Partial<Opts> = {}) => {
    const x = { ...o, ...extra };
    return (
      <div className="page-surface" data-testid="surface">
        <AnnotationLayer
          page={page("A", docId, 0)}
          width={612}
          height={792}
          scale={1}
          rotation={x.rotation ?? 0}
          edits={x.edits ?? EMPTY_EDITS}
          interactive={x.interactive ?? true}
          tool={x.tool ?? "pointer"}
          isText={x.isText}
          onTextClick={x.onTextClick}
          style={{ ...DEFAULT_ANNOT_STYLE, inkOpacity: x.inkOpacity ?? 1, inkWidth: x.inkWidth ?? 2 }}
          author="Linh"
          selected={x.selected ?? null}
          draft={x.draft ?? null}
          textSel={x.textSel ?? null}
          rank={0}
          under={x.under}
          actions={act$}
        />
      </div>
    );
  };
  const utils = render(props());
  return { ...utils, actions: act$, rerenderWith: (extra: Partial<Opts>) => utils.rerender(props(extra)) };
}

const capture = () => screen.getByTestId("annot-capture");
const down = (x: number, y: number) => fireEvent.pointerDown(capture(), { button: 0, clientX: x, clientY: y, pointerId: 1 });
const move = (x: number, y: number) => fireEvent.pointerMove(capture(), { clientX: x, clientY: y, pointerId: 1 });
const up = () => fireEvent.pointerUp(capture(), { pointerId: 1 });

describe("AnnotationLayer: comments in the file", () => {
  it("adds click targets for top-level comments and opens them", async () => {
    const { actions } = setup({ annots: [annotInfo(0), annotInfo(1, { inReplyTo: 0 }), annotInfo(2, { subtype: "Highlight" })] });
    const hit = await screen.findByTestId("file-annot-0");
    expect(hit).toHaveAttribute("data-tip", "Comment 0");
    expect(hit).not.toHaveAttribute("title");
    expect(screen.queryByTestId("file-annot-1")).toBeNull(); // a reply: shown in its parent's card
    await userEvent.click(hit);
    expect(actions.select).toHaveBeenCalledWith("A", { kind: "file", index: 0 });
    expect(tauriMock.calls("list_annotations")[0]).toMatchObject({ first: 0, count: 1, background: true });
  });

  it("shows the selected comment's card with replies, and saves edits on blur", async () => {
    const list = [annotInfo(0, { author: "Ann" }), annotInfo(1, { inReplyTo: 0, author: "Bo", contents: "Agreed" })];
    const { actions } = setup({ annots: list, selected: { kind: "file", index: 0 } });
    const card = await screen.findByRole("dialog", { name: "Note" });
    expect(card).toHaveTextContent("Ann");
    expect(screen.getByRole("list", { name: "Replies" })).toHaveTextContent("Agreed");
    const box = screen.getByRole("textbox", { name: "Comment text" });
    expect(box).toHaveValue("Comment 0");
    await userEvent.clear(box);
    await userEvent.type(box, "Changed");
    fireEvent.blur(box);
    expect(actions.commitText).toHaveBeenCalledWith("A", { kind: "file", index: 0 }, "Changed");
    // Unchanged since the last save: blurring again does not save again.
    fireEvent.blur(box);
    expect(actions.commitText).toHaveBeenCalledTimes(1);
  });

  it("Esc closes the card without saving; Delete removes the comment without saving", async () => {
    const { actions, rerenderWith } = setup({ annots: [annotInfo(0)], selected: { kind: "file", index: 0 } });
    let box = await screen.findByRole("textbox", { name: "Comment text" });
    await userEvent.type(box, " more");
    fireEvent.keyDown(box, { key: "Escape" });
    expect(actions.cancel).toHaveBeenCalled();
    rerenderWith({ selected: null });
    expect(actions.commitText).not.toHaveBeenCalled();

    rerenderWith({ selected: { kind: "file", index: 0 } });
    box = await screen.findByRole("textbox", { name: "Comment text" });
    await userEvent.type(box, " more");
    await userEvent.click(screen.getByRole("button", { name: "Delete comment" }));
    expect(actions.remove).toHaveBeenCalledWith("A", { kind: "file", index: 0 });
    rerenderWith({ selected: null });
    expect(actions.commitText).not.toHaveBeenCalled();
  });

  it("shows text that was cut short as read-only", async () => {
    setup({ annots: [annotInfo(0, { truncated: true })], selected: { kind: "file", index: 0 } });
    expect(await screen.findByText(/too long to edit here/)).toBeInTheDocument();
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("reports a failed load", async () => {
    tauriMock.handle("list_annotations", () => {
      throw new Error("worker gone");
    });
    const act$ = actions();
    render(
      <AnnotationLayer
        page={page("A", 999, 4)}
        width={612}
        height={792}
        scale={1}
        rotation={0}
        edits={EMPTY_EDITS}
        interactive
        tool="pointer"
        style={DEFAULT_ANNOT_STYLE}
        author=""
        selected={null}
        draft={null}
        textSel={null}
        rank={3}
        actions={act$}
      />,
    );
    await waitFor(() => expect(act$.error).toHaveBeenCalledWith("Couldn't read comments on page 5", "worker gone"));
  });
});

describe("AnnotationLayer: comments made in the app", () => {
  const edits = { ...EMPTY_EDITS, annotations: [newNote("n1"), newHighlight("h1"), newInk("i1"), newInk("m1", { opacity: 0.4 })] };

  it("draws each kind, blending highlights and marker strokes with the page", () => {
    setup({ edits });
    const blend = document.querySelector(".annot-layer.blend")!;
    expect(blend.querySelectorAll("[data-kind=highlight]")).toHaveLength(1);
    expect(blend.querySelectorAll("[data-kind=ink]")).toHaveLength(1); // the marker
    const top = document.querySelectorAll(".annot-layer")[1];
    expect(top.querySelectorAll("[data-kind=note], [data-kind=ink]")).toHaveLength(2);
  });

  it("opens one with the Pointer, and edits or deletes it from its card", async () => {
    const { actions, rerenderWith } = setup({ edits });
    await userEvent.click(screen.getByTestId("annot-h1"));
    expect(actions.select).toHaveBeenCalledWith("A", { kind: "new", id: "h1" });
    rerenderWith({ selected: { kind: "new", id: "h1" } });
    expect(screen.getByRole("dialog", { name: "Highlight" })).toBeInTheDocument();
    expect(document.querySelector(".annot-outline")).not.toBeNull();
    const box = screen.getByRole("textbox", { name: "Comment text" });
    expect(box).not.toHaveFocus();
    await userEvent.type(box, "Why?");
    fireEvent.blur(box);
    expect(actions.commitText).toHaveBeenCalledWith("A", { kind: "new", id: "h1" }, "Why?");
    await userEvent.click(screen.getByRole("button", { name: "Delete comment" }));
    expect(actions.remove).toHaveBeenCalledWith("A", { kind: "new", id: "h1" });
  });

  it("only the Pointer opens comments", () => {
    setup({ edits, tool: "ink" });
    expect(screen.queryByTestId("annot-h1")).toBeNull();
  });

  it("with the Note tool, notes can still be opened (and so edited); other comments cannot", async () => {
    const { actions } = setup({ edits, tool: "note", annots: [annotInfo(0), annotInfo(2, { subtype: "Highlight" })] });
    expect(screen.queryByTestId("annot-h1")).toBeNull();
    await userEvent.click(screen.getByTestId("annot-n1"));
    expect(actions.select).toHaveBeenCalledWith("A", { kind: "new", id: "n1" });
    await userEvent.click(await screen.findByTestId("file-annot-0"));
    expect(actions.select).toHaveBeenLastCalledWith("A", { kind: "file", index: 0 });
    expect(screen.queryByTestId("file-annot-2")).toBeNull();
    expect(actions.placeNote).not.toHaveBeenCalled();
  });

  it("drags a note to move it; a press without a drag opens it", () => {
    const { actions } = setup({ edits });
    const hit = () => screen.getByTestId("annot-n1");
    const at = (x: number, y: number) => ({ clientX: x, clientY: y, pointerId: 2 });
    // Pressed at (55, 65) on a note whose corner is (50, 60): a 1 pt wobble is not a drag.
    fireEvent.pointerDown(hit(), { button: 0, ...at(55, 65) });
    fireEvent.pointerMove(hit(), at(56, 65));
    fireEvent.pointerUp(hit(), at(56, 65));
    expect(actions.select).toHaveBeenCalledWith("A", { kind: "new", id: "n1" });
    expect(actions.move).not.toHaveBeenCalled();

    fireEvent.pointerDown(hit(), { button: 0, ...at(55, 65) });
    fireEvent.pointerMove(hit(), at(155, 105));
    // While dragged, the note and its target follow the pointer.
    expect(hit()).toHaveAttribute("x", "150");
    expect(document.querySelector("[data-kind=note]")!.getAttribute("transform")).toContain("translate(150 100)");
    fireEvent.pointerUp(hit(), at(155, 105));
    expect(actions.move).toHaveBeenCalledWith("A", { kind: "new", id: "n1" }, { x: 150, y: 100 });
    expect(actions.select).toHaveBeenCalledTimes(1);
    // Right-button presses and a cancelled drag do nothing.
    fireEvent.pointerDown(hit(), { button: 2, ...at(55, 65) });
    fireEvent.pointerDown(hit(), { button: 0, ...at(55, 65) });
    fireEvent.pointerCancel(hit(), at(55, 65));
    fireEvent.pointerMove(hit(), at(155, 105));
    fireEvent.pointerUp(hit(), at(155, 105));
    expect(actions.move).toHaveBeenCalledTimes(1);
  });

  it("drags a note that is in the file, and draws it where it was moved", async () => {
    const { actions, rerenderWith } = setup({ annots: [annotInfo(0, { color: [0, 128, 255] })] });
    const hit = await screen.findByTestId("file-annot-0");
    expect(document.querySelector("[data-kind=note]")).toBeNull(); // the page image shows it
    fireEvent.pointerDown(hit, { button: 0, clientX: 105, clientY: 105, pointerId: 3 });
    fireEvent.pointerMove(hit, { clientX: 205, clientY: 305, pointerId: 3 });
    expect(document.querySelector("[data-kind=note]")).not.toBeNull(); // dragged: drawn here
    fireEvent.pointerUp(hit, { clientX: 205, clientY: 305, pointerId: 3 });
    expect(actions.move).toHaveBeenCalledWith("A", { kind: "file", index: 0 }, { x: 200, y: 300 });

    // Once moved, the page render leaves it out and the overlay draws it, at its new place.
    rerenderWith({ edits: { ...EMPTY_EDITS, changedAnnots: [{ index: 0, at: { x: 200, y: 300 }, date: "D:2026" }] } });
    const drawn = document.querySelector("[data-kind=note]")!;
    expect(drawn.getAttribute("transform")).toContain("translate(200 300)");
    expect(drawn.querySelector("path")).toHaveAttribute("fill", "rgb(0,128,255)");
    expect(screen.getByTestId("file-annot-0").style.left).toBe("200px");
  });

  it("a drawing's target is its strokes, 10% wider than the line and at least 8.8 screen px, reached with Tab", () => {
    const { actions } = setup({ edits: { ...EMPTY_EDITS, annotations: [newInk("i1"), newInk("w1", { width: 12 })] } });
    const hit = screen.getByTestId("annot-i1");
    expect(hit.tagName).toBe("g");
    expect(hit).toHaveClass("annot-hit", "ink", "movable");
    const line = hit.querySelector("polyline")!;
    expect(line).toHaveAttribute("points", "10,10 30,20");
    expect(line).toHaveAttribute("stroke-width", "8.8");
    expect(screen.getByTestId("annot-w1").querySelector("polyline")).toHaveAttribute("stroke-width", "13.2");
    expect(hit).toHaveAttribute("tabindex", "0");
    expect(hit).toHaveAccessibleName("Drawing");
    fireEvent.keyDown(hit, { key: "Enter" });
    expect(actions.select).toHaveBeenCalledWith("A", { kind: "new", id: "i1" });
  });

  it("a note's icon has no edge: no hover outline class, no selected outline left behind while dragged", () => {
    setup({ edits: { ...EMPTY_EDITS, annotations: [newNote("n1")] }, selected: { kind: "new", id: "n1" } });
    const hit = () => screen.getByTestId("annot-n1");
    expect(hit()).toHaveClass("annot-hit", "note", "movable");
    expect(document.querySelector(".annot-outline")).not.toBeNull();
    const at = (x: number, y: number) => ({ clientX: x, clientY: y, pointerId: 4 });
    fireEvent.pointerDown(hit(), { button: 0, ...at(20, 15) });
    fireEvent.pointerMove(hit(), at(120, 65));
    expect(document.querySelector(".annot-outline")).toBeNull();
    fireEvent.pointerUp(hit(), at(120, 65));
    expect(document.querySelector(".annot-outline")).not.toBeNull();
  });

  it("drags a drawing to move it, drawn at the pointer; a press without a drag opens it", () => {
    const edits = { ...EMPTY_EDITS, annotations: [newInk("i1"), newInk("m1", { opacity: 0.4, strokes: [[{ x: 300, y: 300 }]] })] };
    const { actions } = setup({ edits });
    const hit = () => screen.getByTestId("annot-i1");
    const at = (x: number, y: number) => ({ clientX: x, clientY: y, pointerId: 4 });
    fireEvent.pointerDown(hit(), { button: 0, ...at(20, 15) });
    fireEvent.pointerMove(hit(), at(21, 15));
    fireEvent.pointerUp(hit(), at(21, 15));
    expect(actions.select).toHaveBeenCalledWith("A", { kind: "new", id: "i1" });
    expect(actions.move).not.toHaveBeenCalled();

    // Its bounds start at (9, 9): the stroke width reaches 1 pt past the points.
    fireEvent.pointerDown(hit(), { button: 0, ...at(20, 15) });
    fireEvent.pointerMove(hit(), at(120, 65));
    const top = document.querySelectorAll(".annot-layer")[1];
    expect(top.querySelector("[data-kind=ink] polyline")).toHaveAttribute("points", "110,60 130,70");
    expect(hit()).toHaveClass("dragging");
    expect(hit().querySelector("polyline")).toHaveAttribute("points", "110,60 130,70");
    fireEvent.pointerUp(hit(), at(120, 65));
    expect(actions.move).toHaveBeenCalledWith("A", { kind: "new", id: "i1" }, { x: 109, y: 59 });

    // A see-through stroke is dragged in the blend layer; a lone point is drawn as a dot.
    const marker = screen.getByTestId("annot-m1");
    expect(marker.querySelector("polyline")).toHaveAttribute("points", "300,300 300.01,300");
    fireEvent.pointerDown(marker, { button: 0, ...at(300, 300) });
    fireEvent.pointerMove(marker, at(310, 320));
    const blend = document.querySelector(".annot-layer.blend")!;
    expect(blend.querySelector("[data-kind=ink] polyline")).toHaveAttribute("points", "310,320 310.01,320");
    fireEvent.pointerUp(marker, at(310, 320));
    expect(actions.move).toHaveBeenLastCalledWith("A", { kind: "new", id: "m1" }, { x: 309, y: 319 });
  });

  it("drags a drawing in the file by its strokes, and draws it where it was moved", async () => {
    const ink = { strokes: [[{ x: 102, y: 104 }, { x: 118, y: 110 }]], width: 2, opacity: 0.5 };
    const annots = [annotInfo(0, { subtype: "Ink", ink, color: [0, 0, 255] }), annotInfo(1, { subtype: "Ink" })];
    const { actions, rerenderWith } = setup({ annots });
    const hit = await screen.findByTestId("file-annot-0");
    expect(hit.tagName).toBe("g");
    expect(hit.querySelector("polyline")).toHaveAttribute("points", "102,104 118,110");
    // Strokes not listed (too many points): a plain box that opens it but does not move.
    const box = screen.getByTestId("file-annot-1");
    expect(box.tagName).toBe("DIV");
    expect(box).not.toHaveClass("movable");
    expect(document.querySelector("[data-kind=ink]")).toBeNull(); // the page image shows it
    fireEvent.pointerDown(hit, { button: 0, clientX: 105, clientY: 105, pointerId: 5 });
    fireEvent.pointerMove(hit, { clientX: 205, clientY: 305, pointerId: 5 });
    const blend = document.querySelector(".annot-layer.blend")!;
    expect(blend.querySelector("[data-kind=ink] polyline")).toHaveAttribute("points", "202,304 218,310");
    fireEvent.pointerUp(hit, { clientX: 205, clientY: 305, pointerId: 5 });
    expect(actions.move).toHaveBeenCalledWith("A", { kind: "file", index: 0 }, { x: 200, y: 300 });

    rerenderWith({ edits: { ...EMPTY_EDITS, changedAnnots: [{ index: 0, at: { x: 200, y: 300 }, date: "D:2026" }] } });
    const drawn = document.querySelector(".annot-layer.blend [data-kind=ink] polyline")!;
    expect(drawn).toHaveAttribute("points", "202,304 218,310");
    expect(drawn).toHaveAttribute("stroke", "rgb(0,0,255)");
    expect(drawn).toHaveAttribute("stroke-opacity", "0.5");
    expect(screen.getByTestId("file-annot-0").querySelector("polyline")).toHaveAttribute("points", "202,304 218,310");
  });

  it("Tab reaches every comment's target, and Enter or Space opens it", async () => {
    const { actions } = setup({ edits, annots: [annotInfo(0, { subtype: "Highlight" })] });
    const fileHit = await screen.findByRole("button", { name: "Highlight: Comment 0" });
    expect(fileHit).toHaveAttribute("tabindex", "0");
    fireEvent.keyDown(fileHit, { key: "Enter" });
    expect(actions.select).toHaveBeenCalledWith("A", { kind: "file", index: 0 });
    const noteHit = screen.getByTestId("annot-n1");
    expect(noteHit).toHaveAttribute("tabindex", "0");
    fireEvent.keyDown(noteHit, { key: " " });
    expect(actions.select).toHaveBeenLastCalledWith("A", { kind: "new", id: "n1" });
    fireEvent.keyDown(noteHit, { key: "a" });
    expect(actions.select).toHaveBeenCalledTimes(2);
  });

  it("marks highlights that carry a comment with a badge at their top-right corner", async () => {
    const annots = [
      annotInfo(0, { subtype: "Highlight", contents: "", rect: { x: 300, y: 400, width: 50, height: 10 } }),
      annotInfo(1, { subtype: "Highlight", contents: "  ", rect: { x: 300, y: 500, width: 50, height: 10 } }),
      annotInfo(2, { inReplyTo: 1, contents: "A reply" }),
      annotInfo(3, { subtype: "Underline", contents: "Said here" }),
    ];
    const marked = {
      ...EMPTY_EDITS,
      annotations: [newHighlight("h1", { contents: "Why?" }), newHighlight("h2"), newNote("n1", { contents: "Not markup" })],
    };
    const { rerenderWith } = setup({ edits: marked, annots });
    // h1 (its text), file 1 (a reply), file 3 (its text); not h2, file 0 or the note.
    await waitFor(() => expect(document.querySelectorAll("[data-kind=badge]")).toHaveLength(3));
    // h1 spans x 72..172 from y 90: its badge (10 pt) is centred on (172, 90).
    expect(document.querySelector("[data-kind=badge]")!.getAttribute("transform")).toContain("translate(167 85)");
    // Turned a quarter clockwise, the corner seen at the top-right is the highlight's
    // own top-left, (72, 90); the badge stays upright.
    rerenderWith({ rotation: 90 });
    expect(document.querySelector("[data-kind=badge]")!.getAttribute("transform")).toBe("translate(67 85) rotate(-90 5 5)");
  });

  it("in edit mode only shows them, dimmed, without loading anything", () => {
    setup({ edits, interactive: false, selected: { kind: "new", id: "h1" } });
    expect(document.querySelector(".annot-layer.dim")).not.toBeNull();
    expect(screen.queryByTestId("annot-capture")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(tauriMock.calls("list_annotations")).toEqual([]);
  });
});

describe("AnnotationLayer: tools", () => {
  it("Note: places a note centred on the click, kept inside the page", () => {
    const { actions } = setup({ tool: "note" });
    down(100, 200);
    expect(actions.placeNote).toHaveBeenCalledWith("A", { x: 90, y: 190 });
    down(2, 790);
    expect(actions.placeNote).toHaveBeenLastCalledWith("A", { x: 0, y: 772 });
    // While a card is open, a click closes it and places a new note there.
    actions.dismiss.mockReturnValueOnce(true);
    down(300, 300);
    expect(actions.dismiss).toHaveBeenCalledTimes(3);
    expect(actions.placeNote).toHaveBeenLastCalledWith("A", { x: 290, y: 290 });
  });

  it("the card's Save and Ctrl+Enter save and close; Cancel closes without saving", async () => {
    const { actions, rerenderWith } = setup({ edits: { ...EMPTY_EDITS, annotations: [newNote("n1")] }, selected: { kind: "new", id: "n1" } });
    const box = screen.getByRole("textbox", { name: "Comment text" });
    await userEvent.type(box, "One");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(actions.commitText).toHaveBeenCalledWith("A", { kind: "new", id: "n1" }, "One");
    expect(actions.cancel).toHaveBeenCalledTimes(1);

    // Closed by a blur (macOS takes its autocomplete pop-up down only then).
    const blur = vi.spyOn(box, "blur");
    await userEvent.type(box, " two{Control>}{Enter}{/Control}");
    expect(blur).toHaveBeenCalled();
    expect(actions.commitText).toHaveBeenLastCalledWith("A", { kind: "new", id: "n1" }, "One two");
    expect(actions.cancel).toHaveBeenCalledTimes(2);

    await userEvent.type(box, " three");
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    rerenderWith({ selected: null });
    await act(async () => {});
    expect(actions.commitText).toHaveBeenCalledTimes(2);
  });

  it("Note: a new note's card is focused, and saves what was typed when it closes", async () => {
    const draft = newNote("d1");
    const { actions, rerenderWith } = setup({ tool: "note", draft });
    const box = screen.getByRole("textbox", { name: "Comment text" });
    expect(box).toHaveFocus();
    expect(screen.getByRole("dialog", { name: "New note" })).toBeInTheDocument();
    await userEvent.type(box, "Remember");
    rerenderWith({ draft: null });
    await act(async () => {});
    expect(actions.commitDraft).toHaveBeenCalledWith("A", draft, "Remember");
  });

  it("Note: StrictMode's extra unmount in development does not close a new note", async () => {
    tauriMock.handle("list_annotations", () => [{ pageIndex: 0, annots: [], more: 0 }]);
    const act$ = actions();
    render(
      <StrictMode>
        <AnnotationLayer
          page={page("A", 997, 0)}
          width={612}
          height={792}
          scale={1}
          rotation={0}
          edits={EMPTY_EDITS}
          interactive
          tool="note"
          style={DEFAULT_ANNOT_STYLE}
          author=""
          selected={null}
          draft={newNote("d3")}
          textSel={null}
          rank={0}
          actions={act$}
        />
      </StrictMode>,
    );
    await act(async () => {});
    expect(act$.commitDraft).not.toHaveBeenCalled();
    await userEvent.type(screen.getByRole("textbox", { name: "Comment text" }), "Kept");
    fireEvent.blur(screen.getByRole("textbox", { name: "Comment text" }));
    expect(act$.commitDraft).toHaveBeenCalledWith("A", expect.objectContaining({ id: "d3" }), "Kept");
  });

  it("Note: an untouched new note still reports its close, so it can be dropped", () => {
    const draft = newNote("d2");
    const { actions } = setup({ tool: "note", draft });
    fireEvent.blur(screen.getByRole("textbox", { name: "Comment text" }));
    expect(actions.commitDraft).toHaveBeenCalledWith("A", draft, "");
  });

  it("Ink: draws a pen stroke, skipping points that barely move", () => {
    const { actions } = setup({ tool: "ink" });
    expect(capture()).toHaveClass("cursor-pen");
    move(5, 5); // no stroke under way: nothing
    down(10, 10);
    move(10.2, 10.2);
    move(20, 30);
    expect(document.querySelectorAll("polyline")).toHaveLength(1);
    up();
    const [pageId, annot, select] = actions.add.mock.calls[0];
    expect([pageId, select]).toEqual(["A", false]);
    expect(annot).toMatchObject({
      kind: "ink",
      strokes: [
        [
          { x: 10, y: 10 },
          { x: 20, y: 30 },
        ],
      ],
      width: 2,
      opacity: 1,
      color: DEFAULT_ANNOT_STYLE.ink,
      author: "Linh",
    });
  });

  it("Ink: draws at the chosen width and opacity in the ink colour, see-through strokes blending with the page; a click makes a dot", () => {
    const { actions } = setup({ tool: "ink", inkOpacity: 0.4, inkWidth: 4 });
    down(10, 10);
    expect(document.querySelector(".annot-layer.blend polyline")).not.toBeNull();
    up();
    expect(actions.add.mock.calls[0][1]).toMatchObject({
      width: 4,
      opacity: 0.4,
      color: DEFAULT_ANNOT_STYLE.ink,
      strokes: [
        [
          { x: 10, y: 10 },
          { x: 10.5, y: 10 },
        ],
      ],
    });
    up(); // no stroke in progress: nothing
    fireEvent.pointerDown(capture(), { button: 2, clientX: 5, clientY: 5 });
    expect(actions.add).toHaveBeenCalledTimes(1);
  });

  it("Highlight: drag over text to highlight it, line by line", async () => {
    const { actions } = setup({ tool: "highlight" });
    await waitFor(() => expect(tauriMock.calls("text_chars")).toHaveLength(1));
    await act(async () => {});
    down(55, 105);
    move(95, 105);
    expect(document.querySelectorAll(".annot-layer.blend rect")).toHaveLength(1);
    up();
    expect(actions.add).toHaveBeenCalledWith(
      "A",
      expect.objectContaining({ kind: "highlight", rects: [{ x: 50, y: 100, width: 50, height: 12 }] }),
      true,
    );
  });

  it("cursors: Highlight the I-beam over text and the arrow elsewhere; Note the arrow with an add badge; Draw the pen", async () => {
    const { rerenderWith } = setup({ tool: "highlight" });
    await waitFor(() => expect(tauriMock.calls("text_chars")).toHaveLength(1));
    await act(async () => {});
    expect(capture()).not.toHaveClass("cursor-crosshair");
    // Over text: the I-beam over the highlight colour (yellow here), drawn by highlightCursor.
    move(55, 105);
    expect(capture().style.cursor).toBe("cell");
    move(400, 600);
    expect(capture().style.cursor).toBe("default");
    // Note: the add cursor (arrow with a plus); Draw: the pen.
    rerenderWith({ tool: "note" });
    expect(capture()).toHaveClass("cursor-add");
    expect(capture()).not.toHaveClass("cursor-crosshair");
    rerenderWith({ tool: "ink" });
    expect(capture()).toHaveClass("cursor-pen");
    expect(capture()).not.toHaveClass("cursor-crosshair");
  });

  it("switching from the Pointer to Note or Draw drops the Pointer's cursor, so theirs shows", async () => {
    const { rerenderWith } = setup({ tool: "pointer", isText: () => true });
    await waitFor(() => expect(tauriMock.calls("text_chars")).toHaveLength(1));
    move(55, 105);
    expect(capture().style.cursor).toBe("text");
    rerenderWith({ tool: "ink" });
    expect(capture().style.cursor).toBe("");
    expect(capture()).toHaveClass("cursor-pen");
    move(300, 300);
    expect(capture().style.cursor).toBe("");
    rerenderWith({ tool: "note" });
    expect(capture().style.cursor).toBe("");
    expect(capture()).toHaveClass("cursor-add");
  });

  it("Highlight: pressing where there is no text, or clicking without a drag, only closes what is open", async () => {
    const { actions } = setup({ tool: "highlight" });
    await waitFor(() => expect(tauriMock.calls("text_chars")).toHaveLength(1));
    await act(async () => {});
    down(400, 600);
    expect(actions.dismiss).toHaveBeenCalledTimes(1);
    up();
    down(55, 105); // on a letter, but no drag: no one-letter highlight
    up();
    expect(actions.dismiss).toHaveBeenCalledTimes(2);
    expect(actions.add).not.toHaveBeenCalled();
  });

  it("Pointer: drag selects text; a click without a drag on no paragraph clears it", async () => {
    const { actions, rerenderWith } = setup({ tool: "pointer" });
    await waitFor(() => expect(tauriMock.calls("text_chars")).toHaveLength(1));
    await act(async () => {});
    // Over text the I-beam, elsewhere the arrow.
    move(55, 105);
    expect(capture().style.cursor).toBe("text");
    move(400, 600);
    expect(capture().style.cursor).toBe("default");
    down(55, 105);
    move(55, 105); // same character: not a drag yet
    move(105, 105);
    up();
    const sel = actions.selectText.mock.calls[0][1] as TextSel;
    expect(sel.text).toBe("Hello ");
    expect(sel.rects).toEqual([{ x: 50, y: 100, width: 60, height: 12 }]);
    down(55, 105);
    up();
    expect(actions.dismiss).toHaveBeenCalled();
    expect(actions.selectText).toHaveBeenCalledTimes(1);

    rerenderWith({ textSel: sel });
    expect(document.querySelector(".text-sel")).not.toBeNull();
    await userEvent.click(screen.getByRole("button", { name: /Copy/ }));
    await userEvent.click(screen.getByRole("button", { name: /Highlight/ }));
    expect(actions.copySelection).toHaveBeenCalled();
    expect(actions.highlightSelection).toHaveBeenCalled();
  });

  it("Pointer: a click on a paragraph goes to the page (it opens the paragraph); the I-beam shows over paragraphs", async () => {
    const isText = vi.fn((pt: { x: number; y: number }) => pt.y >= 90 && pt.y <= 130);
    const onTextClick = vi.fn((pt: { x: number; y: number }) => pt.y >= 90 && pt.y <= 130);
    const { actions } = setup({ tool: "pointer", isText, onTextClick });
    await waitFor(() => expect(tauriMock.calls("text_chars")).toHaveLength(1));
    await act(async () => {});
    // Between lines of a paragraph (no character there) still the I-beam.
    move(300, 125);
    expect(capture().style.cursor).toBe("text");
    move(300, 400);
    expect(capture().style.cursor).toBe("default");
    // A click on a character of the paragraph: handed to the page, nothing dismissed.
    down(55, 105);
    up();
    expect(onTextClick).toHaveBeenLastCalledWith({ x: 55, y: 105 });
    expect(actions.dismiss).not.toHaveBeenCalled();
    // A click between its lines too.
    down(300, 125);
    up();
    expect(onTextClick).toHaveBeenLastCalledWith({ x: 300, y: 125 });
    expect(actions.dismiss).not.toHaveBeenCalled();
    // A click on no text does nothing but close what is open.
    down(300, 400);
    up();
    expect(actions.dismiss).toHaveBeenCalledTimes(1);
    expect(actions.selectText).not.toHaveBeenCalled();
  });

  it("Pointer: no I-beam over text that can't be edited (not in a paragraph)", async () => {
    setup({ tool: "pointer", isText: () => false, onTextClick: () => false });
    await waitFor(() => expect(tauriMock.calls("text_chars")).toHaveLength(1));
    await act(async () => {});
    move(55, 105); // over a character, but no paragraph there
    expect(capture().style.cursor).toBe("default");
  });

  it("Pointer: comment targets sit above the text layer, so a comment over text opens", async () => {
    const { actions } = setup({ tool: "pointer", annots: [annotInfo(0)], onTextClick: () => true });
    const hit = await screen.findByTestId("file-annot-0");
    // .annot-layer is z-index 5 (document.css), over the edit layer (z 4) and the text
    // capture (z 2).
    expect(hit.closest(".annot-layer")).not.toHaveClass("under");
    expect(capture()).toHaveClass("z-[2]");
    await userEvent.click(hit);
    expect(actions.select).toHaveBeenCalledWith("A", { kind: "file", index: 0 });
  });

  it("while a text box on the page is typed into, the comments drop under the edit layer", () => {
    const { rerenderWith } = setup({ edits: { ...EMPTY_EDITS, annotations: [newInk("i1")] }, under: true });
    const layer = screen.getByTestId("annot-i1").closest(".annot-layer")!;
    // .annot-layer.under is z-index 3 (document.css), under the edit layer's z 4.
    expect(layer).toHaveClass("under");
    expect(document.querySelector(".annot-layer.blend")).not.toHaveClass("under");
    rerenderWith({ under: false });
    expect(layer).not.toHaveClass("under");
  });

  it("the selection bar is a callout above the selection, kept inside the page", () => {
    const sel = (x: number, y: number): TextSel => ({ a: 0, b: 1, text: "x", rects: [{ x, y, width: 20, height: 12 }] });
    const bar = () => screen.getByRole("toolbar", { name: "Selected text" });
    const { rerenderWith } = setup({ tool: "pointer", textSel: sel(100, 100) });
    expect(bar()).toHaveClass("text-sel-bar");
    // 68 × 36, centred on the selection (x 110), 12px above it.
    expect(bar().style.left).toBe("76px");
    expect(bar().style.top).toBe(`${100 - 12 - 36}px`);
    expect(bar().querySelector("svg")!.style.top).toBe("calc(100% - 1px)"); // the triangle points down
    // At the top of the page: below the selection instead; at the right edge, 8px in.
    rerenderWith({ textSel: sel(600, 5) });
    expect(bar().style.left).toBe(`${612 - 68 - 8}px`);
    expect(bar().style.top).toBe(`${5 + 12 + 12}px`);
    // Two lines selected: centred on both.
    rerenderWith({
      textSel: { a: 0, b: 1, text: "xy", rects: [{ x: 100, y: 100, width: 100, height: 12 }, { x: 50, y: 112, width: 50, height: 12 }] },
    });
    expect(bar().style.left).toBe(`${125 - 34}px`);
  });

  it("maps clicks on a turned page back to the page as stored", () => {
    // A 612 × 792 page turned 90° shows as 792 × 612.
    const { actions } = setup({ tool: "note", rotation: 90 });
    down(792 - 210, 100);
    expect(actions.placeNote).toHaveBeenCalledWith("A", { x: 90, y: 200 });
    const layer = document.querySelector<HTMLElement>(".annot-layer")!;
    expect(layer.style.transform).toMatch(/^translate\(792px.*\) rotate\(90deg\)$/);
  });

  it("reports text that cannot be read", async () => {
    tauriMock.handle("list_annotations", () => [{ pageIndex: 0, annots: [], more: 0 }]);
    tauriMock.handle("text_chars", () => {
      throw new Error("bad page");
    });
    const act$ = actions();
    render(
      <AnnotationLayer
        page={page("A", 998, 0)}
        width={612}
        height={792}
        scale={1}
        rotation={0}
        edits={EMPTY_EDITS}
        interactive
        tool="pointer"
        style={DEFAULT_ANNOT_STYLE}
        author=""
        selected={null}
        draft={null}
        textSel={null}
        rank={2}
        actions={act$}
      />,
    );
    await waitFor(() => expect(act$.error).toHaveBeenCalledWith("Couldn't read text on page 1", "bad page"));
  });
});

describe("helpers", () => {
  it("places callouts like Nova: centred, 12px off, 8px inside the page, flipped without room", () => {
    const page = { width: 600, height: 800 };
    // Below the comment, centred on it, the triangle at its centre.
    expect(placeCallout({ x: 100, y: 100, width: 20, height: 20 }, 1, page, 260, 150)).toEqual({
      left: 8,
      top: 132,
      side: "top",
      tip: 102,
    });
    // At the right edge: kept 8px in, the triangle still on the comment (within the box's ends).
    expect(placeCallout({ x: 580, y: 100, width: 20, height: 20 }, 1, page, 260, 150)).toMatchObject({ left: 332, tip: 244 });
    // No room below: above it, the triangle on the box's bottom edge.
    expect(placeCallout({ x: 300, y: 700, width: 20, height: 20 }, 1, page, 260, 150)).toMatchObject({ top: 538, side: "bottom" });
    // Above by choice, below when there's no room above.
    expect(placeCallout({ x: 300, y: 300, width: 20, height: 20 }, 1, page, 68, 36, "above")).toMatchObject({ top: 252, side: "bottom" });
    expect(placeCallout({ x: 300, y: 10, width: 20, height: 20 }, 1, page, 68, 36, "above")).toMatchObject({ top: 42, side: "top" });
    // No room either side (a small page): kept inside it.
    expect(placeCallout({ x: 10, y: 50, width: 10, height: 10 }, 1, { width: 300, height: 120 }, 260, 150)).toMatchObject({ top: 8 });
    // Scale applies to the comment, not to the box.
    expect(placeCallout({ x: 100, y: 100, width: 20, height: 20 }, 2, page, 260, 150).top).toBe(252);
  });

  it("tooltips for comment targets: first words on one line, at most 40 characters", () => {
    expect(tipText("", "Note")).toBe("Note");
    expect(tipText("  Short\n  note ", "Note")).toBe("Short note");
    const long = tipText("A comment that runs on far longer than any tooltip should", "Note");
    expect(long).toHaveLength(39);
    expect(long.endsWith("…")).toBe(true);
  });

  it("compares comment references", () => {
    expect(sameRef({ kind: "file", index: 1 }, { kind: "file", index: 1 })).toBe(true);
    expect(sameRef({ kind: "file", index: 1 }, { kind: "new", id: "1" })).toBe(false);
    expect(sameRef({ kind: "new", id: "a" }, { kind: "new", id: "a" })).toBe(true);
    expect(sameRef({ kind: "new", id: "a" }, { kind: "file", index: 0 })).toBe(false);
    expect(sameRef(null, { kind: "new", id: "a" })).toBe(false);
  });

  it("picks the colour a tool uses", () => {
    expect(styleSlot("note")).toBe("note");
    expect(styleSlot("ink")).toBe("ink");
    expect(styleSlot("highlight")).toBe("highlight");
  });
});
