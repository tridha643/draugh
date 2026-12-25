import type { Outline, Bounds, Point } from "../../../src/domain/geo";
import { geoHitPoints } from "./geo";
import type { InkPoint, InkShape } from "../types";
import { type RigRoughShape, type RigShape, isClosedShape } from "./rigShapes";
import { boundsCenter, rotatePoint, segmentDistance } from "./planeGeometry";
import { isFilled } from "./inkStyle";
import { linePolyline } from "./lineRouting";
import { inkShapeBounds } from "./inkShapeBounds";

const MAX_SWEEP_SAMPLES = 256;

export function segmentToSegmentDistance(
  start: Point,
  end: Point,
  cx: number,
  cy: number,
  dx: number,
  dy: number,
): number {
  const d1 = crossProduct(cx, cy, dx, dy, start.x, start.y);
  const d2 = crossProduct(cx, cy, dx, dy, end.x, end.y);
  const d3 = crossProduct(start.x, start.y, end.x, end.y, cx, cy);
  const d4 = crossProduct(start.x, start.y, end.x, end.y, dx, dy);
  const crossesCD = (d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0);
  const crossesAB = (d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0);
  if (crossesCD && crossesAB) return 0;
  return Math.min(
    segmentDistance(start, cx, cy, dx, dy),
    segmentDistance(end, cx, cy, dx, dy),
    segmentDistance({ x: cx, y: cy }, start.x, start.y, end.x, end.y),
    segmentDistance({ x: dx, y: dy }, start.x, start.y, end.x, end.y),
  );
}

export function hitTestInkSegment(
  shape: RigShape,
  from: Point,
  to: Point,
  tolerance: number,
): boolean {
  const bounds = inkShapeBounds(shape);
  const center = boundsCenter(bounds);
  const unrotate = -(shape.rotation ?? 0);
  const localFrom = rotatePoint(from, center, unrotate);
  const localTo = rotatePoint(to, center, unrotate);
  const padding = tolerance + (shape.kind === "stroke" ? shape.size / 2 : 0);
  if (segmentOutsidePaddedBounds(localFrom, localTo, bounds, padding)) return false;
  if (shape.kind === "stroke") return hitPolyline(shape.points, localFrom, localTo, padding);
  if (shape.kind === "text") return hitTextBounds(bounds, localFrom, localTo, tolerance);
  if (isClosedShape(shape)) return hitClosedShape(shape, bounds, localFrom, localTo, tolerance);
  return hitPointPolyline(linePolyline(shape), localFrom, localTo, tolerance);
}

function hitClosedShape(
  shape: RigRoughShape & { kind: Outline },
  bounds: Bounds,
  from: Point,
  to: Point,
  tolerance: number,
): boolean {
  const { x, y, w, h } = bounds;
  const { kind } = shape;
  const solid = isFilled(shape) || !!shape.label || kind === "check-box" || kind === "x-box";
  if (kind === "ellipse") return hitEllipseAlong(bounds, from, to, tolerance, solid);
  if (kind === "rect") return hitPolygon([x, x + w, x + w, x], [y, y, y + h, y + h], from, to, tolerance, solid);
  if (kind === "diamond") {
    return hitPolygon([x + w / 2, x + w, x + w / 2, x], [y, y + h / 2, y + h, y + h / 2], from, to, tolerance, solid);
  }
  const points = geoHitPoints(kind, bounds, tolerance);
  return hitPolygon(
    points.map(([px]) => px),
    points.map(([, py]) => py),
    from,
    to,
    tolerance,
    solid,
  );
}

export function hitTestInkShape(shape: RigShape, worldPoint: Point, tolerance: number): boolean {
  return hitTestInkSegment(shape, worldPoint, worldPoint, tolerance);
}

export function findTopInkAt<S extends RigShape>(
  shapes: readonly S[],
  worldPoint: Point,
  tolerance: number,
): S | null {
  for (let index = shapes.length - 1; index >= 0; index--) {
    const shape = shapes[index]!;
    if (hitTestInkShape(shape, worldPoint, tolerance)) return shape;
  }
  return null;
}

