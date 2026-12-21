import { descendants, editableInk, encloses, inside, locked, parentAt, parentState } from "./structure";
import type { Board, Bounds, CanvasFrame, Card, FillStyle, Frame, InkShape, Point } from "../types";
import {
  boundsCenter,
  hitTestInkSegment,
  intersects,
  isClosedShape,
  rotatePoint,
  rotatedShapeBounds,
  segmentToSegmentDistance,
  shapeBounds,
  translateShape,
} from "./rigging";

export const SNAP_THRESHOLD_PX = 6;
export const MIN_CARD_SIZE = 48;
export const HISTORY_LIMIT = 200;
/** World-space title band above a frame's top edge: one 11px mono line, a 6px gap, ~7px per character. */
export const FRAME_LABEL_H = 17;
export const MIN_FRAME_SIZE = 24;
export const FILL_CYCLE: readonly FillStyle[] = ["none", "hachure", "cross-hatch", "solid"];

const FRAME_LABEL_CHAR_W = 7;

export type Corner = "nw" | "ne" | "sw" | "se";

export interface Guide {
  readonly axis: "x" | "y";
  /** World coordinate of the guide line. */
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

/**
 * Where an eraser or bucket press tests ink. `from` is the previous pointer sample, so a fast swipe erases everything
 * the segment between samples crosses. `visual` is the ink as drawn (card-anchored shapes resolved to their scrolled
 * spot, hidden ones left out); hits are matched back to `board.ink` by id.
 */
export interface InkProbe {
  readonly from?: Point;
  readonly visual?: readonly InkShape[];
}

export interface LassoHit {
  readonly cards: string[];
  readonly ink: string[];
}

export interface History<T> {
  readonly past: readonly T[];
  readonly present: T;
  readonly future: readonly T[];
}

export interface VersionedSnapshot<T> {
  readonly value: T;
  readonly version: number;
}

export interface VersionedHistory<T, R> {
  readonly past: readonly VersionedSnapshot<T>[];
  readonly present: T;
  readonly future: readonly VersionedSnapshot<T>[];
  readonly version: number;
  readonly remote: R;
}

export type ReconcileSnapshot<T, R> = (snapshot: T, snapshotVersion: number, reference: T, remote: R) => T;

export interface KeyLike {
  readonly key: string;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly shiftKey: boolean;
}

type RoughShape = Extract<InkShape, { x1: number }>;

// ── geometry ────────────────────────────────────────────────────────────────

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

// ── selection & move ────────────────────────────────────────────────────────

/** Ids of every card the marquee rectangle touches. */
export function marqueeSelect(cards: readonly Card[], rect: Bounds): string[] {
  return cards.filter((card) => intersects(card.frame, rect)).map((card) => card.id);
}

/** Topmost card whose frame contains the point. */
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

/** Raise the cards above everything else, keeping their relative order (no-op when already on top). */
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

/** Stack rank per card id, used as CSS z-index so DOM order (and live iframes) never move. */
export function stackRanks(cards: readonly Card[]): Map<string, number> {
  const sorted = [...cards].sort(compareByOrder);
  return new Map(sorted.map((card, index) => [card.id, index + 1]));
}

// ── resize ──────────────────────────────────────────────────────────────────

/** Drag one corner by (dx, dy) while the opposite corner stays pinned. */
export function resizeFrame(
  frame: Frame,
  corner: Corner,
  dx: number,
  dy: number,
  minSize = MIN_CARD_SIZE,
): Frame {
  const isWest = corner === "nw" || corner === "sw";
  const isNorth = corner === "nw" || corner === "ne";
  const width = Math.max(minSize, frame.w + (isWest ? -dx : dx));
  const height = Math.max(minSize, frame.h + (isNorth ? -dy : dy));
  return {
    x: isWest ? frame.x + frame.w - width : frame.x,
    y: isNorth ? frame.y + frame.h - height : frame.y,
    w: width,
    h: height,
  };
}

// ── alignment snapping ──────────────────────────────────────────────────────

/** Pre-index stationary card bounds once at drag start so each pointermove does a zero-allocation flat scan. */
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

/**
 * Snap a moving box's edges/centers to the nearest target edge/center within `threshold` world units.
 * Pass SNAP_THRESHOLD_PX / camera.z so the snap distance stays 6 screen pixels at any zoom.
 */
export function snapMove(moving: Bounds, targets: readonly Bounds[], threshold: number): SnapResult {
  if (targets.length === 0) return { dx: 0, dy: 0, guides: [] };
  return snapMoveIndexed(moving, createSnapIndex(targets), threshold);
}

// ── ink hit-testing & scrub eraser ──────────────────────────────────────────

/** Diamond vertices (top, right, bottom, left) inscribed in the bounds. */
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

/** Point inside the closed outline (rect, diamond via L1, ellipse via L2), in the shape's own unrotated frame. */
export function insideClosedShape(shape: InkShape, point: Point): boolean {
  if (!isClosedShape(shape)) return false;
  const bounds = shapeBounds(shape);
  const center = boundsCenter(bounds);
  const local = shape.rotation ? rotatePoint(point, center, -shape.rotation) : point;
  const normX = Math.abs(local.x - center.x) / Math.max(1e-6, bounds.w / 2);
  const normY = Math.abs(local.y - center.y) / Math.max(1e-6, bounds.h / 2);
  if (shape.kind === "diamond") return normX + normY <= 1;
  if (shape.kind === "ellipse") return Math.hypot(normX, normY) <= 1;
  if (shape.kind === "rect") return normX <= 1 && normY <= 1;
  return hitTestInkSegment({ ...shape, fillStyle: "solid" }, point, point, 0);
}

/** Point hit on the drawn shape (rotation, curves and elbows included); text only counts inside its box. */
export function hitTestShape(shape: InkShape, point: Point, radius: number): boolean {
  return hitTestInkSegment(shape, point, point, shape.kind === "text" ? 0 : radius);
}

/** The topmost frame whose outline passes within `tolerance` of `point` or whose title is under it; a press deeper inside misses. */
export function frameEdgeAt(
  frames: readonly CanvasFrame[],
  point: Point,
  tolerance: number,
): string | null {
  return frames.findLast((frame) => inside(parentState(frames, frame).clip, point) && isOnFrameEdge(frame, point, tolerance))?.id ?? null;
}

/** A fast eraser swipe can cross a clipped child with both samples outside the frame. */
function visibleSegment(from: Point, to: Point, clip: Bounds): [Point, Point] | null {
  if (clip.w <= 0 || clip.h <= 0) return null;
  let start = 0;
  let end = 1;
  for (const axis of ["x", "y"] as const) {
    const delta = to[axis] - from[axis];
    const near = clip[axis] - from[axis];
    const far = near + (axis === "x" ? clip.w : clip.h);
    if (delta === 0) {
      if (near > 0 || far < 0) return null;
      continue;
    }
    start = Math.max(start, (delta > 0 ? near : far) / delta);
    end = Math.min(end, (delta > 0 ? far : near) / delta);
    if (start > end) return null;
  }
  const at = (t: number) => ({ x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t });
  return [at(start), at(end)];
}

/** Erases every ink shape the pointer path touches, and the topmost frame whose outline or title it touches. */
export function eraseAt(board: Board, point: Point, radius: number, probe: InkProbe = {}): Board {
  const from = probe.from ?? point;
  const hitIds = new Set<string>();
  for (const shape of probe.visual ?? board.ink) {
    const { clip, lock } = parentState(board.frames, shape);
    if (shape.locked || lock) continue;
    const segment = clip && visibleSegment(from, point, clip);
    if (segment === null) continue;
    const tolerance = shape.kind === "text" ? 0 : radius;
    if (hitTestInkSegment(shape, segment?.[0] ?? from, segment?.[1] ?? point, tolerance)) hitIds.add(shape.id);
  }
  const next = hitIds.size === 0 ? board : deleteInk(board, hitIds);
  const hitFrameId = frameEdgeAlong(board.frames, from, point, radius);
  return hitFrameId === null ? next : deleteFrame(next, hitFrameId);
}

// ── bucket fill ─────────────────────────────────────────────────────────────

export function nextFillStyle(style: FillStyle): FillStyle {
  return FILL_CYCLE[(FILL_CYCLE.indexOf(style) + 1) % FILL_CYCLE.length] ?? "none";
}

/** Bucket fill: cycle none → hachure → cross-hatch → solid on the topmost closed shape under the point, as drawn. */
export function bucketFill(
  board: Board,
  point: Point,
  visual: readonly InkShape[] = board.ink,
): Board {
  const target = visual.findLast((shape) => isClosedShape(shape) && inside(parentState(board.frames, shape).clip, point) && insideClosedShape(shape, point));
  const targetIndex = target ? board.ink.findIndex((shape) => shape.id === target.id) : -1;
  const shape = board.ink[targetIndex];
  if (!shape || !isClosedShape(shape) || locked(board.frames, shape)) return board;
  const filledShape: InkShape = { ...shape, fillStyle: nextFillStyle(fillStyleOf(shape)) };
  return {
    ...board,
    ink: board.ink.map((entry, index) => (index === targetIndex ? filledShape : entry)),
  };
}

// ── lasso ───────────────────────────────────────────────────────────────────

/** Even-odd ray casting. */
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

/** Cards and ink whose center falls inside the freehand lasso polygon. */
export function lassoSelect(board: Board, polygon: readonly Point[]): LassoHit {
  if (polygon.length < 3) return { cards: [], ink: [] };
  return {
    cards: board.cards
      .filter((card) => pointInPolygon(boundsCenter(card.frame), polygon))
      .map((card) => card.id),
    ink: board.ink
      .filter((shape) => {
        const center = boundsCenter(shapeBounds(shape));
        return inside(parentState(board.frames, shape).clip, center) && pointInPolygon(center, polygon);
      })
      .map((shape) => shape.id),
  };
}

export function deleteInk(board: Board, ids: ReadonlySet<string>): Board {
  const selected = editableInk(board, ids);
  const ink = board.ink.filter((shape) => !selected.has(shape.id));
  return ink.length === board.ink.length ? board : { ...board, ink };
}

// ── canvas frames ───────────────────────────────────────────────────────────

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
    item.parentId === parentId && !locked(board.frames, item) && encloses(rect, box);
  const frames = board.frames.map((f) => adopt(f, f) ? { ...f, parentId: id } : f);
  const ink = mapPreservingIdentity(board.ink, (s) =>
    !s.cardId && adopt(s, rotatedShapeBounds(s)) ? { ...s, parentId: id } : s,
  );
  return { ...board, frames: [...frames, frame], ink };
}

