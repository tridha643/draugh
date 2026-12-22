import type { Outline, Bounds, Point } from "../../../src/domain/geo";
import { geoPoints } from "./geo";
import { growLabel, TEXT_ADVANCE } from "../../../src/domain/text-fonts";
import type {
  ArrowStyle,
  ClockwiseRadians,
  FillStyle,
  InkPoint,
  LineStyle,
  RoughKind,
  TextStyle,
} from "../types";
import type { LineRouting } from "../../../src/domain/board-values";
import { waypointBounds } from "../../../src/domain/spline";
import { cubicPath, markerPath, pathMidpoint, pathPoint, sampleCubic } from "./linePath";

export type BoxHandle = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";
export type RigHandle = BoxHandle | "rotate" | EndpointHandle;
export type EndpointHandle = "start" | "end" | "mid" | `waypoint-${number}`;
export function isWaypoint(handle: RigHandle): handle is `waypoint-${number}` {
  return handle.startsWith("waypoint-");
}

export const CORNER_HANDLES: readonly BoxHandle[] = ["nw", "ne", "se", "sw"];
export const EDGE_HANDLES: readonly BoxHandle[] = ["n", "e", "s", "w"];

export interface RigStyle {
  readonly rotation?: ClockwiseRadians;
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
  readonly curve?: Point;
  readonly routing?: LineRouting;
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
  readonly kind?: string;
}

export interface RigFrame {
  readonly bounds: Bounds;
  readonly rotation: ClockwiseRadians;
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

export function onlyShape<S extends RigShape>(cards: readonly RigItem[], shapes: readonly S[]): S | undefined {
  return cards.length === 0 && shapes.length === 1 ? shapes[0] : undefined;
}

const TAU = Math.PI * 2;
const CURVE_SAMPLES = 24;
const MAX_SWEEP_SAMPLES = 256;
const TEXT_LEADING = 1.25;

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

function definedTextStyle({ fontFamily, align, verticalAlign, labelColor, richText, autoSize }: TextStyle): TextStyle {
  return Object.fromEntries(
    Object.entries({ fontFamily, align, verticalAlign, labelColor, richText, autoSize }).filter(([, v]) => v !== undefined),
  );
}

const definedArrowheads = ({ arrowheadStart, arrowheadEnd }: LineStyle): LineStyle => ({
  ...(arrowheadStart && { arrowheadStart }),
  ...(arrowheadEnd && { arrowheadEnd }),
});

export function restyleShape<S extends RigShape>(shape: S, patch: RigStylePatch): S {
  const { fillStyle, arrowheadStart, arrowheadEnd, highlighter, label, fontFamily, align, verticalAlign, labelColor, richText, autoSize, ...shared } = patch;
  const styled = { ...shape, ...shared };
  if (styled.kind === "stroke") return highlighter === undefined ? styled : { ...styled, highlighter };
  const textStyle = definedTextStyle(patch);
  if (styled.kind === "text") return { ...styled, ...textStyle };
  const rough: RigRoughShape = styled;
  const updated = {
    ...rough,
    ...((rough.label || label !== undefined) && textStyle),
    ...(label !== undefined && { label }),
  };
  if (isLineShape(rough)) return { ...styled, ...updated, ...definedArrowheads(patch) };
  return { ...styled, ...growLabel({ ...updated, ...(fillStyle && { fillStyle }) }) };
}

export function fillStyleOf(shape: RigRoughShape): FillStyle {
  return shape.fillStyle ?? (shape.kind === "note" ? "solid" : "none");
}

export function isFilled(shape: RigShape): boolean {
  if (shape.kind === "stroke" || shape.kind === "text") return false;
  return fillStyleOf(shape) !== "none";
}

export function lineRouting(shape: RigRoughShape): LineRouting {
  if (shape.routing === "elbow") return "elbow";
  if (shape.waypoints?.length) return shape.spline === "cubic" || shape.routing === "curved" ? "curved" : "straight";
  if (shape.routing === "straight") return "straight";
  return shape.curve ? "curved" : "straight";
}

export function curveControl(shape: RigRoughShape): Point | null {
  return !shape.waypoints?.length && lineRouting(shape) === "curved" && shape.curve ? shape.curve : null;
}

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

export function arrowTangentFrom(shape: RigRoughShape, atStart = false): Point {
  const tip = atStart ? { x: shape.x1, y: shape.y1 } : { x: shape.x2, y: shape.y2 };
  const different = (p: Point) => p.x !== tip.x || p.y !== tip.y;
  const control = curveControl(shape);
  if (control && different(control)) return control;
  const knots = lineKnots(shape);
  return (atStart ? knots.find(different) : knots.findLast(different)) ?? tip;
}

export function arrowHeadLength(shape: RigRoughShape, atStart = false): number {
  const adjacent = shape.waypoints?.length ? arrowTangentFrom(shape, atStart) : { x: shape.x1, y: shape.y1 };
  const tip = shape.waypoints?.length && atStart ? { x: shape.x1, y: shape.y1 } : { x: shape.x2, y: shape.y2 };
  return Math.min(18, Math.hypot(tip.x - adjacent.x, tip.y - adjacent.y) * 0.35);
}

function smoothShaft(shape: RigLineShape): string {
  const routing = lineRouting(shape);
  if (shape.waypoints?.length) {
    const knots = lineKnots(shape);
    return routing === "curved" ? cubicPath(knots) : "M " + knots.map(pathPoint).join(" L ");
  }
  const moveCmd = "M " + pathPoint({ x: shape.x1, y: shape.y1 });
  if (routing === "elbow") {
    const midX = round2((shape.x1 + shape.x2) / 2);
    return `${moveCmd} H ${midX} V ${round2(shape.y2)} H ${round2(shape.x2)}`;
  }
  const control = curveControl(shape);
  const end = pathPoint({ x: shape.x2, y: shape.y2 });
  return control ? `${moveCmd} Q ${pathPoint(control)} ${end}` : `${moveCmd} L ${end}`;
}

export function smoothLinePaths(shape: RigLineShape) {
  const start = { x: shape.x1, y: shape.y1 };
  const end = { x: shape.x2, y: shape.y2 };
  const endStyle = shape.arrowheadEnd ?? (shape.kind === "arrow" ? "arrow" : "none");
  const head = endStyle === "none" ? "" : markerPath(endStyle, end, arrowTangentFrom(shape), arrowHeadLength(shape));
  const tail = !shape.arrowheadStart || shape.arrowheadStart === "none" ? "" :
    markerPath(shape.arrowheadStart, start, arrowTangentFrom(shape, true), arrowHeadLength(shape, true));
  return { shaft: smoothShaft(shape), head, tail };
}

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

export function controlThrough(midpoint: Point, start: Point, end: Point): Point {
  return {
    x: 2 * midpoint.x - 0.5 * (start.x + end.x),
    y: 2 * midpoint.y - 0.5 * (start.y + end.y),
  };
}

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

export function rigFrame(cards: readonly RigItem[], shapes: readonly RigShape[]): RigFrame | null {
  const loneShape = onlyShape(cards, shapes);
  if (loneShape) return { bounds: inkShapeBounds(loneShape), rotation: loneShape.rotation ?? 0 };
  const bounds = selectionBounds(cards, shapes);
  return bounds ? { bounds, rotation: 0 } : null;
}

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
  const points = geoPoints(kind, bounds);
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
    const point = points[index]!;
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
