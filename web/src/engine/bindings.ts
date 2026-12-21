import rough from "roughjs";
import { dashLength, type PathDashes } from "./dashes";
import type { Options } from "roughjs/bin/core";
import type { RoughGenerator } from "roughjs/bin/generator";
import type { Edge, Frame, MarkNoteData, Point } from "../types";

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

export const center = (f: Frame): Point => ({ x: f.x + f.w / 2, y: f.y + f.h / 2 });

/** Point where the ray from the frame's center toward `toward` leaves the frame. */
export function anchorOnBoundary(frame: Frame, toward: Point): Point {
  const c = center(frame);
  const dx = toward.x - c.x;
  const dy = toward.y - c.y;
  if (dx === 0 && dy === 0) return c;
  const tx = dx === 0 ? Infinity : frame.w / 2 / Math.abs(dx);
  const ty = dy === 0 ? Infinity : frame.h / 2 / Math.abs(dy);
  const t = Math.min(tx, ty);
  return { x: c.x + dx * t, y: c.y + dy * t };
}

export function sideAnchor(frame: Frame, side: Side): Point {
  const c = center(frame);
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

/** The pair of sides two frames face each other on; horizontal wins unless the gap is clearly vertical. */
export function facingSides(from: Frame, to: Frame): readonly [Side, Side] {
  const a = center(from);
  const b = center(to);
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

const fmt = (n: number): string => (Math.round(n * 100) / 100).toString();

/**
 * Bezier handle length for a connector whose ends leave along `side`'s axis. It scales with the gap on that
 * travel axis only (not the diagonal distance) and never exceeds the gap, so a short, sideways-offset hop
 * never loops back past its target edge and through the card title above it.
 */
function handleLength(start: Point, end: Point, side: Side): number {
  const gap = side === "top" || side === "bottom" ? Math.abs(end.y - start.y) : Math.abs(end.x - start.x);
  return Math.min(MAX_HANDLE, Math.max(Math.min(MIN_HANDLE, gap), gap * HANDLE_RATIO));
}

/** Smooth single-stroke cubic bezier from one card boundary to another, leaving each side along its normal. */
export function lineagePath(from: Frame, to: Frame): Connector {
  // Stay in the gutter between columns, even when the child sits several siblings down.
  // Manually routed edges keep their original facing anchors.
  let [sa, sb] = facingSides(from, to);
  if (to.x >= from.x + from.w + MIN_HANDLE) [sa, sb] = ["right", "left"];
  if (from.x >= to.x + to.w + MIN_HANDLE) [sa, sb] = ["left", "right"];
  const start = sideAnchor(from, sa);
  const end = sideAnchor(to, sb);
  const k = handleLength(start, end, sa);
  const c1 = { x: start.x + NORMALS[sa].x * k, y: start.y + NORMALS[sa].y * k };
  const c2 = { x: end.x + NORMALS[sb].x * k, y: end.y + NORMALS[sb].y * k };
  const d = `M ${fmt(start.x)} ${fmt(start.y)} C ${fmt(c1.x)} ${fmt(c1.y)}, ${fmt(c2.x)} ${fmt(c2.y)}, ${fmt(end.x)} ${fmt(end.y)}`;
  return { d, start, end, c1, c2 };
}

/** Open chevron arrowhead at `tip`, aligned with the tangent coming from `from`. */
export function arrowHead(tip: Point, from: Point, size = 8): string {
  const angle = Math.atan2(tip.y - from.y, tip.x - from.x);
  const spread = Math.PI / 7;
  const a = { x: tip.x - size * Math.cos(angle - spread), y: tip.y - size * Math.sin(angle - spread) };
  const b = { x: tip.x - size * Math.cos(angle + spread), y: tip.y - size * Math.sin(angle + spread) };
  return `M ${fmt(a.x)} ${fmt(a.y)} L ${fmt(tip.x)} ${fmt(tip.y)} L ${fmt(b.x)} ${fmt(b.y)}`;
}

/** World position of a margin note attached to a card; it travels with the card. */
export function noteAnchor(frame: Frame, note: Pick<MarkNoteData, "dx" | "dy">): Point {
  return { x: frame.x + frame.w + note.dx, y: frame.y + note.dy };
}

/** Offset that pins a note dropped at world point `p` to the card's top-right corner. */
export function noteOffset(frame: Frame, p: Point): { dx: number; dy: number } {
  return { dx: p.x - (frame.x + frame.w), dy: p.y - frame.y };
}

/** Leader from the card edge nearest the note to the note's left edge. */
export function noteLeader(frame: Frame, note: Pick<MarkNoteData, "dx" | "dy">): { from: Point; to: Point } {
  const to = noteAnchor(frame, note);
  const y = Math.min(frame.y + frame.h, Math.max(frame.y, to.y));
  const from = to.x >= frame.x + frame.w ? { x: frame.x + frame.w, y } : anchorOnBoundary(frame, to);
  return { from, to };
}

// ── card-bound edge geometry ────────────────────────────────────────────────

/** The routing, style and bend fields that shape a card-bound edge; absent routing is `curved`, absent style `smooth`. */
export type EdgeLook = Pick<Edge, "routing" | "style" | "bend">;

export interface EdgeGeometry {
  readonly d: string;
  readonly start: Point;
  readonly end: Point;
  /** Point the arrowhead's final tangent comes from. */
  readonly tangentFrom: Point;
  /** On-path midpoint: where the bend handle sits. */
  readonly mid: Point;
  /** Polyline tracing the path, for hit-testing. */
  readonly samples: readonly Point[];
}

const EDGE_SAMPLES = 24;

const midpoint = (a: Point, b: Point): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const samePoint = (a: Point, b: Point): boolean => a.x === b.x && a.y === b.y;
const sampleCurve = (at: (t: number) => Point): Point[] => Array.from({ length: EDGE_SAMPLES + 1 }, (_, i) => at(i / EDGE_SAMPLES));
const pathThrough = (pts: readonly Point[]): string => pts.map((p, i) => `${i === 0 ? "M" : "L"} ${fmt(p.x)} ${fmt(p.y)}`).join(" ");

const cubicAt = (c: Connector, t: number): Point => {
  const u = 1 - t;
  return {
    x: u * u * u * c.start.x + 3 * u * u * t * c.c1.x + 3 * u * t * t * c.c2.x + t * t * t * c.end.x,
    y: u * u * u * c.start.y + 3 * u * u * t * c.c1.y + 3 * u * t * t * c.c2.y + t * t * t * c.end.y,
  };
};

const quadAt = (a: Point, c: Point, b: Point, t: number): Point => {
  const u = 1 - t;
  return { x: u * u * a.x + 2 * u * t * c.x + t * t * b.x, y: u * u * a.y + 2 * u * t * c.y + t * t * b.y };
};

/** Facing-side anchors both the bent curve and the elbow hang from. */
function facingAnchors(from: Frame, to: Frame): { start: Point; end: Point; horizontal: boolean } {
  const [sa, sb] = facingSides(from, to);
  return { start: sideAnchor(from, sa), end: sideAnchor(to, sb), horizontal: sa === "left" || sa === "right" };
}

function straightEdge(from: Frame, to: Frame): EdgeGeometry {
  const start = anchorOnBoundary(from, center(to));
  const end = anchorOnBoundary(to, center(from));
  return { d: pathThrough([start, end]), start, end, tangentFrom: start, mid: midpoint(start, end), samples: [start, end] };
}

/** Orthogonal route between facing sides; `bend` slides the middle segment along the travel axis. */
function elbowEdge(from: Frame, to: Frame, bend: Point): EdgeGeometry {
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

function bentEdgeCore(from: Frame, to: Frame, bend: Point): {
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
  const d = `M ${fmt(start.x)} ${fmt(start.y)} Q ${fmt(c.x)} ${fmt(c.y)} ${fmt(end.x)} ${fmt(end.y)}`;
  const tangentFrom = samePoint(c, end) ? start : c;
  return { d, start, end, tangentFrom, mid: { x: m.x + bend.x, y: m.y + bend.y }, control: c };
}

/** Quadratic through `straight midpoint + bend` at t = 0.5, so its control point is `midpoint + 2·bend`. */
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

/** Shaft geometry of a card-bound edge for its routing: straight, elbow, manually bent curve, or the auto curve. */
export function edgeGeometry(from: Frame, to: Frame, look: EdgeLook = {}): EdgeGeometry {
  const routing = look.routing ?? "curved";
  if (routing === "straight") return straightEdge(from, to);
  if (routing === "elbow") return elbowEdge(from, to, look.bend ?? { x: 0, y: 0 });
  return look.bend ? bentEdge(from, to, look.bend) : autoCurveEdge(from, to);
}

/** `bend` that puts the edge's midpoint at world point `p`: its offset from the straight midpoint of the anchors. */
export function edgeBendAt(from: Frame, to: Frame, p: Point): Point {
  const { start, end } = facingAnchors(from, to);
  const m = midpoint(start, end);
  return { x: p.x - m.x, y: p.y - m.y };
}

/** Distance from `p` to a polyline. */
export function polylineDistance(points: readonly Point[], p: Point): number {
  let best = Infinity;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    const vx = b.x - a.x;
    const vy = b.y - a.y;
    const len2 = vx * vx + vy * vy;
    const k = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * vx + (p.y - a.y) * vy) / len2));
    best = Math.min(best, Math.hypot(p.x - (a.x + k * vx), p.y - (a.y + k * vy)));
  }
  return best;
}

