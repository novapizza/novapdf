import { beforeEach, describe, expect, it, vi } from "vitest";
import { block } from "../test/fixtures";
import { EMPTY_EDITS } from "./types";
import { MAX_INLINE, clearInlineMath, editsWithMath, inlineMath, mathOf, mathSpans, withMath } from "./inlineMath";

const latex = (t: string) => mathSpans(t).map((s) => s.latex);

beforeEach(clearInlineMath);

// The cases src-tauri/src/worker/inline/tests.rs checks the worker's copy of the rule with.
describe("mathSpans", () => {
  it("takes dollars around LaTeX for mathematics", () => {
    expect(latex("the scope and $q_t^{final}$ is sent")).toEqual(["q_t^{final}"]);
    expect(latex("$x$ and $y_1 + y_2$.")).toEqual(["x", "y_1 + y_2"]);
    expect(latex("($a$)")).toEqual(["a"]);
    expect(mathSpans("é $x$")).toEqual([{ start: 2, end: 5, latex: "x" }]);
  });

  it("leaves prices and lone dollars as text", () => {
    for (const t of ["costs $5 and $6", "$ 5$", "$5 $", "a $ b $ c", "$$", "$", "pay $5 or 10$50", "", "one $x\nnext$ line"]) {
      expect(mathSpans(t), t).toEqual([]);
    }
    expect(mathSpans("\\$5 and 6$")).toEqual([]);
    expect(latex("$a\\$b$")).toEqual(["a\\$b"]);
    expect(latex("$5 then $x$")).toEqual(["5 then $x"]);
    expect(latex("$ then $x$")).toEqual(["x"]);
  });
});

describe("mathSpans on a long line", () => {
  it("scans a line of openers with no closer once", () => {
    const text = "$a ".repeat(66_000);
    const started = performance.now();
    expect(mathSpans(text)).toEqual([]);
    expect(performance.now() - started).toBeLessThan(2000);
    // The next line is still looked at.
    expect(latex("$a $b $c\nthen $x$")).toEqual(["x"]);
  });
});

describe("typesetting", () => {
  it("typesets each piece once, in text style, and keeps its LaTeX", async () => {
    const set = vi.fn(async () => ({ width: 2, height: 1, baseline: 0.8, cmds: [0, 0, 0] }));
    const m = await inlineMath("x_t", set);
    expect(m).toEqual({ latex: "x_t", width: 2, height: 1, baseline: 0.8, cmds: [0, 0, 0] });
    expect(set).toHaveBeenCalledWith("\\textstyle x_t");
    await inlineMath("x_t", set);
    expect(set).toHaveBeenCalledTimes(1);
  });

  it("gives nothing for LaTeX with a mistake in it", async () => {
    expect(await inlineMath("\\frac{", () => Promise.reject(new Error("Missing close brace")))).toBeNull();
  });

  it("forgets the oldest when it has kept a great many", async () => {
    const set = vi.fn(async () => ({ width: 1, height: 1, baseline: 1, cmds: [] }));
    await inlineMath("first", set);
    for (let i = 0; i < 500; i++) await inlineMath(`x_{${i}}`, set);
    await inlineMath("first", set);
    expect(set).toHaveBeenCalledTimes(502);
  });

  it("typesets the mathematics of a text box with MathJax, leaving out what has a mistake", async () => {
    const math = await mathOf("so $x^2$ and $\\frac{$ and $y$");
    expect(math.map((m) => m.latex)).toEqual(["x^2", "y"]);
    expect(math[0].width).toBeGreaterThan(0);
    expect(math[0].cmds.length).toBeGreaterThan(0);
    expect(await mathOf("no maths, costs $5")).toEqual([]);
  }, 20_000);

  it("takes only so many pieces of one box", async () => {
    const set = vi.fn(async () => ({ width: 1, height: 1, baseline: 1, cmds: [] }));
    await inlineMath("x", set);
    expect((await mathOf("$x$ ".repeat(MAX_INLINE + 3))).length).toBe(MAX_INLINE);
  });

  it("adds the mathematics to the boxes that have some, and leaves the rest as they are", async () => {
    const plain = block("a");
    const priced = block("b", { text: "costs $5" });
    const maths = block("c", { text: "is $x$" });
    expect(await withMath(plain)).toBe(plain);
    expect(await withMath(priced)).toBe(priced);
    expect((await withMath(maths)).math?.map((m) => m.latex)).toEqual(["x"]);

    expect(await editsWithMath(null)).toBeNull();
    const none = { ...EMPTY_EDITS, blocks: [plain] };
    expect(await editsWithMath(none)).toBe(none);
    const dollars = { ...EMPTY_EDITS, blocks: [plain, priced] };
    expect(await editsWithMath(dollars)).toBe(dollars);
    const some = { ...EMPTY_EDITS, blocks: [plain, maths] };
    const sent = await editsWithMath(some);
    expect(sent.blocks[0]).toBe(plain);
    expect(sent.blocks[1].math).toHaveLength(1);
    // The edits in the workspace are not changed.
    expect(some.blocks[1].math).toBeUndefined();
  }, 20_000);
});
