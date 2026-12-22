import type { Bounds, Point } from "../../../src/domain/geo";
import { rotatedShapeBounds } from "./inkShapeBounds";
import { unionInto, type Extents } from "./planeGeometry";
import type { RigItem, RigShape } from "./rigShapes";
import { type RigResult, translateShape, translateCard } from "./translateSelection";

export type AlignMode = "left" | "centerX" | "right" | "top" | "centerY" | "bottom";
export type DistributeAxis = "horizontal" | "vertical";

export function alignSelection<C extends RigItem, S extends RigShape>(
  cards: readonly C[],
  shapes: readonly S[],
  selectedCardIds: ReadonlySet<string>,
  selectedInkIds: ReadonlySet<string>,
  mode: AlignMode,
): RigResult<C, S> {
  const items = collectPlacedItems(cards, shapes, selectedCardIds, selectedInkIds);
  if (items.length < 2) return { cards, shapes };
  const extents: Extents = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const item of items) unionInto(extents, item.bounds);
  const moves = new Map<string, Point>();
  for (const item of items) {
    const offset = alignOffsetForMode(item.bounds, extents, mode);
    if (offset.x !== 0 || offset.y !== 0) moves.set(item.key, offset);
  }
  return applyOffsets(cards, shapes, moves);
}

export function distributeSelection<C extends RigItem, S extends RigShape>(
  cards: readonly C[],
  shapes: readonly S[],
  selectedCardIds: ReadonlySet<string>,
  selectedInkIds: ReadonlySet<string>,
  axis: DistributeAxis,
): RigResult<C, S> {
  const items = collectPlacedItems(cards, shapes, selectedCardIds, selectedInkIds);
  if (items.length < 3) return { cards, shapes };
  const horizontal = axis === "horizontal";
  const start = horizontal ? "x" : "y";
  const size = horizontal ? "w" : "h";
  const axisCenter = (bounds: Bounds): number => bounds[start] + bounds[size] / 2;

  items.sort((left, right) => axisCenter(left.bounds) - axisCenter(right.bounds));
  let spanMin = Infinity;
  let spanMax = -Infinity;
  let totalSize = 0;
  for (const { bounds } of items) {
    spanMin = Math.min(spanMin, bounds[start]);
    spanMax = Math.max(spanMax, bounds[start] + bounds[size]);
    totalSize += bounds[size];
  }

  const gap = (spanMax - spanMin - totalSize) / (items.length - 1);
  const moves = new Map<string, Point>();
  let cursor = spanMin;
  for (const { key, bounds } of items) {
    const delta = cursor - bounds[start];
    if (delta !== 0) moves.set(key, horizontal ? { x: delta, y: 0 } : { x: 0, y: delta });
    cursor += bounds[size] + gap;
  }
  return applyOffsets(cards, shapes, moves);
}

interface PlacedItem {
  readonly key: string;
  readonly bounds: Bounds;
}

function collectPlacedItems(
  cards: readonly RigItem[],
  shapes: readonly RigShape[],
  cardIds: ReadonlySet<string>,
  inkIds: ReadonlySet<string>,
): PlacedItem[] {
  const items: PlacedItem[] = [];
  for (const card of cards) {
    if (cardIds.has(card.id)) items.push({ key: `c:${card.id}`, bounds: card.frame });
  }
  for (const shape of shapes) {
    if (inkIds.has(shape.id)) items.push({ key: `s:${shape.id}`, bounds: rotatedShapeBounds(shape) });
  }
  return items;
}

function alignOffsetForMode(bounds: Bounds, extents: Extents, mode: AlignMode): Point {
  switch (mode) {
    case "left":
      return { x: extents.minX - bounds.x, y: 0 };
    case "right":
      return { x: extents.maxX - (bounds.x + bounds.w), y: 0 };
    case "centerX":
      return { x: (extents.minX + extents.maxX) / 2 - (bounds.x + bounds.w / 2), y: 0 };
    case "top":
      return { x: 0, y: extents.minY - bounds.y };
    case "bottom":
      return { x: 0, y: extents.maxY - (bounds.y + bounds.h) };
    case "centerY":
      return { x: 0, y: (extents.minY + extents.maxY) / 2 - (bounds.y + bounds.h / 2) };
  }
}

function applyOffsets<C extends RigItem, S extends RigShape>(
  cards: readonly C[],
  shapes: readonly S[],
  moves: ReadonlyMap<string, Point>,
): RigResult<C, S> {
  if (moves.size === 0) return { cards, shapes };
  return {
    cards: cards.map((card) => {
      const offset = moves.get(`c:${card.id}`);
      return offset ? translateCard(card, offset.x, offset.y) : card;
    }),
    shapes: shapes.map((shape) => {
      const offset = moves.get(`s:${shape.id}`);
      return offset ? translateShape(shape, offset.x, offset.y) : shape;
    }),
  };
}
