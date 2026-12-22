import type { Bounds, Point } from "../../../src/domain/geo";
import { boundsCenter, EMPTY_BOUNDS, rotatePoint } from "./planeGeometry";
import { onlyShape, type RigItem, type RigShape } from "./rigShapes";
import { rigFrame } from "./inkShapeBounds";
import type { BoxHandle } from "./rigHandles";
import { type RigResult, translateShape } from "./translateSelection";
import {
  clampTextSize,
  type RigModifiers,
  resizeBounds,
  locksAspect,
  axisScaleForHandle,
  minimumResizeBox,
  scaleLoneTextBounds,
} from "./resizeBounds";

export interface ResizeSelectionInput<C extends RigItem, S extends RigShape> extends RigModifiers {
  readonly cards: readonly C[];
  readonly shapes: readonly S[];
  readonly selectedCardIds: ReadonlySet<string>;
  readonly selectedInkIds: ReadonlySet<string>;
  readonly handle: BoxHandle;
  readonly startPointer: Point;
  readonly pointer: Point;
}

export interface ResizeSelectionResult<C extends RigItem, S extends RigShape>
  extends RigResult<C, S> {
  readonly bounds: Bounds;
}

export function resizeSelection<C extends RigItem, S extends RigShape>(
  input: ResizeSelectionInput<C, S>,
): ResizeSelectionResult<C, S> {
  const { cards, shapes, selectedCardIds, selectedInkIds, handle, startPointer, pointer } = input;
  const selectedCards = cards.filter((card) => selectedCardIds.has(card.id));
  const selectedShapes = shapes.filter((shape) => selectedInkIds.has(shape.id));
  const frame = rigFrame(selectedCards, selectedShapes);
  if (!frame) return { cards, shapes, bounds: EMPTY_BOUNDS };

  const { bounds: start, rotation } = frame;
  const localDelta = rotatePoint(
    { x: pointer.x - startPointer.x, y: pointer.y - startPointer.y },
    { x: 0, y: 0 },
    -rotation,
  );
  const modifiers: RigModifiers = {
    altKey: input.altKey,
    shiftKey: locksAspect(selectedCards, selectedShapes, input.shiftKey),
  };
  const loneShape: RigShape | undefined = onlyShape(selectedCards, selectedShapes);
  const loneText = loneShape?.kind === "text" ? loneShape : null;
  const minBox = minimumResizeBox(start, selectedCards, loneText);
  const rawNext = resizeBounds(start, handle, localDelta.x, localDelta.y, modifiers, minBox);
  const textFit = loneText
    ? scaleLoneTextBounds(start, loneText, handle, rawNext, input.altKey === true)
    : null;
  const nextBounds = textFit ? textFit.bounds : rawNext;
  const affine = makeAffine(start, nextBounds);
  const textScale = textFit ? textFit.scale : axisScaleForHandle(handle, affine.sx, affine.sy);
  const shift = rotatedResizeShift(start, nextBounds, rotation);

  const nextCards =
    selectedCards.length === 0
      ? cards
      : cards.map((card) => (selectedCardIds.has(card.id) ? scaleCard(card, affine) : card));
  const nextShapes =
    selectedShapes.length === 0
      ? shapes
      : shapes.map((shape) =>
          selectedInkIds.has(shape.id)
            ? translateShape(scaleShape(shape, affine, textScale), shift.x, shift.y)
            : shape,
        );
  return { cards: nextCards, shapes: nextShapes, bounds: nextBounds };
}

interface Affine {
  readonly from: Bounds;
  readonly to: Bounds;
  readonly sx: number;
  readonly sy: number;
}

function makeAffine(from: Bounds, to: Bounds): Affine {
  return {
    from,
    to,
    sx: from.w === 0 ? 1 : to.w / from.w,
    sy: from.h === 0 ? 1 : to.h / from.h,
  };
}

const mapX = (affine: Affine, x: number): number => affine.to.x + (x - affine.from.x) * affine.sx;
const mapY = (affine: Affine, y: number): number => affine.to.y + (y - affine.from.y) * affine.sy;

function scaleCard<C extends RigItem>(card: C, affine: Affine): C {
  const { frame } = card;
  const x = mapX(affine, frame.x);
  const y = mapY(affine, frame.y);
  return {
    ...card,
    frame: { ...frame, x, y, w: mapX(affine, frame.x + frame.w) - x, h: mapY(affine, frame.y + frame.h) - y },
  };
}

function scaleShape<S extends RigShape>(shape: S, affine: Affine, textScale: number): S {
  switch (shape.kind) {
    case "stroke":
      return {
        ...shape,
        points: shape.points.map(
          ([x, y, pressure]) => [mapX(affine, x), mapY(affine, y), pressure] as const,
        ),
      };
    case "text": {
      const size = clampTextSize(shape.size * textScale);
      return {
        ...shape,
        x: mapX(affine, shape.x),
        y: mapY(affine, shape.y - shape.size) + size,
        size,
      };
    }
    default:
      return {
        ...shape,
        x1: mapX(affine, shape.x1),
        y1: mapY(affine, shape.y1),
        x2: mapX(affine, shape.x2),
        y2: mapY(affine, shape.y2),
        ...(shape.waypoints
          ? { waypoints: shape.waypoints.map(({ x, y }) => ({ x: mapX(affine, x), y: mapY(affine, y) })) }
          : {}),
        ...(shape.curve
          ? { curve: { x: mapX(affine, shape.curve.x), y: mapY(affine, shape.curve.y) } }
          : {}),
      };
  }
}

function rotatedResizeShift(start: Bounds, nextBounds: Bounds, rotation: number): Point {
  if (rotation === 0) return { x: 0, y: 0 };
  const startCenter = boundsCenter(start);
  const nextCenter = boundsCenter(nextBounds);
  const worldCenter = rotatePoint(nextCenter, startCenter, rotation);
  return { x: worldCenter.x - nextCenter.x, y: worldCenter.y - nextCenter.y };
}
