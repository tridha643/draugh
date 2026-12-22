import type { Bounds } from "../../../src/domain/geo";

export const SNAP_THRESHOLD_PX = 6;

export interface Guide {
  readonly axis: "x" | "y";
  readonly at: number;
  readonly from: number;
  readonly to: number;
}

export interface SnapResult {
  readonly dx: number;
  readonly dy: number;
  readonly guides: readonly Guide[];
}

export interface SnapIndex {
  readonly count: number;
  readonly xs: Float64Array;
  readonly xMinY: Float64Array;
  readonly xMaxY: Float64Array;
  readonly ys: Float64Array;
  readonly yMinX: Float64Array;
  readonly yMaxX: Float64Array;
}

export function createSnapIndex(targets: readonly Bounds[]): SnapIndex {
  const count = targets.length * 3;
  const xs = new Float64Array(count);
  const xMinY = new Float64Array(count);
  const xMaxY = new Float64Array(count);
  const ys = new Float64Array(count);
  const yMinX = new Float64Array(count);
  const yMaxX = new Float64Array(count);

  for (let index = 0; index < targets.length; index++) {
    const bounds = targets[index];
    if (!bounds) continue;
    const base = index * 3;
    const right = bounds.x + bounds.w;
    const bottom = bounds.y + bounds.h;
    xs[base] = bounds.x;
    xs[base + 1] = bounds.x + bounds.w * 0.5;
    xs[base + 2] = right;
    xMinY[base] = xMinY[base + 1] = xMinY[base + 2] = bounds.y;
    xMaxY[base] = xMaxY[base + 1] = xMaxY[base + 2] = bottom;
    ys[base] = bounds.y;
    ys[base + 1] = bounds.y + bounds.h * 0.5;
    ys[base + 2] = bottom;
    yMinX[base] = yMinX[base + 1] = yMinX[base + 2] = bounds.x;
    yMaxX[base] = yMaxX[base + 1] = yMaxX[base + 2] = right;
  }

  return { count, xs, xMinY, xMaxY, ys, yMinX, yMaxX };
}

export function snapMoveIndexed(moving: Bounds, index: SnapIndex, threshold: number): SnapResult {
  const snapX = findBestAxisSnap(
    moving.x,
    moving.x + moving.w * 0.5,
    moving.x + moving.w,
    index.xs,
    index.count,
    threshold,
  );
  const snapY = findBestAxisSnap(
    moving.y,
    moving.y + moving.h * 0.5,
    moving.y + moving.h,
    index.ys,
    index.count,
    threshold,
  );

  const snappedX = moving.x + snapX.delta;
  const snappedY = moving.y + snapY.delta;
  const guides: Guide[] = [];

  if (snapX.targetIndex !== -1) {
    guides.push({
      axis: "x",
      at: snapX.alignedAt,
      from: Math.min(snappedY, index.xMinY[snapX.targetIndex] ?? snappedY),
      to: Math.max(snappedY + moving.h, index.xMaxY[snapX.targetIndex] ?? snappedY + moving.h),
    });
  }
  if (snapY.targetIndex !== -1) {
    guides.push({
      axis: "y",
      at: snapY.alignedAt,
      from: Math.min(snappedX, index.yMinX[snapY.targetIndex] ?? snappedX),
      to: Math.max(snappedX + moving.w, index.yMaxX[snapY.targetIndex] ?? snappedX + moving.w),
    });
  }

  return { dx: snapX.delta, dy: snapY.delta, guides };
}

interface AxisSnapMatch {
  readonly delta: number;
  readonly alignedAt: number;
  readonly targetIndex: number;
}

function nearestEdgeDelta(target: number, edgeStart: number, edgeCenter: number, edgeEnd: number): number {
  let delta = target - edgeStart;
  if (Math.abs(target - edgeCenter) < Math.abs(delta)) delta = target - edgeCenter;
  if (Math.abs(target - edgeEnd) < Math.abs(delta)) delta = target - edgeEnd;
  return delta;
}

function findBestAxisSnap(
  edgeStart: number,
  edgeCenter: number,
  edgeEnd: number,
  targets: Float64Array,
  count: number,
  threshold: number,
): AxisSnapMatch {
  let bestDelta = 0;
  let bestAbsDelta = Infinity;
  let alignedAt = 0;
  let targetIndex = -1;

  for (let index = 0; index < count; index++) {
    const target = targets[index] ?? 0;
    const delta = nearestEdgeDelta(target, edgeStart, edgeCenter, edgeEnd);
    const absDelta = Math.abs(delta);
    if (absDelta <= threshold && absDelta < bestAbsDelta) {
      bestDelta = delta;
      bestAbsDelta = absDelta;
      alignedAt = target;
      targetIndex = index;
    }
  }

  return { delta: bestDelta, alignedAt, targetIndex };
}
