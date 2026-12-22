import type { Outline, Bounds, Point } from "../../../src/domain/geo";
import { geoPoints } from "./geo";
import { growLabel, TEXT_ADVANCE } from "../../../src/domain/text-fonts";
import type {
  ArrowStyle,
  FillStyle,
  InkPoint,
  LineStyle,
  RoughKind,
  TextStyle,
} from "../types";
import type { LineRouting } from "../../../src/domain/board-values";
import { waypointBounds } from "../../../src/domain/spline";
import { cubicPath, markerPath, pathMidpoint, pathPoint, sampleCubic } from "./linePath";

// ── structural types ────────────────────────────────────────────────────────
// Structural subsets of `Card` and `InkShape`: every transform is generic over the caller's
// concrete type and returns that same type.

export type BoxHandle = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";
export type RigHandle = BoxHandle | "rotate" | EndpointHandle;
export type EndpointHandle = "start" | "end" | "mid" | `waypoint-${number}`;
export function isWaypoint(handle: RigHandle): handle is `waypoint-${number}` {
  return handle.startsWith("waypoint-");
}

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

export interface RigStylePatch extends RigStyle, TextStyle, Pick<LineStyle,"arrowheadStart"|"arrowheadEnd"> {
  readonly highlighter?: boolean;
  readonly label?: string;
}

interface RigShapeBase extends RigStyle {
  readonly id: string;
  readonly seed: number;
}

export type RigStrokeShape = RigShapeBase & {
  readonly kind: "stroke";
  readonly points: readonly InkPoint[];
  readonly highlighter?: boolean;
  readonly size: number;
};

export type RigRoughShape = RigShapeBase & LineStyle & TextStyle & {
  readonly kind: RoughKind;
  readonly label?: string;
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
  /** Line / arrow only: quadratic Bezier control point. */
  readonly curve?: Point;
  readonly routing?: LineRouting;
  /** Connectors default to sketchy. The additional geo shapes default to smooth. */
  readonly strokeStyle?: ArrowStyle;
};

export type RigTextShape = RigShapeBase & TextStyle & {
  readonly kind: "text";
  readonly x: number;
  readonly y: number;
  readonly text: string;
  readonly size: number;

};

export type RigShape = RigStrokeShape | RigRoughShape | RigTextShape;
export type RigLineShape = RigRoughShape & { readonly kind: "line" | "arrow" };

export interface RigItem {
  readonly id: string;
  readonly frame: Bounds;
  /** Card kind; `image` cards shrink further and keep their aspect on corner drags. */
  readonly kind?: string;
}

