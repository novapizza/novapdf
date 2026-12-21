// The real look of text while it is typed. The typing box is plain text in one
// font; what is saved may not be: each part of a paragraph keeps its own style, `$…$`
// becomes mathematics, a character the file's font lacks is drawn in another. When
// it may differ, the page is rendered with the draft on it and the part where the
// draft is shows under the typing box.

import { estimateBlockBox } from "./fontCss";
import { takeParagraph } from "./paragraphs";
import type { PageEdits, PageText, Paragraph, Rect, TextBlock } from "./types";

/** What is being typed: the draft, the paragraph of the file it replaces (if any),
 *  and whether it is a text box that is not on the page yet. */
export interface Draft {
  draft: TextBlock;
  paragraph: Paragraph | null;
  isNew: boolean;
  font?: { kept: boolean; missing: string } | null;
  budget?: { lines: number | null; width?: number | null };
}

/** Whether what is saved may look different from the typing box: a paragraph in
 *  several styles, mathematics between dollars, or a font that could not be kept. */
export function wantsPreview(e: Draft): boolean {
  return !!e.paragraph?.mixedStyles || e.draft.text.includes("$") || e.font?.kept === false;
}

/** The page's edits with the draft as if typing had just finished: a paragraph's
 *  objects removed and its block added (with the other paragraphs of `text`, the page
 *  as shown, that drew with them kept), a new text box added, a text box that was
 *  there replaced. Null for a draft with no text: there is nothing to show. */
export function withDraft(edits: PageEdits, e: Draft, text?: PageText | null): PageEdits | null {
  const d = e.draft;
  if (d.text.trim() === "") return null;
  // The paragraphs kept get ids of their own, the same on every call.
  if (e.paragraph) return takeParagraph(edits, e.paragraph, text ?? undefined, d, (q) => `kept-${q.id}`);
  if (e.isNew) return { ...edits, blocks: [...edits.blocks, d] };
  return { ...edits, blocks: edits.blocks.map((b) => (b.id === d.id ? d : b)) };
}

/** Room shown around the draft, in points: a subscript hangs under the last line. */
const PAD = 3;

/** The part of the page the draft takes up, in points: its box as estimated, as many
 *  lines tall and as wide as the worker measured when it has. */
export function previewRegion(e: Draft): Rect {
  const d = e.draft;
  const box = estimateBlockBox(d);
  const lines = Math.max(e.budget?.lines ?? 0, 1);
  const height = Math.max(box.height, (lines - 1) * d.size * d.lineHeight + d.size * 1.15);
  const width = Math.max(box.width, e.budget?.width ?? 0);
  // A line wider than its box grows away from the edge it is aligned to.
  const over = width - box.width;
  const x = d.align === "right" ? box.x - over : d.align === "center" ? box.x - over / 2 : box.x;
  return { x: x - PAD, y: box.y - PAD, width: width + 2 * PAD, height: height + 2 * PAD };
}
