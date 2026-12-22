import type { Bounds, Point } from "../../../src/domain/geo";
import {
  boundsCenter,
  clampTextSize,
  controlThrough,
  EMPTY_BOUNDS,
  lineEndpoints,
  lineRouting,
  isWaypoint,
  MIN_CARD_H,
  MIN_CARD_W,
  MIN_IMAGE_H,
  MIN_IMAGE_W,
  MIN_SHAPE_SIZE,
  MIN_TEXT_SIZE,
  normalizeRadians,
  rigFrame,
  rotatedShapeBounds,
  rotatePoint,
  selectionBounds,
  shapeBounds,
  snapAngle,
  unionInto,
  type BoxHandle,
  type EndpointHandle,
  type Extents,
  type RigHandle,
  type RigItem,
  type RigLineShape,
  type RigShape,
  type RigTextShape,
} from "./riggingGeometry";

export * from "./riggingGeometry";

export interface RigModifiers {
  readonly shiftKey?: boolean;
  readonly altKey?: boolean;
}

export interface RigResult<C extends RigItem, S extends RigShape> {
  readonly cards: readonly C[];
  readonly shapes: readonly S[];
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

export interface ResizeSelectionResult<C extends RigItem, S extends RigShape>
  extends RigResult<C, S> {
  /** The new (unrotated) box, for the live `w × h` readout. */
  readonly bounds: Bounds;
}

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
  /** Resulting absolute angle for a lone shape, or the group delta, for the angle badge. */
  readonly angle: number;
  readonly center: Point;
}

export type ReorderDirection = "forward" | "backward" | "front" | "back";
export type AlignMode = "left" | "centerX" | "right" | "top" | "centerY" | "bottom";
export type DistributeAxis = "horizontal" | "vertical";

const HANDLE_ANGLE: Readonly<Record<BoxHandle, number>> = {
  e: 0,
  se: 45,
  s: 90,
  sw: 135,
  w: 180,
  nw: 225,
  n: 270,
  ne: 315,
};
const RESIZE_CURSORS = ["ew-resize", "nwse-resize", "ns-resize", "nesw-resize"] as const;

// ── translation & 8-handle resize ───────────────────────────────────────────

/** Moves a shape without touching its rotation. */
export function translateShape<S extends RigShape>(shape: S, dx: number, dy: number): S {
  if (dx === 0 && dy === 0) return shape;
  switch (shape.kind) {
    case "stroke":
      return {
        ...shape,
        points: shape.points.map(([x, y, pressure]) => [x + dx, y + dy, pressure] as const),
      };
    case "text":
      return { ...shape, x: shape.x + dx, y: shape.y + dy };
    default:
      return {
        ...shape,
        x1: shape.x1 + dx,
        y1: shape.y1 + dy,
        x2: shape.x2 + dx,
        y2: shape.y2 + dy,
        ...(shape.curve ? { curve: { x: shape.curve.x + dx, y: shape.curve.y + dy } } : {}),
        ...(shape.waypoints ? { waypoints: shape.waypoints.map(({ x, y }) => ({ x: x + dx, y: y + dy })) } : {}),
      };
  }
}

/**
 * New box for a handle drag of (dx, dy) in box-local units. Never flips; clamps to `min`.
 * Shift locks the aspect ratio on corners, scaling by whichever axis moved more; Alt resizes symmetrically
 * around the start center.
 */
export function resizeBounds(
  start: Bounds,
  handle: BoxHandle,
  dx: number,
  dy: number,
  modifiers: RigModifiers = {},
  min: { w: number; h: number } = { w: 0, h: 0 },
): Bounds {
  const movesWest = handle.includes("w");
  const movesEast = handle.includes("e");
  const movesNorth = handle.startsWith("n");
  const movesSouth = handle.startsWith("s");
  const multiplier = modifiers.altKey ? 2 : 1;

  let width = start.w + signedAxisDelta(dx, movesEast, movesWest, multiplier);
  let height = start.h + signedAxisDelta(dy, movesSouth, movesNorth, multiplier);

  if (modifiers.shiftKey && handle.length === 2 && start.w > 0 && start.h > 0) {
    const scaleX = width / start.w;
    const scaleY = height / start.h;
    const dominantScale = Math.abs(scaleX - 1) >= Math.abs(scaleY - 1) ? scaleX : scaleY;
    const lockedScale = Math.max(dominantScale, min.w / start.w, min.h / start.h);
    width = start.w * lockedScale;
    height = start.h * lockedScale;
  } else {
    width = Math.max(width, min.w);
    height = Math.max(height, min.h);
  }

  const center = boundsCenter(start);
  const x = resolveAnchoredOrigin(
    start.x,
    start.w,
    width,
    center.x,
    movesWest,
    Boolean(modifiers.altKey),
  );
  const y = resolveAnchoredOrigin(
    start.y,
    start.h,
    height,
    center.y,
    movesNorth,
    Boolean(modifiers.altKey),
  );
  return { x, y, w: width, h: height };
}

