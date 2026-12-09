import type { ArrowStyle, Bounds, FillStyle, InkPoint, LineRouting, Point, RoughKind, TextFontFamily } from "../types";
import { arrowHead } from "./bindings";

// ── structural types ────────────────────────────────────────────────────────
// Structural subsets of `Card` and `InkShape`: every transform is generic over the caller's
// concrete type and returns that same type.

export type BoxHandle = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";
export type RigHandle = BoxHandle | "rotate" | "start" | "end" | "mid";
/** Line / arrow handles: the two endpoints plus the curve midpoint. */
export type EndpointHandle = "start" | "end" | "mid";

export const CORNER_HANDLES: readonly BoxHandle[] = ["nw", "ne", "se", "sw"];
export const EDGE_HANDLES: readonly BoxHandle[] = ["n", "e", "s", "w"];

export interface RigStyle {
  /** Radians, clockwise, around the shape's own bounds center. */
  readonly rotation?: number;
  readonly color?: string;
  readonly strokeWidth?: number;
  readonly fillStyle?: FillStyle;
  readonly opacity?: number;
}

/** Toolbar style patch: `fillStyle` lands only on closed shapes and `fontFamily` only on text. */
export interface RigStylePatch extends RigStyle {
  readonly fontFamily?: TextFontFamily;
}

interface RigShapeBase extends RigStyle {
  readonly id: string;
  readonly seed: number;
}

export type RigStrokeShape = RigShapeBase & { readonly kind: "stroke"; readonly points: readonly InkPoint[]; readonly size: number };
export type RigRoughShape = RigShapeBase & {
  readonly kind: RoughKind;
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
  /** Line / arrow only: quadratic Bezier control point. */
  readonly curve?: Point;
  readonly routing?: LineRouting;
  /** Line / arrow only: absent means `sketchy`. */
  readonly strokeStyle?: ArrowStyle;
};
export type RigTextShape = RigShapeBase & {
  readonly kind: "text";
  readonly x: number;
  readonly y: number;
  readonly text: string;
  readonly size: number;
  /** Absent means `excalidraw`. */
  readonly fontFamily?: TextFontFamily;
};
export type RigShape = RigStrokeShape | RigRoughShape | RigTextShape;
export type RigLineShape = RigRoughShape & { readonly kind: "line" | "arrow" };

export interface RigItem {
  readonly id: string;
  readonly frame: Bounds;
  /** Card kind; `image` cards shrink further and keep their aspect on corner drags. */
  readonly kind?: string;
}

export interface RigModifiers {
  readonly shiftKey?: boolean;
  readonly altKey?: boolean;
}

export interface RigResult<C extends RigItem, S extends RigShape> {
  readonly cards: readonly C[];
  readonly shapes: readonly S[];
}

export const MIN_SHAPE_SIZE = 24;
export const MIN_TEXT_SIZE = 10;
export const MAX_TEXT_SIZE = 160;
export const MIN_CARD_W = 160;
export const MIN_CARD_H = 120;
export const MIN_IMAGE_W = 64;
export const MIN_IMAGE_H = 48;
export const SNAP_ANGLE = Math.PI / 12;
export const NUDGE_STEP = 1;
export const NUDGE_STEP_SHIFT = 10;
const TAU = Math.PI * 2;

/** Enforces readable canvas textbox font-size bounds in world px. */
export const clampTextSize = (size: number): number => Math.round(Math.min(MAX_TEXT_SIZE, Math.max(MIN_TEXT_SIZE, size)) * 10) / 10;

// ── small geometry ──────────────────────────────────────────────────────────

const EMPTY: Bounds = { x: 0, y: 0, w: 0, h: 0 };

export const boundsCenter = (b: Bounds): Point => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });

export function rotatePoint(p: Point, c: Point, rad: number): Point {
  if (rad === 0) return p;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const dx = p.x - c.x;
  const dy = p.y - c.y;
  return { x: c.x + dx * cos - dy * sin, y: c.y + dx * sin + dy * cos };
}

function segmentDistance(p: Point, ax: number, ay: number, bx: number, by: number): number {
  const vx = bx - ax;
  const vy = by - ay;
  const len2 = vx * vx + vy * vy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - ax) * vx + (p.y - ay) * vy) / len2));
  return Math.hypot(p.x - (ax + t * vx), p.y - (ay + t * vy));
}

function unionInto(acc: { minX: number; minY: number; maxX: number; maxY: number }, b: Bounds): void {
  if (b.x < acc.minX) acc.minX = b.x;
  if (b.y < acc.minY) acc.minY = b.y;
  if (b.x + b.w > acc.maxX) acc.maxX = b.x + b.w;
  if (b.y + b.h > acc.maxY) acc.maxY = b.y + b.h;
}

export const intersects = (a: Bounds, b: Bounds): boolean => a.x <= b.x + b.w && a.x + a.w >= b.x && a.y <= b.y + b.h && a.y + a.h >= b.y;

export function normalizeRadians(rad: number): number {
  const r = rad % TAU;
  return r < 0 ? r + TAU : r;
}

/** Whole degrees in [0, 360) for the live angle badge. */
export function normalizeDegrees(rad: number): number {
  const d = Math.round((rad * 180) / Math.PI) % 360;
  return d < 0 ? d + 360 : d;
}

export const snapAngle = (rad: number, step = SNAP_ANGLE): number => Math.round(rad / step) * step;

const shapeRotation = (s: RigShape): number => s.rotation ?? 0;

export function isClosedShape(s: RigShape): s is RigRoughShape & { kind: "rect" | "diamond" | "ellipse" } {
  return s.kind === "rect" || s.kind === "diamond" || s.kind === "ellipse";
}

export const isLineShape = (s: RigShape): s is RigLineShape => s.kind === "line" || s.kind === "arrow";