export function renameFrame(board: Board, id: string, name: string): Board {
  const trimmed = name.trim();
  const existing = board.frames.find((frame) => frame.id === id);
  if (!existing || locked(board.frames, existing) || !trimmed || trimmed === existing.name) return board;
  return {
    ...board,
    frames: board.frames.map((frame) => (frame.id === id ? { ...frame, name: trimmed } : frame)),
  };
}

export function deleteFrame(board: Board, id: string): Board {
  const frame = board.frames.find((f) => f.id === id);
  if (!frame || locked(board.frames, frame)) return board;
  const detach = <T extends InkShape | CanvasFrame>(item: T): T =>
    item.parentId === id ? { ...item, parentId: frame.parentId } : item;
  return {
    ...board,
    frames: board.frames.filter((f) => f.id !== id).map(detach),
    ink: mapPreservingIdentity(board.ink, detach),
  };
}

/** Explicit parentage takes priority over the center test used by legacy boards. */
export function frameContents(board: Board, frame: Bounds & { id?: string }, moving = frame.id ? descendants(board.frames, frame.id) : new Set<string>()): LassoHit {
  const ids: string[] = [];
  for (const shape of board.ink) {
    const carried = shape.parentId
      ? moving.has(shape.parentId)
      : !shape.locked && containsPoint(frame, boundsCenter(shapeBounds(shape)));
    if (carried) ids.push(shape.id);
  }
  return {
    cards: board.cards.filter((card) => containsPoint(frame, boundsCenter(card.frame))).map((card) => card.id),
    ink: ids,
  };
}