type EdgeRef = Pick<Edge, "id" | "from" | "to"> & EdgeLook;

/** Id of the lineage edge whose drawn path passes within `tolerance` of `p`, nearest first. */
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

// ── edge rendering: smooth vector or sketchy roughjs ────────────────────────

export interface EdgeShaft {
  readonly shaft: string;
  readonly end: Point;
  readonly tangentFrom: Point;
  readonly mid: Point;
  readonly style: Edge["style"];
  /** Deterministic roughjs seed for sketchy arrowheads (0 for non-sketchy styles). */
  readonly seed: number;
  /** Pre-measured SVG shaft length for dashed/dotted styles (0 when not needed). */
  readonly length: number;
}

export interface EdgeHead extends PathDashes {
  readonly head: string;
}

export interface EdgePaths extends PathDashes {
  readonly shaft: string;
  readonly head: string;
  readonly mid: Point;
}

let roughGenerator: RoughGenerator | null = null;
const roughGen = (): RoughGenerator => (roughGenerator ??= rough.generator());

let measurePathEl: SVGPathElement | undefined;

function measurePathLength(d: string): number {
  if (typeof document === "undefined" || d.length === 0) return 0;
  if (!measurePathEl || measurePathEl.ownerDocument !== document) {
    measurePathEl = document.createElementNS("http://www.w3.org/2000/svg", "path");
  }
  measurePathEl.setAttribute("d", d);
  return measurePathEl.getTotalLength?.() ?? 0;
}