/** A lone image card or lone textbox keeps its aspect on corner drags unless Shift frees it; everything else locks only with Shift. */
export function locksAspect(
  cards: readonly RigItem[],
  shapes: readonly RigShape[],
  shiftKey = false,
): boolean {
  const isLoneImage = shapes.length === 0 && cards.length === 1 && cards[0]?.kind === "image";
  const isLoneText = cards.length === 0 && shapes.length === 1 && shapes[0]?.kind === "text";
  return isLoneImage || isLoneText ? !shiftKey : shiftKey;
}

/** Proportionally resizes every selected card and ink shape from the pointerdown snapshot. */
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
  const firstShape: RigShape | undefined = selectedShapes[0];
  const loneText =
    selectedCards.length === 0 && selectedShapes.length === 1 && firstShape?.kind === "text"
      ? firstShape
      : null;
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
      : cards.map((card) => {
          if (!selectedCardIds.has(card.id)) return card;
          const cardFrame = card.frame;
          const x = mapX(affine, cardFrame.x);
          const y = mapY(affine, cardFrame.y);
          return {
            ...card,
            frame: {
              ...cardFrame,
              x,
              y,
              w: mapX(affine, cardFrame.x + cardFrame.w) - x,
              h: mapY(affine, cardFrame.y + cardFrame.h) - y,
            },
          };
        });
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

// ── rotation ────────────────────────────────────────────────────────────────

/**
 * Rotates from the pointerdown snapshot by the angle the pointer swept around the selection center.
 * A lone shape spins in place (Shift snaps its absolute angle to 15°); a group orbits each shape's
 * center around the group center and adds the (snapped) delta to each rotation. Cards orbit without rotating.
 */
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

  const loneShape =
    selectedCards.length === 0 && selectedShapes.length === 1 ? selectedShapes[0] : undefined;
  const center = loneShape ? boundsCenter(shapeBounds(loneShape)) : boundsCenter(bounds);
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

  const delta = shiftKey ? snapAngle(sweep) : sweep;
  const orbitDelta = (itemBounds: Bounds): Point => {
    const itemCenter = boundsCenter(itemBounds);
    const rotated = rotatePoint(itemCenter, center, delta);
    return { x: rotated.x - itemCenter.x, y: rotated.y - itemCenter.y };
  };
  const nextShapes = shapes.map((shape) => {
    if (!selectedInkIds.has(shape.id)) return shape;
    const offset = orbitDelta(shapeBounds(shape));
    return {
      ...translateShape(shape, offset.x, offset.y),
      rotation: normalizeRadians((shape.rotation ?? 0) + delta),
    };
  });
  const nextCards =
    selectedCards.length === 0
      ? cards
      : cards.map((card) => {
          if (!selectedCardIds.has(card.id)) return card;
          const offset = orbitDelta(card.frame);
          return translateCard(card, offset.x, offset.y);
        });
  return { cards: nextCards, shapes: nextShapes, angle: normalizeRadians(delta), center };
}

// ── line / arrow endpoints ──────────────────────────────────────────────────

/**
 * Drags one endpoint of a line or arrow to `pointer`, or bends it through `pointer` with the `mid` handle.
 * Any rotation is baked into the endpoints (and curve) first, so the result has rotation 0.
 * Shift snaps an endpoint's segment angle to 15° while keeping the pointer's distance.
 */