function crossProduct(
  originX: number,
  originY: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  return (ax - originX) * (by - originY) - (ay - originY) * (bx - originX);
}

function segmentOutsidePaddedBounds(
  from: Point,
  to: Point,
  bounds: Bounds,
  padding: number,
): boolean {
  return (
    Math.max(from.x, to.x) < bounds.x - padding ||
    Math.min(from.x, to.x) > bounds.x + bounds.w + padding ||
    Math.max(from.y, to.y) < bounds.y - padding ||
    Math.min(from.y, to.y) > bounds.y + bounds.h + padding
  );
}

function hitPolyline(
  points: readonly InkPoint[],
  from: Point,
  to: Point,
  tolerance: number,
): boolean {
  const first = points[0];
  if (!first) return false;
  if (points.length === 1) {
    return segmentDistance({ x: first[0], y: first[1] }, from.x, from.y, to.x, to.y) <= tolerance;
  }
  for (let index = 1; index < points.length; index++) {
    const previous = points[index - 1]!;
    const current = points[index]!;
    if (
      segmentToSegmentDistance(from, to, previous[0], previous[1], current[0], current[1]) <=
      tolerance
    ) {
      return true;
    }
  }
  return false;
}

function hitPointPolyline(
  points: readonly Point[],
  from: Point,
  to: Point,
  tolerance: number,
): boolean {
  for (let index = 1; index < points.length; index++) {
    const start = points[index - 1]!;
    const end = points[index]!;
    if (segmentToSegmentDistance(from, to, start.x, start.y, end.x, end.y) <= tolerance) return true;
  }
  return false;
}

function hitTextBounds(bounds: Bounds, from: Point, to: Point, tolerance: number): boolean {
  const x0 = bounds.x - tolerance;
  const y0 = bounds.y - tolerance;
  const x1 = bounds.x + bounds.w + tolerance;
  const y1 = bounds.y + bounds.h + tolerance;
  return hitPolygon([x0, x1, x1, x0], [y0, y0, y1, y1], from, to, 0, true);
}

function hitPolygon(
  xs: readonly number[],
  ys: readonly number[],
  from: Point,
  to: Point,
  tolerance: number,
  filled: boolean,
): boolean {
  const vertexCount = xs.length;
  let inside = false;
  for (let i = 0, j = vertexCount - 1; i < vertexCount; j = i++) {
    const xi = xs[i]!;
    const yi = ys[i]!;
    const xj = xs[j]!;
    const yj = ys[j]!;
    if (segmentToSegmentDistance(from, to, xj, yj, xi, yi) <= tolerance) return true;
    const crossesRay =
      yi > from.y !== yj > from.y && from.x < ((xj - xi) * (from.y - yi)) / (yj - yi) + xi;
    if (crossesRay) inside = !inside;
  }
  return filled && inside;
}

function hitEllipse(bounds: Bounds, point: Point, tolerance: number, filled: boolean): boolean {
  const radiusX = Math.max(1, bounds.w / 2);
  const radiusY = Math.max(1, bounds.h / 2);
  const normX = (point.x - (bounds.x + radiusX)) / radiusX;
  const normY = (point.y - (bounds.y + radiusY)) / radiusY;
  const distance = Math.hypot(normX, normY);
  if (filled && distance <= 1) return true;
  return Math.abs(distance - 1) * Math.min(radiusX, radiusY) <= tolerance;
}

function hitEllipseAlong(
  bounds: Bounds,
  from: Point,
  to: Point,
  tolerance: number,
  filled: boolean,
): boolean {
  const segmentLength = Math.hypot(to.x - from.x, to.y - from.y);
  const steps = Math.min(MAX_SWEEP_SAMPLES, Math.ceil(segmentLength / Math.max(0.5, tolerance / 2)));
  for (let step = 0; step <= steps; step++) {
    const t = steps === 0 ? 0 : step / steps;
    const sample = { x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t };
    if (hitEllipse(bounds, sample, tolerance, filled)) return true;
  }
  return false;
}

export function hitTestShape(shape: InkShape, point: Point, radius: number): boolean {
  return hitTestInkSegment(shape, point, point, shape.kind === "text" ? 0 : radius);
}
