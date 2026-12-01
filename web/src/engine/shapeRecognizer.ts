import type { RoughKind } from "../types";

/** A freehand stroke snapped to a clean rough primitive; line/arrow keep direction (x1,y1 → x2,y2). */
export interface RecognizedShape {
  readonly kind: RoughKind;
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
}

type Pt = readonly [number, number, ...number[]];

const MIN_EXTENT = 8;
/** Closed-loop fit tolerance: mean |r − 1| in the unit ball of the winning norm. */
const MAX_FIT_ERROR = 0.16;
const STRAIGHT_RATIO = 0.9;
const SHAFT_RATIO = 0.86;

function pathLength(points: readonly Pt[], from = 0, to = points.length - 1): number {
  let len = 0;
  for (let i = from + 1; i <= to; i++) {
    const a = points[i - 1];
    const b = points[i];
    if (a && b) len += Math.hypot(b[0] - a[0], b[1] - a[1]);
  }
  return len;
}

function bbox(points: readonly Pt[]): { x1: number; y1: number; x2: number; y2: number } {
  let x1 = Infinity;
  let y1 = Infinity;
  let x2 = -Infinity;
  let y2 = -Infinity;
  for (const [x, y] of points) {
    x1 = Math.min(x1, x);
    y1 = Math.min(y1, y);
    x2 = Math.max(x2, x);
    y2 = Math.max(y2, y);
  }
  return { x1, y1, x2, y2 };
}

const dist = (a: Pt, b: Pt): number => Math.hypot(b[0] - a[0], b[1] - a[1]);

/**
 * Closed loops are scored against the three unit balls that share their bounding box:
 * L2 (ellipse), L∞ (rectangle) and L1 (diamond). The norm whose |r − 1| error is lowest wins.
 */
export function closedFitErrors(points: readonly Pt[]): Record<"ellipse" | "rect" | "diamond", number> {
  const b = bbox(points);
  const cx = (b.x1 + b.x2) / 2;
  const cy = (b.y1 + b.y2) / 2;
  const rx = Math.max(1e-6, (b.x2 - b.x1) / 2);
  const ry = Math.max(1e-6, (b.y2 - b.y1) / 2);
  let ellipse = 0;
  let rect = 0;
  let diamond = 0;
  for (const [x, y] of points) {
    const nx = Math.abs(x - cx) / rx;
    const ny = Math.abs(y - cy) / ry;
    ellipse += Math.abs(Math.hypot(nx, ny) - 1);
    rect += Math.abs(Math.max(nx, ny) - 1);
    diamond += Math.abs(nx + ny - 1);
  }
  const n = points.length;
  return { ellipse: ellipse / n, rect: rect / n, diamond: diamond / n };
}

function recognizeClosed(points: readonly Pt[]): RecognizedShape | null {
  const errors = closedFitErrors(points);
  const [kind, error] = (Object.entries(errors) as ["ellipse" | "rect" | "diamond", number][]).reduce((best, e) => (e[1] < best[1] ? e : best));
  if (error > MAX_FIT_ERROR) return null;
  return { kind, ...bbox(points) };
}

/** Index of the point farthest from the stroke's start: the arrow tip when a head hook follows it. */
function farthestFromStart(points: readonly Pt[]): number {
  const start = points[0];
  let best = 0;
  let bestD = -1;
  points.forEach((p, i) => {
    const d = start ? dist(start, p) : 0;
    if (d > bestD) [best, bestD] = [i, d];
  });
  return best;
}

function recognizeOpen(points: readonly Pt[], total: number): RecognizedShape | null {
  const start = points[0];
  const end = points[points.length - 1];
  if (!start || !end) return null;
  const tipIndex = farthestFromStart(points);
  const tip = points[tipIndex];
  if (!tip) return null;
  const shaft = dist(start, tip);
  const shaftStraight = shaft / Math.max(1e-6, pathLength(points, 0, tipIndex)) >= SHAFT_RATIO;
  const tail = points.slice(tipIndex);
  const hook = tail.reduce((m, p) => Math.max(m, dist(tip, p)), 0);
  if (shaftStraight && tail.length > 2 && hook >= shaft * 0.08 && hook <= shaft * 0.6) {
    return { kind: "arrow", x1: start[0], y1: start[1], x2: tip[0], y2: tip[1] };
  }
  if (dist(start, end) / total >= STRAIGHT_RATIO) return { kind: "line", x1: start[0], y1: start[1], x2: end[0], y2: end[1] };
  return null;
}

/** Draw-to-shape (⇧X): snap a freehand stroke to rect / diamond / ellipse / line / arrow, or null to keep the ink. */
export function recognizeShape(points: readonly Pt[]): RecognizedShape | null {
  if (points.length < 3) return null;
  const b = bbox(points);
  const extent = Math.max(b.x2 - b.x1, b.y2 - b.y1);
  if (extent < MIN_EXTENT) return null;
  const total = pathLength(points);
  const first = points[0];
  const last = points[points.length - 1];
  if (!first || !last) return null;
  const closed = dist(first, last) <= extent * 0.3 && total >= extent * 2.2;
  return closed ? recognizeClosed(points) : recognizeOpen(points, total);
}
