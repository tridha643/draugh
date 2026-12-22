import type { Bounds, Point } from "../../../src/domain/geo";
import { boundsCenter, normalizeRadians, rotatePoint, snapAngle } from "./planeGeometry";
import { onlyShape, type RigItem, type RigShape } from "./rigShapes";
import { selectionBounds, inkShapeBounds } from "./inkShapeBounds";
import { type RigResult, translateShape, translateCard } from "./translateSelection";

export interface RotateSelectionInput<C extends RigItem, S extends RigShape> {
  readonly cards: readonly C[];
  readonly shapes: readonly S[];
  readonly selectedCardIds: ReadonlySet<string>;
  readonly selectedInkIds: ReadonlySet<string>;
  readonly startPointer: Point;
  readonly pointer: Point;
  readonly shiftKey?: boolean;
}

export interface RotateSelectionResult<C extends RigItem, S extends RigShape>
  extends RigResult<C, S> {
  readonly angle: number;
  readonly center: Point;
}

export function rotateSelection<C extends RigItem, S extends RigShape>(
  input: RotateSelectionInput<C, S>,
): RotateSelectionResult<C, S> {
  const { cards, shapes, selectedCardIds, selectedInkIds, startPointer, pointer, shiftKey } = input;
  const selectedCards = cards.filter((card) => selectedCardIds.has(card.id));
  const selectedShapes = shapes.filter((shape) => selectedInkIds.has(shape.id));
  const bounds = selectionBounds(selectedCards, selectedShapes);
  if (!bounds || selectedShapes.length === 0) {
    return { cards, shapes, angle: 0, center: bounds ? boundsCenter(bounds) : { x: 0, y: 0 } };
  }

  const loneShape = onlyShape(selectedCards, selectedShapes);
  const center = boundsCenter(loneShape ? inkShapeBounds(loneShape) : bounds);
  const sweep =
    Math.atan2(pointer.y - center.y, pointer.x - center.x) -
    Math.atan2(startPointer.y - center.y, startPointer.x - center.x);

  if (loneShape) {
    const rawAngle = (loneShape.rotation ?? 0) + sweep;
    const angle = normalizeRadians(shiftKey ? snapAngle(rawAngle) : rawAngle);
    const nextShapes = shapes.map((shape) =>
      shape === loneShape ? { ...shape, rotation: angle } : shape,
    );
    return { cards, shapes: nextShapes, angle, center };
  }
  return orbitSelection(input, center, shiftKey ? snapAngle(sweep) : sweep);
}

function orbitSelection<C extends RigItem, S extends RigShape>(
  { cards, shapes, selectedCardIds, selectedInkIds }: RotateSelectionInput<C, S>,
  center: Point,
  delta: number,
): RotateSelectionResult<C, S> {
  const orbitDelta = (itemBounds: Bounds): Point => {
    const itemCenter = boundsCenter(itemBounds);
    const rotated = rotatePoint(itemCenter, center, delta);
    return { x: rotated.x - itemCenter.x, y: rotated.y - itemCenter.y };
  };
  const nextShapes = shapes.map((shape) => {
    if (!selectedInkIds.has(shape.id)) return shape;
    const offset = orbitDelta(inkShapeBounds(shape));
    return {
      ...translateShape(shape, offset.x, offset.y),
      rotation: normalizeRadians((shape.rotation ?? 0) + delta),
    };
  });
  const nextCards = cards.some((card) => selectedCardIds.has(card.id))
    ? cards.map((card) => {
        if (!selectedCardIds.has(card.id)) return card;
        const offset = orbitDelta(card.frame);
        return translateCard(card, offset.x, offset.y);
      })
    : cards;
  return { cards: nextCards, shapes: nextShapes, angle: normalizeRadians(delta), center };
}
