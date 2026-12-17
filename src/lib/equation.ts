/* Equations: LaTeX typeset by MathJax (TeX input, SVG output with the glyph
   outlines inline) and flattened into the drawing commands the worker draws as
   path objects (`Equation.cmds` in src-tauri/src/protocol.rs). MathJax is loaded
   the first time an equation is typeset, so it stays out of the startup bundle.
   Only the outlines leave this module: MathJax's markup is never put in the page. */

import type { Equation, RGB } from "./types";

export type { Equation };

/** A typeset equation: its box and baseline in ems, and its outlines. */
export interface Typeset {
  width: number;
  height: number;
  /** Baseline, down from the top. */
  baseline: number;
  /** 0 x y move, 1 x y line, 2 x1 y1 x2 y2 x y curve, 3 close, 4 next part. */
  cmds: number[];
}

/** Limits, as protocol.rs checks them. */
export const MAX_LATEX_CHARS = 4096;
const MAX_NUMBERS = 200_000;
const MAX_PARTS = 5000;

export const MOVE = 0;
export const LINE = 1;
export const CURVE = 2;
export const CLOSE = 3;
export const PART = 4;

/** An affine transform: x' = a x + c y + e, y' = b x + d y + f. */
type M = [number, number, number, number, number, number];
const IDENTITY: M = [1, 0, 0, 1, 0, 0];

/** `m` after `n`: n is applied first. */
function compose(m: M, n: M): M {
  return [
    m[0] * n[0] + m[2] * n[1],
    m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3],
    m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4],
    m[1] * n[4] + m[3] * n[5] + m[5],
  ];
}

const apply = (m: M, x: number, y: number): [number, number] => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

function numbers(s: string): number[] {
  return (s.match(/[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g) ?? []).map(Number);
}

/** An SVG `transform` attribute (translate, scale, matrix: what MathJax writes). */
export function parseTransform(t: string | null | undefined): M {
  let m = IDENTITY;
  for (const [, name, args] of (t ?? "").matchAll(/(\w+)\s*\(([^)]*)\)/g)) {
    const n = numbers(args);
    let step: M;
    if (name === "translate") step = [1, 0, 0, 1, n[0] ?? 0, n[1] ?? 0];
    else if (name === "scale") step = [n[0] ?? 1, 0, 0, n[1] ?? n[0] ?? 1, 0, 0];
    else if (name === "matrix" && n.length === 6) step = n as M;
    else throw new Error(`Unsupported transform: ${name}`);
    m = compose(m, step);
  }
  return m;
}

/** One subpath: its points and commands, absolute. */
type Seg = { op: typeof LINE; p: [number, number] } | { op: typeof CURVE; c1: [number, number]; c2: [number, number]; p: [number, number] };
interface Sub {
  start: [number, number];
  segs: Seg[];
  closed: boolean;
}

/** SVG path data as subpaths of lines and cubic curves (quadratics are raised,
 *  smooth curves mirrored). Arcs are not supported: MathJax's fonts have none. */
