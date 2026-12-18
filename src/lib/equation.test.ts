import { describe, expect, it, vi } from "vitest";
import {
  CLOSE,
  CURVE,
  LINE,
  MAX_LATEX_CHARS,
  MOVE,
  PART,
  type Tree,
  clipPolygon,
  outlines,
  parsePath,
  parseTransform,
  partPaths,
  typeset,
} from "./equation";

/** The numbers each command of `cmds` carries. */
function ops(cmds: number[]): number[] {
  const out: number[] = [];
  for (let k = 0; k < cmds.length; ) {
    out.push(cmds[k]);
    k += 1 + (cmds[k] === MOVE || cmds[k] === LINE ? 2 : cmds[k] === CURVE ? 6 : 0);
  }
  return out;
}

describe("transforms and path data", () => {
  it("reads translate, scale and matrix, in order", () => {
    expect(parseTransform("translate(10,20)")).toEqual([1, 0, 0, 1, 10, 20]);
    expect(parseTransform("translate(0 -0.5)")).toEqual([1, 0, 0, 1, 0, -0.5]);
    expect(parseTransform("scale(2)")).toEqual([2, 0, 0, 2, 0, 0]);
    // translate, then scale applies first to the point: (1, 1) -> (2, 3) -> (12, 23).
    expect(parseTransform("translate(10,20) scale(2,3)")).toEqual([2, 0, 0, 3, 10, 20]);
    expect(parseTransform("matrix(1,2,3,4,5,6)")).toEqual([1, 2, 3, 4, 5, 6]);
    expect(parseTransform(null)).toEqual([1, 0, 0, 1, 0, 0]);
    expect(() => parseTransform("rotate(45)")).toThrow("Unsupported transform");
  });

  it("parses absolute, relative, H/V, quadratic and smooth commands into lines and cubics", () => {
    const subs = parsePath("M0 0L10 0H20V10Q20 20 10 20T0 20Zm5 5l1 1c1 0 2 0 2 1s1 1 2 1z");
    expect(subs).toHaveLength(2);
    const [a, b] = subs;
    expect(a.start).toEqual([0, 0]);
    expect(a.closed).toBe(true);
    expect(a.segs.map((s) => s.op)).toEqual([LINE, LINE, LINE, CURVE, CURVE]);
    // Q 20 20 -> 10 20 from (20, 10): control points 2/3 of the way to the quadratic's.
    const q = a.segs[3] as { c1: number[]; c2: number[]; p: number[] };
    expect(q.c1[0]).toBeCloseTo(20);
    expect(q.c1[1]).toBeCloseTo(10 + (2 / 3) * 10);
    expect(q.p).toEqual([10, 20]);
    // T mirrors the last quadratic's control point through (10, 20): (0, 20).
    expect((a.segs[4] as { p: number[] }).p).toEqual([0, 20]);
    // After Z, m is relative to the subpath's start (0, 0).
    expect(b.start).toEqual([5, 5]);
    expect(b.segs[0]).toEqual({ op: LINE, p: [6, 6] });
    // s mirrors the last cubic's second control point.
    const s = b.segs[2] as { c1: number[] };
    expect(s.c1).toEqual([8, 8]);
    // Pairs after M are lines.
    expect(parsePath("M0 0 1 1 2 2")[0].segs).toHaveLength(2);
    expect(() => parsePath("M0 0A1 1 0 0 1 2 2")).toThrow("Unsupported path command");
    expect(() => parsePath("0 0")).toThrow("Bad path data");
    expect(() => parsePath("M0")).toThrow("Bad path data");
  });

  it("clips polygons to a box", () => {
    const square: [number, number][] = [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
    ];
    const clipped = clipPolygon(square, [5, -1, 20, 5]);
    const xs = clipped.map((p) => p[0]);
    const ys = clipped.map((p) => p[1]);
    expect(Math.min(...xs)).toBe(5);
    expect(Math.max(...ys)).toBe(5);
    expect(clipPolygon(square, [20, 20, 30, 30])).toEqual([]);
  });

  it("partPaths gives SVG path data per part", () => {
    const cmds = [MOVE, 0, 0, LINE, 1, 0, CLOSE, PART, MOVE, 0, 1, CURVE, 1, 1, 2, 1, 2, 2, CLOSE];
    expect(partPaths(cmds, 10)).toEqual(["M0 0L10 0Z", "M0 10C10 10 20 10 20 20Z"]);
    expect(partPaths([])).toEqual([]);
  });
});

