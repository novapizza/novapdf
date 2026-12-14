import type { RGB } from "./types";

/* The Highlight tool's cursor: the macOS I-beam (thin, curved ends, a white
   outline, a soft shadow) over a band of the colour it will highlight with, so
   the colour shows where you are about to drag. Drawn at runtime, since the
   colour changes with the swatches, as PNG at 1x and 2x (WebKit doesn't draw
   SVG cursors). The hotspot is the middle of the I-beam. */

/** The I-beam: curved ends, no crossbar (the add cursor's I-beam). */
const IBEAM =
  "M5 2.4 C6.7 2.4 7.4 3.6 7.4 5.6 C7.4 3.6 8.1 2.4 9.8 2.4 M7.4 5.6 V15.6 M5 18.8 C6.7 18.8 7.4 17.6 7.4 15.6 C7.4 17.6 8.1 18.8 9.8 18.8";
const SIZE = 24;
const HOT = "7 11";

const cache = new Map<string, string>();

/** One PNG of the cursor at `scale`, or null where there is no canvas. */
function draw(rgb: RGB, scale: number): string | null {
  const canvas = document.createElement("canvas");
  canvas.width = SIZE * scale;
  canvas.height = SIZE * scale;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.scale(scale, scale);
  // The band: the highlight colour, running down behind the I-beam's stem.
  ctx.fillStyle = `rgb(${rgb.join(", ")})`;
  ctx.fillRect(3.4, 4.1, 8, 13);
  const beam = new Path2D(IBEAM);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.shadowColor = "rgba(0, 0, 0, 0.35)";
  ctx.shadowBlur = 1.1 * scale;
  ctx.shadowOffsetY = 0.5 * scale;
  ctx.strokeStyle = "#fff";
  ctx.lineWidth = 3.2;
  ctx.stroke(beam);
  ctx.shadowColor = "transparent";
  ctx.strokeStyle = "#000";
  ctx.lineWidth = 1.3;
  ctx.stroke(beam);
  return canvas.toDataURL("image/png");
}

/** The CSS cursor for Highlight over text in `rgb`; the plain I-beam if it
 *  can't be drawn. */
export function highlightCursor(rgb: RGB): string {
  const key = rgb.join(",");
  const hit = cache.get(key);
  if (hit) return hit;
  const one = draw(rgb, 1);
  const two = one && draw(rgb, 2);
  const css = one && two ? `-webkit-image-set(url("${one}") 1x, url("${two}") 2x) ${HOT}, text` : "text";
  cache.set(key, css);
  return css;
}

/** For tests. */
export function clearCursorCache() {
  cache.clear();
}
