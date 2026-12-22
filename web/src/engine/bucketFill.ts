import { isInsideBox, boundsCenter, rotatePoint } from "./planeGeometry";
import { isItemLocked, parentState } from "./structure";
import type { Board, FillStyle, InkShape } from "../types";
import type { Point } from "../../../src/domain/geo";
import { fillStyleOf } from "./inkStyle";
import { hitTestInkSegment } from "./inkHitTest";
import { isClosedShape } from "./rigShapes";
import { inkShapeBounds } from "./inkShapeBounds";

export const FILL_CYCLE: readonly FillStyle[] = ["none", "hachure", "cross-hatch", "solid"];

export function insideClosedShape(shape: InkShape, point: Point): boolean {
  if (!isClosedShape(shape)) return false;
  const bounds = inkShapeBounds(shape);
  const center = boundsCenter(bounds);
  const local = shape.rotation ? rotatePoint(point, center, -shape.rotation) : point;
  const normX = Math.abs(local.x - center.x) / Math.max(1e-6, bounds.w / 2);
  const normY = Math.abs(local.y - center.y) / Math.max(1e-6, bounds.h / 2);
  if (shape.kind === "diamond") return normX + normY <= 1;
  if (shape.kind === "ellipse") return Math.hypot(normX, normY) <= 1;
  if (shape.kind === "rect") return normX <= 1 && normY <= 1;
  return hitTestInkSegment({ ...shape, fillStyle: "solid" }, point, point, 0);
}

export function nextFillStyle(style: FillStyle): FillStyle {
  return FILL_CYCLE[(FILL_CYCLE.indexOf(style) + 1) % FILL_CYCLE.length] ?? "none";
}

export function bucketFill(
  board: Board,
  point: Point,
  visual: readonly InkShape[] = board.ink,
): Board {
  const target = visual.findLast((shape) => isClosedShape(shape) && isInsideBox(parentState(board.frames, shape).clip, point) && insideClosedShape(shape, point));
  const targetIndex = target ? board.ink.findIndex((shape) => shape.id === target.id) : -1;
  const shape = board.ink[targetIndex];
  if (!shape || !isClosedShape(shape) || isItemLocked(board.frames, shape)) return board;
  const filledShape: InkShape = { ...shape, fillStyle: nextFillStyle(fillStyleOf(shape)) };
  return {
    ...board,
    ink: board.ink.map((entry, index) => (index === targetIndex ? filledShape : entry)),
  };
}
