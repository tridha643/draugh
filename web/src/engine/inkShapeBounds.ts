import type { Bounds } from "../../../src/domain/geo";
import { TEXT_ADVANCE } from "../../../src/domain/text-fonts";
import type { ClockwiseRadians, InkPoint } from "../types";
import { waypointBounds } from "../../../src/domain/spline";
import { type RigRoughShape, type RigTextShape, type RigShape, type RigItem, onlyShape, isLineShape } from "./rigShapes";
import { EMPTY_BOUNDS, boundsCenter, type Extents, unionInto } from "./planeGeometry";
import { curveControl, evalQuadratic } from "./lineRouting";

export interface RigFrame {
  readonly bounds: Bounds;
  readonly rotation: ClockwiseRadians;
}

const TEXT_LEADING = 1.25;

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