/** A toolbar style patch over one shape: shared fields everywhere, `fillStyle` on closed shapes, `fontFamily` on text. */
export function restyleShape<S extends RigShape>(shape: S, patch: RigStylePatch): S {
  const { fillStyle, fontFamily, ...shared } = patch;
  const styled = { ...shape, ...shared };
  if (fillStyle !== undefined && isClosedShape(styled)) return { ...styled, fillStyle };
  if (fontFamily !== undefined && styled.kind === "text") return { ...styled, fontFamily };
  return styled;
}

/** A closed shape counts as filled when its fill style is anything but "none". */
export function isFilled(s: RigShape): boolean {
  if (s.kind === "stroke" || s.kind === "text") return false;
  return s.fillStyle !== undefined && s.fillStyle !== "none";
}

// ── line routing ────────────────────────────────────────────────────────────

/** Effective routing: an explicit `routing` wins; a bare `curve` means curved. */
export function lineRouting(s: RigRoughShape): LineRouting {
  if (s.routing === "elbow") return "elbow";
  if (s.routing === "straight") return "straight";
  return s.curve ? "curved" : "straight";
}

/** Unrotated quadratic control point of a curved line, or null when it is not curved. */
export function curveControl(s: RigRoughShape): Point | null {
  return lineRouting(s) === "curved" && s.curve ? s.curve : null;
}

/** Unrotated orthogonal route: horizontal, vertical through the x-midpoint, horizontal. */
export function elbowPoints(s: Pick<RigRoughShape, "x1" | "y1" | "x2" | "y2">): readonly Point[] {
  const mx = (s.x1 + s.x2) / 2;
  return [
    { x: s.x1, y: s.y1 },
    { x: mx, y: s.y1 },
    { x: mx, y: s.y2 },
    { x: s.x2, y: s.y2 },
  ];
}

const quadAt = (a: number, c: number, b: number, t: number): number => (1 - t) * (1 - t) * a + 2 * (1 - t) * t * c + t * t * b;

const CURVE_SAMPLES = 24;

/** Unrotated point the arrowhead's final tangent comes from: the last elbow corner, the curve control, or the start. */
export function arrowTangentFrom(s: RigRoughShape): Point {
  const end = { x: s.x2, y: s.y2 };
  if (lineRouting(s) === "elbow") {
    const pts = elbowPoints(s);
    const corner = pts[2]!;
    return corner.x === end.x && corner.y === end.y ? pts[1]! : corner;
  }
  const c = curveControl(s);
  return c && (c.x !== end.x || c.y !== end.y) ? c : { x: s.x1, y: s.y1 };
}

/** Arrowhead barb length: 35% of the chord, capped at 18 world units. */
export const arrowHeadLength = (s: RigRoughShape): number => Math.min(18, Math.hypot(s.x2 - s.x1, s.y2 - s.y1) * 0.35);

const r2 = (n: number): number => Math.round(n * 100) / 100;

/**
 * Crisp single-stroke `smooth` path data for a line or arrow: `M L` straight, `M Q` curved, `M H V H` elbow,
 * plus a vector chevron head for arrows (empty for plain lines).
 */
export function smoothLinePaths(s: RigLineShape): { readonly shaft: string; readonly head: string } {
  const routing = lineRouting(s);
  const c = curveControl(s);
  const m = `M ${r2(s.x1)} ${r2(s.y1)}`;
  let shaft = `${m} L ${r2(s.x2)} ${r2(s.y2)}`;
  if (routing === "elbow") shaft = `${m} H ${r2((s.x1 + s.x2) / 2)} V ${r2(s.y2)} H ${r2(s.x2)}`;
  else if (c) shaft = `${m} Q ${r2(c.x)} ${r2(c.y)} ${r2(s.x2)} ${r2(s.y2)}`;
  const head = s.kind === "arrow" ? arrowHead({ x: s.x2, y: s.y2 }, arrowTangentFrom(s), arrowHeadLength(s)) : "";
  return { shaft, head };
}

/** Unrotated polyline that traces the line as drawn: 2 points straight, 4 elbow, sampled Bezier curved. */
export function linePolyline(s: RigRoughShape): readonly Point[] {
  const routing = lineRouting(s);
  if (routing === "elbow") return elbowPoints(s);
  const c = curveControl(s);
  if (!c) return [
    { x: s.x1, y: s.y1 },
    { x: s.x2, y: s.y2 },
  ];
  const out: Point[] = [];
  for (let i = 0; i <= CURVE_SAMPLES; i++) {
    const t = i / CURVE_SAMPLES;
    out.push({ x: quadAt(s.x1, c.x, s.x2, t), y: quadAt(s.y1, c.y, s.y2, t) });
  }
  return out;
}

/** Point on the drawn line at its middle: `0.25·P0 + 0.5·C + 0.25·P2` when curved, the elbow's center, else the chord midpoint. Rotation applied. */
export function lineMidpoint(shape: RigLineShape): Point {
  const c = curveControl(shape);
  let p: Point;
  if (c) p = { x: 0.25 * shape.x1 + 0.5 * c.x + 0.25 * shape.x2, y: 0.25 * shape.y1 + 0.5 * c.y + 0.25 * shape.y2 };
  else p = { x: (shape.x1 + shape.x2) / 2, y: (shape.y1 + shape.y2) / 2 };
  const rot = shapeRotation(shape);
  return rot === 0 ? p : rotatePoint(p, boundsCenter(shapeBounds(shape)), rot);
}

/** Control point that makes the quadratic pass through `m` at t = 0.5: `C = 2m − ½(P0 + P2)`. */
export const controlThrough = (m: Point, start: Point, end: Point): Point => ({ x: 2 * m.x - 0.5 * (start.x + end.x), y: 2 * m.y - 0.5 * (start.y + end.y) });

/** Switches a line's routing. Curved without a control point bows 20% of its length to the left of travel. */
export function setLineRouting<S extends RigLineShape>(shape: S, routing: LineRouting): S {
  if (routing === "straight") return { ...shape, curve: undefined, routing: "straight" };
  if (routing === "elbow") return { ...shape, curve: undefined, routing: "elbow" };
  if (shape.curve) return { ...shape, routing: "curved" };
  const dx = shape.x2 - shape.x1;
  const dy = shape.y2 - shape.y1;
  const mid = { x: (shape.x1 + shape.x2) / 2 + dy * 0.2, y: (shape.y1 + shape.y2) / 2 - dx * 0.2 };
  return { ...shape, curve: controlThrough(mid, { x: shape.x1, y: shape.y1 }, { x: shape.x2, y: shape.y2 }), routing: "curved" };
}