export function moveEndpoint<S extends RigLineShape>(
  shape: S,
  handle: EndpointHandle,
  pointer: Point,
  shiftKey = false,
): S {
  if (isWaypoint(handle)) return editWaypoint(shape, handle, pointer);
  const { start, end } = lineEndpoints(shape);
  const rotation = shape.rotation ?? 0;
  const curve =
    shape.curve && rotation !== 0
      ? rotatePoint(shape.curve, boundsCenter(shapeBounds(shape)), rotation)
      : shape.curve;
  if (handle === "mid") {
    return {
      ...shape,
      x1: start.x,
      y1: start.y,
      x2: end.x,
      y2: end.y,
      rotation: 0,
      curve: controlThrough(pointer, start, end),
      routing: "curved",
    };
  }
  const knots = worldWaypoints(shape);
  const anchorEnd = handle === "start" ? end : start;
  const adjacent = handle === "start" ? knots[0] : knots.at(-1);
  const draggedPoint = shiftKey ? snapEndpointAngle(adjacent ?? anchorEnd, pointer) : pointer;
  const nextStart = handle === "start" ? draggedPoint : anchorEnd;
  const nextEnd = handle === "start" ? anchorEnd : draggedPoint;
  return {
    ...shape,
    x1: nextStart.x,
    y1: nextStart.y,
    x2: nextEnd.x,
    y2: nextEnd.y,
    rotation: 0,
    ...(curve ? { curve } : {}),
    ...(knots.length ? { waypoints: knots } : {}),
  };
}

export function worldWaypoints(shape: RigLineShape): readonly Point[] {
  const points = shape.waypoints ?? [];
  const rotation = shape.rotation;
  if (!rotation || !points.length) return points;
  const center = boundsCenter(shapeBounds(shape));
  return points.map((p) => rotatePoint(p, center, rotation));
}

export function lineVertices(shape: RigLineShape): Point[] {
  const { start, end } = lineEndpoints(shape);
  return [start, ...worldWaypoints(shape), end];
}

/** An Alt-drag inserts a point after the handle. A double tap removes it. Keep both world endpoints fixed. */
export function editWaypoint<S extends RigLineShape>(
  shape: S,
  handle: EndpointHandle,
  pointer: Point | null,
  insert = false,
): S {
  const points = [...worldWaypoints(shape)];
  const index = isWaypoint(handle) ? Number(handle.slice("waypoint-".length)) : -1;
  if (insert) {
    if (!pointer || points.length >= 4096) return shape;
    points.splice(handle === "end" ? points.length : index + 1, 0, pointer);
  } else {
    if (!points[index]) return shape;
    if (pointer) points[index] = pointer;
    else points.splice(index, 1);
  }
  const { start, end } = lineEndpoints(shape);
  const routing = points.length ? lineRouting(shape) : "straight";
  return {
    ...shape,
    x1: start.x,
    y1: start.y,
    x2: end.x,
    y2: end.y,
    rotation: 0,
    curve: undefined,
    waypoints: points.length ? points : undefined,
    routing,
    spline: points.length ? (routing === "curved" ? "cubic" : "line") : undefined,
  };
}

// ── group actions & cursors ─────────────────────────────────────────────────

export function nudgeSelection<C extends RigItem, S extends RigShape>(
  cards: readonly C[],
  shapes: readonly S[],
  selectedCardIds: ReadonlySet<string>,
  selectedInkIds: ReadonlySet<string>,
  dx: number,
  dy: number,
): RigResult<C, S> {
  if (dx === 0 && dy === 0) return { cards, shapes };
  const nextCards =
    selectedCardIds.size === 0
      ? cards
      : cards.map((card) => (selectedCardIds.has(card.id) ? translateCard(card, dx, dy) : card));
  const nextShapes =
    selectedInkIds.size === 0
      ? shapes
      : shapes.map((shape) => (selectedInkIds.has(shape.id) ? translateShape(shape, dx, dy) : shape));
  return { cards: nextCards, shapes: nextShapes };
}

/** Copies the selected shapes `offset` down-right, appended on top in their original paint order. */
export function duplicateInkShapes<S extends RigShape>(
  shapes: readonly S[],
  selectedInkIds: ReadonlySet<string>,
  offset = 16,
  createId: () => string = freshId,
  createSeed: () => number = freshSeed,
): { readonly shapes: readonly S[]; readonly newIds: string[] } {
  const copies: S[] = [];
  const newIds: string[] = [];
  for (const shape of shapes) {
    if (!selectedInkIds.has(shape.id)) continue;
    const id = createId();
    newIds.push(id);
    copies.push({ ...translateShape(shape, offset, offset), id, seed: createSeed() });
  }
  return copies.length === 0 ? { shapes, newIds } : { shapes: [...shapes, ...copies], newIds };
}

