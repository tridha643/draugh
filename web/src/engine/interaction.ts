import { frameDescendants, editableInk, boundsEnclose, isInsideBox, isItemLocked, parentAt, parentState } from "./structure";
import { sameFrame } from "./server-sync/boardEquality";
import { mapPreservingIdentity } from "./mapPreservingIdentity";
import type { Board, CanvasFrame, Card, FillStyle, InkShape } from "../types";
import type { Bounds, Point } from "../../../src/domain/geo";
import {
  translateShape,
} from "./rigging";
import { boundsCenter, hitTestInkSegment, isClosedShape, rotatePoint, rotatedShapeBounds, segmentToSegmentDistance, inkShapeBounds } from "./riggingGeometry";

export const SNAP_THRESHOLD_PX = 6;
export const FRAME_LABEL_H = 17;
export const MIN_FRAME_SIZE = 24;
export const FILL_CYCLE: readonly FillStyle[] = ["none", "hachure", "cross-hatch", "solid"];

const FRAME_LABEL_CHAR_W = 7;

export interface Guide {
  readonly axis: "x" | "y";
  readonly at: number;
  readonly from: number;
  readonly to: number;
}

export interface SnapResult {
  readonly dx: number;
  readonly dy: number;
  readonly guides: readonly Guide[];
}

export interface SnapIndex {
  readonly count: number;
  readonly xs: Float64Array;
  readonly xMinY: Float64Array;
  readonly xMaxY: Float64Array;
  readonly ys: Float64Array;
  readonly yMinX: Float64Array;
  readonly yMaxX: Float64Array;
}

export interface InkProbe {
  readonly from?: Point;
  readonly visual?: readonly InkShape[];
}

export interface LassoHit {
  readonly cards: string[];
  readonly ink: string[];
}

export interface KeyLike {
  readonly key: string;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly shiftKey: boolean;
}

type RoughShape = Extract<InkShape, { x1: number }>;

export function normalizeRect(start: Point, end: Point): Bounds {
  return {
    x: Math.min(start.x, end.x),
    y: Math.min(start.y, end.y),
    w: Math.abs(end.x - start.x),
    h: Math.abs(end.y - start.y),
  };
}

export function containsPoint(bounds: Bounds, point: Point): boolean {
  return (
    point.x >= bounds.x &&
    point.x <= bounds.x + bounds.w &&
    point.y >= bounds.y &&
    point.y <= bounds.y + bounds.h
  );
}

export function cardAt(cards: readonly Card[], point: Point): Card | null {
  let topCard: Card | null = null;
  for (const card of cards) {
    if (containsPoint(card.frame, point) && (topCard === null || card.order > topCard.order)) {
      topCard = card;
    }
  }
  return topCard;
}

export function moveCards(board: Board, ids: ReadonlySet<string>, dx: number, dy: number): Board {
  if (dx === 0 && dy === 0) return board;
  const cards = board.cards.map((card) => {
    if (!ids.has(card.id)) return card;
    return { ...card, frame: { ...card.frame, x: card.frame.x + dx, y: card.frame.y + dy } };
  });
  return { ...board, cards };
}

export function bringToFront(board: Board, ids: ReadonlySet<string>): Board {
  const chosen = board.cards.filter((card) => ids.has(card.id)).sort(compareByOrder);
  const highestUnselected = board.cards.reduce<number | null>((maxOrder, card) => {
    if (ids.has(card.id)) return maxOrder;
    return maxOrder === null || card.order > maxOrder ? card.order : maxOrder;
  }, null);
  if (
    chosen.length === 0 ||
    highestUnselected === null ||
    chosen.every((card) => card.order > highestUnselected)
  ) {
    return board;
  }
  const raisedOrders = new Map(chosen.map((card, index) => [card.id, highestUnselected + 1 + index]));
  return {
    ...board,
    cards: board.cards.map((card) => {
      const nextOrder = raisedOrders.get(card.id);
      return nextOrder === undefined ? card : { ...card, order: nextOrder };
    }),
  };
}

export function stackRanks(cards: readonly Card[]): Map<string, number> {
  const sorted = [...cards].sort(compareByOrder);
  return new Map(sorted.map((card, index) => [card.id, index + 1]));
}

