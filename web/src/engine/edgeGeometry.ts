import type { Edge, Frame } from "../types";
import type { Point } from "../../../src/domain/geo";
import { pathPoint } from "./linePath";
import { boundsCenter, samePoint, segmentDistance } from "./planeGeometry";

export type Side = "left" | "right" | "top" | "bottom";

const NORMALS: Record<Side, Point> = {
  left: { x: -1, y: 0 },
  right: { x: 1, y: 0 },
  top: { x: 0, y: -1 },
  bottom: { x: 0, y: 1 },
};

const MIN_HANDLE = 16;
const MAX_HANDLE = 160;
const HANDLE_RATIO = 0.55;

export function anchorOnBoundary(frame: Frame, toward: Point): Point {
  const c = boundsCenter(frame);
  const dx = toward.x - c.x;
  const dy = toward.y - c.y;
  if (dx === 0 && dy === 0) return c;
  const tx = dx === 0 ? Infinity : frame.w / 2 / Math.abs(dx);
  const ty = dy === 0 ? Infinity : frame.h / 2 / Math.abs(dy);
  const t = Math.min(tx, ty);
  return { x: c.x + dx * t, y: c.y + dy * t };
}

export function sideAnchor(frame: Frame, side: Side): Point {
  const c = boundsCenter(frame);
  switch (side) {
    case "left":
      return { x: frame.x, y: c.y };
    case "right":
      return { x: frame.x + frame.w, y: c.y };
    case "top":
      return { x: c.x, y: frame.y };
    case "bottom":
      return { x: c.x, y: frame.y + frame.h };
  }
}

export function facingSides(from: Frame, to: Frame): readonly [Side, Side] {
  const a = boundsCenter(from);
  const b = boundsCenter(to);
  const gapX = Math.abs(b.x - a.x) - (from.w + to.w) / 2;
  const gapY = Math.abs(b.y - a.y) - (from.h + to.h) / 2;
  if (gapY > gapX) return b.y >= a.y ? ["bottom", "top"] : ["top", "bottom"];
  return b.x >= a.x ? ["right", "left"] : ["left", "right"];
}

export interface Connector {
  readonly d: string;
  readonly start: Point;
  readonly end: Point;
  readonly c1: Point;
  readonly c2: Point;
}

function handleLength(start: Point, end: Point, side: Side): number {
  const gap = side === "top" || side === "bottom" ? Math.abs(end.y - start.y) : Math.abs(end.x - start.x);
  return Math.min(MAX_HANDLE, Math.max(Math.min(MIN_HANDLE, gap), gap * HANDLE_RATIO));
}

export function lineagePath(from: Frame, to: Frame): Connector {
  let [sa, sb] = facingSides(from, to);
  if (to.x >= from.x + from.w + MIN_HANDLE) [sa, sb] = ["right", "left"];
  if (from.x >= to.x + to.w + MIN_HANDLE) [sa, sb] = ["left", "right"];
  const start = sideAnchor(from, sa);
  const end = sideAnchor(to, sb);
  const k = handleLength(start, end, sa);
  const c1 = { x: start.x + NORMALS[sa].x * k, y: start.y + NORMALS[sa].y * k };
  const c2 = { x: end.x + NORMALS[sb].x * k, y: end.y + NORMALS[sb].y * k };
  const d = `M ${pathPoint(start)} C ${pathPoint(c1)}, ${pathPoint(c2)}, ${pathPoint(end)}`;
  return { d, start, end, c1, c2 };
}

export type EdgeLook = Pick<Edge, "routing" | "style" | "bend">;

export interface EdgeGeometry {
  readonly d: string;
  readonly start: Point;
  readonly end: Point;
  readonly tangentFrom: Point;
  readonly mid: Point;
  readonly samples: readonly Point[];
}

const EDGE_SAMPLES = 24;

const midpoint = (a: Point, b: Point): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const sampleCurve = (at: (t: number) => Point): Point[] => Array.from({ length: EDGE_SAMPLES + 1 }, (_, i) => at(i / EDGE_SAMPLES));
const pathThrough = (pts: readonly Point[]): string => pts.map((p, i) => `${i === 0 ? "M" : "L"} ${pathPoint(p)}`).join(" ");

export const cubicAt = (c: Connector, t: number): Point => {
  const u = 1 - t;
  return {
    x: u * u * u * c.start.x + 3 * u * u * t * c.c1.x + 3 * u * t * t * c.c2.x + t * t * t * c.end.x,
    y: u * u * u * c.start.y + 3 * u * u * t * c.c1.y + 3 * u * t * t * c.c2.y + t * t * t * c.end.y,
  };
};