/** A tiny tree in the shape MathJax's adaptor gives. */
type El = { kind: string; attrs?: Record<string, string>; children?: El[]; text?: string };
const tree: Tree<El> = {
  kind: (n) => n.kind,
  attr: (n, name) => n.attrs?.[name] ?? null,
  children: (n) => n.children ?? [],
  text: (n) => n.text ?? "",
};

describe("outlines of an SVG tree", () => {
  it("applies transforms, makes rects parts, and puts the viewBox's corner at 0, 0", () => {
    const root: El = {
      kind: "svg",
      attrs: { viewBox: "0 -1000 2000 1500" },
      children: [
        {
          kind: "g",
          attrs: { transform: "scale(1,-1)" },
          children: [
            { kind: "path", attrs: { d: "M0 0L1000 0L1000 500Z", transform: "translate(500,0)" } },
            { kind: "rect", attrs: { x: "0", y: "200", width: "1000", height: "50" } },
            { kind: "rect", attrs: { x: "0", y: "0", width: "0", height: "50" } },
            { kind: "path", attrs: { d: "" } },
            { kind: "#text" },
          ],
        },
      ],
    };
    const t = outlines(tree, root);
    expect([t.width, t.height, t.baseline]).toEqual([2, 1.5, 1]);
    expect(ops(t.cmds)).toEqual([MOVE, LINE, LINE, CLOSE, PART, MOVE, LINE, LINE, LINE, CLOSE]);
    // (500, 0) flipped is (500, 0) -> em (0.5, 1); (1500, 500) flipped is (1500, -500) -> (1.5, 0.5).
    expect(t.cmds.slice(0, 3)).toEqual([MOVE, 0.5, 1]);
    expect(t.cmds.slice(6, 9)).toEqual([LINE, 1.5, 0.5]);
  });

  it("maps a nested svg's viewBox onto its box and clips to it", () => {
    const root: El = {
      kind: "svg",
      attrs: { viewBox: "0 0 1000 1000" },
      children: [
        {
          kind: "svg",
          attrs: { x: "100", y: "0", width: "200", height: "100", viewBox: "0 0 100 100" },
          // 0..200 wide in its viewBox, twice its box: clipped at 100.
          children: [{ kind: "path", attrs: { d: "M0 0H200V100H0Z" } }],
        },
      ],
    };
    const t = outlines(tree, root);
    const xs = t.cmds.filter((_, k) => k % 3 === 1);
    expect(Math.min(...xs)).toBeCloseTo(0.1);
    expect(Math.max(...xs)).toBeCloseTo(0.3);
  });

  it("refuses text and a bad viewBox", () => {
    const withText: El = { kind: "svg", attrs: { viewBox: "0 0 10 10" }, children: [{ kind: "text", children: [], text: "中" }] };
    expect(() => outlines({ ...tree, text: () => "中" }, withText)).toThrow("“中” can't be drawn in an equation.");
    expect(() => outlines(tree, { kind: "svg", attrs: {} })).toThrow("Could not typeset");
  });
});

describe("typesetting LaTeX with MathJax", () => {
  it("typesets a fraction into parts in its box", async () => {
    const t = await typeset("\\frac{a}{b}");
    expect(t.width).toBeGreaterThan(0.5);
    expect(t.height).toBeGreaterThan(1);
    expect(t.baseline).toBeGreaterThan(0);
    expect(t.baseline).toBeLessThan(t.height);
    // a, b and the fraction bar.
    expect(ops(t.cmds).filter((o) => o === PART)).toHaveLength(2);
    for (let k = 0; k < t.cmds.length; ) {
      const op = t.cmds[k];
      const n = op === MOVE || op === LINE ? 2 : op === CURVE ? 6 : 0;
      for (let j = 0; j < n; j += 2) {
        expect(t.cmds[k + 1 + j]).toBeGreaterThanOrEqual(-0.01);
        expect(t.cmds[k + 1 + j]).toBeLessThanOrEqual(t.width + 0.01);
        expect(t.cmds[k + 2 + j]).toBeGreaterThanOrEqual(-0.01);
        expect(t.cmds[k + 2 + j]).toBeLessThanOrEqual(t.height + 0.01);
      }
      k += 1 + n;
    }
  });

  it("stretches and clips large delimiters, and typesets AMS environments", async () => {
    const t = await typeset("\\left\\{\\begin{matrix}a\\\\b\\\\c\\\\d\\end{matrix}\\right.");
    expect(t.height).toBeGreaterThan(3);
    expect((await typeset("\\begin{aligned} x &= 1 \\\\ y &= 2 \\end{aligned}")).cmds.length).toBeGreaterThan(0);
  });

  it("says what is wrong", async () => {
    await expect(typeset("\\frac{1}{")).rejects.toThrow("Missing close brace");
    await expect(typeset("\\frac{1}{")).rejects.toBeInstanceOf(Error);
    await expect(typeset("\\color{red}{x}")).rejects.toThrow("Undefined control sequence");
    await expect(typeset("\\text{中}")).rejects.toThrow("can't be drawn");
    await expect(typeset("   ")).rejects.toThrow("Type an equation");
    await expect(typeset("x".repeat(MAX_LATEX_CHARS + 1))).rejects.toThrow("too long");
  });
});

