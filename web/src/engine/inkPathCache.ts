import type { InkShape } from "../types";
import type { Point } from "../../../src/domain/geo";

const NON_GEOMETRY_KEYS: ReadonlySet<string> = new Set(["id", "markId", "cardId", "sectionAnchor", "startBinding", "endBinding", "rotation", "color", "opacity"]);

const MAX_LOCAL_ORIGIN = 2 ** 50;
const COORD_SCALE = 1e4;
const MAX_ROUNDABLE = 1e11;
const ZERO_ORIGIN: Point = { x: 0, y: 0 };

const normalizeZero = (value: number): number => (value === 0 ? 0 : value);

function roundLocalCoord(value: number): number {
  if (!Number.isFinite(value) || Math.abs(value) > MAX_ROUNDABLE) return value;
  return normalizeZero(Math.round(value * COORD_SCALE) / COORD_SCALE);
}

function isLocalizable(shape: InkShape): boolean {
  if (shape.kind === "text") return false;
  if (shape.kind === "stroke") {
    const first = shape.points[0];
    if (!first) return false;
    return (
      Number.isFinite(first[0]) &&
      Number.isFinite(first[1]) &&
      Math.abs(first[0]) <= MAX_LOCAL_ORIGIN &&
      Math.abs(first[1]) <= MAX_LOCAL_ORIGIN
    );
  }
  return (
    Number.isFinite(shape.x1) &&
    Number.isFinite(shape.y1) &&
    Number.isFinite(shape.x2) &&
    Number.isFinite(shape.y2) &&
    Math.max(Math.abs(shape.x1), Math.abs(shape.y1)) <= MAX_LOCAL_ORIGIN &&
    Math.max(Math.abs(shape.x2), Math.abs(shape.y2)) <= MAX_LOCAL_ORIGIN
  );
}

function rawOrigin(shape: Exclude<InkShape, { kind: "text" }>): Point {
  if (shape.kind === "stroke") {
    const first = shape.points[0];
    return first ? { x: normalizeZero(first[0]), y: normalizeZero(first[1]) } : ZERO_ORIGIN;
  }
  if (shape.kind === "line" || shape.kind === "arrow") {
    return { x: normalizeZero(shape.x1), y: normalizeZero(shape.y1) };
  }
  return {
    x: normalizeZero(Math.min(shape.x1, shape.x2)),
    y: normalizeZero(Math.min(shape.y1, shape.y2)),
  };
}

export function inkPathOrigin(shape: InkShape): Point {
  if (shape.kind === "text" || !isLocalizable(shape)) return ZERO_ORIGIN;
  return rawOrigin(shape);
}

export function localizeInkShape<S extends InkShape>(shape: S): S {
  if (shape.kind === "text" || !isLocalizable(shape)) return shape;
  const origin = rawOrigin(shape);
  if (shape.kind === "stroke") {
    if (origin.x === 0 && origin.y === 0) return shape;
    return {
      ...shape,
      points: shape.points.map(([x, y, pressure]) => [x - origin.x, y - origin.y, pressure] as const),
    };
  }
  if (shape.kind === "line" || shape.kind === "arrow") {
    if (origin.x === 0 && origin.y === 0) return shape;
    return {
      ...shape,
      x1: 0,
      y1: 0,
      x2: shape.x2 - origin.x,
      y2: shape.y2 - origin.y,
      ...(shape.curve ? { curve: { x: shape.curve.x - origin.x, y: shape.curve.y - origin.y } } : {}),
      ...(shape.waypoints ? { waypoints: shape.waypoints.map(({ x, y }) => ({ x: x - origin.x, y: y - origin.y })) } : {}),
    };
  }
  const w = Math.abs(shape.x2 - shape.x1);
  const h = Math.abs(shape.y2 - shape.y1);
  if (shape.x1 === 0 && shape.y1 === 0 && shape.x2 === w && shape.y2 === h) return shape;
  return { ...shape, x1: 0, y1: 0, x2: w, y2: h };
}

function localizeEntry(shape: Exclude<InkShape, { kind: "text" }>, key: string, value: unknown, origin: Point): unknown {
  if (shape.kind === "stroke") {
    if (key === "points") {
      return shape.points.map(([x, y, pressure]) => [roundLocalCoord(x - origin.x), roundLocalCoord(y - origin.y), pressure]);
    }
    return value;
  }
  if (shape.kind === "line" || shape.kind === "arrow") {
    if (key === "x1" || key === "y1") return 0;
    if (key === "x2") return roundLocalCoord(shape.x2 - origin.x);
    if (key === "y2") return roundLocalCoord(shape.y2 - origin.y);
    if (key === "curve" && shape.curve) {
      return { x: roundLocalCoord(shape.curve.x - origin.x), y: roundLocalCoord(shape.curve.y - origin.y) };
    }
    if (key === "waypoints" && shape.waypoints) {
      return shape.waypoints.map(({ x, y }) => ({ x: roundLocalCoord(x - origin.x), y: roundLocalCoord(y - origin.y) }));
    }
    return value;
  }
  if (key === "x1" || key === "y1") return 0;
  if (key === "x2") return roundLocalCoord(Math.abs(shape.x2 - shape.x1));
  if (key === "y2") return roundLocalCoord(Math.abs(shape.y2 - shape.y1));
  return value;
}

export function inkPathKey(shape: InkShape): string {
  const localizable = shape.kind !== "text" && isLocalizable(shape);
  const origin = localizable ? rawOrigin(shape) : ZERO_ORIGIN;
  const geometry: [string, unknown][] = [];
  for (const [key, value] of Object.entries(shape)) {
    if (NON_GEOMETRY_KEYS.has(key)) continue;
    geometry.push([key, localizable ? localizeEntry(shape, key, value, origin) : value]);
  }
  geometry.sort(([a], [b]) => (a < b ? -1 : 1));
  return JSON.stringify(geometry);
}

export interface InkPathCacheStats {
  readonly hits: number;
  readonly misses: number;
  readonly size: number;
}

export interface InkPathCache<V> {
  readonly get: (shape: InkShape, compute: () => V) => V;
  readonly stats: () => InkPathCacheStats;
}

export function createInkPathCache<V>(capacity: number): InkPathCache<V> {
  const byIdentity = new WeakMap<InkShape, V>();
  const byContent = new Map<string, V>();
  let hits = 0;
  let misses = 0;
  const get = (shape: InkShape, compute: () => V): V => {
    const same = byIdentity.get(shape);
    if (same !== undefined) {
      hits++;
      return same;
    }
    const key = inkPathKey(shape);
    const known = byContent.get(key);
    const value = known ?? compute();
    if (known === undefined) misses++;
    else hits++;
    byContent.delete(key);
    byContent.set(key, value);
    if (byContent.size > capacity) {
      const oldest = byContent.keys().next();
      if (!oldest.done) byContent.delete(oldest.value);
    }
    byIdentity.set(shape, value);
    return value;
  };
  return { get, stats: () => ({ hits, misses, size: byContent.size }) };
}
