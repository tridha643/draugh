import { isLineShape } from "../engine/rigShapes";
import { arrowNoteSpot, clearNoteSpot, NOTE_W, noteSizeOf } from "../engine/notePlacement";
import { notePosition, targetLookup, type TargetBoard } from "../engine/noteTargetBounds";
import { containsPoint } from "../engine/planeGeometry";
import type { Board, InkShape, Mark } from "../types";
import type { Bounds, Point } from "../../../src/domain/geo";
import { newId } from "./newIds";

export const PICKED_NOTE_DX = 32;
export const NOTE_SNAP_PX = 24;
export const MARGIN_NOTE_GAP = 32;

export function noteObstacles(board: TargetBoard & Pick<Board, "marks">): Bounds[] {
  const targets = targetLookup(board);
  const notes = board.marks.flatMap((mark) => {
    const position = mark.status === "resolved" ? null : notePosition(mark, targets);
    return position ? [{ ...position, ...noteSizeOf(mark) }] : [];
  });
  return [...board.cards.map((card) => card.frame), ...notes];
}

export function newNoteSpot(board: Board, world: Point, shape: InkShape | undefined, target: Bounds | null): Point {
  if (!target) return world;
  const host = shape?.cardId ? board.cards.find((card) => card.id === shape.cardId) : undefined;
  const taken = noteObstacles(board);
  if (!host && shape && isLineShape(shape) && shape.kind === "arrow") return arrowNoteSpot(shape, taken);
  return noteSpotBeside(host?.frame ?? target, world, taken);
}

export function noteSpotBeside(box: Bounds, world: Point, taken: readonly Bounds[]): Point {
  const onObject = (box.w === 0 && box.h === 0) || containsPoint(box, world);
  if (!onObject) return world;
  const y =
    box.h === 0
      ? box.y + MARGIN_NOTE_GAP / 2
      : Math.min(Math.max(world.y, box.y), box.y + box.h);
  const right = clearNoteSpot({ x: box.x + box.w + MARGIN_NOTE_GAP, y }, taken);
  if (right.y <= box.y + box.h) return right;
  const left = clearNoteSpot({ x: box.x - MARGIN_NOTE_GAP - NOTE_W, y }, taken);
  return left.y < right.y ? left : right;
}

function nextMarkLabel(marks: readonly Mark[]): string {
  const highest = marks.reduce(
    (max, mark) => Math.max(max, Number(/\d+/.exec(mark.label)?.[0] ?? 0)),
    0,
  );
  return `#m${highest + 1}`;
}

export const openNoteMark = (
  marks: readonly Mark[],
  cardId: string | null,
  note: NonNullable<Mark["note"]>,
): Mark => ({ id: newId("local"), label: nextMarkLabel(marks), cardId, status: "open", note });

export const withNoteMark = (board: Board, mark: Mark): Board => ({
  ...board,
  marks: [...board.marks, mark],
});