describe("more path forms and limits", () => {
  it("smooth curves without a curve before start at the current point; relative h and v", () => {
    const [sub] = parsePath("M0 0S5 5 10 0T20 0h5v5C1 2 3 4 5 6");
    const s = sub.segs[0] as { c1: number[] };
    expect(s.c1).toEqual([0, 0]);
    const t = sub.segs[1] as { c1: number[]; p: number[] };
    expect(t.c1).toEqual([10, 0]);
    expect(sub.segs[2]).toEqual({ op: LINE, p: [25, 0] });
    expect(sub.segs[3]).toEqual({ op: LINE, p: [25, 5] });
    expect(sub.closed).toBe(false);
    // Z with nothing open is ignored.
    expect(parsePath("Z")).toEqual([]);
  });

  it("refuses an equation with too many parts", () => {
    const rects: El[] = Array.from({ length: 5002 }, () => ({ kind: "rect", attrs: { width: "1", height: "1" } }));
    expect(() => outlines(tree, { kind: "svg", attrs: { viewBox: "0 0 10 10" }, children: rects })).toThrow("too large");
  });

  it("nested svgs clip to the overlap of their boxes; one without a viewBox maps 1:1", () => {
    const inner: El = {
      kind: "svg",
      attrs: { x: "50", y: "0", width: "100", height: "100" },
      children: [{ kind: "path", attrs: { d: "M0 0H300V100H0Z" } }],
    };
    const root: El = {
      kind: "svg",
      attrs: { viewBox: "0 0 1000 1000" },
      children: [{ kind: "svg", attrs: { x: "0", y: "0", width: "100", height: "100", viewBox: "0 0 100 100" }, children: [inner] }],
    };
    const xs = outlines(tree, root).cmds.filter((_, k) => k % 3 === 1);
    expect(Math.min(...xs)).toBeCloseTo(0.05);
    expect(Math.max(...xs)).toBeCloseTo(0.1);
    // Clipped away entirely: nothing drawn for it.
    const gone: El = {
      kind: "svg",
      attrs: { viewBox: "0 0 1000 1000" },
      children: [{ kind: "svg", attrs: { x: "0", y: "0", width: "10", height: "10", viewBox: "500 500 10 10" }, children: [{ kind: "path", attrs: { d: "M0 0H1V1Z" } }] }],
    };
    expect(outlines(tree, gone).cmds).toEqual([]);
  });

  it("a curve inside a clipped svg is cut into lines", () => {
    const root: El = {
      kind: "svg",
      attrs: { viewBox: "0 0 1000 1000" },
      children: [{ kind: "svg", attrs: { x: "0", y: "0", width: "100", height: "100", viewBox: "0 0 100 100" }, children: [{ kind: "path", attrs: { d: "M0 0C50 0 100 50 100 100L0 100Z" } }] }],
    };
    expect(ops(outlines(tree, root).cmds).filter((o) => o === CURVE)).toEqual([]);
  });
});

describe("loading MathJax", () => {
  it("a failed load is tried again next time", async () => {
    vi.resetModules();
    vi.doMock("mathjax-full/js/mathjax.js", () => {
      throw new Error("offline");
    });
    const first = await import("./equation");
    await expect(first.typeset("x")).rejects.toThrow();
    vi.doUnmock("mathjax-full/js/mathjax.js");
    // The same module loads MathJax again rather than keep the failure.
    await expect(first.typeset("x")).resolves.toMatchObject({ width: expect.any(Number) });
  });
});