export function parsePath(d: string): Sub[] {
  const tokens = d.match(/[a-zA-Z]|[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g) ?? [];
  const subs: Sub[] = [];
  let i = 0;
  let cmd = "";
  let cur: [number, number] = [0, 0];
  let start: [number, number] = [0, 0];
  let lastCtrl: [number, number] | null = null;
  let lastQuad: [number, number] | null = null;
  let sub: Sub | null = null;
  const num = () => {
    const v = Number(tokens[i++]);
    if (!Number.isFinite(v)) throw new Error("Bad path data");
    return v;
  };
  const open = () => {
    if (!sub) {
      sub = { start: [...cur], segs: [], closed: false };
      subs.push(sub);
    }
    return sub;
  };
  while (i < tokens.length) {
    if (/[a-zA-Z]/.test(tokens[i])) cmd = tokens[i++];
    else if (!cmd) throw new Error("Bad path data");
    const rel = cmd === cmd.toLowerCase();
    const at = (x: number, y: number): [number, number] => (rel ? [cur[0] + x, cur[1] + y] : [x, y]);
    const C = cmd.toUpperCase();
    let ctrl: [number, number] | null = null;
    let quad: [number, number] | null = null;
    if (C === "M") {
      cur = at(num(), num());
      start = [...cur];
      sub = null;
      open();
      cmd = rel ? "l" : "L"; // further pairs are lines
    } else if (C === "L" || C === "H" || C === "V") {
      const p: [number, number] =
        C === "L" ? at(num(), num()) : C === "H" ? [rel ? cur[0] + num() : num(), cur[1]] : [cur[0], rel ? cur[1] + num() : num()];
      open().segs.push({ op: LINE, p });
      cur = p;
    } else if (C === "C" || C === "S") {
      const c1: [number, number] = C === "C" ? at(num(), num()) : lastCtrl ? [2 * cur[0] - lastCtrl[0], 2 * cur[1] - lastCtrl[1]] : [...cur];
      const c2 = at(num(), num());
      const p = at(num(), num());
      open().segs.push({ op: CURVE, c1, c2, p });
      ctrl = c2;
      cur = p;
    } else if (C === "Q" || C === "T") {
      const q: [number, number] = C === "Q" ? at(num(), num()) : lastQuad ? [2 * cur[0] - lastQuad[0], 2 * cur[1] - lastQuad[1]] : [...cur];
      const p = at(num(), num());
      // The cubic with the same shape as the quadratic.
      const c1: [number, number] = [cur[0] + (2 / 3) * (q[0] - cur[0]), cur[1] + (2 / 3) * (q[1] - cur[1])];
      const c2: [number, number] = [p[0] + (2 / 3) * (q[0] - p[0]), p[1] + (2 / 3) * (q[1] - p[1])];
      open().segs.push({ op: CURVE, c1, c2, p });
      quad = q;
      cur = p;
    } else if (C === "Z") {
      if (sub) (sub as Sub).closed = true;
      cur = [...start];
      sub = null;
    } else {
      throw new Error(`Unsupported path command: ${cmd}`);
    }
    lastCtrl = ctrl;
    lastQuad = quad;
  }
  return subs;
}

/** A subpath as a polygon (curves cut into short lines), for clipping. */
function flatten(sub: Sub): [number, number][] {
  const pts: [number, number][] = [sub.start];
  let cur = sub.start;
  for (const s of sub.segs) {
    if (s.op === LINE) pts.push(s.p);
    else {
      for (let k = 1; k <= 8; k++) {
        const t = k / 8;
        const u = 1 - t;
        pts.push([
          u * u * u * cur[0] + 3 * u * u * t * s.c1[0] + 3 * u * t * t * s.c2[0] + t * t * t * s.p[0],
          u * u * u * cur[1] + 3 * u * u * t * s.c1[1] + 3 * u * t * t * s.c2[1] + t * t * t * s.p[1],
        ]);
      }
    }
    cur = s.p;
  }
  return pts;
}

/** Clips a polygon to an axis-aligned rectangle (Sutherland–Hodgman). */
export function clipPolygon(pts: [number, number][], [x0, y0, x1, y1]: [number, number, number, number]): [number, number][] {
  const edges: [(p: [number, number]) => boolean, (a: [number, number], b: [number, number]) => [number, number]][] = [
    [(p) => p[0] >= x0, (a, b) => [x0, a[1] + ((b[1] - a[1]) * (x0 - a[0])) / (b[0] - a[0])]],
    [(p) => p[0] <= x1, (a, b) => [x1, a[1] + ((b[1] - a[1]) * (x1 - a[0])) / (b[0] - a[0])]],
    [(p) => p[1] >= y0, (a, b) => [a[0] + ((b[0] - a[0]) * (y0 - a[1])) / (b[1] - a[1]), y0]],
    [(p) => p[1] <= y1, (a, b) => [a[0] + ((b[0] - a[0]) * (y1 - a[1])) / (b[1] - a[1]), y1]],
  ];
  let out = pts;
  for (const [inside, cross] of edges) {
    const input = out;
    out = [];
    for (let k = 0; k < input.length; k++) {
      const a = input[(k + input.length - 1) % input.length];
      const b = input[k];
      if (inside(b)) {
        if (!inside(a)) out.push(cross(a, b));
        out.push(b);
      } else if (inside(a)) out.push(cross(a, b));
    }
  }
  return out;
}

/** The parts drawn so far, in the root SVG's coordinates. */
class Outline {
  cmds: number[] = [];
  parts = 0;

  private room(n: number) {
    if (this.cmds.length + n > MAX_NUMBERS || this.parts > MAX_PARTS) throw new Error("This equation is too large.");
  }

  part() {
    if (this.parts > 0) this.cmds.push(PART);
    this.parts++;
  }

  addSubs(subs: Sub[], m: M, clip: [number, number, number, number] | null) {
    for (const sub of subs) {
      if (clip) {
        const poly = clipPolygon(flatten(sub).map(([x, y]) => apply(m, x, y)), clip);
        if (poly.length < 3) continue;
        this.room(poly.length * 3 + 1);
        poly.forEach(([x, y], k) => this.cmds.push(k ? LINE : MOVE, x, y));
        this.cmds.push(CLOSE);
        continue;
      }
      this.room(3 + sub.segs.length * 7 + 1);
      this.cmds.push(MOVE, ...apply(m, ...sub.start));
      for (const s of sub.segs) {
        if (s.op === LINE) this.cmds.push(LINE, ...apply(m, ...s.p));
        else this.cmds.push(CURVE, ...apply(m, ...s.c1), ...apply(m, ...s.c2), ...apply(m, ...s.p));
      }
      if (sub.closed) this.cmds.push(CLOSE);
    }
  }
}

/** The DOM-like tree MathJax's lite adaptor gives (only what is read here). */
export interface Tree<N> {
  kind(n: N): string;
  attr(n: N, name: string): string | null;
  children(n: N): N[];
  text(n: N): string;
}

/** The outlines of MathJax's SVG output (`root` its outer `svg`), in ems from the
 *  top-left of its viewBox. Characters MathJax draws as text (outside its fonts)
 *  can't be drawn this way and are refused. */
export function outlines<N>(tree: Tree<N>, root: N): Typeset {
  const vb = numbers(tree.attr(root, "viewBox") ?? "");
  if (vb.length !== 4 || !(vb[2] >= 0 && vb[3] >= 0)) throw new Error("Could not typeset the equation.");
  const out = new Outline();
  const walk = (n: N, m: M, clip: [number, number, number, number] | null) => {
    const kind = tree.kind(n);
    if (kind === "#text" || kind === "#comment" || kind === "title") return;
    if (kind === "text") throw new Error(`“${tree.text(n).trim()}” can't be drawn in an equation.`);
    const own = compose(m, parseTransform(tree.attr(n, "transform")));
    if (kind === "path") {
      const d = tree.attr(n, "d") ?? "";
      const subs = d.trim() ? parsePath(d) : [];
      if (subs.length) {
        out.part();
        out.addSubs(subs, own, clip);
      }
      return;
    }
    if (kind === "rect") {
      const [x, y, w, h] = ["x", "y", "width", "height"].map((k) => Number(tree.attr(n, k) ?? 0));
      if (!(w > 0 && h > 0)) return;
      out.part();
      const sub: Sub = {
        start: [x, y],
        segs: [
          { op: LINE, p: [x + w, y] },
          { op: LINE, p: [x + w, y + h] },
          { op: LINE, p: [x, y + h] },
        ],
        closed: true,
      };
      out.addSubs([sub], own, clip);
      return;
    }
    if (kind === "svg" && n !== root) {
      // A nested svg (stretched delimiters): its viewBox mapped onto its box,
      // and what it draws clipped to that box.
      const [x, y, w, h] = ["x", "y", "width", "height"].map((k) => Number(tree.attr(n, k) ?? 0));
      const v = numbers(tree.attr(n, "viewBox") ?? "");
      const [vx, vy, vw, vh] = v.length === 4 ? v : [0, 0, w, h];
      const sx = vw ? w / vw : 1;
      const sy = vh ? h / vh : 1;
      const inner = compose(own, [sx, 0, 0, sy, x - vx * sx, y - vy * sy]);
      const [ax, ay] = apply(own, x, y);
      const [bx, by] = apply(own, x + w, y + h);
      let box: [number, number, number, number] = [Math.min(ax, bx), Math.min(ay, by), Math.max(ax, bx), Math.max(ay, by)];
      if (clip) box = [Math.max(box[0], clip[0]), Math.max(box[1], clip[1]), Math.min(box[2], clip[2]), Math.min(box[3], clip[3])];
      for (const c of tree.children(n)) walk(c, inner, box);
      return;
    }
    for (const c of tree.children(n)) walk(c, own, clip);
  };
  for (const c of tree.children(root)) walk(c, IDENTITY, null);
  // MathJax's units are thousandths of an em; the viewBox's top-left becomes 0, 0.
  const cmds = out.cmds;
  for (let k = 0; k < cmds.length; ) {
    const op = cmds[k];
    const n = op === MOVE || op === LINE ? 2 : op === CURVE ? 6 : 0;
    for (let j = 0; j < n; j += 2) {
      cmds[k + 1 + j] = round((cmds[k + 1 + j] - vb[0]) / 1000);
      cmds[k + 2 + j] = round((cmds[k + 2 + j] - vb[1]) / 1000);
    }
    k += 1 + n;
  }
  return { width: round(vb[2] / 1000), height: round(vb[3] / 1000), baseline: round(-vb[1] / 1000), cmds };
}

const round = (v: number) => Math.round(v * 10_000) / 10_000;

type Convert = (latex: string) => Typeset;
let engine: Promise<Convert> | null = null;

/** Loads MathJax (TeX with its base and AMS packages, SVG output, outlines inline). */
async function load(): Promise<Convert> {
  const [{ mathjax }, { TeX }, { SVG }, { liteAdaptor }, { RegisterHTMLHandler }] = await Promise.all([
    import("mathjax-full/js/mathjax.js"),
    import("mathjax-full/js/input/tex.js"),
    import("mathjax-full/js/output/svg.js"),
    import("mathjax-full/js/adaptors/liteAdaptor.js"),
    import("mathjax-full/js/handlers/html.js"),
    import("mathjax-full/js/input/tex/base/BaseConfiguration.js"),
    import("mathjax-full/js/input/tex/ams/AmsConfiguration.js"),
  ]);
  const adaptor = liteAdaptor();
  RegisterHTMLHandler(adaptor);
  const tex = new TeX({
    packages: ["base", "ams"],
    // A mistake in the LaTeX is an error to show, not red text in the equation.
    formatError: (_jax: unknown, err: Error) => {
      throw err;
    },
  });
  const svg = new SVG({ fontCache: "none" });
  const doc = mathjax.document("", { InputJax: tex, OutputJax: svg });
  type LiteNode = Parameters<typeof adaptor.kind>[0];
  const tree: Tree<LiteNode> = {
    kind: (n) => adaptor.kind(n),
    attr: (n, name) => (adaptor.kind(n).startsWith("#") ? null : (adaptor.getAttribute(n as never, name) ?? null)),
    children: (n) => (adaptor.kind(n).startsWith("#") ? [] : adaptor.childNodes(n as never)),
    text: (n) => adaptor.textContent(n as never),
  };
  return (latex) => {
    const container = doc.convert(latex, { display: true });
    const root = adaptor.childNodes(container).find((c: LiteNode) => adaptor.kind(c) === "svg");
    if (!root) throw new Error("Could not typeset the equation.");
    return outlines(tree, root);
  };
}

/** Typesets LaTeX into outlines. Throws an Error whose message says what is wrong. */
export async function typeset(latex: string): Promise<Typeset> {
  const source = latex.trim();
  if (!source) throw new Error("Type an equation in LaTeX.");
  if (source.length > MAX_LATEX_CHARS) throw new Error("This equation is too long.");
  engine ??= load();
  const convert = await engine.catch((e) => {
    engine = null;
    throw e;
  });
  try {
    return convert(source);
  } catch (e) {
    // MathJax's TeX errors are not Error objects: keep their message.
    throw e instanceof Error ? e : new Error(String((e as { message?: unknown })?.message ?? e));
  }
}

/** SVG path data for one part of `cmds`, scaled by `scale` (for the preview). */
export function partPaths(cmds: number[], scale = 1): string[] {
  const parts: string[] = [];
  let d = "";
  const n = (v: number) => String(round(v * scale));
  for (let k = 0; k < cmds.length; ) {
    const op = cmds[k];
    if (op === MOVE || op === LINE) {
      d += `${op === MOVE ? "M" : "L"}${n(cmds[k + 1])} ${n(cmds[k + 2])}`;
      k += 3;
    } else if (op === CURVE) {
      d += `C${cmds.slice(k + 1, k + 7).map(n).join(" ")}`;
      k += 7;
    } else {
      if (op === CLOSE) d += "Z";
      else if (d) {
        parts.push(d);
        d = "";
      }
      k += 1;
    }
  }
  if (d) parts.push(d);
  return parts;
}

/** An equation from typeset LaTeX, its box's top-left at (x, y). */
export function makeEquation(id: string, latex: string, t: Typeset, x: number, y: number, size: number, color: RGB): Equation {
  return { id, latex: latex.trim(), x, y, size, color, width: t.width, height: t.height, cmds: t.cmds };
}