export function moveFrame(board: Board, id: string, dx: number, dy: number): Board {
  const targetFrame = board.frames.find((frame) => frame.id === id);
  if (!targetFrame || locked(board.frames, targetFrame) || (dx === 0 && dy === 0)) return board;
  const moving = descendants(board.frames, id);
  const contents = frameContents(board, targetFrame, moving);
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

// ── ⌘Z / ⌘⇧Z command stack ──────────────────────────────────────────────────

export function createHistory<T>(present: T): History<T> {
  return { past: [], present, future: [] };
}

export function commit<T>(history: History<T>, next: T, limit = HISTORY_LIMIT): History<T> {
  if (next === history.present) return history;
  return { past: [...history.past, history.present].slice(-limit), present: next, future: [] };
}

export function undo<T>(history: History<T>): History<T> {
  const previous = history.past[history.past.length - 1];
  if (previous === undefined) return history;
  return {
    past: history.past.slice(0, -1),
    present: previous,
    future: [history.present, ...history.future],
  };
}

export function redo<T>(history: History<T>): History<T> {
  const [next, ...remainingFuture] = history.future;
  if (next === undefined) return history;
  return {
    past: [...history.past, history.present],
    present: next,
    future: remainingFuture,
  };
}

/** Apply a remote (non-undoable) change to every snapshot so undo never reverts someone else's edit. */
export function rebase<T>(history: History<T>, transform: (snapshot: T) => T): History<T> {
  const present = transform(history.present);
  const past = mapPreservingIdentity(history.past, transform);
  const future = mapPreservingIdentity(history.future, transform);
  if (present === history.present && past === history.past && future === history.future) {
    return history;
  }
  return { past, present, future };
}

export function canUndo(history: { readonly past: readonly unknown[] }): boolean {
  return history.past.length > 0;
}

export function canRedo(history: { readonly future: readonly unknown[] }): boolean {
  return history.future.length > 0;
}

export function createVersionedHistory<T, R>(present: T, emptyRemote: R): VersionedHistory<T, R> {
  return { past: [], present, future: [], version: 0, remote: emptyRemote };
}

export function commitVersioned<T, R>(
  history: VersionedHistory<T, R>,
  next: T,
  limit = HISTORY_LIMIT,
): VersionedHistory<T, R> {
  if (next === history.present) return history;
  return {
    past: [...history.past, { value: history.present, version: history.version }].slice(-limit),
    present: next,
    future: [],
    version: history.version,
    remote: history.remote,
  };
}

/**
 * Update `present` in place (no undo step) and optionally advance the pure-data remote rebase state
 * without touching dormant `past` or `future` snapshots.
 */
export function replacePresent<T, R>(
  history: VersionedHistory<T, R>,
  next: T,
  nextRemote: R = history.remote,
  bumpVersion = false,
): VersionedHistory<T, R> {
  const version = bumpVersion ? history.version + 1 : history.version;
  if (next === history.present && nextRemote === history.remote && version === history.version) {
    return history;
  }
  return {
    past: history.past,
    present: next,
    future: history.future,
    version,
    remote: nextRemote,
  };
}

/** Undo or redo one step, reconciling only the newly active snapshot when remote updates landed since it was stored. */
export function stepVersioned<T, R>(
  history: VersionedHistory<T, R>,
  dir: "undo" | "redo",
  reconcile: ReconcileSnapshot<T, R>,
): VersionedHistory<T, R> {
  if (dir === "undo") {
    const entry = history.past[history.past.length - 1];
    if (entry === undefined) return history;
    const nextPresent =
      entry.version === history.version
        ? entry.value
        : reconcile(entry.value, entry.version, history.present, history.remote);
    return {
      past: history.past.slice(0, -1),
      present: nextPresent,
      future: [{ value: history.present, version: history.version }, ...history.future],
      version: history.version,
      remote: history.remote,
    };
  }
  const [entry, ...remainingFuture] = history.future;
  if (entry === undefined) return history;
  const nextPresent =
    entry.version === history.version
      ? entry.value
      : reconcile(entry.value, entry.version, history.present, history.remote);
  return {
    past: [...history.past, { value: history.present, version: history.version }],
    present: nextPresent,
    future: remainingFuture,
    version: history.version,
    remote: history.remote,
  };
}

/** Apply a layout-independent transform across all snapshots while keeping each snapshot's remote version intact. */
export function mapVersioned<T, R>(
  history: VersionedHistory<T, R>,
  transform: (snapshot: T) => T,
): VersionedHistory<T, R> {
  const present = transform(history.present);
  const mapEntry = (entry: VersionedSnapshot<T>): VersionedSnapshot<T> => {
    const value = transform(entry.value);
    return value === entry.value ? entry : { value, version: entry.version };
  };
  const past = mapPreservingIdentity(history.past, mapEntry);
  const future = mapPreservingIdentity(history.future, mapEntry);
  if (present === history.present && past === history.past && future === history.future) {
    return history;
  }
  return { past, present, future, version: history.version, remote: history.remote };
}

/**
 * Materialize any stale dormant snapshots in stack order against `present`, apply `transform` to every snapshot,
 * and reset `remote` to `emptyRemote`. Used for rare layout-dependent or stash transforms.
 */
export function rebaseVersioned<T, R>(
  history: VersionedHistory<T, R>,
  transform: (snapshot: T) => T,
  reconcile: ReconcileSnapshot<T, R>,
  emptyRemote: R,
): VersionedHistory<T, R> {
  const { version, remote } = history;
  let pastChanged = false;
  let reference = history.present;
  const pastOut = new Array<VersionedSnapshot<T>>(history.past.length);
  for (let i = history.past.length - 1; i >= 0; i--) {
    const entry = history.past[i]!;
    const synced =
      entry.version === version ? entry.value : reconcile(entry.value, entry.version, reference, remote);
    reference = synced;
    const value = transform(synced);
    if (value !== entry.value || entry.version !== version) {
      pastChanged = true;
      pastOut[i] = { value, version };
    } else {
      pastOut[i] = entry;
    }
  }

  let futureChanged = false;
  reference = history.present;
  const futureOut = new Array<VersionedSnapshot<T>>(history.future.length);
  for (let i = 0; i < history.future.length; i++) {
    const entry = history.future[i]!;
    const synced =
      entry.version === version ? entry.value : reconcile(entry.value, entry.version, reference, remote);
    reference = synced;
    const value = transform(synced);
    if (value !== entry.value || entry.version !== version) {
      futureChanged = true;
      futureOut[i] = { value, version };
    } else {
      futureOut[i] = entry;
    }
  }

  const present = transform(history.present);
  const past = pastChanged ? pastOut : history.past;
  const future = futureChanged ? futureOut : history.future;
  if (present === history.present && past === history.past && future === history.future && remote === emptyRemote) {
    return history;
  }
  return { past, present, future, version, remote: emptyRemote };
}

export function historyShortcut(event: KeyLike): "undo" | "redo" | null {
  if (!(event.metaKey || event.ctrlKey)) return null;
  const key = event.key.toLowerCase();
  if (key === "z") return event.shiftKey ? "redo" : "undo";
  if (key === "y" && event.ctrlKey) return "redo";
  return null;
}

/** ⌘/Ctrl `+` `=` (or numpad Add) zooms in, `-` `_` (numpad Subtract) out, `0` resets to 100%; plain keys never match. */
export function zoomShortcut(
  event: Omit<KeyLike, "shiftKey"> & { readonly code: string },
): 1 | -1 | 0 | null {
  if (!(event.metaKey || event.ctrlKey)) return null;
  if (event.key === "+" || event.key === "=" || event.code === "Equal" || event.code === "NumpadAdd") {
    return 1;
  }
  if (
    event.key === "-" ||
    event.key === "_" ||
    event.code === "Minus" ||
    event.code === "NumpadSubtract"
  ) {
    return -1;
  }
  if (event.key === "0" || event.code === "Digit0" || event.code === "Numpad0") return 0;
  return null;
}

/**
 * Cards whose frame geometry or stack rank changed between two snapshots, each with its dense integer `zIndex`
 * (0 = bottom) for `PATCH /v1/cards/:id/frame`. Raising one card shifts the ranks of the cards it passes, so
 * those are reported too (`geomChanged: false`) and the client sends only `{ zIndex }` without clobbering
 * concurrent remote moves.
 */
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
    const oldFrame = oldCard.frame;
    const nextFrame = card.frame;
    const geomChanged =
      oldFrame.x !== nextFrame.x ||
      oldFrame.y !== nextFrame.y ||
      oldFrame.w !== nextFrame.w ||
      oldFrame.h !== nextFrame.h ||
      oldFrame.heightMode !== nextFrame.heightMode;
    const rankChanged = oldCard.order !== card.order || previousRanks.get(card.id) !== rank;
    return geomChanged || rankChanged ? [{ card, zIndex: rank - 1, geomChanged }] : [];
  });
}