export function createSnapIndex(targets: readonly Bounds[]): SnapIndex {
  const count = targets.length * 3;
  const xs = new Float64Array(count);
  const xMinY = new Float64Array(count);
  const xMaxY = new Float64Array(count);
  const ys = new Float64Array(count);
  const yMinX = new Float64Array(count);
  const yMaxX = new Float64Array(count);

  for (let index = 0; index < targets.length; index++) {
    const bounds = targets[index];
    if (!bounds) continue;
    const base = index * 3;
    const right = bounds.x + bounds.w;
    const bottom = bounds.y + bounds.h;
    xs[base] = bounds.x;
    xs[base + 1] = bounds.x + bounds.w * 0.5;
    xs[base + 2] = right;
    xMinY[base] = xMinY[base + 1] = xMinY[base + 2] = bounds.y;
    xMaxY[base] = xMaxY[base + 1] = xMaxY[base + 2] = bottom;
    ys[base] = bounds.y;
    ys[base + 1] = bounds.y + bounds.h * 0.5;
    ys[base + 2] = bottom;
    yMinX[base] = yMinX[base + 1] = yMinX[base + 2] = bounds.x;
    yMaxX[base] = yMaxX[base + 1] = yMaxX[base + 2] = right;
  }

  return { count, xs, xMinY, xMaxY, ys, yMinX, yMaxX };
}

export function snapMoveIndexed(moving: Bounds, index: SnapIndex, threshold: number): SnapResult {
  const snapX = findBestAxisSnap(
    moving.x,
    moving.x + moving.w * 0.5,
    moving.x + moving.w,
    index.xs,
    index.count,
    threshold,
  );
  const snapY = findBestAxisSnap(
    moving.y,
    moving.y + moving.h * 0.5,
    moving.y + moving.h,
    index.ys,
    index.count,
    threshold,
  );

  const snappedX = moving.x + snapX.delta;
  const snappedY = moving.y + snapY.delta;
  const guides: Guide[] = [];

  if (snapX.targetIndex !== -1) {
    guides.push({
      axis: "x",
      at: snapX.alignedAt,
      from: Math.min(snappedY, index.xMinY[snapX.targetIndex] ?? snappedY),
      to: Math.max(snappedY + moving.h, index.xMaxY[snapX.targetIndex] ?? snappedY + moving.h),
    });
  }
  if (snapY.targetIndex !== -1) {
    guides.push({
      axis: "y",
      at: snapY.alignedAt,
      from: Math.min(snappedX, index.yMinX[snapY.targetIndex] ?? snappedX),
      to: Math.max(snappedX + moving.w, index.yMaxX[snapY.targetIndex] ?? snappedX + moving.w),
    });
  }

  return { dx: snapX.delta, dy: snapY.delta, guides };
}

export function diamondPoints(bounds: Bounds): [Point, Point, Point, Point] {
  const centerX = bounds.x + bounds.w / 2;
  const centerY = bounds.y + bounds.h / 2;
  return [
    { x: centerX, y: bounds.y },
    { x: bounds.x + bounds.w, y: centerY },
    { x: centerX, y: bounds.y + bounds.h },
    { x: bounds.x, y: centerY },
  ];
}

export function fillStyleOf(shape: RoughShape): FillStyle {
  return shape.fillStyle ?? (shape.kind === "note" ? "solid" : "none");
}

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

export function hitTestShape(shape: InkShape, point: Point, radius: number): boolean {
  return hitTestInkSegment(shape, point, point, shape.kind === "text" ? 0 : radius);
}

export function frameEdgeAt(
  frames: readonly CanvasFrame[],
  point: Point,
  tolerance: number,
): string | null {
  return frames.findLast((frame) => isInsideBox(parentState(frames, frame).clip, point) && isOnFrameEdge(frame, point, tolerance))?.id ?? null;
}

function segmentEntry(delta: number, near: number, far: number): number {
  if (delta === 0) return near > 0 || far < 0 ? Infinity : 0;
  return (delta > 0 ? near : far) / delta;
}

function segmentExit(delta: number, near: number, far: number): number {
  if (delta === 0) return 1;
  return (delta > 0 ? far : near) / delta;
}