/** Deterministic non-zero 31-bit roughjs seed from an edge id (FNV-1a), so a sketchy edge never re-jitters. */
export function edgeSeed(id: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 0x01000193);
  return (h >>> 1) || 1;
}

/** Every stroke set of the given drawables joined into one path `d`, so a sketchy edge stays two `<path>`s. */
function roughD(g: RoughGenerator, drawables: readonly ReturnType<RoughGenerator["line"]>[]): string {
  return drawables.flatMap((dr) => dr.sets.map((set) => g.opsToPath(set, 2))).join(" ");
}

/** Knots a sketchy curve is drawn through: every quarter of the curve (t = 0, 0.25, 0.5, 0.75, 1), as Excalidraw does. */
const CURVE_KNOTS: readonly number[] = [0, 0.25, 0.5, 0.75, 1];

/** Rough barbs read smaller than a crisp chevron of the same length, so sketchy heads draw larger. */
const SKETCHY_HEAD_SCALE = 1.6;

function sketchyOpts(seed: number): Options {
  return { seed, roughness: 1.1, bowing: 1.2, stroke: "currentColor" };
}

function sketchyShaftFromKnots(pts: [number, number][], curved: boolean, seed: number): string {
  const g = roughGen();
  const opts = sketchyOpts(seed);
  const shaft = curved ? g.curve(pts, opts) : g.linearPath(pts, opts);
  return roughD(g, [shaft]);
}

function sketchyHead(end: Point, tangentFrom: Point, seed: number, chevron: number): string {
  const g = roughGen();
  const headSize = chevron * SKETCHY_HEAD_SCALE;
  const opts = sketchyOpts(seed);
  const angle = Math.atan2(end.y - tangentFrom.y, end.x - tangentFrom.x);
  const barbs = [-1, 1].map((sign) => {
    const a = angle + Math.PI - (sign * Math.PI) / 7;
    return g.line(end.x, end.y, end.x + Math.cos(a) * headSize, end.y + Math.sin(a) * headSize, opts);
  });
  return roughD(g, barbs);
}

function edgeDashes(style: Edge["style"], length: number, width: number): PathDashes {
  if (style === "flow") {
    const dash = 4 * width;
    return { dash, dashOffset: -2 * dash };
  }
  if (style === "dashed") return { dash: dashLength(length, width, false) };
  if (style !== "dotted" || width <= 0) return {};
  const gap = 3 * width;
  return { dash: "0 " + (length ? length / Math.max(1, Math.round(length / gap)) : gap) };
}

/**
 * Zoom-invariant shaft path, endpoint tangent, midpoint, and (for dashed/dotted styles) measured path length.
 * Pair with `edgeHead(shaft, headSize)` so zoom changes never regenerate roughjs shafts or re-measure SVG length.
 */
