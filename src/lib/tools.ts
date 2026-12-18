import type { IconName } from "../components/nova/Icon";
import { withKey } from "./keys";

/** The document view's two modes. Read is for looking at the file and
 *  commenting on it: nothing on the page can change by accident, and the
 *  page's paragraphs are never extracted. Edit changes the page's content:
 *  text now, and later images and equations. */
export type DocMode = "read" | "edit";

/** The document view's tools. The Pointer is in both modes: in Read it selects
 *  text and opens comments; in Edit a click on a paragraph also edits it and
 *  text boxes select and drag. Add text places text boxes; Highlight, Note and
 *  Draw add comments. */
export type DocTool = "pointer" | "text" | "equation" | "highlight" | "note" | "ink";

type ToolInfo = { key: DocTool; label: string; icon: IconName; tip: string };

const POINTER: ToolInfo = { key: "pointer", label: "Pointer", icon: "select", tip: withKey("Pointer", "V") };

/** Each mode's tools, in the bar's order. */
export const MODE_TOOLS: Record<DocMode, ToolInfo[]> = {
  read: [
    POINTER,
    { key: "note", label: "Note", icon: "note", tip: "Note" },
    { key: "highlight", label: "Highlight", icon: "highlight", tip: "Highlight" },
    { key: "ink", label: "Draw", icon: "draw", tip: "Draw" },
  ],
  edit: [
    POINTER,
    { key: "text", label: "Add text", icon: "text_box", tip: withKey("Add text", "T") },
    { key: "equation", label: "Equation", icon: "sigma", tip: withKey("Equation (LaTeX)", "E") },
  ],
};

/** The mode a tool belongs to: the Pointer stays in the mode it is picked in. */
export function modeFor(tool: DocTool, current: DocMode): DocMode {
  if (tool === "pointer") return current;
  return tool === "text" || tool === "equation" ? "edit" : "read";
}

/** The page's content can be edited: page text loads, text boxes show. */
export function editsOn(mode: DocMode): boolean {
  return mode === "edit";
}

/** Comments can be opened and changed (in Edit only with the Pointer). */
export function commentsOn(mode: DocMode, tool: DocTool): boolean {
  return mode === "read" || tool === "pointer";
}

/** Comments can be added, from a comment tool or the selection's Highlight. */
export function commentsAddable(mode: DocMode): boolean {
  return mode === "read";
}
