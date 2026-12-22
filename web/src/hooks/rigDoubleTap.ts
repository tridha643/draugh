import { editWaypoint } from "../engine/lineHandles";
import { setLineRouting } from "../engine/lineRouting";
import { isWaypoint, type RigHandle } from "../engine/rigHandles";
import { isLineShape } from "../engine/rigShapes";
import { fitToContent, isAutoFitKind } from "../engine/sizing";
import { contentHeights, heightKey } from "../primitives/liveCardFrames";
import type { Board } from "../types";

function fitTappedCard(
  boardId: string,
  present: Board,
  selection: ReadonlySet<string>,
  isDoubleTap: (key: string) => boolean,
): Board | null {
  const card = present.cards.find((candidate) => selection.has(candidate.id));
  if (!card || !isAutoFitKind(card.kind) || !isDoubleTap(`fit:${card.id}`)) return null;
  return {
    ...present,
    cards: present.cards.map((candidate) =>
      candidate.id === card.id
        ? fitToContent(candidate, contentHeights.get(heightKey(boardId, card.id)), present)
        : candidate,
    ),
  };
}

function straightenTappedLine(
  handle: "mid" | `waypoint-${number}`,
  present: Board,
  inkSelection: ReadonlySet<string>,
  isDoubleTap: (key: string) => boolean,
): Board | null {
  const loneShape = present.ink.find((shape) => inkSelection.has(shape.id));
  if (!loneShape || !isLineShape(loneShape) || !isDoubleTap(`${handle}:${loneShape.id}`)) return null;
  const next = handle === "mid"
    ? setLineRouting(loneShape, "straight")
    : editWaypoint(loneShape, handle, null);
  return { ...present, ink: present.ink.map((shape) => shape === loneShape ? next : shape) };
}

export function tryDoubleTapRigHandle(
  boardId: string,
  handle: RigHandle,
  present: Board,
  selection: ReadonlySet<string>,
  inkSelection: ReadonlySet<string>,
  isDoubleTap: (key: string) => boolean,
  commitBoard: (board: Board) => void,
): boolean {
  let next: Board | null = null;
  if ((handle === "s" || handle === "n") && selection.size === 1 && inkSelection.size === 0) {
    next = fitTappedCard(boardId, present, selection, isDoubleTap);
  } else if ((handle === "mid" || isWaypoint(handle)) && inkSelection.size === 1 && selection.size === 0) {
    next = straightenTappedLine(handle, present, inkSelection, isDoubleTap);
  }
  if (!next) return false;
  commitBoard(next);
  return true;
}