export function edgeShaft(from: Frame, to: Frame, edge: Pick<Edge, "id"> & EdgeLook): EdgeShaft {
  const routing = edge.routing ?? "curved";
  const style = edge.style;
  const sketchy = style === "sketchy";
  const hidden = style === "none";
  const seed = sketchy ? edgeSeed(edge.id) : 0;

  let shaft: string;
  let end: Point;
  let tangentFrom: Point;
  let mid: Point;

  if (routing === "straight") {
    const geo = straightEdge(from, to);
    end = geo.end;
    tangentFrom = geo.tangentFrom;
    mid = geo.mid;
    shaft = hidden
      ? ""
      : sketchy
        ? sketchyShaftFromKnots(
            [
              [geo.start.x, geo.start.y],
              [geo.end.x, geo.end.y],
            ],
            false,
            seed,
          )
        : geo.d;
  } else if (routing === "elbow") {
    const geo = elbowEdge(from, to, edge.bend ?? { x: 0, y: 0 });
    end = geo.end;
    tangentFrom = geo.tangentFrom;
    mid = geo.mid;
    shaft = hidden
      ? ""
      : sketchy
        ? sketchyShaftFromKnots(
            geo.samples.map((p): [number, number] => [p.x, p.y]),
            false,
            seed,
          )
        : geo.d;
  } else if (edge.bend) {
    const core = bentEdgeCore(from, to, edge.bend);
    end = core.end;
    tangentFrom = core.tangentFrom;
    mid = core.mid;
    shaft = hidden
      ? ""
      : sketchy
        ? sketchyShaftFromKnots(
            CURVE_KNOTS.map((t): [number, number] => {
              const p = quadAt(core.start, core.control, core.end, t);
              return [p.x, p.y];
            }),
            true,
            seed,
          )
        : core.d;
  } else {
    const c = lineagePath(from, to);
    end = c.end;
    tangentFrom = c.c2;
    mid = cubicAt(c, 0.5);
    shaft = hidden
      ? ""
      : sketchy
        ? sketchyShaftFromKnots(
            CURVE_KNOTS.map((t): [number, number] => {
              const p = cubicAt(c, t);
              return [p.x, p.y];
            }),
            true,
            seed,
          )
        : c.d;
  }

  const length = style === "dashed" || style === "dotted" ? measurePathLength(shaft) : 0;
  return { shaft, end, tangentFrom, mid, style, seed, length };
}

/** Zoom-dependent arrowhead and dash metrics derived from an invariant `EdgeShaft`. */
export function edgeHead(shaft: EdgeShaft, headSize: number): EdgeHead {
  if (shaft.style === "none") return { head: "" };
  const head =
    shaft.style === "sketchy"
      ? sketchyHead(shaft.end, shaft.tangentFrom, shaft.seed, headSize)
      : arrowHead(shaft.end, shaft.tangentFrom, headSize);
  return { head, ...edgeDashes(shaft.style, shaft.length, (headSize * 1.5) / 7) };
}

const EDGE_PATH_CACHE_CAPACITY = 512;
const edgePathCache = new Map<string, EdgePaths>();
let edgeCacheHits = 0;
let edgeCacheMisses = 0;

export function edgePathCacheStats(): { readonly hits: number; readonly misses: number; readonly size: number } {
  return { hits: edgeCacheHits, misses: edgeCacheMisses, size: edgePathCache.size };
}

export function clearEdgePathCache(): void {
  edgePathCache.clear();
  edgeCacheHits = 0;
  edgeCacheMisses = 0;
}

function edgeCacheKey(from: Frame, to: Frame, edge: Pick<Edge, "id"> & EdgeLook, headSize: number): string {
  const routing = edge.routing ?? "curved";
  const style = edge.style ?? "smooth";
  const bend = edge.bend ? `${edge.bend.x},${edge.bend.y}` : "";
  return `${style}|${style === "sketchy" ? edge.id : ""}|${routing}|${from.x},${from.y},${from.w},${from.h}|${to.x},${to.y},${to.w},${to.h}|${bend}|${Math.round(headSize * 1000)}`;
}

function computeEdgePaths(from: Frame, to: Frame, edge: Pick<Edge, "id"> & EdgeLook, headSize: number): EdgePaths {
  const shaft = edgeShaft(from, to, edge);
  return { shaft: shaft.shaft, mid: shaft.mid, ...edgeHead(shaft, headSize) };
}

/**
 * Shaft + arrowhead path data of a card-bound edge in its routing and style.
 * Skips 25-point curve sampling for smooth/straight edges and caches generated paths (especially roughjs) in a bounded LRU.
 */
export function edgePaths(from: Frame, to: Frame, edge: Pick<Edge, "id"> & EdgeLook, headSize: number): EdgePaths {
  const key = edgeCacheKey(from, to, edge, headSize);
  const cached = edgePathCache.get(key);
  if (cached !== undefined) {
    edgeCacheHits++;
    edgePathCache.delete(key);
    edgePathCache.set(key, cached);
    return cached;
  }
  edgeCacheMisses++;
  const value = computeEdgePaths(from, to, edge, headSize);
  edgePathCache.set(key, value);
  if (edgePathCache.size > EDGE_PATH_CACHE_CAPACITY) {
    const oldest = edgePathCache.keys().next();
    if (!oldest.done) edgePathCache.delete(oldest.value);
  }
  return value;
}
