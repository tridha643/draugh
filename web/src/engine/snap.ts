import type { Point } from "../../../src/domain/geo";
import { type SnapAnchor, SNAP_ANCHORS } from "../../../src/domain/board-values";
import { boundsCenter, rotatePoint } from "./planeGeometry";
import { type SnapTarget, targetKeyOf, portPoint } from "./snapTargets";

export const SNAP_RADIUS_PX = 28;

export interface SnapHit {
  readonly target: SnapTarget;
  readonly anchor: SnapAnchor;
  readonly point: Point;
}

function distanceTo(t: SnapTarget, p: Point): number {
  const b = t.bounds;
  let qx = p.x;
  let qy = p.y;
  if (t.rotation !== 0) {
    const q = rotatePoint(p, boundsCenter(b), -t.rotation);
    qx = q.x;
    qy = q.y;
  }
  const dx = Math.max(b.x - qx, 0, qx - (b.x + b.w));
  const dy = Math.max(b.y - qy, 0, qy - (b.y + b.h));
  const outside = Math.hypot(dx, dy);
  if (t.kind !== "frame" || outside > 0) return outside;
  return Math.min(qx - b.x, b.x + b.w - qx, qy - b.y, b.y + b.h - qy);
}

function nearestPort(t: SnapTarget, p: Point): SnapHit {
  let bestAnchor: SnapAnchor = SNAP_ANCHORS[0]!;
  let bestPoint = portPoint(t, bestAnchor);
  let bestD = Math.hypot(bestPoint.x - p.x, bestPoint.y - p.y);
  for (let i = 1; i < SNAP_ANCHORS.length; i++) {
    const anchor = SNAP_ANCHORS[i]!;
    const point = portPoint(t, anchor);
    const d = Math.hypot(point.x - p.x, point.y - p.y);
    if (d < bestD) {
      bestAnchor = anchor;
      bestPoint = point;
      bestD = d;
    }
  }
  return { target: t, anchor: bestAnchor, point: bestPoint };
}

export interface SnapTargetIndex {
  readonly targets: readonly SnapTarget[];
  readonly byKey: ReadonlyMap<string, SnapTarget>;
  readonly minX: Float64Array;
  readonly maxX: Float64Array;
  readonly minY: Float64Array;
  readonly maxY: Float64Array;
  readonly area: Float64Array;
  readonly keys: readonly string[];
}

export function createSnapTargetIndex(targets: readonly SnapTarget[]): SnapTargetIndex {
  const n = targets.length;
  const minX = new Float64Array(n);
  const maxX = new Float64Array(n);
  const minY = new Float64Array(n);
  const maxY = new Float64Array(n);
  const area = new Float64Array(n);
  const keys = new Array<string>(n);
  const byKey = new Map<string, SnapTarget>();
  for (let i = 0; i < n; i++) {
    const t = targets[i]!;
    const b = t.bounds;
    const key = targetKeyOf(t);
    keys[i] = key;
    byKey.set(key, t);
    area[i] = b.w * b.h;
    if (t.rotation === 0) {
      minX[i] = b.x;
      maxX[i] = b.x + b.w;
      minY[i] = b.y;
      maxY[i] = b.y + b.h;
    } else {
      const cx = b.x + b.w * 0.5;
      const cy = b.y + b.h * 0.5;
      const r = Math.hypot(b.w, b.h) * 0.5;
      minX[i] = cx - r;
      maxX[i] = cx + r;
      minY[i] = cy - r;
      maxY[i] = cy + r;
    }
  }
  return { targets, byKey, minX, maxX, minY, maxY, area, keys };
}

export function findSnapIndexed(p: Point, index: SnapTargetIndex, threshold: number, exclude: string | null = null): SnapHit | null {
  let best: SnapTarget | null = null;
  let bestD = Infinity;
  let bestArea = Infinity;
  const px = p.x;
  const py = p.y;
  const { targets, minX, maxX, minY, maxY, area, keys } = index;
  for (let i = 0; i < targets.length; i++) {
    const reach = bestD < threshold ? bestD : threshold;
    if (px < minX[i]! - reach || px > maxX[i]! + reach || py < minY[i]! - reach || py > maxY[i]! + reach) continue;
    if (exclude !== null && keys[i] === exclude) continue;
    const t = targets[i]!;
    const d = distanceTo(t, p);
    const a = area[i]!;
    if (d > threshold || d > bestD || (d === bestD && a >= bestArea)) continue;
    best = t;
    bestD = d;
    bestArea = a;
  }
  return best ? nearestPort(best, p) : null;
}

export function findSnap(p: Point, targets: readonly SnapTarget[], threshold: number, exclude: string | null = null): SnapHit | null {
  let best: SnapTarget | null = null;
  let bestD = Infinity;
  let bestArea = Infinity;
  for (const t of targets) {
    if (exclude !== null && targetKeyOf(t) === exclude) continue;
    if (t.rotation === 0) {
      const reach = bestD < threshold ? bestD : threshold;
      const b = t.bounds;
      if (p.x < b.x - reach || p.x > b.x + b.w + reach || p.y < b.y - reach || p.y > b.y + b.h + reach) continue;
    }
    const d = distanceTo(t, p);
    const area = t.bounds.w * t.bounds.h;
    if (d > threshold || d > bestD || (d === bestD && area >= bestArea)) continue;
    best = t;
    bestD = d;
    bestArea = area;
  }
  return best ? nearestPort(best, p) : null;
}