function visibleSegment(from: Point, to: Point, clip: Bounds): [Point, Point] | null {
  if (clip.w <= 0 || clip.h <= 0) return null;
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const left = clip.x - from.x;
  const top = clip.y - from.y;
  const start = Math.max(0, segmentEntry(dx, left, left + clip.w), segmentEntry(dy, top, top + clip.h));
  const end = Math.min(1, segmentExit(dx, left, left + clip.w), segmentExit(dy, top, top + clip.h));
  if (start > end) return null;
  const at = (t: number) => ({ x: from.x + dx * t, y: from.y + dy * t });
  return [at(start), at(end)];
}

function eraserTouches(frames: readonly CanvasFrame[], shape: InkShape, from: Point, to: Point, radius: number): boolean {
  if (isItemLocked(frames, shape)) return false;
  const { clip } = parentState(frames, shape);
  const segment = clip && visibleSegment(from, to, clip);
  if (segment === null) return false;
  const tolerance = shape.kind === "text" ? 0 : radius;
  return hitTestInkSegment(shape, segment?.[0] ?? from, segment?.[1] ?? to, tolerance);
}

export function eraseAt(board: Board, point: Point, radius: number, probe: InkProbe = {}): Board {
  const from = probe.from ?? point;
  const hitIds = new Set<string>();
  for (const shape of probe.visual ?? board.ink) {
    if (eraserTouches(board.frames, shape, from, point, radius)) hitIds.add(shape.id);
  }
  const next = hitIds.size === 0 ? board : deleteInk(board, hitIds);
  const hitFrameId = frameEdgeAlong(board.frames, from, point, radius);
  return hitFrameId === null ? next : deleteFrame(next, hitFrameId);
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

export function pointInPolygon(point: Point, polygon: readonly Point[]): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const vertexA = polygon[i];
    const vertexB = polygon[j];
    if (!vertexA || !vertexB) continue;
    const crossesRay =
      vertexA.y > point.y !== vertexB.y > point.y &&
      point.x <
        ((vertexB.x - vertexA.x) * (point.y - vertexA.y)) / (vertexB.y - vertexA.y) + vertexA.x;
    if (crossesRay) inside = !inside;
  }
  return inside;
}

export function lassoSelect(board: Board, polygon: readonly Point[]): LassoHit {
  if (polygon.length < 3) return { cards: [], ink: [] };
  return {
    cards: board.cards
      .filter((card) => pointInPolygon(boundsCenter(card.frame), polygon))
      .map((card) => card.id),
    ink: board.ink
      .filter((shape) => {
        const center = boundsCenter(inkShapeBounds(shape));
        return isInsideBox(parentState(board.frames, shape).clip, center) && pointInPolygon(center, polygon);
      })
      .map((shape) => shape.id),
  };
}

export function deleteInk(board: Board, ids: ReadonlySet<string>): Board {
  const selected = editableInk(board, ids);
  const ink = board.ink.filter((shape) => !selected.has(shape.id));
  return ink.length === board.ink.length ? board : { ...board, ink };
}

export function nextFrameName(frames: readonly CanvasFrame[]): string {
  const highestNumber = frames.reduce(
    (maxNumber, frame) => Math.max(maxNumber, Number(/^Frame (\d+)$/.exec(frame.name)?.[1] ?? 0)),
    0,
  );
  return `Frame ${highestNumber + 1}`;
}

export function addFrame(board: Board, id: string, rect: Bounds): Board {
  const parentId = parentAt(board.frames, boundsCenter(rect), { enclose: rect });
  const frame = { id, name: nextFrameName(board.frames), ...rect, ...(parentId ? { parentId } : {}) };
  const adopt = (item: CanvasFrame | InkShape, box: Bounds) =>
    item.parentId === parentId && !isItemLocked(board.frames, item) && boundsEnclose(rect, box);
  const frames = board.frames.map((f) => adopt(f, f) ? { ...f, parentId: id } : f);
  const ink = mapPreservingIdentity(board.ink, (s) =>
    !s.cardId && adopt(s, rotatedShapeBounds(s)) ? { ...s, parentId: id } : s,
  );
  return { ...board, frames: [...frames, frame], ink };
}