function quadExtent(a: number, c: number, b: number): readonly [number, number] {
  let lo = Math.min(a, b);
  let hi = Math.max(a, b);
  const den = a - 2 * c + b;
  if (den !== 0) {
    const t = (a - c) / den;
    if (t > 0 && t < 1) {
      const v = quadAt(a, c, b, t);
      lo = Math.min(lo, v);
      hi = Math.max(hi, v);
    }
  }
  return [lo, hi];
}

// ── bounds ──────────────────────────────────────────────────────────────────

/** Average glyph advance per em by typeface, so selection boxes hug Excalifont, sans, and mono text alike. */
const TEXT_ADVANCE: Record<TextFontFamily, number> = { excalidraw: 0.5, sans: 0.5, mono: 0.6 };
const TEXT_LEADING = 1.25;

/** Unrotated geometric bounds: stroke point extents, rough-shape endpoints, or the text box (baseline at `y`). */
export function shapeBounds(shape: RigShape): Bounds {
  switch (shape.kind) {
    case "stroke": {
      const pts = shape.points;
      if (pts.length === 0) return EMPTY;
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (let i = 0; i < pts.length; i++) {
        const pt = pts[i];
        if (!pt) continue;
        if (pt[0] < minX) minX = pt[0];
        if (pt[0] > maxX) maxX = pt[0];
        if (pt[1] < minY) minY = pt[1];
        if (pt[1] > maxY) maxY = pt[1];
      }
      return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
    }
    case "text": {
      const lines = shape.text.split("\n");
      let longest = 0;
      for (const l of lines) if (l.length > longest) longest = l.length;
      return { x: shape.x, y: shape.y - shape.size, w: longest * shape.size * TEXT_ADVANCE[shape.fontFamily ?? "excalidraw"], h: shape.size * TEXT_LEADING * lines.length };
    }
    default: {
      const c = curveControl(shape);
      if (c) {
        const [x0, x1] = quadExtent(shape.x1, c.x, shape.x2);
        const [y0, y1] = quadExtent(shape.y1, c.y, shape.y2);
        return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
      }
      return {
        x: Math.min(shape.x1, shape.x2),
        y: Math.min(shape.y1, shape.y2),
        w: Math.abs(shape.x2 - shape.x1),
        h: Math.abs(shape.y2 - shape.y1),
      };
    }
  }
}

/** Axis-aligned world bounds of the shape after its rotation is applied. */
export function rotatedShapeBounds(shape: RigShape): Bounds {
  const b = shapeBounds(shape);
  const rot = shapeRotation(shape);
  if (rot === 0) return b;
  const c = boundsCenter(b);
  const cos = Math.abs(Math.cos(rot));
  const sin = Math.abs(Math.sin(rot));
  const w = b.w * cos + b.h * sin;
  const h = b.w * sin + b.h * cos;
  return { x: c.x - w / 2, y: c.y - h / 2, w, h };
}

/** Combined axis-aligned bounds of any mix of cards and ink shapes; null when both are empty. */
export function selectionBounds(cards: readonly RigItem[], shapes: readonly RigShape[]): Bounds | null {
  if (cards.length === 0 && shapes.length === 0) return null;
  const acc = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (let i = 0; i < cards.length; i++) unionInto(acc, cards[i]!.frame);
  for (let i = 0; i < shapes.length; i++) unionInto(acc, rotatedShapeBounds(shapes[i]!));
  return { x: acc.minX, y: acc.minY, w: acc.maxX - acc.minX, h: acc.maxY - acc.minY };
}

export interface RigFrame {
  readonly bounds: Bounds;
  /** Non-zero only when a single rotated ink shape is selected; the box is drawn rotated around its center. */
  readonly rotation: number;
}

/** The oriented box the rig draws: a lone shape keeps its own rotation, anything else gets the axis-aligned union. */
export function rigFrame(cards: readonly RigItem[], shapes: readonly RigShape[]): RigFrame | null {
  const only = cards.length === 0 && shapes.length === 1 ? shapes[0] : undefined;
  if (only) return { bounds: shapeBounds(only), rotation: shapeRotation(only) };
  const bounds = selectionBounds(cards, shapes);
  return bounds ? { bounds, rotation: 0 } : null;
}

/** World point of a box handle, honoring the box rotation. */
export function rigHandlePoint(frame: RigFrame, handle: BoxHandle): Point {
  const b = frame.bounds;
  const x = handle.includes("w") ? b.x : handle.includes("e") ? b.x + b.w : b.x + b.w / 2;
  const y = handle.startsWith("n") ? b.y : handle.startsWith("s") ? b.y + b.h : b.y + b.h / 2;
  return rotatePoint({ x, y }, boundsCenter(b), frame.rotation);
}

/** World start/end points of a line or arrow, with its rotation applied. */
export function lineEndpoints(shape: RigLineShape): { readonly start: Point; readonly end: Point } {
  const rot = shapeRotation(shape);
  const start = { x: shape.x1, y: shape.y1 };
  const end = { x: shape.x2, y: shape.y2 };
  if (rot === 0) return { start, end };
  const c = boundsCenter(shapeBounds(shape));
  return { start: rotatePoint(start, c, rot), end: rotatePoint(end, c, rot) };
}

// ── hit-testing ─────────────────────────────────────────────────────────────

const cross = (ox: number, oy: number, ax: number, ay: number, bx: number, by: number): number => (ax - ox) * (by - oy) - (ay - oy) * (bx - ox);