/** Paint-order moves. forward/backward step each selected shape past one unselected neighbour; selected runs keep their order. */
export function reorderInkShapes<S extends RigShape>(
  shapes: readonly S[],
  selectedInkIds: ReadonlySet<string>,
  direction: ReorderDirection,
): readonly S[] {
  if (selectedInkIds.size === 0) return shapes;
  if (direction === "front" || direction === "back") {
    const picked = shapes.filter((shape) => selectedInkIds.has(shape.id));
    const unselected = shapes.filter((shape) => !selectedInkIds.has(shape.id));
    return direction === "front" ? [...unselected, ...picked] : [...picked, ...unselected];
  }
  const reordered = shapes.slice();
  if (direction === "forward") {
    for (let index = reordered.length - 2; index >= 0; index--) {
      const current = reordered[index]!;
      const next = reordered[index + 1]!;
      if (selectedInkIds.has(current.id) && !selectedInkIds.has(next.id)) {
        reordered[index] = next;
        reordered[index + 1] = current;
      }
    }
    return reordered;
  }
  for (let index = 1; index < reordered.length; index++) {
    const previous = reordered[index - 1]!;
    const current = reordered[index]!;
    if (selectedInkIds.has(current.id) && !selectedInkIds.has(previous.id)) {
      reordered[index - 1] = current;
      reordered[index] = previous;
    }
  }
  return reordered;
}

/** Aligns every selected card and shape to an edge or center line of their combined bounds. Needs ≥ 2 items. */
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
    if (offset.x !== 0 || offset.y !== 0) {
      moves.set(item.isCard ? `c:${item.id}` : `s:${item.id}`, offset);
    }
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
  const items = collectPlacedItems(cards, shapes, selectedCardIds, selectedInkIds);
  if (items.length < 3) return { cards, shapes };
  const horizontal = axis === "horizontal";
  const axisStart = (bounds: Bounds): number => (horizontal ? bounds.x : bounds.y);
  const axisSize = (bounds: Bounds): number => (horizontal ? bounds.w : bounds.h);
  const axisCenter = (bounds: Bounds): number => axisStart(bounds) + axisSize(bounds) / 2;

  items.sort((left, right) => axisCenter(left.bounds) - axisCenter(right.bounds));
  let spanMin = Infinity;
  let spanMax = -Infinity;
  let totalSize = 0;
  for (const item of items) {
    spanMin = Math.min(spanMin, axisStart(item.bounds));
    spanMax = Math.max(spanMax, axisStart(item.bounds) + axisSize(item.bounds));
    totalSize += axisSize(item.bounds);
  }

  const gap = (spanMax - spanMin - totalSize) / (items.length - 1);
  const moves = new Map<string, Point>();
  let cursor = spanMin;
  for (const item of items) {
    const delta = cursor - axisStart(item.bounds);
    if (delta !== 0) {
      moves.set(
        item.isCard ? `c:${item.id}` : `s:${item.id}`,
        horizontal ? { x: delta, y: 0 } : { x: 0, y: delta },
      );
    }
    cursor += axisSize(item.bounds) + gap;
  }
  return applyOffsets(cards, shapes, moves);
}

/** CSS cursor for a handle, with resize arrows turned to match the box rotation. */
export function cursorForRigHandle(handle: RigHandle, rotationRad = 0): string {
  if (handle === "rotate") return "grab";
  if (handle === "start" || handle === "end" || handle === "mid" || isWaypoint(handle)) return "move";
  const degrees = HANDLE_ANGLE[handle] + (rotationRad * 180) / Math.PI;
  const octant = ((Math.round(degrees / 45) % 4) + 4) % 4;
  return RESIZE_CURSORS[octant]!;
}

// ── private transform helpers ───────────────────────────────────────────────

interface Affine {
  readonly from: Bounds;
  readonly to: Bounds;
  readonly sx: number;
  readonly sy: number;
}

interface PlacedItem {
  readonly isCard: boolean;
  readonly id: string;
  readonly bounds: Bounds;
}