// ── private helpers ─────────────────────────────────────────────────────────

function compareByOrder(left: Card, right: Card): number {
  return left.order - right.order;
}

interface AxisSnapMatch {
  readonly delta: number;
  readonly alignedAt: number;
  readonly targetIndex: number;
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
    const candidateStart = target - edgeStart;
    const absStart = Math.abs(candidateStart);
    if (absStart <= threshold && absStart < bestAbsDelta) {
      bestDelta = candidateStart;
      bestAbsDelta = absStart;
      alignedAt = target;
      targetIndex = index;
    }

    const candidateCenter = target - edgeCenter;
    const absCenter = Math.abs(candidateCenter);
    if (absCenter <= threshold && absCenter < bestAbsDelta) {
      bestDelta = candidateCenter;
      bestAbsDelta = absCenter;
      alignedAt = target;
      targetIndex = index;
    }

    const candidateEnd = target - edgeEnd;
    const absEnd = Math.abs(candidateEnd);
    if (absEnd <= threshold && absEnd < bestAbsDelta) {
      bestDelta = candidateEnd;
      bestAbsDelta = absEnd;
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

/** The topmost frame whose outline the pointer path `from` → `to` crosses, or whose title is under `to`. */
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
    const start = segment?.[0] ?? from;
    const end = segment?.[1] ?? to;
    const xs = [frame.x, frame.x + frame.w, frame.x + frame.w, frame.x];
    const ys = [frame.y, frame.y, frame.y + frame.h, frame.y + frame.h];
    for (let i = 0, j = 3; i < 4; j = i++) {
      if (segmentToSegmentDistance(start, end, xs[j]!, ys[j]!, xs[i]!, ys[i]!) <= tolerance) {
        return true;
      }
    }
    return inside(clip, to) && isOnFrameEdge(frame, to, tolerance);
  });
  return hitFrame?.id ?? null;
}

function mapPreservingIdentity<T>(items: readonly T[], transform: (item: T) => T): readonly T[] {
  let changed = false;
  const mapped = items.map((item) => {
    const next = transform(item);
    if (next !== item) changed = true;
    return next;
  });
  return changed ? mapped : items;
}
