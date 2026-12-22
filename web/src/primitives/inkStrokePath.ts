import { getStroke } from "perfect-freehand";
import type { InkPoint, InkShape } from "../types";

const coordOf = (point: readonly number[] | undefined, axis: 0 | 1): number => point?.[axis] ?? 0;

export function outlinePath(outline: readonly (readonly number[])[]): string {
  if (outline.length < 2) return "";
  const first = outline[0];
  if (!first) return "";
  const parts: string[] = new Array(outline.length + 2);
  parts[0] = `M ${coordOf(first, 0).toFixed(2)} ${coordOf(first, 1).toFixed(2)} Q`;
  for (let i = 0; i < outline.length; i++) {
    const a = outline[i];
    const b = outline[(i + 1) % outline.length];
    const ax = coordOf(a, 0);
    const ay = coordOf(a, 1);
    parts[i + 1] = `${ax.toFixed(2)} ${ay.toFixed(2)} ${((ax + coordOf(b, 0)) * 0.5).toFixed(2)} ${((ay + coordOf(b, 1)) * 0.5).toFixed(2)}`;
  }
  parts[outline.length + 1] = "Z";
  return parts.join(" ");
}

export function strokePath(points: readonly InkPoint[], size: number, highlighter = false): string {
  const len = points.length;
  if (len === 0) return "";
  if (highlighter) {
    return outlinePath(getStroke(points as unknown as number[][], {
      size,
      thinning: 0,
      simulatePressure: false,
      last: true,
    }));
  }
  let simulate = true;
  for (let i = 0; i < len; i++) {
    if (points[i]?.[2] !== 0.5) {
      simulate = false;
      break;
    }
  }
  const outline = getStroke(points as unknown as number[][], {
    size,
    thinning: 0.62,
    smoothing: 0.5,
    streamline: 0.45,
    simulatePressure: simulate,
    start: { taper: size * 2, cap: true },
    end: { taper: size * 3, cap: true },
  });
  return outlinePath(outline);
}

export const DEFAULT_STROKE_WIDTH = 4;

export const HIGHLIGHT_OPACITY = 0.38;

export function freehandPath(shape: Extract<InkShape, { kind: "stroke" }>): string {
  const size = (shape.size * (shape.strokeWidth ?? DEFAULT_STROKE_WIDTH)) / DEFAULT_STROKE_WIDTH;
  return strokePath(shape.points, size, shape.highlighter);
}