/** Shortest distance between segments `ab` and `cd`: 0 when they cross. A zero-length `ab` is a point test. */
export function segmentToSegmentDistance(a: Point, b: Point, cx: number, cy: number, dx: number, dy: number): number {
  const d1 = cross(cx, cy, dx, dy, a.x, a.y);
  const d2 = cross(cx, cy, dx, dy, b.x, b.y);
  const d3 = cross(a.x, a.y, b.x, b.y, cx, cy);
  const d4 = cross(a.x, a.y, b.x, b.y, dx, dy);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return 0;
  return Math.min(
    segmentDistance(a, cx, cy, dx, dy),
    segmentDistance(b, cx, cy, dx, dy),
    segmentDistance({ x: cx, y: cy }, a.x, a.y, b.x, b.y),
    segmentDistance({ x: dx, y: dy }, a.x, a.y, b.x, b.y),
  );
}

function hitPolyline(points: readonly InkPoint[], a: Point, b: Point, tol: number): boolean {
  const first = points[0];
  if (!first) return false;
  if (points.length === 1) return segmentDistance({ x: first[0], y: first[1] }, a.x, a.y, b.x, b.y) <= tol;
  for (let i = 1; i < points.length; i++) {
    const p = points[i - 1]!;
    const q = points[i]!;
    if (segmentToSegmentDistance(a, b, p[0], p[1], q[0], q[1]) <= tol) return true;
  }
  return false;
}

