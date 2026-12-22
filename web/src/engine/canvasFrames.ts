import { frameDescendants, isItemLocked, parentAt, parentState } from "./structure";
import { boundsEnclose, isInsideBox, boundsCenter, containsPoint } from "./planeGeometry";
import { mapPreservingIdentity } from "./mapPreservingIdentity";
import type { Board, CanvasFrame, InkShape } from "../types";
import type { Bounds, Point } from "../../../src/domain/geo";
import { translateShape } from "./translateSelection";
import { rotatedShapeBounds, inkShapeBounds } from "./inkShapeBounds";
import type { LassoHit } from "./areaSelection";
import { moveCards } from "./cardMoves";

export const FRAME_LABEL_H = 17;
export const MIN_FRAME_SIZE = 24;

const FRAME_LABEL_CHAR_W = 7;

export function frameEdgeAt(
  frames: readonly CanvasFrame[],
  point: Point,
  tolerance: number,
): string | null {
  return frames.findLast((frame) => isInsideBox(parentState(frames, frame).clip, point) && isOnFrameEdge(frame, point, tolerance))?.id ?? null;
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

function isWithinRange(value: number, min: number, max: number): boolean {
  return value >= min && value <= max;
}

export function isOnFrameEdge(frame: CanvasFrame, point: Point, tolerance: number): boolean {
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
