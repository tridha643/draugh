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

export function pathLength(d: string | number): number {
  if (typeof d === "number") return d;
  if (typeof document === "undefined" || !d) return 0;
  if (measure?.ownerDocument !== document) measure = document.createElementNS("http://www.w3.org/2000/svg", "path");
  measure.setAttribute("d", d);
  return measure.getTotalLength?.() ?? 0;
}

export interface PathDashes {
  readonly dash?: number | string;
  readonly dashOffset?: number;
}

export function pathDashes(
  style: ArrowStyle | undefined,
  d: string | number,
  width: number,
  direction: "forward" | "reverse" | "closed" = "forward",
): PathDashes {
  if (style === "flow" && direction !== "closed") {
    // Move exactly one dash and gap per cycle, independent of the route length.
    const dash = 4 * width;
    return { dash, dashOffset: direction === "reverse" ? 2 * dash : -2 * dash };
  }
  if (style === "dashed" || style === "flow") return { dash: dashLength(pathLength(d), width, direction === "closed") };
  if (style !== "dotted" || width <= 0) return {};
  // Round caps make zero-length strokes into circles. Fit a whole number of gaps to the path.
  const length = pathLength(d);
  const gap = 3 * width;
  return { dash: "0 " + (length ? length / Math.max(1, Math.round(length / gap)) : gap) };
}