function translateCard<C extends RigItem>(card: C, dx: number, dy: number): C {
  if (dx === 0 && dy === 0) return card;
  return { ...card, frame: { ...card.frame, x: card.frame.x + dx, y: card.frame.y + dy } };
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

function signedAxisDelta(
  delta: number,
  movesPositive: boolean,
  movesNegative: boolean,
  multiplier: number,
): number {
  if (movesPositive) return delta * multiplier;
  if (movesNegative) return -delta * multiplier;
  return 0;
}

function resolveAnchoredOrigin(
  startOrigin: number,
  startSize: number,
  nextSize: number,
  centerCoordinate: number,
  movesStartEdge: boolean,
  centered: boolean,
): number {
  if (centered) return centerCoordinate - nextSize / 2;
  if (movesStartEdge) return startOrigin + startSize - nextSize;
  return startOrigin;
}

function axisScaleForHandle(handle: BoxHandle, scaleX: number, scaleY: number): number {
  if (handle === "e" || handle === "w") return scaleX;
  if (handle === "n" || handle === "s") return scaleY;
  return Math.sqrt(scaleX * scaleY);
}

function minimumBox(start: Bounds, cards: readonly RigItem[]): { w: number; h: number } {
  let minScaleX = MIN_SHAPE_SIZE / Math.max(start.w, 1);
  let minScaleY = MIN_SHAPE_SIZE / Math.max(start.h, 1);
  for (const card of cards) {
    const isImage = card.kind === "image";
    minScaleX = Math.max(minScaleX, (isImage ? MIN_IMAGE_W : MIN_CARD_W) / Math.max(card.frame.w, 1));
    minScaleY = Math.max(minScaleY, (isImage ? MIN_IMAGE_H : MIN_CARD_H) / Math.max(card.frame.h, 1));
  }
  return { w: start.w * Math.min(1, minScaleX), h: start.h * Math.min(1, minScaleY) };
}

function minimumResizeBox(
  start: Bounds,
  selectedCards: readonly RigItem[],
  loneText: RigTextShape | null,
): { w: number; h: number } {
  if (loneText && loneText.size > 0) {
    const minTextScale = Math.min(1, MIN_TEXT_SIZE / loneText.size);
    return { w: start.w * minTextScale, h: start.h * minTextScale };
  }
  return minimumBox(start, selectedCards);
}

function scaleLoneTextBounds(
  start: Bounds,
  textShape: RigTextShape,
  handle: BoxHandle,
  rawBounds: Bounds,
  altKey: boolean,
): { readonly bounds: Bounds; readonly scale: number } {
  const scaleX = start.w > 0 ? rawBounds.w / start.w : 1;
  const scaleY = start.h > 0 ? rawBounds.h / start.h : 1;
  const rawScale = axisScaleForHandle(handle, scaleX, scaleY);
  const clampedSize = clampTextSize(textShape.size * rawScale);
  const scale = textShape.size > 0 ? clampedSize / textShape.size : 1;
  const width = start.w * scale;
  const height = start.h * scale;
  const center = boundsCenter(start);
  const movesWest = handle.includes("w");
  const movesEast = handle.includes("e");
  const movesNorth = handle.startsWith("n");
  const movesSouth = handle.startsWith("s");

  const x = resolveAnchoredOrigin(
    start.x,
    start.w,
    width,
    center.x,
    movesWest,
    altKey || (!movesWest && !movesEast),
  );
  const y = resolveAnchoredOrigin(
    start.y,
    start.h,
    height,
    center.y,
    movesNorth,
    altKey || (!movesNorth && !movesSouth),
  );
  return { bounds: { x, y, w: width, h: height }, scale };
}

function rotatedResizeShift(start: Bounds, nextBounds: Bounds, rotation: number): Point {
  if (rotation === 0) return { x: 0, y: 0 };
  const startCenter = boundsCenter(start);
  const nextCenter = boundsCenter(nextBounds);
  const worldCenter = rotatePoint(nextCenter, startCenter, rotation);
  return { x: worldCenter.x - nextCenter.x, y: worldCenter.y - nextCenter.y };
}

function snapEndpointAngle(fixedEnd: Point, pointer: Point): Point {
  const length = Math.hypot(pointer.x - fixedEnd.x, pointer.y - fixedEnd.y);
  const snappedAngle = snapAngle(Math.atan2(pointer.y - fixedEnd.y, pointer.x - fixedEnd.x));
  return {
    x: fixedEnd.x + Math.cos(snappedAngle) * length,
    y: fixedEnd.y + Math.sin(snappedAngle) * length,
  };
}

function freshId(): string {
  return `ink-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e9).toString(36)}`;
}

function freshSeed(): number {
  return Math.floor(Math.random() * 2 ** 31);
}

function collectPlacedItems(
  cards: readonly RigItem[],
  shapes: readonly RigShape[],
  cardIds: ReadonlySet<string>,
  inkIds: ReadonlySet<string>,
): PlacedItem[] {
  const items: PlacedItem[] = [];
  for (const card of cards) {
    if (cardIds.has(card.id)) items.push({ isCard: true, id: card.id, bounds: card.frame });
  }
  for (const shape of shapes) {
    if (inkIds.has(shape.id)) {
      items.push({ isCard: false, id: shape.id, bounds: rotatedShapeBounds(shape) });
    }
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
