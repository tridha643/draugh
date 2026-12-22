import type { Bounds, Point } from "../../../src/domain/geo";

export const SNAP_ANGLE = Math.PI / 12;

export const EMPTY_BOUNDS: Bounds = { x: 0, y: 0, w: 0, h: 0 };

const TAU = Math.PI * 2;

export function boundsCenter(bounds: Bounds): Point {
  return { x: bounds.x + bounds.w / 2, y: bounds.y + bounds.h / 2 };
}

export function rotatePoint(point: Point, center: Point, radians: number): Point {
  if (radians === 0) return point;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  const dx = point.x - center.x;
  const dy = point.y - center.y;
  return {
    x: center.x + dx * cos - dy * sin,
    y: center.y + dx * sin + dy * cos,
  };
}

export function boundsIntersect(first: Bounds, second: Bounds): boolean {
  return (
    first.x <= second.x + second.w &&
    first.x + first.w >= second.x &&
    first.y <= second.y + second.h &&
    first.y + first.h >= second.y
  );
}

export const sameBox = (left: Bounds, right: Bounds): boolean =>
  left.x === right.x && left.y === right.y && left.w === right.w && left.h === right.h;

export const samePoint = (left: Point, right: Point): boolean => left.x === right.x && left.y === right.y;

export function normalizeRadians(radians: number): number {
  const remainder = radians % TAU;
  return remainder < 0 ? remainder + TAU : remainder;
}

export function normalizeDegrees(radians: number): number {
  const degrees = Math.round((radians * 180) / Math.PI) % 360;
  return degrees < 0 ? degrees + 360 : degrees;
}

export function snapAngle(radians: number, step = SNAP_ANGLE): number {
  return Math.round(radians / step) * step;
}

export interface Extents {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export function unionInto(extents: Extents, bounds: Bounds): void {
  if (bounds.x < extents.minX) extents.minX = bounds.x;
  if (bounds.y < extents.minY) extents.minY = bounds.y;
  if (bounds.x + bounds.w > extents.maxX) extents.maxX = bounds.x + bounds.w;
  if (bounds.y + bounds.h > extents.maxY) extents.maxY = bounds.y + bounds.h;
}

export function segmentDistance(point: Point, ax: number, ay: number, bx: number, by: number): number {
  const vx = bx - ax;
  const vy = by - ay;
  const lengthSq = vx * vx + vy * vy;
  const projection =
    lengthSq === 0
      ? 0
      : Math.max(0, Math.min(1, ((point.x - ax) * vx + (point.y - ay) * vy) / lengthSq));
  return Math.hypot(point.x - (ax + projection * vx), point.y - (ay + projection * vy));
}

export function normalizeRect(start: Point, end: Point): Bounds {
  return {
    x: Math.min(start.x, end.x),
    y: Math.min(start.y, end.y),
    w: Math.abs(end.x - start.x),
    h: Math.abs(end.y - start.y),
  };
}

export function containsPoint(bounds: Bounds, point: Point): boolean {
  return (
    point.x >= bounds.x &&
    point.x <= bounds.x + bounds.w &&
    point.y >= bounds.y &&
    point.y <= bounds.y + bounds.h
  );
}

export function pointInPolygon(point: Point, polygon: readonly Point[]): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const vertexA = polygon[i];
    const vertexB = polygon[j];
    if (!vertexA || !vertexB) continue;
    const crossesRay =
      vertexA.y > point.y !== vertexB.y > point.y &&
      point.x <
        ((vertexB.x - vertexA.x) * (point.y - vertexA.y)) / (vertexB.y - vertexA.y) + vertexA.x;
    if (crossesRay) inside = !inside;
  }
  return inside;
}

export function unionBoundsOrNull(list: readonly Bounds[]): Bounds | null {
  if (list.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const b of list) {
    minX = Math.min(minX, b.x);
    minY = Math.min(minY, b.y);
    maxX = Math.max(maxX, b.x + b.w);
    maxY = Math.max(maxY, b.y + b.h);
  }
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

export function boundsIntersection(a: Bounds, b: Bounds): Bounds {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  return {
    x,
    y,
    w: Math.max(0, Math.min(a.x + a.w, b.x + b.w) - x),
    h: Math.max(0, Math.min(a.y + a.h, b.y + b.h) - y),
  };
}

export function isInsideBox(box: Bounds | undefined, p: Point): boolean {
  return (
    !box || (box.w > 0 && box.h > 0 && p.x >= box.x && p.x <= box.x + box.w && p.y >= box.y && p.y <= box.y + box.h)
  );
}

export function boundsEnclose(frame: Bounds, box: Bounds): boolean {
  return (
    box.x >= frame.x && box.y >= frame.y && box.x + box.w <= frame.x + frame.w && box.y + box.h <= frame.y + frame.h
  );
}
