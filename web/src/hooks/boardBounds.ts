import { primitiveFrames, primitiveToInk } from "../engine/agentCanvas";
import { inkShapeBounds } from "../engine/inkShapeBounds";
import { noteSizeOf } from "../engine/notePlacement";
import { notePosition, targetLookup } from "../engine/noteTargetBounds";
import { unionBoundsOrNull } from "../engine/planeGeometry";
import type { Board } from "../types";
import type { Bounds } from "../../../src/domain/geo";
import { NO_PRIMITIVES } from "./emptyCollections";

export function boardBounds(board: Board): Bounds | null {
  const targets = targetLookup(board);
  const notes = board.marks.flatMap((mark) => {
    const position = mark.status === "resolved" ? null : notePosition(mark, targets);
    return position ? [{ ...position, ...noteSizeOf(mark.note) }] : [];
  });
  const primitives = board.primitives ?? NO_PRIMITIVES;
  const agentBounds: Bounds[] = [
    ...primitiveFrames(primitives),
    ...primitives.flatMap((primitive) => {
      const ink = primitiveToInk(primitive);
      return ink ? [inkShapeBounds(ink)] : [];
    }),
  ];
  return unionBoundsOrNull([
    ...board.cards.map((card) => card.frame),
    ...board.frames,
    ...board.ink.map(inkShapeBounds),
    ...agentBounds,
    ...notes,
  ]);
}