export interface RigFrame {
  readonly bounds: Bounds;
  /** Non-zero only when a single rotated ink shape is selected; the box is drawn rotated around its center. */
  readonly rotation: number;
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

export const EMPTY_BOUNDS: Bounds = { x: 0, y: 0, w: 0, h: 0 };

const TAU = Math.PI * 2;
const CURVE_SAMPLES = 24;
/** Most probes a swept ellipse test samples; a probe this long already spans the whole screen. */
const MAX_SWEEP_SAMPLES = 256;
const TEXT_LEADING = 1.25;

// ── small geometry & shape predicates ───────────────────────────────────────

/** Enforces readable canvas textbox font-size bounds in world px. */
export function clampTextSize(size: number): number {
  const clamped = Math.min(MAX_TEXT_SIZE, Math.max(MIN_TEXT_SIZE, size));
  return Math.round(clamped * 10) / 10;
}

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

/** Whether two boxes overlap or touch. */
export function boundsIntersect(first: Bounds, second: Bounds): boolean {
  return (
    first.x <= second.x + second.w &&
    first.x + first.w >= second.x &&
    first.y <= second.y + second.h &&
    first.y + first.h >= second.y
  );
}

export function normalizeRadians(radians: number): number {
  const remainder = radians % TAU;
  return remainder < 0 ? remainder + TAU : remainder;
}

/** Whole degrees in [0, 360) for the live angle badge. */
export function normalizeDegrees(radians: number): number {
  const degrees = Math.round((radians * 180) / Math.PI) % 360;
  return degrees < 0 ? degrees + 360 : degrees;
}

export function snapAngle(radians: number, step = SNAP_ANGLE): number {
  return Math.round(radians / step) * step;
}

export function isClosedShape(
  shape: RigShape,
): shape is RigRoughShape & { kind: Outline } {
  return "x1" in shape && !isLineShape(shape);
}

export function strokeStyleOf(shape: RigRoughShape): ArrowStyle {
  if (shape.strokeStyle) return shape.strokeStyle;
  return isLineShape(shape) || shape.kind === "rect" || shape.kind === "diamond" || shape.kind === "ellipse" ? "sketchy" : "smooth";
}

export function isLineShape(shape: RigShape): shape is RigLineShape {
  return shape.kind === "line" || shape.kind === "arrow";
}

/** Apply only the fields supported by each member of a mixed selection. */
export function restyleShape<S extends RigShape>(shape: S, patch: RigStylePatch): S {
  const { fillStyle, arrowheadStart, arrowheadEnd, highlighter, label, fontFamily, align, verticalAlign, labelColor, richText, autoSize, ...shared } = patch;
  const styled = { ...shape, ...shared };
  if (styled.kind === "stroke") return highlighter === undefined ? styled : { ...styled, highlighter };
  const textStyle = Object.fromEntries(
    Object.entries({ fontFamily, align, verticalAlign, labelColor, richText, autoSize }).filter(([, v]) => v !== undefined),
  );
  if (styled.kind === "text") return { ...styled, ...textStyle };
  const rough: RigRoughShape = styled;
  const updated = {
    ...rough,
    ...((rough.label || label !== undefined) && textStyle),
    ...(label !== undefined && { label }),
  };
  if (isLineShape(rough)) return { ...styled, ...updated, ...(arrowheadStart && { arrowheadStart }), ...(arrowheadEnd && { arrowheadEnd }) };
  return { ...styled, ...growLabel({ ...updated, ...(fillStyle && { fillStyle }) }) };
}

/** A closed shape counts as filled when its fill style is anything but "none". */
export function isFilled(shape: RigShape): boolean {
  if (shape.kind === "stroke" || shape.kind === "text") return false;
  return (shape.fillStyle ?? (shape.kind === "note" ? "solid" : "none")) !== "none";
}

// ── line routing ────────────────────────────────────────────────────────────

/** Effective routing: an explicit `routing` wins; a bare `curve` means curved. */
export function lineRouting(shape: RigRoughShape): LineRouting {
  if (shape.routing === "elbow") return "elbow";
  if (shape.waypoints?.length) return shape.spline === "cubic" || shape.routing === "curved" ? "curved" : "straight";
  if (shape.routing === "straight") return "straight";
  return shape.curve ? "curved" : "straight";
}

/** Unrotated quadratic control point of a curved line, or null when it is not curved. */
export function curveControl(shape: RigRoughShape): Point | null {
  return !shape.waypoints?.length && lineRouting(shape) === "curved" && shape.curve ? shape.curve : null;
}

/** Unrotated orthogonal route: horizontal, vertical through the x-midpoint, horizontal. */
export function elbowPoints(
  shape: Pick<RigRoughShape, "x1" | "y1" | "x2" | "y2">,
): readonly Point[] {
  const midX = (shape.x1 + shape.x2) / 2;
  return [
    { x: shape.x1, y: shape.y1 },
    { x: midX, y: shape.y1 },
    { x: midX, y: shape.y2 },
    { x: shape.x2, y: shape.y2 },
  ];
}

function lineKnots(shape: RigRoughShape): Point[] {
  const knots = [{ x: shape.x1, y: shape.y1 }, ...(shape.waypoints ?? []), { x: shape.x2, y: shape.y2 }];
  if (shape.routing !== "elbow") return knots;
  const points = [knots[0]!];
  for (let i = 1; i < knots.length; i++) {
    const start = knots[i - 1]!;
    const end = knots[i]!;
    const midX = (start.x + end.x) / 2;
    points.push({ x: midX, y: start.y }, { x: midX, y: end.y }, end);
  }
  return points;
}

/** Skip repeated knots and collapsed elbow segments to find the first nonzero tangent. */
export function arrowTangentFrom(shape: RigRoughShape, atStart = false): Point {
  const tip = atStart ? { x: shape.x1, y: shape.y1 } : { x: shape.x2, y: shape.y2 };
  const different = (p: Point) => p.x !== tip.x || p.y !== tip.y;
  const control = curveControl(shape);
  if (control && different(control)) return control;
  const knots = lineKnots(shape);
  return (atStart ? knots.find(different) : knots.findLast(different)) ?? tip;
}

/** Limit heads to 35% of their adjacent segment so short runs can carry two markers. */
export function arrowHeadLength(shape: RigRoughShape, atStart = false): number {
  const adjacent = shape.waypoints?.length ? arrowTangentFrom(shape, atStart) : { x: shape.x1, y: shape.y1 };
  const tip = shape.waypoints?.length && atStart ? { x: shape.x1, y: shape.y1 } : { x: shape.x2, y: shape.y2 };
  return Math.min(18, Math.hypot(tip.x - adjacent.x, tip.y - adjacent.y) * 0.35);
}

/** Each terminal paints independently of the shaft so dashes never break a marker. */
export function smoothLinePaths(shape: RigLineShape) {
  const routing = lineRouting(shape);
  const control = curveControl(shape);
  const start = { x: shape.x1, y: shape.y1 };
  const end = { x: shape.x2, y: shape.y2 };
  const moveCmd = "M " + pathPoint(start);
  let shaft = moveCmd + " L " + pathPoint(end);
  if (shape.waypoints?.length) {
    const knots = lineKnots(shape);
    shaft = routing === "curved" ? cubicPath(knots) : "M " + knots.map(pathPoint).join(" L ");
  } else if (routing === "elbow") {
    const midX = round2((shape.x1 + shape.x2) / 2);
    shaft = `${moveCmd} H ${midX} V ${round2(shape.y2)} H ${round2(shape.x2)}`;
  } else if (control) {
    shaft = `${moveCmd} Q ${pathPoint(control)} ${pathPoint(end)}`;
  }
  const endStyle = shape.arrowheadEnd ?? (shape.kind === "arrow" ? "arrow" : "none");
  const head = endStyle === "none" ? "" : markerPath(endStyle, end, arrowTangentFrom(shape), arrowHeadLength(shape));
  const tail = !shape.arrowheadStart || shape.arrowheadStart === "none" ? "" :
    markerPath(shape.arrowheadStart, start, arrowTangentFrom(shape, true), arrowHeadLength(shape, true));
  return { shaft, head, tail };
}

/** Unrotated polyline that traces the line as drawn: 2 points straight, 4 elbow, sampled Bezier curved. */
export function linePolyline(shape: RigRoughShape): readonly Point[] {
  if (shape.waypoints?.length) {
    const knots = lineKnots(shape);
    return lineRouting(shape) === "curved" ? sampleCubic(knots) : knots;
  }
  if (lineRouting(shape) === "elbow") return elbowPoints(shape);
  const control = curveControl(shape);
  if (!control) {
    return [
      { x: shape.x1, y: shape.y1 },
      { x: shape.x2, y: shape.y2 },
    ];
  }
  const sampled: Point[] = [];
  for (let step = 0; step <= CURVE_SAMPLES; step++) {
    const t = step / CURVE_SAMPLES;
    sampled.push({
      x: evalQuadratic(shape.x1, control.x, shape.x2, t),
      y: evalQuadratic(shape.y1, control.y, shape.y2, t),
    });
  }
  return sampled;
}

/** Point on the drawn line at its middle: `0.25·P0 + 0.5·C + 0.25·P2` when curved, the elbow's center, else the chord midpoint. Rotation applied. */
export function lineMidpoint(shape: RigLineShape): Point {
  const control = curveControl(shape);
  const midpoint: Point = shape.waypoints?.length ? pathMidpoint(linePolyline(shape)) : control
    ? {
        x: 0.25 * shape.x1 + 0.5 * control.x + 0.25 * shape.x2,
        y: 0.25 * shape.y1 + 0.5 * control.y + 0.25 * shape.y2,
      }
    : { x: (shape.x1 + shape.x2) / 2, y: (shape.y1 + shape.y2) / 2 };
  const rotation = shape.rotation ?? 0;
  return rotation === 0 ? midpoint : rotatePoint(midpoint, boundsCenter(inkShapeBounds(shape)), rotation);
}

/** Control point that makes the quadratic pass through `midpoint` at t = 0.5: `C = 2m − ½(P0 + P2)`. */
export function controlThrough(midpoint: Point, start: Point, end: Point): Point {
  return {
    x: 2 * midpoint.x - 0.5 * (start.x + end.x),
    y: 2 * midpoint.y - 0.5 * (start.y + end.y),
  };
}

/** Switches a line's routing. Curved without a control point bows 20% of its length to the left of travel. */
export function setLineRouting<S extends RigLineShape>(shape: S, routing: LineRouting): S {
  if (shape.waypoints?.length) {
    return { ...shape, curve: undefined, routing, spline: routing === "curved" ? "cubic" : "line" };
  }
  if (routing === "straight" || routing === "elbow") {
    return { ...shape, curve: undefined, routing };
  }
  if (shape.curve) return { ...shape, routing: "curved" };
  const dx = shape.x2 - shape.x1;
  const dy = shape.y2 - shape.y1;
  const bowedMidpoint = {
    x: (shape.x1 + shape.x2) / 2 + dy * 0.2,
    y: (shape.y1 + shape.y2) / 2 - dx * 0.2,
  };
  return {
    ...shape,
    curve: controlThrough(bowedMidpoint, { x: shape.x1, y: shape.y1 }, { x: shape.x2, y: shape.y2 }),
    routing: "curved",
  };
}

// ── bounds ──────────────────────────────────────────────────────────────────

/** Unrotated geometric bounds: stroke point extents, rough-shape endpoints, or the text box (baseline at `y`). */
export function inkShapeBounds(shape: RigShape): Bounds {
  switch (shape.kind) {
    case "stroke":
      return strokeBounds(shape.points);
    case "text":
      return textBounds(shape);
    default:
      return roughBounds(shape);
  }
}

/** Axis-aligned world bounds of the shape after its rotation is applied. */
export function rotatedShapeBounds(shape: RigShape): Bounds {
  const bounds = inkShapeBounds(shape);
  const rotation = shape.rotation ?? 0;
  if (rotation === 0) return bounds;
  const center = boundsCenter(bounds);
  const cos = Math.abs(Math.cos(rotation));
  const sin = Math.abs(Math.sin(rotation));
  const width = bounds.w * cos + bounds.h * sin;
  const height = bounds.w * sin + bounds.h * cos;
  return { x: center.x - width / 2, y: center.y - height / 2, w: width, h: height };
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

/** Combined axis-aligned bounds of any mix of cards and ink shapes; null when both are empty. */
export function selectionBounds(
  cards: readonly RigItem[],
  shapes: readonly RigShape[],
): Bounds | null {
  if (cards.length === 0 && shapes.length === 0) return null;
  const extents: Extents = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (let index = 0; index < cards.length; index++) unionInto(extents, cards[index]!.frame);
  for (let index = 0; index < shapes.length; index++) unionInto(extents, rotatedShapeBounds(shapes[index]!));
  return { x: extents.minX, y: extents.minY, w: extents.maxX - extents.minX, h: extents.maxY - extents.minY };
}

/** The oriented box the rig draws: a lone shape keeps its own rotation, anything else gets the axis-aligned union. */
export function rigFrame(cards: readonly RigItem[], shapes: readonly RigShape[]): RigFrame | null {
  if (cards.length === 0 && shapes.length === 1) {
    const loneShape = shapes[0]!;
    return { bounds: inkShapeBounds(loneShape), rotation: loneShape.rotation ?? 0 };
  }
  const bounds = selectionBounds(cards, shapes);
  return bounds ? { bounds, rotation: 0 } : null;
}

/** World point of a box handle, honoring the box rotation. */
export function rigHandlePoint(frame: RigFrame, handle: BoxHandle): Point {
  const { bounds, rotation } = frame;
  const x = handleAxisCoordinate(bounds.x, bounds.w, handle.includes("w"), handle.includes("e"));
  const y = handleAxisCoordinate(
    bounds.y,
    bounds.h,
    handle.startsWith("n"),
    handle.startsWith("s"),
  );
  return rotatePoint({ x, y }, boundsCenter(bounds), rotation);
}

/** World start/end points of a line or arrow, with its rotation applied. */
export function lineEndpoints(shape: RigLineShape): {
  readonly start: Point;
  readonly end: Point;
} {
  const rotation = shape.rotation ?? 0;
  const start = { x: shape.x1, y: shape.y1 };
  const end = { x: shape.x2, y: shape.y2 };
  if (rotation === 0) return { start, end };
  const center = boundsCenter(inkShapeBounds(shape));
  return {
    start: rotatePoint(start, center, rotation),
    end: rotatePoint(end, center, rotation),
  };
}

// ── hit-testing ─────────────────────────────────────────────────────────────

/** Shortest distance between segments `ab` and `cd`: 0 when they cross. A zero-length `ab` is a point test. */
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

/**
 * True when the pointer's path from `from` to `to` passes over the shape: within `tolerance` world units of its
 * drawn outline (rotation, curve and elbow routing included), or anywhere inside a filled shape or text box. Fast
 * eraser swipes test the whole segment, so a thin line between two pointer samples is never skipped.
 */
export function hitTestInkSegment(
  shape: RigShape,
  from: Point,
  to: Point,
  tolerance: number,
): boolean {
  const bounds = inkShapeBounds(shape);
  const rotation = shape.rotation ?? 0;
  const center = boundsCenter(bounds);
  const localFrom = rotation === 0 ? from : rotatePoint(from, center, -rotation);
  const localTo = rotation === 0 ? to : rotatePoint(to, center, -rotation);
  const padding = tolerance + (shape.kind === "stroke" ? shape.size / 2 : 0);
  if (segmentOutsidePaddedBounds(localFrom, localTo, bounds, padding)) return false;

  switch (shape.kind) {
    case "stroke":
      return hitPolyline(shape.points, localFrom, localTo, padding);
    case "text":
      return hitTextBounds(bounds, localFrom, localTo, tolerance);
    case "rect":
      return hitPolygon(
        [bounds.x, bounds.x + bounds.w, bounds.x + bounds.w, bounds.x],
        [bounds.y, bounds.y, bounds.y + bounds.h, bounds.y + bounds.h],
        localFrom,
        localTo,
        tolerance,
        isFilled(shape) || !!shape.label,
      );
    case "diamond":
      return hitPolygon(
        [center.x, bounds.x + bounds.w, center.x, bounds.x],
        [bounds.y, center.y, bounds.y + bounds.h, center.y],
        localFrom,
        localTo,
        tolerance,
        isFilled(shape) || !!shape.label,
      );
    case "ellipse":
      return hitEllipseAlong(bounds, localFrom, localTo, tolerance, isFilled(shape) || !!shape.label);
    case "line":
    case "arrow":
      return hitPointPolyline(linePolyline(shape), localFrom, localTo, tolerance);
    default: {
      const points = geoPoints(shape.kind, bounds);
      return hitPolygon(
        points.map(([x]) => x),
        points.map(([, y]) => y),
        localFrom,
        localTo,
        tolerance,
        isFilled(shape) || !!shape.label || shape.kind === "check-box" || shape.kind === "x-box",
      );
    }
  }
}

/** True when `worldPoint` lands on the shape, within `tolerance` world units of its outline (or anywhere inside a filled shape or text box). */
export function hitTestInkShape(shape: RigShape, worldPoint: Point, tolerance: number): boolean {
  return hitTestInkSegment(shape, worldPoint, worldPoint, tolerance);
}

/** Topmost (last-painted) shape under the point. */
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

/** Every card and shape whose (rotated) bounds touch the marquee. */
export function selectInMarquee(
  cards: readonly RigItem[],
  shapes: readonly { id: string; bounds: Bounds; clip: Bounds | undefined }[],
  marquee: Bounds,
): { readonly cardIds: string[]; readonly inkIds: string[] } {
  const cardIds: string[] = [];
  const inkIds: string[] = [];
  for (const card of cards) {
    if (boundsIntersect(card.frame, marquee)) cardIds.push(card.id);
  }
  for (const shape of shapes) {
    const { clip } = shape;
    if (clip && (clip.w <= 0 || clip.h <= 0 || !boundsIntersect(clip, marquee))) continue;
    if (boundsIntersect(shape.bounds, marquee)) inkIds.push(shape.id);
  }
  return { cardIds, inkIds };
}

// ── private geometry & hit-test helpers ─────────────────────────────────────

const round2 = (value: number): number => Math.round(value * 100) / 100;

function evalQuadratic(start: number, control: number, end: number, t: number): number {
  const inverse = 1 - t;
  return inverse * inverse * start + 2 * inverse * t * control + t * t * end;
}

function quadExtent(start: number, control: number, end: number): readonly [number, number] {
  let lo = Math.min(start, end);
  let hi = Math.max(start, end);
  const denominator = start - 2 * control + end;
  if (denominator !== 0) {
    const t = (start - control) / denominator;
    if (t > 0 && t < 1) {
      const value = evalQuadratic(start, control, end, t);
      lo = Math.min(lo, value);
      hi = Math.max(hi, value);
    }
  }
  return [lo, hi];
}

function strokeBounds(points: readonly InkPoint[]): Bounds {
  if (points.length === 0) return EMPTY_BOUNDS;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let index = 0; index < points.length; index++) {
    const point = points[index];
    if (!point) continue;
    if (point[0] < minX) minX = point[0];
    if (point[0] > maxX) maxX = point[0];
    if (point[1] < minY) minY = point[1];
    if (point[1] > maxY) maxY = point[1];
  }
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

function textBounds(shape: RigTextShape): Bounds {
  const lines = shape.text.split("\n");
  let longest = 0;
  for (const line of lines) {
    if (line.length > longest) longest = line.length;
  }
  const advance = TEXT_ADVANCE[shape.fontFamily ?? "excalidraw"];
  return {
    x: shape.x,
    y: shape.y - shape.size,
    w: longest * shape.size * advance,
    h: shape.size * TEXT_LEADING * lines.length,
  };
}

function roughBounds(shape: RigRoughShape): Bounds {
  if (isLineShape(shape) && shape.waypoints?.length) return waypointBounds(shape);
  const control = curveControl(shape);
  if (control) {
    const [x0, x1] = quadExtent(shape.x1, control.x, shape.x2);
    const [y0, y1] = quadExtent(shape.y1, control.y, shape.y2);
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  }
  return {
    x: Math.min(shape.x1, shape.x2),
    y: Math.min(shape.y1, shape.y2),
    w: Math.abs(shape.x2 - shape.x1),
    h: Math.abs(shape.y2 - shape.y1),
  };
}

function handleAxisCoordinate(
  origin: number,
  size: number,
  atStart: boolean,
  atEnd: boolean,
): number {
  if (atStart) return origin;
  if (atEnd) return origin + size;
  return origin + size / 2;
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

function segmentDistance(point: Point, ax: number, ay: number, bx: number, by: number): number {
  const vx = bx - ax;
  const vy = by - ay;
  const lengthSq = vx * vx + vy * vy;
  const projection =
    lengthSq === 0
      ? 0
      : Math.max(0, Math.min(1, ((point.x - ax) * vx + (point.y - ay) * vy) / lengthSq));
  return Math.hypot(point.x - (ax + projection * vx), point.y - (ay + projection * vy));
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

/** Ellipse outline (or filled body) against a segment, sampled every half tolerance so a thin ring is never stepped over. */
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
