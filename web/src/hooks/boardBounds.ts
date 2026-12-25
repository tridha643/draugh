import { primitiveFrames, primitiveToInk } from "../engine/agentCanvas";
import { edgeGeometry } from "../engine/edgeGeometry";
import { inkShapeBounds } from "../engine/inkShapeBounds";
import { noteSizeOf } from "../engine/notePlacement";
import { notePosition, openNoteBoxes, targetLookup, type TargetLookup } from "../engine/noteTargetBounds";
import { unionBoundsOrNull } from "../engine/planeGeometry";
import type { Board } from "../types";
import type { Bounds } from "../../../src/domain/geo";
import { NO_PRIMITIVES } from "./emptyCollections";
import type { SelectionPicks } from "./selectionSnapshot";

export function findBoardFrame(board: Board, id: string) {
  return board.frames.find((f) => f.id === id) ??
    primitiveFrames(board.primitives ?? NO_PRIMITIVES).find((f) => f.id === id);
}

function edgeBounds(board: Board, id: string, targets: TargetLookup): Bounds | null {
  const edge = board.edges.find((e) => e.id === id);
  if (!edge) return null;
  const from = targets({ kind: "card", id: edge.from });
  const to = targets({ kind: "card", id: edge.to });
  if (!from || !to) return null;
  return unionBoundsOrNull(edgeGeometry(from, to, edge).samples.map((p) => ({ ...p, w: 0, h: 0 })));
}

export function selectedBoardBounds(
  board: Board,
  { selectedFrame, selectedNotes, selectedEdge }: Pick<SelectionPicks, "selectedFrame" | "selectedNotes" | "selectedEdge">,
  cardsAndInk: Bounds | null,
  targets: TargetLookup,
): Bounds | null {
  const boxes = selectedNotes.size
    ? openNoteBoxes(board.marks, targets).flatMap(({ key, box }) => selectedNotes.has(key) ? [box] : [])
    : [];
  if (cardsAndInk) boxes.push(cardsAndInk);
  const frame = selectedFrame && findBoardFrame(board, selectedFrame);
  if (frame) boxes.push(frame);
  const edge = selectedEdge && edgeBounds(board, selectedEdge, targets);
  if (edge) boxes.push(edge);
  return unionBoundsOrNull(boxes);
}

export function boardBounds(board: Board): Bounds | null {
  const targets = targetLookup(board);
  const notes = board.marks.flatMap((mark) => {
    const position = mark.status === "resolved" ? null : notePosition(mark, targets);
    return position ? [{ ...position, ...noteSizeOf(mark) }] : [];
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