function hitPolygon(xs: readonly number[], ys: readonly number[], a: Point, b: Point, tol: number, filled: boolean): boolean {
  const n = xs.length;
  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = xs[i]!;
    const yi = ys[i]!;
    const xj = xs[j]!;
    const yj = ys[j]!;
    if (segmentToSegmentDistance(a, b, xj, yj, xi, yi) <= tol) return true;
    if (yi > a.y !== yj > a.y && a.x < ((xj - xi) * (a.y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return filled && inside;
}

function hitEllipse(b: Bounds, p: Point, tol: number, filled: boolean): boolean {
  const rx = Math.max(1, b.w / 2);
  const ry = Math.max(1, b.h / 2);
  const nx = (p.x - (b.x + rx)) / rx;
  const ny = (p.y - (b.y + ry)) / ry;
  const d = Math.hypot(nx, ny);
  if (filled && d <= 1) return true;
  return Math.abs(d - 1) * Math.min(rx, ry) <= tol;
}

/** Most probes a swept ellipse test samples; a probe this long already spans the whole screen. */
const MAX_SWEEP_SAMPLES = 256;

/** Ellipse outline (or filled body) against a segment, sampled every half tolerance so a thin ring is never stepped over. */
function hitEllipseAlong(bounds: Bounds, a: Point, b: Point, tol: number, filled: boolean): boolean {
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  const steps = Math.min(MAX_SWEEP_SAMPLES, Math.ceil(len / Math.max(0.5, tol / 2)));
  for (let i = 0; i <= steps; i++) {
    const t = steps === 0 ? 0 : i / steps;
    if (hitEllipse(bounds, { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }, tol, filled)) return true;
  }
  return false;
}

/**
 * True when the pointer's path from `from` to `to` passes over the shape: within `tolerance` world units of its
 * drawn outline (rotation, curve and elbow routing included), or anywhere inside a filled shape or text box. Fast
 * eraser swipes test the whole segment, so a thin line between two pointer samples is never skipped.
 */
export function hitTestInkSegment(shape: RigShape, from: Point, to: Point, tolerance: number): boolean {
  const b = shapeBounds(shape);
  const rot = shapeRotation(shape);
  const c = boundsCenter(b);
  // Rotation is rigid, so distances in the shape's own unrotated frame equal world distances.
  const p = rot === 0 ? from : rotatePoint(from, c, -rot);
  const q = rot === 0 ? to : rotatePoint(to, c, -rot);
  const pad = tolerance + (shape.kind === "stroke" ? shape.size / 2 : 0);
  if (Math.max(p.x, q.x) < b.x - pad || Math.min(p.x, q.x) > b.x + b.w + pad || Math.max(p.y, q.y) < b.y - pad || Math.min(p.y, q.y) > b.y + b.h + pad) return false;
  switch (shape.kind) {
    case "stroke":
      return hitPolyline(shape.points, p, q, pad);
    case "text": {
      const x0 = b.x - tolerance;
      const y0 = b.y - tolerance;
      const x1 = b.x + b.w + tolerance;
      const y1 = b.y + b.h + tolerance;
      return hitPolygon([x0, x1, x1, x0], [y0, y0, y1, y1], p, q, 0, true);
    }
    case "rect":
      return hitPolygon([b.x, b.x + b.w, b.x + b.w, b.x], [b.y, b.y, b.y + b.h, b.y + b.h], p, q, tolerance, isFilled(shape));
    case "diamond":
      return hitPolygon([c.x, b.x + b.w, c.x, b.x], [b.y, c.y, b.y + b.h, c.y], p, q, tolerance, isFilled(shape));
    case "ellipse":
      return hitEllipseAlong(b, p, q, tolerance, isFilled(shape));
    default: {
      const pts = linePolyline(shape);
      for (let i = 1; i < pts.length; i++) {
        const s = pts[i - 1]!;
        const e = pts[i]!;
        if (segmentToSegmentDistance(p, q, s.x, s.y, e.x, e.y) <= tolerance) return true;
      }
      return false;
    }
  }
}

/** True when `worldPoint` lands on the shape, within `tolerance` world units of its outline (or anywhere inside a filled shape or text box). */
export const hitTestInkShape = (shape: RigShape, worldPoint: Point, tolerance: number): boolean => hitTestInkSegment(shape, worldPoint, worldPoint, tolerance);

/** Topmost (last-painted) shape under the point. */
export function findTopInkAt<S extends RigShape>(shapes: readonly S[], worldPoint: Point, tolerance: number): S | null {
  for (let i = shapes.length - 1; i >= 0; i--) {
    const s = shapes[i]!;
    if (hitTestInkShape(s, worldPoint, tolerance)) return s;
  }
  return null;
}

/** Every card and shape whose (rotated) bounds touch the marquee. */
export function selectInMarquee(
  cards: readonly RigItem[],
  shapes: readonly RigShape[],
  marquee: Bounds,
): { readonly cardIds: string[]; readonly inkIds: string[] } {
  const cardIds: string[] = [];
  const inkIds: string[] = [];
  for (const c of cards) if (intersects(c.frame, marquee)) cardIds.push(c.id);
  for (const s of shapes) if (intersects(rotatedShapeBounds(s), marquee)) inkIds.push(s.id);
  return { cardIds, inkIds };
}

// ── affine helpers ──────────────────────────────────────────────────────────

/** Moves a shape without touching its rotation. */
export function translateShape<S extends RigShape>(s: S, dx: number, dy: number): S {
  if (dx === 0 && dy === 0) return s;
  switch (s.kind) {
    case "stroke":
      return { ...s, points: s.points.map((pt) => [pt[0] + dx, pt[1] + dy, pt[2]] as const) };
    case "text":
      return { ...s, x: s.x + dx, y: s.y + dy };
    default:
      return { ...s, x1: s.x1 + dx, y1: s.y1 + dy, x2: s.x2 + dx, y2: s.y2 + dy, ...(s.curve ? { curve: { x: s.curve.x + dx, y: s.curve.y + dy } } : {}) };
  }
}

const translateCard = <C extends RigItem>(c: C, dx: number, dy: number): C =>
  dx === 0 && dy === 0 ? c : { ...c, frame: { ...c.frame, x: c.frame.x + dx, y: c.frame.y + dy } };

interface Affine {
  readonly from: Bounds;
  readonly to: Bounds;
  readonly sx: number;
  readonly sy: number;
}

function makeAffine(from: Bounds, to: Bounds): Affine {
  return { from, to, sx: from.w === 0 ? 1 : to.w / from.w, sy: from.h === 0 ? 1 : to.h / from.h };
}

const mapX = (a: Affine, x: number): number => a.to.x + (x - a.from.x) * a.sx;
const mapY = (a: Affine, y: number): number => a.to.y + (y - a.from.y) * a.sy;

function scaleShape<S extends RigShape>(s: S, a: Affine, textScale: number): S {
  switch (s.kind) {
    case "stroke":
      return { ...s, points: s.points.map((pt) => [mapX(a, pt[0]), mapY(a, pt[1]), pt[2]] as const) };
    case "text": {
      const size = clampTextSize(s.size * textScale);
      return { ...s, x: mapX(a, s.x), y: mapY(a, s.y - s.size) + size, size };
    }
    default:
      return {
        ...s,
        x1: mapX(a, s.x1),
        y1: mapY(a, s.y1),
        x2: mapX(a, s.x2),
        y2: mapY(a, s.y2),
        ...(s.curve ? { curve: { x: mapX(a, s.curve.x), y: mapY(a, s.curve.y) } } : {}),
      };
  }
}

// ── 8-handle resize ─────────────────────────────────────────────────────────

const isCorner = (h: BoxHandle): boolean => h.length === 2;

/**
 * New box for a handle drag of (dx, dy) in box-local units. Never flips; clamps to `min`.
 * Shift locks the aspect ratio on corners, scaling by whichever axis moved more; Alt resizes symmetrically
 * around the start center.
 */
export function resizeBounds(start: Bounds, handle: BoxHandle, dx: number, dy: number, mods: RigModifiers = {}, min: { w: number; h: number } = { w: 0, h: 0 }): Bounds {
  const movesW = handle.includes("w");
  const movesE = handle.includes("e");
  const movesN = handle.startsWith("n");
  const movesS = handle.startsWith("s");
  const k = mods.altKey ? 2 : 1;
  let w = start.w + (movesE ? dx * k : movesW ? -dx * k : 0);
  let h = start.h + (movesS ? dy * k : movesN ? -dy * k : 0);
  if (mods.shiftKey && isCorner(handle) && start.w > 0 && start.h > 0) {
    const sw = w / start.w;
    const sh = h / start.h;
    const s = Math.max(Math.abs(sw - 1) >= Math.abs(sh - 1) ? sw : sh, min.w / start.w, min.h / start.h);
    w = start.w * s;
    h = start.h * s;
  } else {
    w = Math.max(w, min.w);
    h = Math.max(h, min.h);
  }
  const c = boundsCenter(start);
  const x = mods.altKey ? c.x - w / 2 : movesW ? start.x + start.w - w : start.x;
  const y = mods.altKey ? c.y - h / 2 : movesN ? start.y + start.h - h : start.y;
  return { x, y, w, h };
}

export interface ResizeSelectionInput<C extends RigItem, S extends RigShape> extends RigModifiers {
  /** Snapshot of the board at pointerdown; every frame recomputes from it, so error never accumulates. */
  readonly cards: readonly C[];
  readonly shapes: readonly S[];
  readonly selectedCardIds: ReadonlySet<string>;
  readonly selectedInkIds: ReadonlySet<string>;
  readonly handle: BoxHandle;
  readonly startPointer: Point;
  readonly pointer: Point;
}

export interface ResizeSelectionResult<C extends RigItem, S extends RigShape> extends RigResult<C, S> {
  /** The new (unrotated) box, for the live `w × h` readout. */
  readonly bounds: Bounds;
}

/**
 * Smallest allowed box: never below the start size, otherwise 24×24 for shapes or whatever keeps every card
 * ≥ 160×120 (image cards ≥ 64×48, so pasted screenshots can shrink).
 */
function minimumBox(start: Bounds, cards: readonly RigItem[]): { w: number; h: number } {
  let sx = MIN_SHAPE_SIZE / Math.max(start.w, 1);
  let sy = MIN_SHAPE_SIZE / Math.max(start.h, 1);
  for (const c of cards) {
    const image = c.kind === "image";
    sx = Math.max(sx, (image ? MIN_IMAGE_W : MIN_CARD_W) / Math.max(c.frame.w, 1));
    sy = Math.max(sy, (image ? MIN_IMAGE_H : MIN_CARD_H) / Math.max(c.frame.h, 1));
  }
  return { w: start.w * Math.min(1, sx), h: start.h * Math.min(1, sy) };
}

/** A lone image card or lone textbox keeps its aspect on corner drags unless Shift frees it; everything else locks only with Shift. */
export function locksAspect(cards: readonly RigItem[], shapes: readonly RigShape[], shiftKey = false): boolean {
  const loneImage = shapes.length === 0 && cards.length === 1 && cards[0]?.kind === "image";
  const loneText = cards.length === 0 && shapes.length === 1 && shapes[0]?.kind === "text";
  return loneImage || loneText ? !shiftKey : shiftKey;
}

/** Scales a lone textbox uniformly around the pinned anchor edge/corner, enforcing `MIN_TEXT_SIZE..MAX_TEXT_SIZE`. */
function scaleLoneTextBounds(start: Bounds, text: RigTextShape, handle: BoxHandle, raw: Bounds, altKey: boolean): { readonly bounds: Bounds; readonly scale: number } {
  const sx = start.w > 0 ? raw.w / start.w : 1;
  const sy = start.h > 0 ? raw.h / start.h : 1;
  const rawScale = handle === "e" || handle === "w" ? sx : handle === "n" || handle === "s" ? sy : Math.sqrt(sx * sy);
  const clamped = clampTextSize(text.size * rawScale);
  const scale = text.size > 0 ? clamped / text.size : 1;
  const w = start.w * scale;
  const h = start.h * scale;
  const c = boundsCenter(start);
  const movesW = handle.includes("w");
  const movesE = handle.includes("e");
  const movesN = handle.startsWith("n");
  const movesS = handle.startsWith("s");
  const x = altKey || (!movesW && !movesE) ? c.x - w / 2 : movesW ? start.x + start.w - w : start.x;
  const y = altKey || (!movesN && !movesS) ? c.y - h / 2 : movesN ? start.y + start.h - h : start.y;
  return { bounds: { x, y, w, h }, scale };
}

/** Proportionally resizes every selected card and ink shape from the pointerdown snapshot. */
export function resizeSelection<C extends RigItem, S extends RigShape>(input: ResizeSelectionInput<C, S>): ResizeSelectionResult<C, S> {
  const { cards, shapes, selectedCardIds, selectedInkIds, handle, startPointer, pointer } = input;
  const selCards = cards.filter((c) => selectedCardIds.has(c.id));
  const selShapes = shapes.filter((s) => selectedInkIds.has(s.id));
  const frame = rigFrame(selCards, selShapes);
  if (!frame) return { cards, shapes, bounds: EMPTY };

  const { bounds: start, rotation } = frame;
  // Work in the box's local axes so a rotated lone shape resizes along its own edges.
  const local = rotatePoint({ x: pointer.x - startPointer.x, y: pointer.y - startPointer.y }, { x: 0, y: 0 }, -rotation);
  const mods = { altKey: input.altKey, shiftKey: locksAspect(selCards, selShapes, input.shiftKey) };
  const firstShape: RigShape | undefined = selShapes[0];
  const loneText = selCards.length === 0 && selShapes.length === 1 && firstShape?.kind === "text" ? firstShape : null;
  const minTextScale = loneText && loneText.size > 0 ? Math.min(1, MIN_TEXT_SIZE / loneText.size) : null;
  const minBox = minTextScale !== null ? { w: start.w * minTextScale, h: start.h * minTextScale } : minimumBox(start, selCards);
  const rawNext = resizeBounds(start, handle, local.x, local.y, mods, minBox);
  const textFit = loneText ? scaleLoneTextBounds(start, loneText, handle, rawNext, input.altKey === true) : null;
  const next = textFit ? textFit.bounds : rawNext;
  const affine = makeAffine(start, next);
  const textScale = textFit
    ? textFit.scale
    : handle === "e" || handle === "w"
      ? affine.sx
      : handle === "n" || handle === "s"
        ? affine.sy
        : Math.sqrt(affine.sx * affine.sy);

  // A rotated box grows around its local anchor; shift the result so that anchor stays put in world space.
  let shiftX = 0;
  let shiftY = 0;
  if (rotation !== 0) {
    const c0 = boundsCenter(start);
    const c1 = boundsCenter(next);
    const world = rotatePoint(c1, c0, rotation);
    shiftX = world.x - c1.x;
    shiftY = world.y - c1.y;
  }

  const outCards = selCards.length === 0 ? cards : cards.map((c) => {
    if (!selectedCardIds.has(c.id)) return c;
    const f = c.frame;
    const x = mapX(affine, f.x);
    const y = mapY(affine, f.y);
    return { ...c, frame: { ...f, x, y, w: mapX(affine, f.x + f.w) - x, h: mapY(affine, f.y + f.h) - y } };
  });
  const outShapes = selShapes.length === 0 ? shapes : shapes.map((s) => (selectedInkIds.has(s.id) ? translateShape(scaleShape(s, affine, textScale), shiftX, shiftY) : s));
  return { cards: outCards, shapes: outShapes, bounds: next };
}

// ── rotation ────────────────────────────────────────────────────────────────

export interface RotateSelectionInput<C extends RigItem, S extends RigShape> {
  readonly cards: readonly C[];
  readonly shapes: readonly S[];
  readonly selectedCardIds: ReadonlySet<string>;
  readonly selectedInkIds: ReadonlySet<string>;
  readonly startPointer: Point;
  readonly pointer: Point;
  readonly shiftKey?: boolean;
}

export interface RotateSelectionResult<C extends RigItem, S extends RigShape> extends RigResult<C, S> {
  /** Resulting absolute angle for a lone shape, or the group delta, for the angle badge. */
  readonly angle: number;
  readonly center: Point;
}

/**
 * Rotates from the pointerdown snapshot by the angle the pointer swept around the selection center.
 * A lone shape spins in place (Shift snaps its absolute angle to 15°); a group orbits each shape's
 * center around the group center and adds the (snapped) delta to each rotation. Cards orbit without rotating.
 */
export function rotateSelection<C extends RigItem, S extends RigShape>(input: RotateSelectionInput<C, S>): RotateSelectionResult<C, S> {
  const { cards, shapes, selectedCardIds, selectedInkIds, startPointer, pointer, shiftKey } = input;
  const selCards = cards.filter((c) => selectedCardIds.has(c.id));
  const selShapes = shapes.filter((s) => selectedInkIds.has(s.id));
  const bounds = selectionBounds(selCards, selShapes);
  if (!bounds || selShapes.length === 0) return { cards, shapes, angle: 0, center: bounds ? boundsCenter(bounds) : { x: 0, y: 0 } };

  const lone = selCards.length === 0 && selShapes.length === 1 ? selShapes[0] : undefined;
  const center = lone ? boundsCenter(shapeBounds(lone)) : boundsCenter(bounds);
  const sweep = Math.atan2(pointer.y - center.y, pointer.x - center.x) - Math.atan2(startPointer.y - center.y, startPointer.x - center.x);

  if (lone) {
    const raw = shapeRotation(lone) + sweep;
    const angle = normalizeRadians(shiftKey ? snapAngle(raw) : raw);
    return { cards, shapes: shapes.map((s) => (s === lone ? { ...s, rotation: angle } : s)), angle, center };
  }

  const delta = shiftKey ? snapAngle(sweep) : sweep;
  const orbit = (b: Bounds): Point => {
    const c = boundsCenter(b);
    const n = rotatePoint(c, center, delta);
    return { x: n.x - c.x, y: n.y - c.y };
  };
  const outShapes = shapes.map((s) => {
    if (!selectedInkIds.has(s.id)) return s;
    const d = orbit(shapeBounds(s));
    return { ...translateShape(s, d.x, d.y), rotation: normalizeRadians(shapeRotation(s) + delta) };
  });
  const outCards = selCards.length === 0 ? cards : cards.map((c) => {
    if (!selectedCardIds.has(c.id)) return c;
    const d = orbit(c.frame);
    return translateCard(c, d.x, d.y);
  });
  return { cards: outCards, shapes: outShapes, angle: normalizeRadians(delta), center };
}

// ── line / arrow endpoints ──────────────────────────────────────────────────

/**
 * Drags one endpoint of a line or arrow to `pointer`, or bends it through `pointer` with the `mid` handle.
 * Any rotation is baked into the endpoints (and curve) first, so the result has rotation 0.
 * Shift snaps an endpoint's segment angle to 15° while keeping the pointer's distance.
 */
export function moveEndpoint<S extends RigLineShape>(shape: S, handle: EndpointHandle, pointer: Point, shiftKey = false): S {
  const { start, end } = lineEndpoints(shape);
  const rot = shapeRotation(shape);
  const curve = shape.curve && rot !== 0 ? rotatePoint(shape.curve, boundsCenter(shapeBounds(shape)), rot) : shape.curve;
  if (handle === "mid") {
    return { ...shape, x1: start.x, y1: start.y, x2: end.x, y2: end.y, rotation: 0, curve: controlThrough(pointer, start, end), routing: "curved" };
  }
  const fixed = handle === "start" ? end : start;
  let p = pointer;
  if (shiftKey) {
    const len = Math.hypot(pointer.x - fixed.x, pointer.y - fixed.y);
    const ang = snapAngle(Math.atan2(pointer.y - fixed.y, pointer.x - fixed.x));
    p = { x: fixed.x + Math.cos(ang) * len, y: fixed.y + Math.sin(ang) * len };
  }
  const a = handle === "start" ? p : fixed;
  const b = handle === "start" ? fixed : p;
  return { ...shape, x1: a.x, y1: a.y, x2: b.x, y2: b.y, rotation: 0, ...(curve ? { curve } : {}) };
}

// ── group actions ───────────────────────────────────────────────────────────

export function nudgeSelection<C extends RigItem, S extends RigShape>(
  cards: readonly C[],
  shapes: readonly S[],
  selectedCardIds: ReadonlySet<string>,
  selectedInkIds: ReadonlySet<string>,
  dx: number,
  dy: number,
): RigResult<C, S> {
  if (dx === 0 && dy === 0) return { cards, shapes };
  return {
    cards: selectedCardIds.size === 0 ? cards : cards.map((c) => (selectedCardIds.has(c.id) ? translateCard(c, dx, dy) : c)),
    shapes: selectedInkIds.size === 0 ? shapes : shapes.map((s) => (selectedInkIds.has(s.id) ? translateShape(s, dx, dy) : s)),
  };
}

const freshId = (): string => `ink-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e9).toString(36)}`;
const freshSeed = (): number => Math.floor(Math.random() * 2 ** 31);

/** Copies the selected shapes `offset` down-right, appended on top in their original paint order. */
export function duplicateInkShapes<S extends RigShape>(
  shapes: readonly S[],
  selectedInkIds: ReadonlySet<string>,
  offset = 16,
  newId: () => string = freshId,
  newSeed: () => number = freshSeed,
): { readonly shapes: readonly S[]; readonly newIds: string[] } {
  const copies: S[] = [];
  const newIds: string[] = [];
  for (const s of shapes) {
    if (!selectedInkIds.has(s.id)) continue;
    const id = newId();
    newIds.push(id);
    copies.push({ ...translateShape(s, offset, offset), id, seed: newSeed() });
  }
  return copies.length === 0 ? { shapes, newIds } : { shapes: [...shapes, ...copies], newIds };
}

export type ReorderDirection = "forward" | "backward" | "front" | "back";

/** Paint-order moves. forward/backward step each selected shape past one unselected neighbour; selected runs keep their order. */
export function reorderInkShapes<S extends RigShape>(shapes: readonly S[], selectedInkIds: ReadonlySet<string>, dir: ReorderDirection): readonly S[] {
  if (selectedInkIds.size === 0) return shapes;
  if (dir === "front" || dir === "back") {
    const picked = shapes.filter((s) => selectedInkIds.has(s.id));
    const rest = shapes.filter((s) => !selectedInkIds.has(s.id));
    return dir === "front" ? [...rest, ...picked] : [...picked, ...rest];
  }
  const out = shapes.slice();
  if (dir === "forward") {
    for (let i = out.length - 2; i >= 0; i--) {
      const a = out[i]!;
      const b = out[i + 1]!;
      if (selectedInkIds.has(a.id) && !selectedInkIds.has(b.id)) {
        out[i] = b;
        out[i + 1] = a;
      }
    }
  } else {
    for (let i = 1; i < out.length; i++) {
      const a = out[i - 1]!;
      const b = out[i]!;
      if (selectedInkIds.has(b.id) && !selectedInkIds.has(a.id)) {
        out[i - 1] = b;
        out[i] = a;
      }
    }
  }
  return out;
}

export type AlignMode = "left" | "centerX" | "right" | "top" | "centerY" | "bottom";
export type DistributeAxis = "horizontal" | "vertical";

interface Placed {
  readonly card: boolean;
  readonly id: string;
  readonly b: Bounds;
}

function placedItems(cards: readonly RigItem[], shapes: readonly RigShape[], cardIds: ReadonlySet<string>, inkIds: ReadonlySet<string>): Placed[] {
  const out: Placed[] = [];
  for (const c of cards) if (cardIds.has(c.id)) out.push({ card: true, id: c.id, b: c.frame });
  for (const s of shapes) if (inkIds.has(s.id)) out.push({ card: false, id: s.id, b: rotatedShapeBounds(s) });
  return out;
}

function applyOffsets<C extends RigItem, S extends RigShape>(cards: readonly C[], shapes: readonly S[], moves: ReadonlyMap<string, Point>): RigResult<C, S> {
  if (moves.size === 0) return { cards, shapes };
  return {
    cards: cards.map((c) => {
      const d = moves.get(`c:${c.id}`);
      return d ? translateCard(c, d.x, d.y) : c;
    }),
    shapes: shapes.map((s) => {
      const d = moves.get(`s:${s.id}`);
      return d ? translateShape(s, d.x, d.y) : s;
    }),
  };
}

const moveKey = (p: Placed): string => (p.card ? `c:${p.id}` : `s:${p.id}`);

/** Aligns every selected card and shape to an edge or center line of their combined bounds. Needs ≥ 2 items. */
export function alignSelection<C extends RigItem, S extends RigShape>(
  cards: readonly C[],
  shapes: readonly S[],
  selectedCardIds: ReadonlySet<string>,
  selectedInkIds: ReadonlySet<string>,
  mode: AlignMode,
): RigResult<C, S> {
  const items = placedItems(cards, shapes, selectedCardIds, selectedInkIds);
  if (items.length < 2) return { cards, shapes };
  const acc = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const it of items) unionInto(acc, it.b);
  const moves = new Map<string, Point>();
  for (const it of items) {
    const { x, y, w, h } = it.b;
    let dx = 0;
    let dy = 0;
    if (mode === "left") dx = acc.minX - x;
    else if (mode === "right") dx = acc.maxX - (x + w);
    else if (mode === "centerX") dx = (acc.minX + acc.maxX) / 2 - (x + w / 2);
    else if (mode === "top") dy = acc.minY - y;
    else if (mode === "bottom") dy = acc.maxY - (y + h);
    else dy = (acc.minY + acc.maxY) / 2 - (y + h / 2);
    if (dx !== 0 || dy !== 0) moves.set(moveKey(it), { x: dx, y: dy });
  }
  return applyOffsets(cards, shapes, moves);
}

/** Equalizes the gaps between ≥ 3 selected items along an axis; the outermost items stay put. */
export function distributeSelection<C extends RigItem, S extends RigShape>(
  cards: readonly C[],
  shapes: readonly S[],
  selectedCardIds: ReadonlySet<string>,
  selectedInkIds: ReadonlySet<string>,
  axis: DistributeAxis,
): RigResult<C, S> {
  const items = placedItems(cards, shapes, selectedCardIds, selectedInkIds);
  if (items.length < 3) return { cards, shapes };
  const horiz = axis === "horizontal";
  const pos = (b: Bounds): number => (horiz ? b.x : b.y);
  const size = (b: Bounds): number => (horiz ? b.w : b.h);
  const center = (b: Bounds): number => pos(b) + size(b) / 2;
  items.sort((a, b) => center(a.b) - center(b.b));
  let lo = Infinity;
  let hi = -Infinity;
  let total = 0;
  for (const it of items) {
    lo = Math.min(lo, pos(it.b));
    hi = Math.max(hi, pos(it.b) + size(it.b));
    total += size(it.b);
  }
  const gap = (hi - lo - total) / (items.length - 1);
  const moves = new Map<string, Point>();
  let cursor = lo;
  for (const it of items) {
    const d = cursor - pos(it.b);
    if (d !== 0) moves.set(moveKey(it), horiz ? { x: d, y: 0 } : { x: 0, y: d });
    cursor += size(it.b) + gap;
  }
  return applyOffsets(cards, shapes, moves);
}

// ── cursors ─────────────────────────────────────────────────────────────────

const HANDLE_ANGLE: Readonly<Record<BoxHandle, number>> = { e: 0, se: 45, s: 90, sw: 135, w: 180, nw: 225, n: 270, ne: 315 };
const RESIZE_CURSORS = ["ew-resize", "nwse-resize", "ns-resize", "nesw-resize"] as const;

/** CSS cursor for a handle, with resize arrows turned to match the box rotation. */
export function cursorForRigHandle(handle: RigHandle, rotationRad = 0): string {
  if (handle === "rotate") return "grab";
  if (handle === "start" || handle === "end" || handle === "mid") return "move";
  const deg = HANDLE_ANGLE[handle] + (rotationRad * 180) / Math.PI;
  const octant = ((Math.round(deg / 45) % 4) + 4) % 4;
  return RESIZE_CURSORS[octant]!;
}
