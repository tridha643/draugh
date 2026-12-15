import type { ArrowStyle } from "../types";

/** SVG repeats a single dash length as an equal gap. An odd count ends on ink, an even count closes a loop. */
export function dashLength(length: number, width: number, closed: boolean): number {
  const target = 4 * width;
  if (!(length > 0) || !(target > 0)) return target;
  const ends = closed ? 0 : 1;
  const pairs = Math.max(closed ? 1 : 0, Math.round((length / target - ends) / 2));
  return length / (2 * pairs + ends);
}

let measure: SVGPathElement | undefined;

function pathLength(d: string): number {
  if (typeof document === "undefined") return 0;
  measure ??= document.createElementNS("http://www.w3.org/2000/svg", "path");
  measure.setAttribute("d", d);
  return measure.getTotalLength?.() ?? 0;
}

/** Round caps make zero-length strokes into circles. Fit a whole number of gaps to the path. */
export function pathDash(
  style: ArrowStyle | undefined,
  d: string,
  width: number,
  closed = false,
): number | string | undefined {
  if (style === "dashed") return dashLength(pathLength(d), width, closed);
  if (style !== "dotted" || width <= 0) return undefined;
  const length = pathLength(d);
  const gap = 3 * width;
  return "0 " + (length ? length / Math.max(1, Math.round(length / gap)) : gap);
}