export function renameFrame(board: Board, id: string, name: string): Board {
  const trimmed = name.trim();
  const existing = board.frames.find((frame) => frame.id === id);
  if (!existing || isItemLocked(board.frames, existing) || !trimmed || trimmed === existing.name) return board;
  return {
    ...board,
    frames: board.frames.map((frame) => (frame.id === id ? { ...frame, name: trimmed } : frame)),
  };
}

export function deleteFrame(board: Board, id: string): Board {
  const frame = board.frames.find((f) => f.id === id);
  if (!frame || isItemLocked(board.frames, frame)) return board;
  const detach = <T extends InkShape | CanvasFrame>(item: T): T =>
    item.parentId === id ? { ...item, parentId: frame.parentId } : item;
  return {
    ...board,
    frames: board.frames.filter((f) => f.id !== id).map(detach),
    ink: mapPreservingIdentity(board.ink, detach),
  };
}

export function itemsInFrame(board: Board, frame: Bounds & { id?: string }, moving = frame.id ? frameDescendants(board.frames, frame.id) : new Set<string>()): LassoHit {
  const ids: string[] = [];
  for (const shape of board.ink) {
    const carried = shape.parentId
      ? moving.has(shape.parentId)
      : !shape.locked && containsPoint(frame, boundsCenter(inkShapeBounds(shape)));
    if (carried) ids.push(shape.id);
  }
  return {
    cards: board.cards.filter((card) => containsPoint(frame, boundsCenter(card.frame))).map((card) => card.id),
    ink: ids,
  };
}

export function moveFrame(board: Board, id: string, dx: number, dy: number): Board {
  const targetFrame = board.frames.find((frame) => frame.id === id);
  if (!targetFrame || isItemLocked(board.frames, targetFrame) || (dx === 0 && dy === 0)) return board;
  const moving = frameDescendants(board.frames, id);
  const contents = itemsInFrame(board, targetFrame, moving);
  const groupedInkIds = new Set(contents.ink);
  const moved = { ...targetFrame, x: targetFrame.x + dx, y: targetFrame.y + dy };
  const parentId = parentAt(board.frames, boundsCenter(moved), { exclude: moving, enclose: moved });
  return {
    ...moveCards(board, new Set(contents.cards), dx, dy),
    frames: board.frames.map((frame) =>
      moving.has(frame.id)
        ? { ...frame, x: frame.x + dx, y: frame.y + dy, ...(frame.id === id && frame.parentId !== parentId ? { parentId } : {}) }
        : frame,
    ),
    ink: board.ink.map((shape) => (groupedInkIds.has(shape.id) ? translateShape(shape, dx, dy) : shape)),
  };
}

export function historyShortcut(event: KeyLike): "undo" | "redo" | null {
  if (!(event.metaKey || event.ctrlKey)) return null;
  const key = event.key.toLowerCase();
  if (key === "z") return event.shiftKey ? "redo" : "undo";
  if (key === "y" && event.ctrlKey) return "redo";
  return null;
}

const ZOOM_SHORTCUTS = [
  { step: 1, keys: ["+", "="], codes: ["Equal", "NumpadAdd"] },
  { step: -1, keys: ["-", "_"], codes: ["Minus", "NumpadSubtract"] },
  { step: 0, keys: ["0"], codes: ["Digit0", "Numpad0"] },
] as const;

export function zoomShortcut(
  event: Omit<KeyLike, "shiftKey"> & { readonly code: string },
): 1 | -1 | 0 | null {
  if (!(event.metaKey || event.ctrlKey)) return null;
  const pressed = ZOOM_SHORTCUTS.find(
    ({ keys, codes }: { keys: readonly string[]; codes: readonly string[] }) =>
      keys.includes(event.key) || codes.includes(event.code),
  );
  return pressed?.step ?? null;
}

export function changedFrames(
  previous: Board,
  next: Board,
): Array<{ readonly card: Card; readonly zIndex: number; readonly geomChanged: boolean }> {
  if (previous.cards === next.cards) return [];
  const previousById = new Map(previous.cards.map((card) => [card.id, card]));
  const previousRanks = stackRanks(previous.cards);
  const nextRanks = stackRanks(next.cards);

  return next.cards.flatMap((card) => {
    const oldCard = previousById.get(card.id);
    if (!oldCard) return [];
    const rank = nextRanks.get(card.id) ?? 1;
    const geomChanged = !sameFrame(oldCard.frame, card.frame);
    const rankChanged = oldCard.order !== card.order || previousRanks.get(card.id) !== rank;
    return geomChanged || rankChanged ? [{ card, zIndex: rank - 1, geomChanged }] : [];
  });
}

