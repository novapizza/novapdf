/* Mathematics inside a paragraph: `$…$` in a text box's text. The text is all the
   state there is: what is sent to the worker to draw (a page render, a save, a
   layout) gets each `$…$` typeset here first, and its size and outlines sent with
   the box (`TextBlock.math`). The worker has the same rule for what `$…$` is
   mathematics (`worker/inline.rs`) and matches each to its outlines by the LaTeX,
   so LaTeX that does not typeset is drawn as the text it is. */

import { type Typeset, typeset } from "./equation";
import type { InlineMath, PageEdits, TextBlock } from "./types";

/** Most `$…$` drawn as mathematics in one box, as inline.rs has it. */
export const MAX_INLINE = 64;
/** Most LaTeX whose outlines are kept. */
const MAX_CACHED = 500;

export interface MathSpan {
  /** Where it is in the text, dollars included. */
  start: number;
  end: number;
  latex: string;
}

/** The `$…$` of a text. One opens at a `$` followed by something other than a space
 *  or another `$`, and closes at the next `$` on the line that follows something
 *  other than a space or a backslash and is not followed by a digit: "$5 and $6" is
 *  two prices, and `\$` is a dollar sign. */
export function mathSpans(text: string): MathSpan[] {
  const out: MathSpan[] = [];
  const space = (c: string) => /\s/.test(c);
  let i = 0;
  while (i < text.length) {
    const next = text[i + 1];
    const opens = text[i] === "$" && text[i - 1] !== "\\" && next !== undefined && !space(next) && next !== "$";
    if (!opens) {
      i++;
      continue;
    }
    let close = -1;
    for (let j = i + 2; j < text.length && text[j - 1] !== "\n"; j++) {
      const before = text[j - 1];
      if (text[j] === "$" && !space(before) && before !== "\\" && !/[0-9]/.test(text[j + 1] ?? "")) {
        close = j;
        break;
      }
    }
    if (close < 0) {
      // What closes does not depend on what opened: with no closer for this `$` on
      // its line there is none for a later one either, so the rest of the line is
      // skipped and the scan stays linear in the text.
      const end = text.indexOf("\n", i + 1);
      i = end < 0 ? text.length : end + 1;
      continue;
    }
    out.push({ start: i, end: close + 1, latex: text.slice(i + 1, close) });
    i = close + 1;
  }
  return out;
}

const cache = new Map<string, Promise<InlineMath | null>>();

/** Typesets one `$…$`, in the style of mathematics in a line of text (small
 *  operators, limits beside them). Null when the LaTeX has a mistake in it. */
export function inlineMath(latex: string, set: (latex: string) => Promise<Typeset> = typeset): Promise<InlineMath | null> {
  let hit = cache.get(latex);
  if (!hit) {
    if (cache.size >= MAX_CACHED) cache.clear();
    hit = set(`\\textstyle ${latex}`).then(
      (t) => ({ latex, width: t.width, height: t.height, baseline: t.baseline, cmds: t.cmds }),
      () => null,
    );
    cache.set(latex, hit);
  }
  return hit;
}

/** The mathematics of a text, typeset, in the order it is in the text. */
export async function mathOf(text: string): Promise<InlineMath[]> {
  if (!text.includes("$")) return [];
  const spans = mathSpans(text).slice(0, MAX_INLINE);
  const set = await Promise.all(spans.map((s) => inlineMath(s.latex)));
  return set.filter((m): m is InlineMath => m !== null);
}

/** A text box as the worker draws it: with its mathematics typeset. */
export async function withMath(block: TextBlock): Promise<TextBlock> {
  const math = await mathOf(block.text);
  return math.length ? { ...block, math } : block;
}

/** A page's edits as the worker draws them. The same object when no text box has
 *  mathematics, so nothing is typeset or copied for an ordinary page. */
export async function editsWithMath<E extends PageEdits | null>(edits: E): Promise<E> {
  if (!edits || !edits.blocks.some((b) => b.text.includes("$"))) return edits;
  const blocks = await Promise.all(edits.blocks.map(withMath));
  return blocks.every((b, i) => b === edits.blocks[i]) ? edits : { ...edits, blocks };
}

/** Forgets what was typeset (tests). */
export function clearInlineMath() {
  cache.clear();
}
