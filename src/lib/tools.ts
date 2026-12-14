import type { IconName } from "../components/nova/Icon";
import { withKey } from "./keys";

/** The document view's tools. The Pointer does what Hand, Select text and
 *  Edit text did (Jasper, 2026-12-11): a click on a paragraph edits it, a drag
 *  over text selects it, a click on a comment opens it, text boxes select and
 *  drag. Add text places text boxes; Highlight, Note and Draw add comments. */
export type DocTool = "pointer" | "text" | "highlight" | "note" | "ink";

export const DOC_TOOLS: { key: DocTool; label: string; icon: IconName; tip: string }[] = [
  { key: "pointer", label: "Pointer", icon: "select", tip: withKey("Pointer", "V") },
  { key: "text", label: "Add text", icon: "text_box", tip: withKey("Add text", "T") },
  { key: "note", label: "Note", icon: "note", tip: "Note" },
  { key: "highlight", label: "Highlight", icon: "highlight", tip: "Highlight" },
  { key: "ink", label: "Draw", icon: "draw", tip: "Draw" },
];

/** The page's content can be edited: page text loads, text boxes show. */
export function editsOn(t: DocTool): boolean {
  return t === "pointer" || t === "text";
}

/** Comments can be opened, changed and added. */
export function commentsOn(t: DocTool): boolean {
  return t !== "text";
}
