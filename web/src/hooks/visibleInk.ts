import type { Board, InkShape } from "../types";

export function visibleInk(board: Board): InkShape[] {
  const resolvedIds = new Set(
    board.marks.filter((mark) => mark.status === "resolved").map((mark) => mark.id),
  );
  if (resolvedIds.size === 0) return board.ink.slice();
  return board.ink.filter((shape) => !shape.markId || !resolvedIds.has(shape.markId));
}