export const quadAt = (a: Point, c: Point, b: Point, t: number): Point => {
  const u = 1 - t;
  return { x: u * u * a.x + 2 * u * t * c.x + t * t * b.x, y: u * u * a.y + 2 * u * t * c.y + t * t * b.y };
};

function facingAnchors(from: Frame, to: Frame): { start: Point; end: Point; horizontal: boolean } {
  const [sa, sb] = facingSides(from, to);
  return { start: sideAnchor(from, sa), end: sideAnchor(to, sb), horizontal: sa === "left" || sa === "right" };
}

export function straightEdge(from: Frame, to: Frame): EdgeGeometry {
  const start = anchorOnBoundary(from, boundsCenter(to));
  const end = anchorOnBoundary(to, boundsCenter(from));
  return { d: pathThrough([start, end]), start, end, tangentFrom: start, mid: midpoint(start, end), samples: [start, end] };
}

export function elbowEdge(from: Frame, to: Frame, bend: Point): EdgeGeometry {
  const { start, end, horizontal } = facingAnchors(from, to);
  const m = midpoint(start, end);
  const pts = horizontal
    ? [start, { x: m.x + bend.x, y: start.y }, { x: m.x + bend.x, y: end.y }, end]
    : [start, { x: start.x, y: m.y + bend.y }, { x: end.x, y: m.y + bend.y }, end];
  const corner = pts[2]!;
  const tangentFrom = samePoint(corner, end) ? pts[1]! : corner;
  const mid = horizontal ? { x: m.x + bend.x, y: m.y } : { x: m.x, y: m.y + bend.y };
  return { d: pathThrough(pts), start, end, tangentFrom, mid, samples: pts };
}

export function bentEdgeCore(from: Frame, to: Frame, bend: Point): {
  readonly d: string;
  readonly start: Point;
  readonly end: Point;
  readonly tangentFrom: Point;
  readonly mid: Point;
  readonly control: Point;
} {
  const { start, end } = facingAnchors(from, to);
  const m = midpoint(start, end);
  const c = { x: m.x + 2 * bend.x, y: m.y + 2 * bend.y };
  const d = `M ${pathPoint(start)} Q ${pathPoint(c)} ${pathPoint(end)}`;
  const tangentFrom = samePoint(c, end) ? start : c;
  return { d, start, end, tangentFrom, mid: { x: m.x + bend.x, y: m.y + bend.y }, control: c };
}

function bentEdge(from: Frame, to: Frame, bend: Point): EdgeGeometry {
  const core = bentEdgeCore(from, to, bend);
  return {
    d: core.d,
    start: core.start,
    end: core.end,
    tangentFrom: core.tangentFrom,
    mid: core.mid,
    samples: sampleCurve((t) => quadAt(core.start, core.control, core.end, t)),
  };
}

function autoCurveEdge(from: Frame, to: Frame): EdgeGeometry {
  const c = lineagePath(from, to);
  return { d: c.d, start: c.start, end: c.end, tangentFrom: c.c2, mid: cubicAt(c, 0.5), samples: sampleCurve((t) => cubicAt(c, t)) };
}

export function edgeGeometry(from: Frame, to: Frame, look: EdgeLook = {}): EdgeGeometry {
  const routing = look.routing ?? "curved";
  if (routing === "straight") return straightEdge(from, to);
  if (routing === "elbow") return elbowEdge(from, to, look.bend ?? { x: 0, y: 0 });
  return look.bend ? bentEdge(from, to, look.bend) : autoCurveEdge(from, to);
}

export function edgeBendAt(from: Frame, to: Frame, p: Point): Point {
  const { start, end } = facingAnchors(from, to);
  const m = midpoint(start, end);
  return { x: p.x - m.x, y: p.y - m.y };
}

export function polylineDistance(points: readonly Point[], p: Point): number {
  let best = Infinity;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    best = Math.min(best, segmentDistance(p, a.x, a.y, b.x, b.y));
  }
  return best;
}

type EdgeRef = Pick<Edge, "id" | "from" | "to"> & EdgeLook;

export function edgeAt(frames: ReadonlyMap<string, Frame>, edges: readonly EdgeRef[], p: Point, tolerance: number): string | null {
  let hit: string | null = null;
  let bestD = tolerance;
  for (const e of edges) {
    const a = frames.get(e.from);
    const b = frames.get(e.to);
    if (!a || !b) continue;
    const d = polylineDistance(edgeGeometry(a, b, e).samples, p);
    if (d <= bestD) [hit, bestD] = [e.id, d];
  }
  return hit;
}

export function edgeId(from: string, to: string): string {
  return `${from}->${to}`;
}