function compareByOrder(left: Card, right: Card): number {
  return left.order - right.order;
}

interface AxisSnapMatch {
  readonly delta: number;
  readonly alignedAt: number;
  readonly targetIndex: number;
}

function nearestEdgeDelta(target: number, edgeStart: number, edgeCenter: number, edgeEnd: number): number {
  let delta = target - edgeStart;
  if (Math.abs(target - edgeCenter) < Math.abs(delta)) delta = target - edgeCenter;
  if (Math.abs(target - edgeEnd) < Math.abs(delta)) delta = target - edgeEnd;
  return delta;
}

function findBestAxisSnap(
  edgeStart: number,
  edgeCenter: number,
  edgeEnd: number,
  targets: Float64Array,
  count: number,
  threshold: number,
): AxisSnapMatch {
  let bestDelta = 0;
  let bestAbsDelta = Infinity;
  let alignedAt = 0;
  let targetIndex = -1;

  for (let index = 0; index < count; index++) {
    const target = targets[index] ?? 0;
    const delta = nearestEdgeDelta(target, edgeStart, edgeCenter, edgeEnd);
    const absDelta = Math.abs(delta);
    if (absDelta <= threshold && absDelta < bestAbsDelta) {
      bestDelta = delta;
      bestAbsDelta = absDelta;
      alignedAt = target;
      targetIndex = index;
    }
  }

  return { delta: bestDelta, alignedAt, targetIndex };
}

function isWithinRange(value: number, min: number, max: number): boolean {
  return value >= min && value <= max;
}

function isOnFrameEdge(frame: CanvasFrame, point: Point, tolerance: number): boolean {
  const nearX = isWithinRange(point.x, frame.x - tolerance, frame.x + frame.w + tolerance);
  const nearY = isWithinRange(point.y, frame.y - tolerance, frame.y + frame.h + tolerance);
  const onVerticalEdge =
    nearY &&
    (Math.abs(point.x - frame.x) <= tolerance || Math.abs(point.x - frame.x - frame.w) <= tolerance);
  const onHorizontalEdge =
    nearX &&
    (Math.abs(point.y - frame.y) <= tolerance || Math.abs(point.y - frame.y - frame.h) <= tolerance);
  const labelRight = frame.x + Math.min(frame.w, frame.name.length * FRAME_LABEL_CHAR_W);
  const onLabel =
    isWithinRange(point.x, frame.x, labelRight) &&
    isWithinRange(point.y, frame.y - FRAME_LABEL_H, frame.y);
  return onVerticalEdge || onHorizontalEdge || onLabel;
}

function segmentNearFrameEdge(frame: CanvasFrame, from: Point, to: Point, tolerance: number): boolean {
  const xs = [frame.x, frame.x + frame.w, frame.x + frame.w, frame.x];
  const ys = [frame.y, frame.y, frame.y + frame.h, frame.y + frame.h];
  for (let i = 0, j = 3; i < 4; j = i++) {
    if (segmentToSegmentDistance(from, to, xs[j]!, ys[j]!, xs[i]!, ys[i]!) <= tolerance) return true;
  }
  return false;
}

function frameEdgeAlong(
  frames: readonly CanvasFrame[],
  from: Point,
  to: Point,
  tolerance: number,
): string | null {
  if (from.x === to.x && from.y === to.y) return frameEdgeAt(frames, to, tolerance);
  const hitFrame = frames.findLast((frame) => {
    const clip = parentState(frames, frame).clip;
    const segment = clip && visibleSegment(from, to, clip);
    if (segment === null) return false;
    if (segmentNearFrameEdge(frame, segment?.[0] ?? from, segment?.[1] ?? to, tolerance)) return true;
    return isInsideBox(clip, to) && isOnFrameEdge(frame, to, tolerance);
  });
  return hitFrame?.id ?? null;
}
